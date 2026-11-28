'use strict';

// Token-bucket + per-source minimum-gap limiter with AbortSignal-aware waiting.
// Integer millitoken math carries the sub-millitoken residue in engine-local
// state so fractional rates (e.g. 0.5/s) do not silently lose refill.
// Deterministic under injected now()/setTimeout(): no Date.now or wall-clock
// reads except through the injected clock.

function makeAbortError(reason) {
  if (reason && reason.name === 'AbortError') return reason;
  const err = new Error('Aborted');
  err.name = 'AbortError';
  if (reason !== undefined) err.cause = reason;
  return err;
}

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function createRateLimiter(options) {
  const opts = options || {};
  const rate = positive(opts.rate, 1); // tokens / second
  const capacity = positive(opts.capacity, rate);
  // perSource is an alias of perHost; both default on. A call may override the
  // bucket id explicitly with { source } — that wins over URL hostname.
  const perHost = opts.perHost !== false && opts.perSource !== false;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const setTimer = typeof opts.setTimeout === 'function' ? opts.setTimeout : setTimeout;
  const clearTimer = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : clearTimeout;

  const capacityMilli = Math.max(1000, Math.floor(capacity * 1000));
  const reserveMilli = Math.max(1000, Math.floor((opts.reserveMilli === undefined ? 1000 : positive(opts.reserveMilli, 1000))));
  const rateMilliPerMs = rate; // rate tokens/s == rate millitokens/ms
  // 0 is a legitimate explicit value (disable the gap, test pure token burst),
  // so guard on finiteness rather than truthiness.
  const minGapRaw = Number(opts.minGapMs);
  const minGapMs = opts.minGapMs === undefined
    ? 1000 / rate
    : (Number.isFinite(minGapRaw) ? Math.max(0, minGapRaw) : 1000 / rate);
  const states = new Map();

  function normalize(key, co) {
    const c = co || {};
    if (c.source !== undefined && c.source !== null && String(c.source).trim() !== '') {
      return 'src:' + String(c.source).trim().toLowerCase();
    }
    if (c.host !== undefined && c.host !== null && String(c.host).trim() !== '') {
      return 'host:' + String(c.host).trim().toLowerCase();
    }
    const k = key === undefined || key === null ? '' : String(key);
    if (!perHost) return 'key:' + k.trim().toLowerCase();
    try { return 'host:' + new URL(k).hostname.toLowerCase(); }
    catch (_) { return 'src:' + k.trim().toLowerCase(); }
  }

  function getState(id, t) {
    let s = states.get(id);
    if (!s) {
      s = { tokens: capacityMilli, residue: 0, last: t, nextAt: 0, penaltyUntil: 0 };
      states.set(id, s);
    }
    return s;
  }

  function refill(s, t) {
    const dt = t - s.last;
    if (dt <= 0) return;
    // Carry the residue across refills; never truncate it away.
    const added = rateMilliPerMs * dt + s.residue;
    const whole = Math.floor(added);
    s.tokens = Math.min(capacityMilli, s.tokens + whole);
    s.residue = added - whole;
    s.last = t;
  }

  function delay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(makeAbortError(signal.reason));
      let timer = null;
      const done = (fn) => {
        if (timer !== null) clearTimer(timer);
        if (signal && signal.removeEventListener) signal.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = () => done(() => reject(makeAbortError(signal.reason)));
      if (signal && signal.addEventListener) signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimer(() => done(resolve), Math.max(0, ms));
    });
  }

  async function acquire(key, callOpts) {
    const co = callOpts || {};
    const signal = co.signal || null;
    const id = normalize(key, co);
    for (;;) {
      if (signal && signal.aborted) throw makeAbortError(signal.reason);
      const t = now();
      const s = getState(id, t);
      refill(s, t);
      const tokenWait = s.tokens >= reserveMilli ? 0 : (reserveMilli - s.tokens) / rateMilliPerMs;
      const gapWait = Math.max(0, s.nextAt - t);
      const penaltyWait = Math.max(0, s.penaltyUntil - t);
      const wait = Math.max(tokenWait, gapWait, penaltyWait);
      if (wait <= 0.0001) {
        // Persist the POST-consumption state in the same critical section.
        // No await between the check and the debit => no double-spend.
        s.tokens -= reserveMilli;
        s.nextAt = t + minGapMs;
        return;
      }
      await delay(wait, signal);
    }
  }

  function noteRateLimit(key, retryAfterMs, callOpts) {
    const ms = Math.max(0, Number(retryAfterMs) || 0);
    if (ms === 0) return;
    const t = now();
    const s = getState(normalize(key, callOpts), t);
    s.penaltyUntil = Math.max(s.penaltyUntil, t + ms);
  }

  function state(key, callOpts) {
    const s = states.get(normalize(key, callOpts));
    if (!s) return null;
    return {
      tokens: s.tokens / 1000,
      capacity: capacityMilli / 1000,
      residue: s.residue,
      nextAt: s.nextAt,
      penaltyUntil: s.penaltyUntil
    };
  }

  function reset(key, callOpts) {
    if (key === undefined) { states.clear(); return; }
    states.delete(normalize(key, callOpts));
  }

  return {
    acquire,
    wait: acquire,
    noteRateLimit,
    onRateLimit: noteRateLimit,
    state,
    reset,
    normalize
  };
}

// Legacy convenience exports from runtime/index.js: a shared default limiter
// with per-key buckets. Callers needing isolation should create their own.
const defaultLimiter = createRateLimiter({ perSource: false });
function acquire(key, callOpts) { return defaultLimiter.acquire(key, callOpts); }
function wait(key, callOpts) { return defaultLimiter.acquire(key, callOpts); }

module.exports = {
  createRateLimiter,
  createLimiter: createRateLimiter,
  createTokenBucket: createRateLimiter,
  acquire,
  wait,
  defaultLimiter
};
