/* ============================================================================
   The one HTTP client the online texture sources use.

   Texture search is a small, bursty, third-party workload, and every failure
   mode it has is a way the app can misbehave:

     - a hung socket keeps a browse grid spinning for ever;
     - an unbounded body from a hostile or broken host is a memory attack;
     - retrying a 429 immediately is how an IP gets blocked;
     - asking the same question twice in one session is a wasted round trip;
     - a shared quota across three sources turns one slow source into a frozen UI.

   So: one client, with a timeout, a byte ceiling, retry with full jitter and
   `Retry-After` respect, a TTL cache, and a per-host concurrency gate.
   ========================================================================== */

const DEFAULT_TIMEOUT_MS = 12000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_RETRIES = 2;
const RETRY_BASE_MS = 300;
const RETRY_CAP_MS = 4000;
/** A source that answered with nothing is remembered briefly, not for a TTL. */
const NEGATIVE_TTL_MS = 60 * 1000;

/** Full jitter: `random(0, min(cap, base * 2^attempt))`. */
function backoffMs(attempt) {
  const ceiling = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** attempt);
  return Math.round(Math.random() * ceiling);
}

/** A tiny counting semaphore. Resolves immediately when a slot is free. */
function createLimiter(limit) {
  let active = 0;
  const queue = [];
  const release = () => {
    active -= 1;
    const next = queue.shift();
    if (next) next();
  };
  return async function acquire() {
    if (active < limit) {
      active += 1;
      return release;
    }
    await new Promise((resolve) => queue.push(resolve));
    active += 1;
    return release;
  };
}

function parseRetryAfter(value, now = Date.now()) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - now);
  return null;
}

class HttpError extends Error {
  constructor(message, { status = 0, code = 'http', retryable = false, url = null } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.url = url;
  }
}

/**
 * @param {object} [options]
 * @param {Function} [options.fetchImpl]  injected for tests
 * @param {number} [options.timeoutMs]
 * @param {number} [options.maxBytes]
 * @param {number} [options.concurrency]  per-host parallel requests
 * @param {Function} [options.now]
 */
