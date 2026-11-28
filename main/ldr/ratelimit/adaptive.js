/* ============================================================================
   LDR v2 — learning (AIMD) rate limiter.

   One learned `baseMs` is kept per host: the pacing gap that last kept that
   host happy. It is a real AIMD controller, not a fixed sleep:

     * 429 / 503  -> multiplicative increase of the wait, honouring Retry-After
                    when the caller supplied it inside a status object;
     * anything else -> additive decrease toward a floor derived from the
                    observed success latency, so a fast host relaxes while a
                    slow one keeps a smaller-but-real gap.

   Every wait is full +/- jitter and clamped to [0, MAX_BASE_MS]. A wait is a
   promise that re-checks the clock in short slices, each slice an unref'd
   setTimeout, so no timer keeps Node alive after the caller's await settles.

   Learned state is persisted to the `ratelimit` collection; writes are
   throttled to at most one per second. Every public method is total: it never
   throws across IPC or back to a caller.
   ========================================================================== */

'use strict';

const COLLECTION = 'ratelimit';

const MIN_BASE_MS = 0;
const MAX_BASE_MS = 30000;
const DEFAULT_BASE_MS = 0;

/** AIMD constants. Capacity shrinks multiplicatively / grows additively, so
 *  the wait itself grows multiplicatively / shrinks additively. */
const MULTIPLICATIVE_FACTOR = 2;
const MIN_INCREASE_MS = 100;      // guarantees real growth from a zero/small base
const ADDITIVE_DECREASE_MS = 50;
const LATENCY_FLOOR_FACTOR = 0.1; // success floor = min(MAX, durationMs * factor)
const JITTER_SPREAD = 1;          // full +/- 100% around the learned base

const SLEEP_SLICE_MS = 20;        // short slices; matches main/ldr/ratelimit.js
const PERSIST_THROTTLE_MS = 1000; // at most one store.write per second

/** Status codes that mean "this host is applying backpressure". */
const CONGESTION_CODES = new Set([429, 503]);

function safeLog(log, message) {
  try { log(message); } catch (_) { /* logging is optional */ }
}

function hostKey(host) {
  return String(host == null ? '' : host);
}

/** Finite, bounded, non-negative millisecond value. Junk maps to the floor. */
function clampMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return MIN_BASE_MS;
  return Math.min(MAX_BASE_MS, Math.max(MIN_BASE_MS, Math.round(n)));
}

/** Normalise a status code: numeric strings become numbers, words lowercase. */
function toCode(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : text.toLowerCase();
  }
  return null;
}

function isCongestionCode(code) {
  if (typeof code === 'number') return CONGESTION_CODES.has(code);
  if (typeof code === 'string') {
    return code === '429' || code === '503' || CONGESTION_CODES.has(Number(code));
  }
  return false;
}

/**
 * Retry-After accepts delta-seconds or an HTTP date (http.js precedent).
 * `multiplier` is 1 for an explicitly-millisecond field, 1000 for seconds.
 */
function parseRetryAfter(value, multiplier, nowMs) {
  if (value == null) return null;
  const n = Number(value);
  if (Number.isFinite(n)) return clampMs(n * multiplier);
  const date = Date.parse(String(value));
  if (Number.isFinite(date)) return clampMs(date - Number(nowMs));
  return null;
}

/** Pull { code, retryAfterMs } out of either a bare status or a status object. */
function extractStatus(status, nowMs) {
  let code = null;
  let retryAfterMs = null;

  if (status !== null && typeof status === 'object') {
    code = toCode(
      status.status != null ? status.status
      : status.code != null ? status.code
      : status.httpStatus
    );

    const fields = [
      ['retryAfterMs', 1],
      ['retryAfterMS', 1],
      ['retry_after_ms', 1],
      ['retryAfterSeconds', 1000],
      ['retry_after_seconds', 1000],
      ['retryAfter', 1000],
      ['retry-after', 1000],
      ['retry_after', 1000]
    ];
    for (const [field, multiplier] of fields) {
      if (status[field] == null) continue;
      retryAfterMs = parseRetryAfter(status[field], multiplier, nowMs);
      if (retryAfterMs != null) break;
    }

    if (retryAfterMs == null && status.headers && typeof status.headers === 'object') {
      const headers = status.headers;
      for (const key of ['retry-after', 'Retry-After', 'retryAfterMs', 'retryAfter']) {
        if (headers[key] == null) continue;
        retryAfterMs = parseRetryAfter(headers[key], key === 'retryAfterMs' ? 1 : 1000, nowMs);
        if (retryAfterMs != null) break;
      }
    }
  } else {
    code = toCode(status);
  }

  return { code, retryAfterMs };
}

