'use strict';

const { codeOf, retryHint, REASON_CODES } = require('./errors');

const REDACTED = '[REDACTED]';

/** Keys whose VALUES are secrets and must never reach the dead-letter log. */
const SECRET_KEY = /api[_-]?key|secret|token|password|passwd|authoriz|credential|bearer|access[_-]?key|private[_-]?key|session|cookie|signature/i;

/** Inline secret shapes inside free-text strings. */
function sanitizeString(value) {
  return String(value)
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, `$1${REDACTED}`)
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, REDACTED)
    .replace(/\b(sk|rk|api)[-_][A-Za-z0-9]{10,}/gi, REDACTED)
    .replace(/((?:api[_-]?key|token|secret|password|passwd|authorization|credential)\s*[:=]\s*)("?)([^\s"',;]+)\2/gi,
      (_all, prefix, quote, _secret) => `${prefix}${quote}${REDACTED}${quote}`);
}

/**
 * Bounded in-memory dead-letter log for failed federated-source requests.
 *
 * - In-memory ring buffer of at most `max` records (oldest evicted first).
 * - Every stored record is sanitized: secret-bearing keys are replaced with
 *   '[REDACTED]', Bearer/JWT/sk-* tokens and `key=value` secrets in free text
 *   are masked, and strings/arrays/depth are bounded so one pathological error
 *   cannot blow up the buffer. Original inputs are never mutated.
 * - Injectable persistence: `persist.append(record)` and/or `persist.save(records)`
 *   and `persist.load()`. Every persistence call is best-effort and wrapped in
 *   try/catch, so a broken store can never break the search path. Persistence
 *   failures are recorded in `stats().persistErrors` / `lastPersistError`.
 * - Every record carries a stable reason code and an actionable retry hint.
 */

function createRedactor(opts) {
  const maxDepth = Number.isFinite(opts.maxDepth) ? Math.max(0, Math.floor(opts.maxDepth)) : 6;
  const maxItems = Number.isFinite(opts.maxItems) ? Math.max(0, Math.floor(opts.maxItems)) : 100;
  const maxString = Number.isFinite(opts.maxString) ? Math.max(16, Math.floor(opts.maxString)) : 4096;

  /** Returns a JSON-safe, redacted copy. `counter.n` accumulates redactions. */
  return function redactSecrets(value, counter) {
    const seen = new WeakSet();

    function walk(v, depth) {
      if (v == null) return v;
      if (typeof v === 'string') {
        const clean = sanitizeString(v);
        if (clean !== v) counter.n += 1;
        if (clean.length > maxString) { counter.n += 1; return `${clean.slice(0, maxString)}…[TRUNCATED]`; }
        return clean;
      }
      if (typeof v === 'number') return Number.isFinite(v) ? v : null;
      if (typeof v === 'boolean') return v;
      if (typeof v === 'function') return null;
      if (v instanceof Error) {
        return walk({ name: v.name, code: v.code, message: String(v.message || '') }, depth);
      }
      if (depth > maxDepth) { counter.n += 1; return '[MAX_DEPTH]'; }
      if (typeof v !== 'object') return String(v);
      if (seen.has(v)) { counter.n += 1; return '[CIRCULAR]'; }
      seen.add(v);

      if (Array.isArray(v)) {
        const out = v.slice(0, maxItems).map((item) => walk(item, depth + 1));
        if (v.length > maxItems) { counter.n += 1; out.push('[TRUNCATED]'); }
        return out;
      }
      const out = {};
      const keys = Object.keys(v).slice(0, maxItems);
      for (const key of keys) {
        if (SECRET_KEY.test(key)) { counter.n += 1; out[key] = REDACTED; }
        else out[key] = walk(v[key], depth + 1);
      }
      if (Object.keys(v).length > maxItems) { counter.n += 1; out.__truncated = true; }
      return out;
    }

    return walk(value, 0);
  };
}

function copy(record) {
  return JSON.parse(JSON.stringify(record));
}

