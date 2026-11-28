'use strict';

// Dependency-free HTTP helper with per-attempt AbortSignal timeout, bounded
// retries (full jitter) and an optional rate-limit hook.
// createHttp({ fetchImpl, telemetry }) -> { getJson, getText, getBuffer }

class HttpError extends Error {
  constructor(message, info) {
    super(message);
    this.name = 'HttpError';
    if (info) Object.assign(this, info);
  }
}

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

function createHttp(options) {
  const opts = options || {};
  const fetchImpl = typeof opts.fetchImpl === 'function'
    ? opts.fetchImpl
    : (typeof fetch === 'function' ? fetch : null);
  const telemetry = opts.telemetry || null;
  const retries = Number.isInteger(opts.retries) && opts.retries >= 0 ? opts.retries : 2;
  const timeoutMs = positive(opts.timeoutMs, 8000);
  const maxBodyBytes = positive(opts.maxBodyBytes, 10 * 1024 * 1024);
  const baseBackoffMs = positive(opts.baseBackoffMs, 200);
  const maxBackoffMs = positive(opts.maxBackoffMs, 8000);
  const random = typeof opts.random === 'function' ? opts.random : Math.random;
  const defaultLimiter = opts.rateLimiter || null;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const setTimer = typeof opts.setTimeout === 'function' ? opts.setTimeout : setTimeout;
  const clearTimer = typeof opts.clearTimeout === 'function' ? opts.clearTimeout : clearTimeout;

  function log(event, fields) {
    if (!telemetry) return;
    try {
      if (typeof telemetry.emit === 'function') telemetry.emit(event, fields);
      else if (typeof telemetry.event === 'function') telemetry.event(event, fields);
      else if (typeof telemetry === 'function') telemetry(event, fields);
    } catch (_) { /* telemetry must never break a request */ }
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) return reject(makeAbortError(signal.reason));
      let timer = null;
      const onAbort = () => {
        if (timer !== null) clearTimer(timer);
        if (signal.removeEventListener) signal.removeEventListener('abort', onAbort);
        reject(makeAbortError(signal.reason));
      };
      if (signal && signal.addEventListener) signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimer(() => {
        if (signal && signal.removeEventListener) signal.removeEventListener('abort', onAbort);
        resolve();
      }, Math.max(0, ms));
    });
  }

  function withTimeout(signal, ms) {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);
    if (signal && signal.addEventListener) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimer(() => {
      const err = new Error('Request timed out');
      err.name = 'TimeoutError';
      err.code = 'ETIMEDOUT';
      controller.abort(err);
    }, ms);
    return {
      signal: controller.signal,
      dispose() {
        clearTimer(timer);
        if (signal && signal.removeEventListener) signal.removeEventListener('abort', onAbort);
      }
    };
  }

  function parseRetryAfter(response) {
    try {
      const h = response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('retry-after') : null;
      if (!h) return 0;
      if (/^\d+$/.test(String(h).trim())) return Number(String(h).trim()) * 1000;
      const t = Date.parse(h);
      if (!Number.isNaN(t)) return Math.max(0, t - now());
    } catch (_) { /* ignore malformed header */ }
    return 0;
  }

  function checkContentLength(response, maxBytes) {
    try {
      const h = response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('content-length') : null;
      if (h && Number(h) > maxBytes) {
        throw new HttpError('Response body too large', { code: 'EBODYTOOLARGE', maxBytes, declared: Number(h) });
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
    }
  }

  async function readRaw(response, maxBytes, signal) {
    let buf;
    if (response && response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        for (;;) {
          if (signal && signal.aborted) throw makeAbortError(signal.reason);
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
          total += chunk.length;
          if (total > maxBytes) {
            try { if (typeof reader.cancel === 'function') await reader.cancel(); } catch (_) { /* ignore */ }
            throw new HttpError('Response body too large', { code: 'EBODYTOOLARGE', bytes: total, maxBytes });
          }
          chunks.push(chunk);
        }
      } finally {
        if (typeof reader.releaseLock === 'function') reader.releaseLock();
      }
      buf = Buffer.concat(chunks, total);
    } else if (response && typeof response.arrayBuffer === 'function') {
      buf = Buffer.from(await response.arrayBuffer());
    } else if (response && typeof response.text === 'function') {
      buf = Buffer.from(await response.text());
    } else {
      return null; // minimal mock: let the getter call response.json()/text() itself
    }
    if (buf.length > maxBytes) {
      throw new HttpError('Response body too large', { code: 'EBODYTOOLARGE', bytes: buf.length, maxBytes });
    }
    return buf;
  }

  async function backoff(attempt, signal, retryAfterMs) {
    const cap = Math.min(maxBackoffMs, Math.max(baseBackoffMs * Math.pow(2, attempt), retryAfterMs || 0));
    const delay = random() * cap; // AWS "full jitter": uniform in [0, cap]
    log('http.retry', { attempt, delayMs: Math.round(delay), capMs: cap });
    await sleep(delay, signal);
  }

  async function request(parse, url, callOpts) {
    if (typeof fetchImpl !== 'function') throw new HttpError('No fetch implementation available', { code: 'ENOFETCH', url });
    const signal = callOpts.signal || null;
    const perTimeout = positive(callOpts.timeoutMs, timeoutMs);
    const perMaxBytes = positive(callOpts.maxBodyBytes, maxBodyBytes);
    const limiter = callOpts.rateLimiter !== undefined ? callOpts.rateLimiter : defaultLimiter;
    let attempt = 0;

    for (;;) {
      if (signal && signal.aborted) throw makeAbortError(signal.reason);

      if (typeof limiter === 'function') await limiter(url, { signal });
      else if (limiter && typeof limiter.acquire === 'function') await limiter.acquire(url, { signal });

      const combo = withTimeout(signal, perTimeout);
      let response;
      try {
        log('http.attempt', { url, attempt });
        response = await fetchImpl(url, {
          method: 'GET',
          headers: callOpts.headers || {},
          signal: combo.signal
        });
      } catch (err) {
        combo.dispose();
        log('http.network_error', { url, attempt, message: err && err.message });
        if (attempt < retries) { await backoff(attempt, signal, 0); attempt++; continue; }
        throw new HttpError('Network request failed', { url, attempt, code: 'ENETWORK', cause: err });
      }

      const status = response ? response.status : undefined;
      const retryable = status === 429 || (status >= 500 && status < 600);
      if (retryable) {
        combo.dispose();
        const retryAfterMs = parseRetryAfter(response);
        const err = new HttpError('HTTP ' + status, { url, status, attempt, retryAfterMs });
        log('http.rate_limit', { url, status, attempt, retryAfterMs });
        if (limiter) {
          try {
            if (typeof limiter.noteRateLimit === 'function') limiter.noteRateLimit(url, retryAfterMs);
            else if (typeof limiter.onRateLimit === 'function') limiter.onRateLimit(url, retryAfterMs, response);
          } catch (_) { /* limiter hook must not break retry */ }
        }
        if (attempt < retries) { await backoff(attempt, signal, retryAfterMs); attempt++; continue; }
        throw err;
      }

      if (!(status >= 200 && status < 300)) {
        combo.dispose();
        const err = new HttpError('HTTP ' + status, { url, status, attempt });
        log('http.error', { url, status, attempt });
        throw err;
      }

      let value;
      try {
        checkContentLength(response, perMaxBytes);
        const raw = await readRaw(response, perMaxBytes, combo.signal);
        value = await parse(raw, response, url);
      } finally {
        combo.dispose();
      }
      log('http.success', { url, status, attempt });
      return value;
    }
  }

  function getJson(url, callOpts) {
    return request(async (raw, res) => {
      let text;
      if (raw !== null) text = raw.toString('utf8');
      else if (typeof res.text === 'function') text = await res.text();
      else return res.json();
      try { return JSON.parse(text); }
      catch (err) { throw new HttpError('Invalid JSON response', { code: 'EJSON', cause: err }); }
    }, url, callOpts || {});
  }

  function getText(url, callOpts) {
    return request(async (raw, res) => {
      if (raw !== null) return raw.toString('utf8');
      if (typeof res.text === 'function') return res.text();
      throw new HttpError('Response has no text body', { code: 'ENOBODY' });
    }, url, callOpts || {});
  }

  function getBuffer(url, callOpts) {
    return request(async (raw, res) => {
      if (raw !== null) return raw;
      if (typeof res.arrayBuffer === 'function') return Buffer.from(await res.arrayBuffer());
      if (typeof res.text === 'function') return Buffer.from(await res.text());
      throw new HttpError('Response has no binary body', { code: 'ENOBODY' });
    }, url, callOpts || {});
  }

  return { getJson, getText, getBuffer };
}

module.exports = { createHttp, HttpError };
