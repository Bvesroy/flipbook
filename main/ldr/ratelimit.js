/* ============================================================================
   Local Deep Research bridge — per-key pacing and circuit breaking.

   Engines in one batch must not be slowed to the pace of the slowest site, so
   every key (usually a host or an engine id) gets its own next-allowed
   timestamp. Jitter is applied to each gap so a burst of callers never arrives
   on a fixed rhythm, and a run of failures opens a circuit for that one key
   instead of failing the whole batch.

   There are no background timers: a wait is a promise that re-checks Date.now
   in short slices, each slice using an unref'd setTimeout. Nothing in this
   module keeps the Node process alive after the callers have finished.
   ========================================================================== */

'use strict';

const DEFAULT_MIN_INTERVAL_MS = 1000;
const DEFAULT_JITTER_MS = 250;
const DEFAULT_MAX_FAILURES = 5;
const DEFAULT_COOLDOWN_MS = 30000;
/** Waits are checked in small slices so a cooldown change is picked up fast. */
const SLEEP_SLICE_MS = 20;

const FAILURE_TOKENS = new Set([
  'error', 'offline', 'timeout', 'rate-limited', 'unavailable',
  'blocked', 'network', 'fail', 'failed'
]);

/** Whether a status should count against the circuit for a key. */
function isFailureStatus(status) {
  if (typeof status === 'number') return status === 0 || status >= 400;
  if (typeof status === 'boolean') return status === false;
  const token = String(status == null ? '' : status).toLowerCase().trim();
  if (!token) return true;
  return FAILURE_TOKENS.has(token);
}

/** A positive setting, or the default when the caller passed junk. */
function positive(value, fallback) {
  return Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback;
}

/** Short, unref'd wait. No timer survives the caller's await. */
function pause(ms) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.min(Math.ceil(ms), SLEEP_SLICE_MS));
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/**
 * @param {object} [options]
 * @param {number} [options.minIntervalMs] - minimum gap between starts of one key
 * @param {number} [options.jitterMs]      - full-jitter spread added to the gap
 * @param {number} [options.maxFailures]   - consecutive failures before opening
 * @param {number} [options.cooldownMs]    - how long an open circuit blocks a key
 * @param {Function} [options.log]         - (message) => void
 * @param {() => number} [options.now]     - injectable clock (tests)
 * @param {() => number} [options.random]  - injectable randomness (tests)
 */
function createRateLimiter(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const minIntervalMs = positive(options.minIntervalMs, DEFAULT_MIN_INTERVAL_MS);
  const jitterMs = positive(options.jitterMs, DEFAULT_JITTER_MS);
  const maxFailures = Math.max(1, Math.floor(positive(options.maxFailures, DEFAULT_MAX_FAILURES)));
  const cooldownMs = positive(options.cooldownMs, DEFAULT_COOLDOWN_MS);

  const states = new Map(); // key -> { nextAt, failures, openUntil, stats }

  function safeLog(message) {
    try { log(message); } catch (_) { /* logging is optional */ }
  }

  function stateFor(rawKey) {
    const key = String(rawKey == null ? '' : rawKey);
    let state = states.get(key);
    if (!state) {
      state = {
        nextAt: 0,
        failures: 0,
        openUntil: 0,
        stats: { takes: 0, granted: 0, waitsMs: 0, failures: 0, cooldowns: 0 }
      };
      states.set(key, state);
    }
    return { key, state };
  }

  /**
   * Reserve the next slot for `key`, waiting until it is allowed. Returns an
   * async-independent cancel function: calling it while the caller is still
   * waiting gives the slot back. Logging failures never propagate.
   */
  async function take(rawKey) {
    let cancelled = false;
    const cancel = () => { cancelled = true; };
    try {
      const { key, state } = stateFor(rawKey);
      const target = Math.max(now(), state.nextAt, state.openUntil || 0);
      const gap = minIntervalMs + random() * jitterMs;
      const myNext = target + gap;
      // Reserve before waiting, so concurrent callers get ordered slots.
      state.nextAt = myNext;
      state.stats.takes += 1;

      while (!cancelled) {
        const deadline = Math.max(target, state.openUntil || 0);
        const remaining = deadline - now();
        if (remaining <= 0) break;
        const slice = Math.min(remaining, SLEEP_SLICE_MS);
        await pause(slice);
        state.stats.waitsMs += slice;
      }

      if (cancelled) {
        // Give the reservation back only if nobody queued a slot behind it.
        if (state.nextAt === myNext) state.nextAt = target;
        return cancel;
      }

      // A circuit may have opened while we waited; never leave a zero gap.
      state.nextAt = Math.max(state.nextAt, now() + gap);
      state.stats.granted += 1;
      return cancel;
    } catch (err) {
      safeLog(`[ldr-ratelimit] take failed: ${err && err.message ? err.message : err}`);
      return cancel;
    }
  }

  /**
   * Report the outcome of a request. Success clears failures and closes the
   * circuit; the maxFailures-th consecutive failure opens it for cooldownMs.
   */
  function onStatus(rawKey, status) {
    const { key, state } = stateFor(rawKey);
    if (!isFailureStatus(status)) {
      state.failures = 0;
      state.openUntil = 0;
      return { failure: false, open: false, failures: 0 };
    }

    state.failures += 1;
    state.stats.failures += 1;
    if (state.failures >= maxFailures) {
      const wasOpen = state.openUntil > now();
      state.openUntil = now() + cooldownMs;
      if (!wasOpen) {
        state.stats.cooldowns += 1;
        safeLog(`[ldr-ratelimit] circuit open for ${key} after ${state.failures} failures (${cooldownMs}ms)`);
      }
      return { failure: true, open: true, cooldownMs };
    }
    return { failure: true, open: state.openUntil > now(), failures: state.failures };
  }

  /** Plain-object snapshot of every key plus the configured policy. */
  function stats() {
    const stamp = now();
    const keys = {};
    let openKeys = 0;
    for (const [key, state] of states) {
      const open = state.openUntil > stamp;
      if (open) openKeys += 1;
      keys[key] = {
        nextAt: state.nextAt,
        failures: state.failures,
        open,
        cooldownRemainingMs: open ? Math.max(0, state.openUntil - stamp) : 0,
        ...state.stats
      };
    }
    return {
      keys,
      openKeys,
      minIntervalMs,
      jitterMs,
      maxFailures,
      cooldownMs
    };
  }

  /** Forget one key, or every key when no key is given. */
  function reset(rawKey) {
    if (rawKey == null) {
      states.clear();
      return;
    }
    states.delete(String(rawKey));
  }

  return { take, onStatus, stats, reset };
}

module.exports = {
  createRateLimiter,
  isFailureStatus,
  pause,
  DEFAULT_MIN_INTERVAL_MS,
  DEFAULT_JITTER_MS,
  DEFAULT_MAX_FAILURES,
  DEFAULT_COOLDOWN_MS,
  SLEEP_SLICE_MS
};