function createHttp(options = {}) {
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : DEFAULT_MAX_BYTES;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const log = typeof options.log === 'function' ? options.log : () => {};
  const userAgent = options.userAgent || 'Flipbook/0.1 (paper texture library; +https://flipbook.app)';

  const cache = new Map(); // key -> { expires, value }
  const limiters = new Map(); // host -> acquire()
  const inflight = new Map(); // key -> Promise

  function limiterFor(host) {
    const limit = Number.isFinite(options.concurrency) ? options.concurrency : 3;
    if (!limiters.has(host)) limiters.set(host, createLimiter(limit));
    return limiters.get(host);
  }

  function cacheGet(key) {
    const hit = cache.get(key);
    if (!hit) return undefined;
    if (hit.expires <= now()) {
      cache.delete(key);
      return undefined;
    }
    return hit.value;
  }

  function cacheSet(key, value, ttlMs) {
    if (!ttlMs || ttlMs <= 0) return;
    // A small bound: the browse grid asks a handful of shapes, and a cache that
    // grows without limit is a leak with a friendly name.
    if (cache.size > 240) cache.clear();
    cache.set(key, { expires: now() + ttlMs, value });
  }

  async function once(url, { headers = {}, timeoutMs: requestTimeout = timeoutMs, maxBytes: ceiling = maxBytes } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, requestTimeout));
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { 'user-agent': userAgent, accept: 'application/json, image/*;q=0.9, */*;q=0.5', ...headers },
        redirect: 'follow',
        signal: controller.signal
      });

      if (!response.ok) {
        const retryAfter = parseRetryAfter(response.headers && response.headers.get ? response.headers.get('retry-after') : null);
        const retryable = response.status === 429 || (response.status >= 500 && response.status <= 599);
        const err = new HttpError(`The source answered ${response.status}.`, {
          status: response.status,
          code: response.status === 429 ? 'rate-limited' : 'http',
          retryable,
          url
        });
        err.retryAfterMs = retryAfter;
        throw err;
      }

      const declared = Number(response.headers && response.headers.get ? response.headers.get('content-length') : NaN);
      if (Number.isFinite(declared) && declared > ceiling) {
        throw new HttpError('The source sent more data than this library accepts.', { code: 'too-large', url });
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > ceiling) {
        throw new HttpError('The source sent more data than this library accepts.', { code: 'too-large', url });
      }
      return { buffer, contentType: (response.headers && response.headers.get && response.headers.get('content-type')) || '', status: response.status };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new HttpError('The source did not answer in time.', { code: 'timeout', retryable: true, url });
      }
      if (err instanceof HttpError) throw err;
      throw new HttpError('The source could not be reached.', { code: 'network', retryable: true, url });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fetch bytes with retries. The limiter is held for the whole request so a
   * retry storm cannot exceed the per-host concurrency.
   */
  async function fetchBytes(url, requestOptions = {}) {
    if (!fetchImpl) throw new HttpError('Networking is unavailable in this process.', { code: 'network', url });
    const host = (() => {
      try {
        return new URL(url).host;
      } catch (_) {
        return 'invalid';
      }
    })();
    const retries = Number.isFinite(requestOptions.retries) ? requestOptions.retries : DEFAULT_RETRIES;
    const release = await limiterFor(host)();
    try {
      let attempt = 0;
      for (;;) {
        try {
          return await once(url, requestOptions);
        } catch (err) {
          const retryable = err && err.retryable;
          if (!retryable || attempt >= retries) throw err;
          const wait = Number.isFinite(err.retryAfterMs) ? err.retryAfterMs : backoffMs(attempt);
          log(`[paper-http] retrying ${host} in ${wait}ms (${err.code})`);
          await new Promise((resolve) => setTimeout(resolve, wait));
          attempt += 1;
        }
      }
    } finally {
      release();
    }
  }

  /** Fetch and parse JSON, with a TTL cache keyed by URL, headers and body cap. */
  async function getJson(url, requestOptions = {}) {
    const key = `json:${url}:${JSON.stringify(requestOptions.headers || {})}`;
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;
    if (inflight.has(key)) return inflight.get(key);

    const task = (async () => {
      const { buffer, contentType } = await fetchBytes(url, requestOptions);
      let parsed;
      try {
        parsed = JSON.parse(buffer.toString('utf8'));
      } catch (_) {
        throw new HttpError('The source answered with something that is not JSON.', { code: 'shape', url });
      }
      if (/html/i.test(contentType) && !parsed) {
        throw new HttpError('The source answered with a web page instead of data.', { code: 'shape', url });
      }
      cacheSet(key, parsed, requestOptions.cacheTtlMs);
      return parsed;
    })();

    inflight.set(key, task);
    try {
      return await task;
    } finally {
      inflight.delete(key);
    }
  }

  /** Download an image with its bytes intact, capped by the caller's ceiling. */
  async function getImage(url, requestOptions = {}) {
    const key = `image:${url}`;
    const cached = cacheGet(key);
    if (cached !== undefined) return cached;
    const result = await fetchBytes(url, {
      timeoutMs: 30000,
      maxBytes: requestOptions.maxBytes || maxBytes,
      retries: requestOptions.retries == null ? 1 : requestOptions.retries
    });
    const value = { buffer: result.buffer, contentType: result.contentType };
    cacheSet(key, value, 5 * 60 * 1000);
    return value;
  }

  /** Record a "nothing found" answer so a repeated empty query is free. */
  function rememberEmpty(url) {
    cacheSet(`json:${url}:{}`, { results: [], total: 0, empty: true }, NEGATIVE_TTL_MS);
  }

  function clearCache() {
    cache.clear();
  }

  return { getJson, getImage, fetchBytes, clearCache, rememberEmpty, stats: () => ({ cached: cache.size, inflight: inflight.size }) };
}

module.exports = { createHttp, HttpError, backoffMs, parseRetryAfter, createLimiter };
