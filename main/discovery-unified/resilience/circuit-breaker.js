'use strict';

const { isAbort, REASON_CODES } = require('./errors');

/**
 * Three-state circuit breaker (CLOSED -> OPEN -> HALF_OPEN -> CLOSED) with
 * per-key (per-source) isolation, a BOUNDED failure window, a single half-open
 * probe, jittered cooldown and AbortSignal awareness.
 *
 * Design rules:
 *  - Each `key` owns an independent state record; one broken source never
 *    trips the breaker for another.
 *  - Failures are counted only within a rolling `windowMs`. Expired samples are
 *    pruned on every read/write and the sample array is capped at `threshold`,
 *    so a long-running process cannot accumulate unbounded failure history.
 *    A success in CLOSED clears the window (consecutive-within-window model).
 *  - OPEN fails fast without invoking fn. After the jittered cooldown the
 *    breaker moves to HALF_OPEN and admits exactly ONE probe call; concurrent
 *    callers are rejected until the probe settles.
 *  - A successful probe closes the circuit; a failed probe re-opens it with
 *    exponential backoff (capped) and fresh jitter.
 *  - Caller cancellation (signal.aborted or error.code === 'ABORTED') is NEVER
 *    counted as a failure, so cancelling a search cannot trip a breaker.
 *  - fn's original error is always rethrown; the breaker never fabricates a
 *    successful value.
 */

const CIRCUIT_STATES = Object.freeze({
  CLOSED: 'CLOSED',
  OPEN: 'OPEN',
  HALF_OPEN: 'HALF_OPEN',
});

class CircuitOpenError extends Error {
  /** @param {string} key @param {number} retryAfterMs @param {string} [message] */
  constructor(key, retryAfterMs, message) {
    super(message || `Circuit open for source "${key}"`);
    this.name = 'CircuitOpenError';
    this.code = REASON_CODES.CIRCUIT_OPEN;
    this.key = key;
    this.retryAfterMs = Math.max(0, Math.floor(retryAfterMs || 0));
  }
}

function normalizeKey(key) {
  if (key == null) return 'default';
  return typeof key === 'string' ? key : String(key);
}

function freshRecord() {
  return {
    state: CIRCUIT_STATES.CLOSED,
    failures: 0,
    failureTimes: [],   // bounded rolling window of failure timestamps
    openCount: 0,
    openedAt: 0,
    cooldownMs: 0,
    probeInFlight: false,
  };
}

/**
 * @param {object} [options]
 * @param {number} [options.failures=5]            failures within window before OPEN
 * @param {number} [options.windowMs=60000]        rolling failure window (bounded history)
 * @param {number} [options.cooldownMs=30000]      base cooldown before HALF_OPEN probe
 * @param {number} [options.maxCooldownMs=300000]  cap for exponential backoff
 * @param {number} [options.jitter=0.2]            symmetric jitter fraction in [0,1]
 * @param {function} [options.now]                 injectable clock (ms)
 * @param {function} [options.random]              injectable RNG in [0,1)
 * @param {function} [options.onStateChange]       (key, from, to, record) => void
 */