function createDeadLetter(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const max = Math.max(1, Number.isFinite(opts.max) ? Math.floor(opts.max) : 100);
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const persist = opts.persist && typeof opts.persist === 'object' ? opts.persist : null;
  const redactSecrets = createRedactor(opts);
  const customRedact = typeof opts.redact === 'function' ? opts.redact : null;

  /** @type {Array<object>} */
  let entries = [];
  let seq = 0;
  let lastPersistError = null;
  let redactions = 0;

  function persistSafely(fn) {
    try {
      const out = fn();
      if (out && typeof out.then === 'function') {
        out.catch((err) => { lastPersistError = err && err.message ? String(err.message) : String(err); });
      }
      return out;
    } catch (err) {
      lastPersistError = err && err.message ? String(err.message) : String(err);
      return undefined;
    }
  }

  function trim() {
    if (entries.length > max) entries.splice(0, entries.length - max);
  }

  /**
   * Append a failed request. Input may be any shape; error/code are normalized
   * and the whole record is redacted before storage. Input is never mutated.
   * @param {object} [input]
   * @returns {object} the stored record (treat as read-only)
   */
  function push(input) {
    const src = input && typeof input === 'object' ? input : { error: input };
    const error = src.error !== undefined ? src.error : src;
    const code = src.code || codeOf(error);
    const counter = { n: 0 };
    const raw = {
      id: `dlq-${++seq}`,
      at: new Date(now()).toISOString(),
      source: src.source || src.key || null,
      request: src.request !== undefined ? src.request : (src.query !== undefined ? src.query : null),
      code: REASON_CODES[code] ? code : REASON_CODES.UNKNOWN,
      message: error && error.message ? String(error.message) : String(error == null ? code : error),
      name: error && error.name ? String(error.name) : null,
      attempts: Number.isFinite(src.attempts) ? src.attempts : 0,
      retry: retryHint(code),
      meta: src.meta === undefined ? null : src.meta,
    };
    const sanitized = customRedact ? customRedact(raw) : raw;
    const record = redactSecrets(sanitized, counter);
    redactions += counter.n;
    entries.push(record);
    trim();
    if (persist) {
      if (typeof persist.append === 'function') persistSafely(() => persist.append(copy(record)));
      else if (typeof persist.save === 'function') persistSafely(() => persist.save(snapshot()));
    }
    return copy(record);
  }

  function snapshot() {
    return entries.map(copy);
  }

  /**
   * Query records, newest last. Filters are conjunctive.
   * @param {object} [filter] { source?, code?, since?, limit? }
   */
  function list(filter) {
    const f = filter && typeof filter === 'object' ? filter : {};
    let out = entries;
    if (f.source) out = out.filter((e) => e.source === f.source);
    if (f.code) out = out.filter((e) => e.code === f.code);
    if (f.since) out = out.filter((e) => Date.parse(e.at) >= Date.parse(f.since));
    if (Number.isFinite(f.limit)) out = out.slice(-Math.max(0, Math.floor(f.limit)));
    return out.map(copy);
  }

  function get(id) {
    const found = entries.find((e) => e.id === id);
    return found ? copy(found) : null;
  }

  function retryHintFor(id) {
    const found = entries.find((e) => e.id === id);
    return found ? Object.assign({}, found.retry) : null;
  }

  function count() { return entries.length; }

  function clear() {
    entries = [];
    if (persist && typeof persist.save === 'function') persistSafely(() => persist.save([]));
  }

  function stats() {
    const byCode = {};
    for (const e of entries) byCode[e.code] = (byCode[e.code] || 0) + 1;
    return {
      size: entries.length,
      max,
      byCode,
      redactions,
      persistErrors: lastPersistError ? 1 : 0,
      lastPersistError,
    };
  }

  /** Persist current snapshot explicitly (useful for graceful shutdown). */
  function flush() {
    if (persist && typeof persist.save === 'function') return persistSafely(() => persist.save(snapshot()));
    return undefined;
  }

  /** Load records from `persist.load()` (replaces in-memory state, bounded+redacted). */
  async function load() {
    if (!persist || typeof persist.load !== 'function') return count();
    let loaded;
    try {
      loaded = await persist.load();
    } catch (err) {
      lastPersistError = err && err.message ? String(err.message) : String(err);
      return count();
    }
    if (Array.isArray(loaded)) {
      const counter = { n: 0 };
      entries = loaded.slice(-max).map((e) => redactSecrets(e, counter));
      redactions += counter.n;
      seq = entries.reduce((n, e) => {
        const m = /^dlq-(\d+)$/.exec(String(e.id || ''));
        return m ? Math.max(n, Number(m[1])) : n;
      }, seq);
    }
    return count();
  }

  return { push, list, get, retryHintFor, count, clear, stats, flush, load, snapshot };
}

module.exports = { createDeadLetter, REDACTED, sanitizeString };
