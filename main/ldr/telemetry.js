/* ============================================================================
   Local Deep Research bridge — lightweight, dependency-free telemetry.

   `createTelemetry({ store, log })` records a bounded ring of normalised events:

     * 500 events live in an in-process ring buffer (oldest -> newest);
     * the newest 200 are mirrored to the `telemetry` collection in the LDR
       store so the renderer can inspect them across a restart.

   Design invariants
   -----------------
   * No timers, no Electron, no `process` metrics, no external dependencies.
     Events are supplied by callers; this module never samples the host.
   * Every event is redacted *before* it is recorded: suspicious key names are
     blanked and key/token-shaped values (sk-*, JWTs, AWS keys, provider tokens,
     bearer credentials, long high-entropy strings) are replaced with
     `[REDACTED]`. Depth, key count and array length are all bounded so an
     untrusted payload cannot blow up memory.
   * Never throws. Persistence and logging failures degrade to a counter, not
     an exception.

   Returns plain values (like `main/ldr/analytics/index.js`); wrapping results in
   `{ ok, ... }` envelopes is the service layer's responsibility.
   ========================================================================== */

'use strict';

const contracts = require('./contracts');

const COLLECTION = 'telemetry';
const MAX_MEMORY = 500;
const MAX_PERSISTED = 200;
const MAX_DEPTH = 6;
const MAX_KEYS = 50;
const MAX_ARRAY = 50;
const TYPE_MAX = 80;
const REDACTED = '[REDACTED]';

/** Key names whose entire value is treated as a secret. */
const SECRET_KEY = /(?:key|token|secret|password|passwd|pwd|authorization|auth|credential|apikey|api[_-]?key|bearer|signature|cookie|session[_-]?id|private)/i;

/** Inline secret patterns inside otherwise ordinary strings. */
const SECRET_VALUE = /(?:\b(?:api[_-]?key|apikey|token|secret|password|passwd|authorization|auth|client[_-]?secret|access[_-]?key)\b\s*[:=]\s*[^\s,;]+|Bearer\s+[^\s]+)/gi;

/** Whole-string secret shapes. */
const SECRET_PREFIX = /^(?:sk-|rk-|AKIA|ASIA|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[baprs]-|ya29\.|eyJ)/i;

/* -------------------------------------------------------------------------- */
/* Redaction                                                                   */
/* -------------------------------------------------------------------------- */

function looksLikeSecret(value) {
  if (SECRET_PREFIX.test(value)) return true;
  // Long, high-entropy, delimiter-free strings (base64/hex keys) — but never a
  // URL or a dotted name, which carry / . : characters.
  return value.length >= 40 &&
    !/[\s./:@]/.test(value) &&
    /[A-Z]/.test(value) &&
    /[a-z]/.test(value) &&
    /\d/.test(value);
}

function redactString(value, state) {
  let out = String(value);
  const replaced = out.replace(SECRET_VALUE, REDACTED);
  if (replaced !== out) {
    state.redactions += 1;
    out = replaced;
  }
  if (looksLikeSecret(out)) {
    state.redactions += 1;
    return REDACTED;
  }
  return out;
}

function redact(value, depth, state) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value, state);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'function') {
    // Functions are not JSON data; keep a harmless marker rather than dropping
    // the field silently.
    return typeof value === 'function' ? '[function]' : value;
  }
  if (depth >= MAX_DEPTH) {
    state.truncated += 1;
    return '[TRUNCATED]';
  }
  if (Array.isArray(value)) {
    const out = value.slice(0, MAX_ARRAY).map((entry) => redact(entry, depth + 1, state));
    if (value.length > MAX_ARRAY) state.truncated += 1;
    return out;
  }
  if (typeof value === 'object') {
    const out = {};
    let count = 0;
    for (const key of Object.keys(value)) {
      if (count >= MAX_KEYS) {
        state.truncated += 1;
        break;
      }
      count += 1;
      if (SECRET_KEY.test(key)) {
        if (value[key] !== undefined && value[key] !== null && value[key] !== '') state.redactions += 1;
        out[contracts.cleanText(key, 80)] = REDACTED;
      } else {
        out[contracts.cleanText(key, 80)] = redact(value[key], depth + 1, state);
      }
    }
    return out;
  }
  return String(value).slice(0, 500);
}

/** Coerce an event into a bounded, redacted record. Never throws. */
function normalizeEvent(event, seq, at, state) {
  const source = event && typeof event === 'object' && !Array.isArray(event) ? event : {};
  let type = source.type;
  if (type === undefined) type = source.event;
  if (type === undefined) type = source.kind;
  if (type === undefined) type = source.name;
  const cleanType = contracts.cleanText(type, TYPE_MAX) || 'event';

  const payload = source.data !== undefined ? source.data
    : source.payload !== undefined ? source.payload
      : source;
  const data = redact(payload, 0, state);

  return {
    seq,
    type: cleanType,
    at,
    data
  };
}

