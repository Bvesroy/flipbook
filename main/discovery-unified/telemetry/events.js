'use strict';

// Structured, redacting, bounded telemetry for the unified discovery layer.
// CommonJS, zero dependencies, plain-Node testable. No Electron APIs here.

const { createMetrics } = require('./metrics');

const MAX_EVENTS = 500;
const MAX_SEARCHES = 200;
const MAX_DEPTH = 4;
const MAX_KEYS = 40;
const MAX_ITEMS = 40;
const MAX_STRING = 512;

// Monotonic clock for elapsed durations; wall clock only for human-readable ts.
const nowMono = typeof process !== 'undefined' && process.hrtime && process.hrtime.bigint
  ? () => Number(process.hrtime.bigint()) / 1e6
  : () => Date.now();

const SENSITIVE_NAMES = new Set([
  'auth', 'bearer', 'cookie', 'credential', 'credentials', 'dsn',
  'password', 'passwd', 'secret', 'session', 'token', 'userinfo',
]);

const SENSITIVE_NAME_PART = /(?:password|passwd|secret|token|apikey|credential|cookie|session|privatekey|accesskey|clientsecret|authorization|bearer|userinfo|connectionstring|dsn)/;

const URL_USERINFO_RE = /\b([A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/)[^/\s@]+@/g;
const SECRET_QUERY_RE = /([?&](?:access[_-]?token|refresh[_-]?token|api[_-]?key|apikey|token|secret|password|passwd|auth|authorization|cookie|session|sig|signature|code)=)[^&#\s]+/gi;
const AUTH_SCHEME_RE = /\b(Bearer|Basic|Token)\s+([A-Za-z0-9._~+/=-]{6,})/gi;

const VALUE_PATTERNS = [
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
  /\bAQ\.[A-Za-z0-9_-]{10,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b[A-Fa-f0-9]{32,}\b/g,
  /\b(?=[A-Za-z0-9_-]{20,}\b)(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}\b/g,
];

const REDACTED = '[redacted]';

function isSensitiveKey(key) {
  const k = String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
  return SENSITIVE_NAMES.has(k) || SENSITIVE_NAME_PART.test(k);
}

function redactString(value) {
  let s = String(value);
  if (s.length > MAX_STRING) s = s.slice(0, MAX_STRING) + '\u2026[truncated]';
  // Layer 1: URLs carrying userinfo — keep host/path, drop credentials.
  s = s.replace(URL_USERINFO_RE, '$1' + REDACTED + '@');
  // Layer 2: secret-bearing query parameters and Authorization schemes.
  s = s.replace(SECRET_QUERY_RE, '$1' + REDACTED);
  s = s.replace(AUTH_SCHEME_RE, '$1 ' + REDACTED);
  // Layer 3: credential-shaped values in free text.
  for (const re of VALUE_PATTERNS) s = s.replace(re, REDACTED);
  return s;
}

function redactError(err) {
  if (!err) return null;
  const e = err instanceof Error ? err : { name: err.name, message: err.message || String(err), code: err.code };
  return {
    name: typeof e.name === 'string' ? redactString(e.name) : 'Error',
    code: e.code == null ? null : redactString(e.code),
    message: redactString(e.message || String(err)),
  };
}

function looksLikeError(value) {
  return value instanceof Error ||
    (value && typeof value === 'object' && typeof value.message === 'string' && typeof value.stack === 'string');
}

function redact(value, depth, seen) {
  const d = depth || 0;
  if (value === null || value === undefined) return value === undefined ? null : null;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return null;
  if (looksLikeError(value)) return redactError(value);
  if (d >= MAX_DEPTH) return '[depth-limit]';
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = [];
      for (let i = 0; i < Math.min(value.length, MAX_ITEMS); i++) out.push(redact(value[i], d + 1, seen));
      if (value.length > MAX_ITEMS) out.push('[items-truncated]');
      return out;
    }
    const out = {};
    let n = 0;
    for (const key of Object.keys(value)) {
      if (n >= MAX_KEYS) { out['[keys-truncated]'] = true; break; }
      n++;
      if (isSensitiveKey(key)) { out[key] = REDACTED; continue; }
      let nested;
      try { nested = redact(value[key], d + 1, seen); }
      catch (_) { nested = '[unreadable]'; }
      out[key] = nested;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

function safeCopy(value) {
  if (value === null || typeof value !== 'object') return value;
  try { return JSON.parse(JSON.stringify(value)); }
  catch (_) { return { '[copy-error]': true }; }
}

function finite(value) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function sinkWriter(sink) {
  if (typeof sink === 'function') return (record) => sink(record);
  if (sink && typeof sink.push === 'function') return (record) => sink.push(record);
  if (sink && typeof sink.write === 'function') return (record) => sink.write(record);
  if (sink && typeof sink.emit === 'function') return (record) => sink.emit(record);
  return null;
}

/**
 * createTelemetry({ sink, metrics, maxEvents }) -> {
 *   startSearch(id, meta), legEvent(id, source, status, ms, count, error),
 *   rankEvent(id, stats), importEvent(...), emit(type, fields), flush(),
 *   // additive helpers: metrics, recent(n), reset()
 * }
 *
 * `sink` may be a function, an array, or an object with push/write/emit.
 * Entries go to the sink immediately and to a bounded in-memory ring.
 * flush() drains a JSON-safe copy of the ring; recent(n) peeks without draining.
 */
function createTelemetry(options) {
  const opts = options || {};
  const write = sinkWriter(opts.sink);
  const stats = opts.metrics && typeof opts.metrics.snapshot === 'function'
    ? opts.metrics
    : createMetrics();
  const limit = Math.max(1, Math.min(10000, Number(opts.maxEvents) || MAX_EVENTS));
  const ring = [];
  const searches = new Map();

  function feed(type, fields) {
    switch (type) {
      case 'search.start':
        stats.inc('search.started');
        break;
      case 'search.done':
        stats.inc('search.completed');
        if (finite(fields.total) !== null) stats.observe('search.total', finite(fields.total));
        if (finite(fields.elapsedMs) !== null) stats.observe('search.duration', finite(fields.elapsedMs));
        break;
      case 'leg': {
        stats.inc('leg.total');
        const status = String(fields.status || 'unknown');
        stats.inc('leg.' + status);
        const ok = status === 'complete' || status === 'ok' || status === 'success';
        const failed = status === 'failed' || status === 'error' || status === 'unavailable' || status === 'cancelled';
        // Aggregate counters must not double-count the per-status detail counter.
        if (ok && status !== 'ok') stats.inc('leg.ok');
        else if (failed && status !== 'failed') stats.inc('leg.failed');
        const src = String(fields.source || 'unknown').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64) || 'unknown';
        stats.inc('source.' + src + '.total');
        if (status === 'complete' || status === 'ok' || status === 'success') stats.inc('source.' + src + '.ok');
        const ms = finite(fields.ms);
        if (ms !== null) { stats.observe('source.latency', ms); stats.observe('source.latency.' + src, ms); }
        if (finite(fields.count) !== null) stats.observe('source.results', finite(fields.count));
        break;
      }
      case 'rank': {
        stats.inc('rank.count');
        const ms = finite(fields.ms);
        if (ms !== null) stats.observe('ranking.duration', ms);
        const considered = finite(fields.considered);
        const kept = finite(fields.kept);
        if (considered !== null) stats.observe('rank.considered', considered);
        if (kept !== null) stats.observe('rank.kept', kept);
        break;
      }
      case 'dedupe': {
        const removed = finite(fields.removed);
        const considered = finite(fields.considered);
        if (removed !== null) { stats.inc('dedupe.removed', removed); stats.observe('dedupe.removed', removed); }
        if (considered !== null && considered > 0 && removed !== null) {
          stats.observe('dedupe.ratio', Math.max(0, Math.min(1, removed / considered)));
        }
        break;
      }
      case 'cache':
        if (fields.hit === true) stats.inc('cache.hit');
        else if (fields.hit === false) stats.inc('cache.miss');
        break;
      case 'graph': {
        stats.inc('graph.build');
        const nodes = finite(fields.nodes);
        const edges = finite(fields.edges);
        if (nodes !== null) stats.observe('graph.nodes', nodes);
        if (edges !== null) stats.observe('graph.edges', edges);
        break;
      }
      case 'import':
        stats.inc('import.total');
        if (fields.ok === true || fields.status === 'ok' || fields.status === 'complete') stats.inc('import.ok');
        else if (fields.ok === false || fields.status === 'failed' || fields.status === 'error') stats.inc('import.failed');
        if (fields.duplicate === true) stats.inc('import.duplicate');
        break;
      default:
        break;
    }
  }

  function emit(type, fields) {
    const record = {};
    const safeFields = redact(fields && typeof fields === 'object' ? fields : { value: fields }, 0, new WeakSet());
    if (safeFields && typeof safeFields === 'object') Object.assign(record, safeFields);
    record.type = String(type || 'event');
    record.ts = new Date().toISOString();
    record.monoMs = round2(nowMono());
    ring.push(record);
    if (ring.length > limit) ring.splice(0, ring.length - limit);
    feed(record.type, record);
    if (write) {
      try { write(safeCopy(record)); }
      catch (_) { stats.inc('telemetry.sink.error'); }
    }
    return safeCopy(record);
  }

  function startSearch(id, meta) {
    const started = nowMono();
    searches.set(String(id), started);
    if (searches.size > MAX_SEARCHES) {
      const oldest = searches.keys().next().value;
      if (oldest !== undefined) searches.delete(oldest);
    }
    emit('search.start', { searchId: String(id), meta: meta == null ? null : meta });
    return {
      id: String(id),
      startedAtMonoMs: started,
      elapsedMs: () => round2(Math.max(0, nowMono() - started)),
    };
  }

  function legEvent(id, source, status, ms, count, error) {
    const key = String(id);
    const supplied = finite(ms);
    const elapsed = supplied !== null ? supplied
      : searches.has(key) ? round2(Math.max(0, nowMono() - searches.get(key))) : null;
    return emit('leg', {
      searchId: key,
      source: String(source == null ? 'unknown' : source),
      status: String(status == null ? 'unknown' : status),
      ms: elapsed,
      count: finite(count),
      error: error ? redactError(error) : null,
    });
  }

  function rankEvent(id, statsFields) {
    const raw = statsFields && typeof statsFields === 'object' ? statsFields : { value: statsFields };
    const ms = finite(raw.ms != null ? raw.ms : (raw.durationMs != null ? raw.durationMs : raw.elapsedMs));
    const fields = Object.assign({}, raw);
    fields.searchId = String(id);
    fields.ms = ms;
    return emit('rank', fields);
  }

  function importEvent(a, b, c) {
    let fields;
    if (a && typeof a === 'object' && b === undefined) {
      fields = Object.assign({}, a);
    } else {
      fields = { searchId: String(a), status: String(b == null ? 'unknown' : b) };
      if (c && typeof c === 'object') Object.assign(fields, c);
    }
    if (fields.ok === undefined && fields.status !== undefined) {
      fields.ok = fields.status === 'ok' || fields.status === 'complete' || fields.status === 'imported';
    }
    return emit('import', fields);
  }

  function recent(n) {
    const count = Math.max(0, Math.min(ring.length, Number(n) || ring.length));
    return ring.slice(ring.length - count).map(safeCopy);
  }

  function flush() {
    const drained = ring.slice();
    ring.length = 0;
    return drained.map(safeCopy);
  }

  function reset() {
    ring.length = 0;
    searches.clear();
    stats.reset();
  }

  return {
    startSearch,
    legEvent,
    rankEvent,
    importEvent,
    emit,
    flush,
    // Additive helpers (not required by the contract).
    metrics: stats,
    recent,
    reset,
  };
}

module.exports = {
  createTelemetry,
  redact,
  redactString,
  redactError,
  isSensitiveKey,
  safeCopy,
};