function createCircuitBreaker(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const threshold = Math.max(1, Number.isFinite(opts.failures) ? Math.floor(opts.failures) : 5);
  const windowMs = Number.isFinite(opts.windowMs) ? Math.max(0, opts.windowMs) : 60000;
  const baseCooldown = Number.isFinite(opts.cooldownMs) ? Math.max(0, opts.cooldownMs) : 30000;
  const maxCooldown = Number.isFinite(opts.maxCooldownMs)
    ? Math.max(baseCooldown, opts.maxCooldownMs)
    : Math.max(baseCooldown, 300000);
  const jitter = Math.min(1, Math.max(0, Number.isFinite(opts.jitter) ? opts.jitter : 0.2));
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const random = typeof opts.random === 'function' ? opts.random : Math.random;
  const onChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : null;

  /** @type {Map<string, object>} */
  const records = new Map();

  function getRecord(key) {
    let r = records.get(key);
    if (!r) { r = freshRecord(); records.set(key, r); }
    return r;
  }

  /** Prune samples older than the rolling window; keep at most `threshold`. */
  function pruneFailures(record) {
    const cutoff = now() - windowMs;
    let i = 0;
    while (i < record.failureTimes.length && record.failureTimes[i] <= cutoff) i += 1;
    if (i > 0) record.failureTimes.splice(0, i);
    if (record.failureTimes.length > threshold) {
      record.failureTimes.splice(0, record.failureTimes.length - threshold);
    }
    record.failures = record.failureTimes.length;
    return record.failures;
  }

  function noteFailure(record) {
    record.failureTimes.push(now());
    return pruneFailures(record);
  }

  function clearFailures(record) {
    record.failureTimes.length = 0;
    record.failures = 0;
  }

  function transition(key, record, to) {
    const from = record.state;
    if (from === to) return;
    record.state = to;
    if (onChange) {
      try { onChange(key, from, to, snapshotOf(key, record)); }
      catch (_) { /* diagnostics must never break the caller */ }
    }
  }

  function snapshotOf(key, record) {
    pruneFailures(record);
    return {
      key,
      state: record.state,
      failures: record.failures,
      threshold,
      windowMs,
      openCount: record.openCount,
      openedAt: record.openedAt,
      cooldownMs: record.cooldownMs,
      retryAfterMs: Math.max(0, record.openedAt + record.cooldownMs - now()),
      probeInFlight: record.probeInFlight,
    };
  }

  /** Lazily move OPEN -> HALF_OPEN once the cooldown has elapsed. */
  function advance(key, record) {
    if (record.state === CIRCUIT_STATES.OPEN && (now() - record.openedAt) >= record.cooldownMs) {
      record.probeInFlight = false;
      transition(key, record, CIRCUIT_STATES.HALF_OPEN);
    }
    return record.state;
  }

  function open(key, record) {
    record.openCount += 1;
    const raw = Math.min(baseCooldown * Math.pow(2, record.openCount - 1), maxCooldown);
    // Symmetric jitter: [raw*(1-j), raw*(1+j)], clamped. With jitter=0 => exactly raw.
    let delay = raw * (1 - jitter + random() * 2 * jitter);
    delay = Math.min(maxCooldown, Math.max(0, delay));
    record.cooldownMs = Math.round(delay);
    record.openedAt = now();
    record.probeInFlight = false;
    transition(key, record, CIRCUIT_STATES.OPEN);
  }

  /**
   * Invoke fn under the breaker for `key`.
   * @param {string} key  per-source isolation key
   * @param {function} fn  () => value | Promise<value>
   * @param {object} [opts] { signal?: AbortSignal }
   * @returns {Promise<any>} fn's value, or rejects with fn's error / CircuitOpenError
   */
  async function call(key, fn, opts) {
    const k = normalizeKey(key);
    const signal = opts && opts.signal;
    if (signal && signal.aborted) throw new Error('Request aborted before circuit call');

    const record = getRecord(k);
    advance(k, record);

    if (record.state === CIRCUIT_STATES.OPEN) {
      const retryAfterMs = Math.max(0, record.openedAt + record.cooldownMs - now());
      throw new CircuitOpenError(k, retryAfterMs);
    }
    if (record.state === CIRCUIT_STATES.HALF_OPEN) {
      if (record.probeInFlight) {
        const retryAfterMs = Math.max(0, record.openedAt + record.cooldownMs - now());
        throw new CircuitOpenError(k, retryAfterMs, `Circuit probe in flight for "${k}"`);
      }
      record.probeInFlight = true;
    }
    const wasProbe = record.state === CIRCUIT_STATES.HALF_OPEN;

    try {
      if (typeof fn !== 'function') throw new TypeError('circuit-breaker.call expects a function');
      const value = await fn();
      if (wasProbe) {
        clearFailures(record);
        record.openCount = 0;
        record.cooldownMs = 0;
        record.probeInFlight = false;
        transition(k, record, CIRCUIT_STATES.CLOSED);
      } else {
        clearFailures(record);
      }
      return value;
    } catch (err) {
      const cancelled = isAbort(err) || Boolean(signal && signal.aborted);
      if (cancelled) {
        // Cancellation is not a service failure. If this was a probe, free the
        // slot so a later call can probe again while staying HALF_OPEN.
        if (wasProbe) record.probeInFlight = false;
        throw err;
      }
      if (wasProbe) {
        open(k, record); // failed probe -> re-open with backoff + fresh jitter
      } else {
        const count = noteFailure(record);
        if (count >= threshold) open(k, record);
      }
      throw err;
    }
  }

  /** @returns {string} 'CLOSED' | 'OPEN' | 'HALF_OPEN' (per-source). */
  function state(key) {
    const k = normalizeKey(key);
    const record = getRecord(k);
    return advance(k, record);
  }

  /** Reset one source to CLOSED, or all sources when key is omitted. */
  function reset(key) {
    if (key === undefined) {
      records.clear();
      return;
    }
    records.set(normalizeKey(key), freshRecord());
  }

  /** Extra diagnostics (additive; not part of the required 3-method surface). */
  function snapshot(key) {
    const k = normalizeKey(key);
    const record = getRecord(k);
    advance(k, record);
    return snapshotOf(k, record);
  }

  function stats() {
    const out = { CLOSED: 0, OPEN: 0, HALF_OPEN: 0, keys: records.size };
    for (const [k, record] of records) {
      advance(k, record);
      out[record.state] += 1;
    }
    return out;
  }

  return { call, state, reset, snapshot, stats };
}

module.exports = { createCircuitBreaker, CircuitOpenError, CIRCUIT_STATES };
