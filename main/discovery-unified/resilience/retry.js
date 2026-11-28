'use strict';

const { codeOf, isAbort, retryHint, REASON_CODES } = require('./errors');

/**
 * Retry with exponential backoff + FULL jitter and AbortSignal support.
 *
 * - Delay after attempt n is `random() * min(baseMs * 2^n, maxMs)` when jitter
 *   is enabled (uniform over [0, cap]); with `jitter:false` it is exactly cap.
 * - Caller cancellation is checked before every attempt and during the backoff
 *   sleep. An abort rejects immediately with an ABORTED error and is never
 *   counted as a retry.
 * - Whether an error is retried defaults to the structured retry taxonomy
 *   (`retryHint(codeOf(err)).retryable`); `shouldRetry` overrides it.
 * - No dependencies, no timers left running after settle.
 */

function abortError() {
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  err.code = REASON_CODES.ABORTED;
  return err;
}

/** @returns {number} milliseconds to wait after the given zero-based attempt. */
function fullJitterDelay(attempt, baseMs, maxMs, jitter, random) {
  const cap = Math.min(baseMs * Math.pow(2, Math.max(0, attempt)), maxMs);
  if (!jitter || cap <= 0) return cap;
  const r = typeof random === 'function' ? random() : Math.random();
  return Math.max(0, Math.min(cap, r * cap));
}

/** Resolves after `ms`, or rejects early with ABORTED when signal fires. */
function sleep(ms, signal) {
  if (signal && signal.aborted) return Promise.reject(abortError());
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onAbort = () => finish(reject, abortError());

    timer = setTimeout(() => finish(resolve), ms);
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
    }
  });
}

/**
 * @param {function} fn  (attempt, signal) => value | Promise<value>
 * @param {object} [opts]
 * @param {number} [opts.retries=2]      number of RETRIES (total calls = retries+1)
 * @param {number} [opts.baseMs=100]     base backoff
 * @param {number} [opts.maxMs=10000]    backoff cap
 * @param {boolean} [opts.jitter=true]   full jitter when true
 * @param {AbortSignal} [opts.signal]    caller cancellation
 * @param {function} [opts.shouldRetry]  (error, attempt) => boolean override
 * @param {function} [opts.onRetry]      (error, attempt, delayMs) => void, best-effort
 * @param {function} [opts.random]       injectable RNG in [0,1)
 * @returns {Promise<any>} fn's resolved value, or the last error / abort error
 */
async function withRetry(fn, opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const retries = Number.isFinite(options.retries) ? Math.max(0, Math.floor(options.retries)) : 2;
  const baseMs = Number.isFinite(options.baseMs) ? Math.max(0, options.baseMs) : 100;
  const maxMs = Number.isFinite(options.maxMs) ? Math.max(baseMs, options.maxMs) : Math.max(baseMs, 10000);
  const jitter = options.jitter !== false;
  const signal = options.signal || null;
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const shouldRetry = typeof options.shouldRetry === 'function'
    ? options.shouldRetry
    : (err) => retryHint(codeOf(err)).retryable;

  for (let attempt = 0; ; attempt += 1) {
    if (signal && signal.aborted) throw abortError();

    let value;
    try {
      value = await fn(attempt, signal);
      if (signal && signal.aborted) throw abortError();
      return value;
    } catch (err) {
      if (isAbort(err) || (signal && signal.aborted)) throw err;
      if (attempt >= retries) throw err;

      let retry;
      try { retry = Boolean(shouldRetry(err, attempt)); } catch (_) { retry = false; }
      if (!retry) throw err;

      const delay = fullJitterDelay(attempt, baseMs, maxMs, jitter, random);
      if (typeof options.onRetry === 'function') {
        try { options.onRetry(err, attempt, delay); } catch (_) { /* best-effort */ }
      }
      await sleep(delay, signal);
    }
  }
}

module.exports = { withRetry, fullJitterDelay, abortError };