function freshState() {
  return {
    baseMs: DEFAULT_BASE_MS,
    observations: 0,
    successes: 0,
    failures: 0,
    lastStatus: null,
    lastObservedAt: ''
  };
}

/** Rebuild a state from persisted JSON, dropping anything malformed. */
function normalizeState(value) {
  const base = freshState();
  if (!value || typeof value !== 'object') return base;
  base.baseMs = clampMs(value.baseMs);
  for (const field of ['observations', 'successes', 'failures']) {
    const n = Number(value[field]);
    base[field] = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }
  base.lastStatus = value.lastStatus == null ? null : toCode(value.lastStatus);
  base.lastObservedAt = typeof value.lastObservedAt === 'string' ? value.lastObservedAt : '';
  return base;
}

function snapshot(state) {
  return {
    baseMs: state.baseMs,
    observations: state.observations,
    successes: state.successes,
    failures: state.failures,
    lastStatus: state.lastStatus,
    lastObservedAt: state.lastObservedAt
  };
}

function serialize(states) {
  const hosts = {};
  for (const [key, state] of states) hosts[key] = snapshot(state);
  return { v: 1, hosts };
}

/** Timestamp as an ISO string, tolerating both a numeric and an ISO clock. */
function stampIso(stamp) {
  try {
    const date = new Date(stamp);
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  } catch (_) {
    return new Date().toISOString();
  }
}

/** Short, unref'd wait. Resolves even if setTimeout itself misbehaves. */
function pause(ms) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    try {
      const timer = setTimeout(finish, Math.min(Math.ceil(ms), SLEEP_SLICE_MS));
      if (timer && typeof timer.unref === 'function') timer.unref();
    } catch (_) {
      finish();
    }
  });
}

/**
 * @param {object} options
 * @param {object} options.store - LDR store exposing read(name, fallback) / write(name, value)
 * @param {Function} [options.log] - (message) => void
 * @param {() => number} [options.now] - injectable clock (tests)
 * @param {() => number} [options.random] - injectable randomness (tests)
 */