/** Defensive coercion for records read back from the store. */
function coerceStored(record, index) {
  const source = record && typeof record === 'object' && !Array.isArray(record) ? record : {};
  return {
    seq: Number.isFinite(source.seq) ? source.seq : index + 1,
    type: contracts.cleanText(source.type, TYPE_MAX) || 'event',
    at: typeof source.at === 'string' ? source.at : '',
    data: source.data === undefined ? {} : source.data
  };
}

/* -------------------------------------------------------------------------- */
/* Factory                                                                     */
/* -------------------------------------------------------------------------- */

function createTelemetry(options = {}) {
  const store = options.store;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const hasRead = Boolean(store && typeof store.read === 'function');
  const hasWrite = Boolean(store && typeof store.write === 'function');
  const hasRemove = Boolean(store && typeof store.remove === 'function');

  let buffer = [];
  let persistedCount = 0;
  let dropped = 0;
  let redactions = 0;
  let truncated = 0;

  function safeLog(message) {
    try { log(message); } catch (_) { /* logging is best-effort */ }
  }

  /** Load persisted records oldest-first into the in-memory ring. */
  function hydrate() {
    if (!hasRead) return;
    try {
      const raw = store.read(COLLECTION, []);
      if (!Array.isArray(raw)) return;
      const records = raw
        .filter((record) => record && typeof record === 'object')
        .map(coerceStored)
        .slice(-MAX_PERSISTED);
      persistedCount = records.length;
      buffer = records; // already oldest-first when persisted via persist()
      dropped = 0;
      redactions = 0;
      truncated = 0;
    } catch (error) {
      safeLog(`[ldr:telemetry] could not load history: ${error && error.message ? error.message : error}`);
    }
  }

  /** Mirror the newest MAX_PERSISTED events, oldest-first, to the store. */
  function persist() {
    if (!hasWrite) return;
    try {
      const snapshot = buffer.slice(-MAX_PERSISTED);
      store.write(COLLECTION, snapshot);
      persistedCount = snapshot.length;
    } catch (error) {
      safeLog(`[ldr:telemetry] could not persist history: ${error && error.message ? error.message : error}`);
    }
  }

  function nextSeq() {
    let max = 0;
    for (const record of buffer) {
      if (Number.isFinite(record.seq) && record.seq > max) max = record.seq;
    }
    return max + 1;
  }

  hydrate();

  /**
   * Record one event. Returns the stored (redacted) record, or null when the
   * event could not be normalised. Never throws.
   */
  function record(event) {
    try {
      const state = { redactions: 0, truncated: 0 };
      const at = new Date().toISOString();
      const stored = normalizeEvent(event, nextSeq(), at, state);
      buffer.push(stored);
      if (buffer.length > MAX_MEMORY) {
        buffer.splice(0, buffer.length - MAX_MEMORY);
        dropped += 1;
      }
      redactions += state.redactions;
      truncated += state.truncated;
      persist();
      return stored;
    } catch (error) {
      safeLog(`[ldr:telemetry] record failed: ${error && error.message ? error.message : error}`);
      return null;
    }
  }

  /** Per-type counts over the in-memory ring. Never throws. */
  function counters() {
    try {
      const byType = Object.create(null);
      for (const record of buffer) {
        byType[record.type] = (byType[record.type] || 0) + 1;
      }
      return {
        total: buffer.length,
        byType,
        dropped,
        redactions,
        truncated
      };
    } catch (_) {
      return { total: 0, byType: Object.create(null), dropped, redactions, truncated };
    }
  }

  /** Compact, renderer-friendly summary over the in-memory ring. Never throws. */
  function summarize() {
    try {
      const byType = Object.create(null);
      for (const record of buffer) byType[record.type] = (byType[record.type] || 0) + 1;
      const first = buffer.length ? buffer[0].at : '';
      const last = buffer.length ? buffer[buffer.length - 1].at : '';
      const types = Object.keys(byType).sort((a, b) => byType[b] - byType[a] || a.localeCompare(b));
      return {
        total: buffer.length,
        window: MAX_MEMORY,
        persisted: persistedCount,
        byType,
        topTypes: types.slice(0, 10).map((type) => ({ type, count: byType[type] })),
        firstAt: first,
        lastAt: last,
        dropped,
        redactions,
        truncated
      };
    } catch (_) {
      return {
        total: 0,
        window: MAX_MEMORY,
        persisted: persistedCount,
        byType: Object.create(null),
        topTypes: [],
        firstAt: '',
        lastAt: '',
        dropped,
        redactions,
        truncated
      };
    }
  }

  /** Clear the ring and the persisted collection. Never throws. */
  function reset() {
    try {
      buffer = [];
      persistedCount = 0;
      dropped = 0;
      redactions = 0;
      truncated = 0;
      if (hasRemove) store.remove(COLLECTION);
      else if (hasWrite) store.write(COLLECTION, []);
      return true;
    } catch (error) {
      safeLog(`[ldr:telemetry] reset failed: ${error && error.message ? error.message : error}`);
      return false;
    }
  }

  return { record, counters, summarize, reset };
}

module.exports = {
  createTelemetry,
  COLLECTION,
  MAX_MEMORY,
  MAX_PERSISTED
};