function createAdaptiveLimiter(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const store = opts.store;
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const nowMs = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const random = typeof opts.random === 'function' ? opts.random : Math.random;

  const states = new Map(); // host -> learned state
  let lastPersistAt = null;

  // Restore learned state. A missing, corrupt or hostile collection is ignored.
  try {
    const persisted = store && typeof store.read === 'function'
      ? store.read(COLLECTION, null)
      : null;
    if (persisted && typeof persisted === 'object' && !Array.isArray(persisted)) {
      const hosts = persisted.v === 1 && persisted.hosts && typeof persisted.hosts === 'object'
        ? persisted.hosts
        : persisted;
      for (const [key, value] of Object.entries(hosts)) {
        if (!value || typeof value !== 'object') continue;
        states.set(String(key), normalizeState(value));
      }
    }
  } catch (err) {
    safeLog(log, `[ldr-adaptive] load failed: ${err && err.message ? err.message : err}`);
  }

  function maybePersist(force, stamp) {
    if (!store || typeof store.write !== 'function') return;
    const numeric = Number(stamp);
    const at = Number.isFinite(numeric) ? numeric : Date.now();
    if (!force && lastPersistAt != null && (at - lastPersistAt) < PERSIST_THROTTLE_MS) return;
    lastPersistAt = at; // throttle even on failure so a broken store cannot spin
    try {
      store.write(COLLECTION, serialize(states));
    } catch (err) {
      safeLog(log, `[ldr-adaptive] persist failed: ${err && err.message ? err.message : err}`);
    }
  }

  /** Wait out the jittered learned gap for `host`. Never rejects. */
  async function waitFor(host) {
    try {
      const key = hostKey(host);
      const state = states.get(key);
      const base = state ? state.baseMs : DEFAULT_BASE_MS;
      if (!(base > 0)) return;

      // Full +/- jitter: uniform over [base * (1 - SPREAD), base * (1 + SPREAD)].
      const raw = base * (1 + (Number(random()) * 2 - 1) * JITTER_SPREAD);
      const targetMs = clampMs(raw);
      if (!(targetMs > 0)) return;

      // Elapsed time uses the real wall clock, never the injectable clock, so a
      // frozen test clock cannot turn the slice loop into a busy loop.
      const deadline = Date.now() + targetMs;
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await pause(remaining);
      }
    } catch (err) {
      safeLog(log, `[ldr-adaptive] wait failed: ${err && err.message ? err.message : err}`);
    }
  }

  /** Report the outcome of one request and update the AIMD controller. */
  function observe(host, status, durationMs) {
    try {
      const key = hostKey(host);
      const stamp = nowMs();
      const { code, retryAfterMs } = extractStatus(status, stamp);
      const state = states.get(key) || freshState();

      state.observations += 1;
      state.lastStatus = code == null ? (status == null ? null : status) : code;
      state.lastObservedAt = stampIso(stamp);

      if (isCongestionCode(code)) {
        state.failures += 1;
        let next = Math.max(state.baseMs * MULTIPLICATIVE_FACTOR, state.baseMs + MIN_INCREASE_MS);
        if (retryAfterMs != null && retryAfterMs > 0) next = Math.max(next, retryAfterMs);
        state.baseMs = clampMs(next);
        safeLog(log, `[ldr-adaptive] ${key} congestion ${code}; base=${state.baseMs}ms`);
      } else {
        state.successes += 1;
        const latency = Number(durationMs);
        const floor = Number.isFinite(latency) && latency > 0
          ? clampMs(latency * LATENCY_FLOOR_FACTOR)
          : MIN_BASE_MS;
        // Additive decrease toward the floor, never below it and never upward.
        const effectiveFloor = Math.min(floor, state.baseMs);
        state.baseMs = clampMs(Math.max(state.baseMs - ADDITIVE_DECREASE_MS, effectiveFloor));
      }

      states.set(key, state);
      maybePersist(false, stamp);
      return snapshot(state);
    } catch (err) {
      safeLog(log, `[ldr-adaptive] observe failed: ${err && err.message ? err.message : err}`);
      return null;
    }
  }

  /** Plain map of host -> learned controller state. */
  function stats() {
    try {
      const out = {};
      for (const [key, state] of states) out[key] = snapshot(state);
      return out;
    } catch (err) {
      safeLog(log, `[ldr-adaptive] stats failed: ${err && err.message ? err.message : err}`);
      return {};
    }
  }

  /** Forget one host, or every host when no host is given. */
  function reset(host) {
    try {
      if (host == null) states.clear();
      else states.delete(hostKey(host));
      maybePersist(true, nowMs());
    } catch (err) {
      safeLog(log, `[ldr-adaptive] reset failed: ${err && err.message ? err.message : err}`);
    }
  }

  return { waitFor, observe, stats, reset };
}

module.exports = {
  createAdaptiveLimiter,
  COLLECTION,
  MIN_BASE_MS,
  MAX_BASE_MS,
  DEFAULT_BASE_MS,
  MULTIPLICATIVE_FACTOR,
  MIN_INCREASE_MS,
  ADDITIVE_DECREASE_MS,
  LATENCY_FLOOR_FACTOR,
  JITTER_SPREAD,
  SLEEP_SLICE_MS,
  PERSIST_THROTTLE_MS,
  clampMs,
  extractStatus,
  isCongestionCode,
  parseRetryAfter
};
