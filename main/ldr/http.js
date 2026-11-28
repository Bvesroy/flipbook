/* ============================================================================
   Local Deep Research bridge — the one HTTP client the LDR engines share.

   Third-party results are untrusted input, so this file decides *whether* a
   request may happen at all, not just how to send it:

     - every URL is passed through contracts.assertPublicUrl before each hop,
       and redirects are handled by hand so a hop can never smuggle a file:,
       a credential or a private address past the guard;
     - every request has an AbortSignal timeout and every text body has a hard
       byte ceiling — a hostile host cannot hang the app or exhaust memory;
     - robots.txt is a small RFC 9309 subset, evaluated for '*' and the
       configured agent, cached per origin, and fail-open when unavailable;
     - 429/5xx/network failures get full-jitter exponential backoff, with at
       most three attempts and a bounded Retry-After;
     - no public method throws: callers always receive the canonical envelope.

   Nothing here touches Electron, the DOM, the filesystem or a npm package.
   ========================================================================== */

'use strict';

const contracts = require('./contracts');

const CODES = contracts.CODES;
const KNOWN_CODES = new Set(Object.values(CODES).concat(['too-large']));

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_USER_AGENT = 'Flipbook-LDR/1.0 (+https://flipbook.app)';
const MAX_REDIRECTS = 4;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 300;
const RETRY_CAP_MS = 5000;
const MAX_RETRY_AFTER_MS = 60000;
const ROBOTS_TTL_MS = 60 * 60 * 1000;
const ROBOTS_MAX_BYTES = 512 * 1024;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/** Internal failure: carries a closed-vocabulary code and a retry decision. */
class HttpFailure extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'HttpFailure';
    this.code = KNOWN_CODES.has(options.code) ? options.code : CODES.error;
    this.status = Number(options.status) || 0;
    this.headers = options.headers || null;
    this.retryable = !!options.retryable;
    this.retryAfterMs = Number.isFinite(options.retryAfterMs) ? options.retryAfterMs : null;
    if (options.cause) this.cause = options.cause;
  }
}

/** A caller-supplied logger is best-effort; it must never break a request. */
function safeLog(log, message) {
  try { log(message); } catch (_) { /* logging is optional */ }
}

/** Case-insensitive header read from a fetch Headers object or a plain object. */
function headerValue(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(name) || '');
  const wanted = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() === wanted) return String(value == null ? '' : value);
  }
  return '';
}

/** All headers as a plain lower-cased object, safe to hand back to a caller. */
function headerObject(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value, key) => { out[String(key).toLowerCase()] = String(value); });
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    out[String(key).toLowerCase()] = String(value == null ? '' : value);
  }
  return out;
}

/** Retry-After accepts delta-seconds or an HTTP date; both are bounded later. */
function parseRetryAfter(value, now = Date.now()) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(String(value));
  if (Number.isFinite(date)) return Math.max(0, date - now);
  return null;
}

/** Full jitter: random(0, min(cap, base * 2^attempt)). */
function backoffMs(attempt, random = Math.random) {
  const ceiling = Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(random() * ceiling);
}

/** How long to wait before attempt N+1, honouring a bounded Retry-After. */
function retryDelay(attempt, retryAfterMs, random = Math.random) {
  const jitter = backoffMs(attempt, random);
  if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return jitter;
  return Math.min(Math.max(retryAfterMs, jitter), MAX_RETRY_AFTER_MS);
}

function tooLarge() {
  return new HttpFailure('That response is larger than this client will read.', {
    code: 'too-large',
    retryable: false
  });
}

/** Drain a body we are not going to use, so the connection can be reused. */
async function discardBody(response) {
  try {
    if (response.body && typeof response.body.cancel === 'function') await response.body.cancel();
    else if (typeof response.arrayBuffer === 'function') await response.arrayBuffer();
  } catch (_) { /* draining is best-effort */ }
}

/** Read a body with a hard ceiling; never buffer past `maxBytes`. */
async function readCapped(response, maxBytes) {
  const declared = Number(headerValue(response.headers, 'content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();

  const reader = response.body && typeof response.body.getReader === 'function'
    ? response.body.getReader()
    : null;
  if (reader) {
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += Number.isFinite(value.byteLength) ? value.byteLength : value.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch (_) { /* ignore */ }
          throw tooLarge();
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      try { if (typeof reader.releaseLock === 'function') reader.releaseLock(); } catch (_) { /* ignore */ }
    }
    return Buffer.concat(chunks);
  }

  if (typeof response.arrayBuffer === 'function') {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw tooLarge();
    return buffer;
  }
  if (typeof response.text === 'function') {
    const buffer = Buffer.from(await response.text());
    if (buffer.length > maxBytes) throw tooLarge();
    return buffer;
  }
  const buffer = Buffer.from(String(response.body == null ? '' : response.body));
  if (buffer.length > maxBytes) throw tooLarge();
  return buffer;
}

/* ----------------------------- robots.txt subset --------------------------- */

/**
 * Parse the RFC 9309 directives we care about. Consecutive user-agent lines
 * form one group; rules apply until the next group starts. Empty Disallow is
 * an allow-all rule; an empty Allow line is ignored.
 */
function parseRobots(text) {
  const groups = [];
  let current = null;
  for (const rawLine of String(text == null ? '' : text).split(/\r?\n/)) {
    let line = rawLine;
    const comment = line.indexOf('#');
    if (comment >= 0) line = line.slice(0, comment);
    line = line.trim();
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (field === 'user-agent') {
      if (!current || current.rules.length) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      continue;
    }
    if (field !== 'allow' && field !== 'disallow') continue;
    if (!current) {
      current = { agents: ['*'], rules: [] };
      groups.push(current);
    }
    if (field === 'allow' && !value) continue;
    if (field === 'disallow' && !value) {
      current.rules.push({ type: 'allow', pattern: '/' });
    } else {
      current.rules.push({ type: field, pattern: value });
    }
  }
  return groups;
}

/** Compile one RFC 9309 path pattern: `*` is any run, trailing `$` anchors. */
function compileRule(pattern) {
  let decoded = String(pattern || '');
  try { decoded = decodeURIComponent(decoded); } catch (_) { /* keep raw */ }
  const anchored = decoded.endsWith('$');
  const body = anchored ? decoded.slice(0, -1) : decoded;
  let source = '';
  for (const char of body) {
    source += char === '*' ? '[\\s\\S]*' : char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return {
    regex: new RegExp('^' + source + (anchored ? '$' : '')),
    // RFC 9309: longest match is counted in literal (non-wildcard) characters.
    specificity: body.replace(/\*/g, '').length
  };
}

/** Evaluate the parsed groups for one URL. Missing or unknown rules allow. */
function robotsAllows(groups, url, userAgent) {
  let parsed;
  try { parsed = new URL(String(url)); } catch (_) { return true; }
  const agent = String(userAgent == null ? '' : userAgent).toLowerCase();
  const rules = [];
  for (const group of groups || []) {
    const matched = group.agents.some((token) => {
      const value = String(token || '').trim().toLowerCase();
      if (!value) return false;
      // RFC 9309 uses a case-insensitive substring match on the product token.
      return value === '*' || agent.includes(value);
    });
    if (matched) rules.push(...group.rules);
  }
  if (!rules.length) return true;

  let path = parsed.pathname + parsed.search;
  try { path = decodeURIComponent(path); } catch (_) { /* keep raw */ }
  if (!path.startsWith('/')) path = '/' + path;

  let best = null;
  for (const rule of rules) {
    let compiled;
    try { compiled = compileRule(rule.pattern); } catch (_) { continue; }
    if (!compiled.regex.test(path)) continue;
    if (!best || compiled.specificity > best.specificity ||
        (compiled.specificity === best.specificity && rule.type === 'allow')) {
      best = { type: rule.type, specificity: compiled.specificity };
    }
  }
  return !best || best.type === 'allow';
}

/* ------------------------------- the client -------------------------------- */

/**
 * @param {object} [options]
 * @param {Function} [options.fetchImpl]   - injected fetch (tests)
 * @param {Function} [options.log]         - (message) => void
 * @param {string}   [options.userAgent]   - agent used for robots + requests
 * @param {number}   [options.timeoutMs]   - default per-request timeout
 * @param {number}   [options.maxBytes]    - default text-body ceiling
 * @param {boolean}  [options.respectRobots] - gate getText/getJson through robots
 */
function createHttpClient(options = {}) {
  const doFetch = typeof options.fetchImpl === 'function'
    ? options.fetchImpl
    : (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  const log = typeof options.log === 'function' ? options.log : () => {};
  const defaultTimeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const defaultMaxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : DEFAULT_MAX_BYTES;
  const userAgent = String(options.userAgent || DEFAULT_USER_AGENT);
  const respectRobotsDefault = !!options.respectRobots;
  const robotsTtlMs = Number(options.robotsTtlMs) > 0 ? Number(options.robotsTtlMs) : ROBOTS_TTL_MS;

  const active = new Set();          // in-flight AbortControllers, for close()
  const robotsCache = new Map();     // origin -> { expires, allowed, groups }
  const robotsInflight = new Map();  // origin -> Promise<boolean>

  let closed = false;

  /** Normalise arbitrary errors into the canonical failure envelope. */
  function failure(err) {
    const source = err || new Error('The request failed.');
    const code = KNOWN_CODES.has(source.code) ? source.code : CODES.error;
    const envelope = contracts.fail(source, code);
    if (source.headers) {
      envelope.status = Number(source.status) || 0;
      envelope.headers = source.headers;
    }
    return envelope;
  }

  /** Translate fetch/body errors once, at the attempt boundary. */
  function translate(err, state, externalSignal) {
    if (err instanceof HttpFailure) return err;
    if (err && KNOWN_CODES.has(err.code)) return err;
    if (state.timedOut) {
      return new HttpFailure('The site did not respond in time.', { code: CODES.unavailable, retryable: true });
    }
    if (externalSignal && externalSignal.aborted) {
      return new HttpFailure('The request was cancelled.', { code: CODES.cancelled });
    }
    if (closed) {
      return new HttpFailure('The HTTP client is closed.', { code: CODES.unavailable });
    }
    if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      return new HttpFailure('The site did not respond in time.', { code: CODES.unavailable, retryable: true });
    }
    return new HttpFailure('The site could not be reached.', {
      code: CODES.offline,
      retryable: true,
      cause: err
    });
  }

  /**
   * One request, following safe redirects by hand. Every hop starts with
   * assertPublicUrl, including the initial URL and every Location we resolve.
   */
  async function requestOnce(url, opts, signal, state) {
    // A local-only opt-in (used by the Elasticsearch engine) permits a private
    // query host. Result URLs are still validated separately by each engine.
    const validateUrl = opts.allowPrivate
      ? (raw) => {
        const parsed = new URL(String(raw || ''));
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new HttpFailure('Only http and https links are allowed.', { code: CODES.blocked });
        }
        if (parsed.username || parsed.password) {
          throw new HttpFailure('Links with credentials are not allowed.', { code: CODES.blocked });
        }
        return parsed.toString();
      }
      : (raw) => contracts.assertPublicUrl(raw, opts.httpsOnly ? { httpsOnly: true } : {});
    let current = validateUrl(url);
    let headers = {
      'user-agent': String(opts.headers && opts.headers['user-agent'] ? opts.headers['user-agent'] : userAgent),
      accept: '*/*',
      ...(opts.headers || {})
    };
    const maxRedirects = Math.min(
      MAX_REDIRECTS,
      Number.isFinite(opts.maxRedirects) ? Math.max(0, Math.floor(opts.maxRedirects)) : MAX_REDIRECTS
    );
    const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : defaultMaxBytes;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      // Re-validate before the request — a redirect target is untrusted input.
      current = validateUrl(current);
      if (signal.aborted) throw new HttpFailure('The request was cancelled.', { code: CODES.cancelled });

      let response;
      try {
        const method = typeof opts.method === 'string' ? opts.method.toUpperCase() : 'GET';
        const hasBody = opts.body != null && method !== 'GET' && method !== 'HEAD';
        const requestHeaders = hasBody && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')
          ? Object.assign({}, headers, { 'content-type': 'application/json' })
          : headers;
        response = await doFetch(current, {
          method,
          headers: requestHeaders,
          body: hasBody ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined,
          redirect: 'manual',
          signal
        });
      } catch (err) {
        throw translate(err, state, opts.signal || null);
      }

      if (!response || typeof response !== 'object') {
        throw new HttpFailure('The site returned an empty response.', { code: CODES.offline, retryable: true });
      }

      const status = Number(response.status) || 0;
      const location = headerValue(response.headers, 'location');
      const responseHeaders = headerObject(response.headers);

      if (REDIRECT_STATUS.has(status) && location) {
        await discardBody(response);
        if (hop >= maxRedirects) {
          throw new HttpFailure('That page redirected too many times.', { code: CODES.blocked });
        }
        let next;
        try {
          next = new URL(location, current).toString();
        } catch (_) {
          throw new HttpFailure('That redirect is not a valid URL.', { code: CODES.invalid });
        }
        // Drop credentials forwarded to a different origin on a redirect hop.
        headers = { ...headers };
        delete headers.authorization;
        current = next;
        continue;
      }

      if (status === 429 || (status >= 500 && status <= 599)) {
        await discardBody(response);
        throw new HttpFailure(
          status === 429 ? 'That site asked us to slow down.' : `The site answered ${status}.`,
          {
            code: status === 429 ? CODES.rateLimited : CODES.unavailable,
            retryable: true,
            status,
            headers: responseHeaders,
            retryAfterMs: parseRetryAfter(headerValue(response.headers, 'retry-after'))
          }
        );
      }

      if (status >= 400) {
        await discardBody(response);
        const code = status === 404 || status === 410
          ? CODES.notFound
          : (status === 401 || status === 403 ? CODES.blocked : CODES.error);
        throw new HttpFailure(`The site answered ${status}.`, { code, status, headers: responseHeaders });
      }

      let bytes;
      try {
        bytes = await readCapped(response, maxBytes);
      } catch (err) {
        throw translate(err, state, opts.signal || null);
      }
      return {
        ok: true,
        status,
        headers: responseHeaders,
        text: bytes.toString('utf8'),
        url: current,
        redirects: hop
      };
    }

    throw new HttpFailure('That page redirected too many times.', { code: CODES.blocked });
  }

  /** Wrap one attempt with its own timeout and external-abort bridge. */
  async function attemptOnce(url, opts) {
    if (closed) throw new HttpFailure('The HTTP client is closed.', { code: CODES.unavailable });
    if (!doFetch) {
      throw new HttpFailure('Networking is unavailable in this process.', { code: CODES.unavailable });
    }

    const controller = new AbortController();
    const state = { timedOut: false };
    const external = opts.signal || null;
    active.add(controller);
    const onAbort = () => controller.abort();
    if (external) {
      if (external.aborted) {
        active.delete(controller);
        throw new HttpFailure('The request was cancelled.', { code: CODES.cancelled });
      }
      external.addEventListener('abort', onAbort, { once: true });
    }
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : defaultTimeoutMs;
    const timer = setTimeout(() => {
      state.timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      return await requestOnce(url, opts, controller.signal, state);
    } catch (err) {
      throw translate(err, state, external);
    } finally {
      clearTimeout(timer);
      if (external) external.removeEventListener('abort', onAbort);
      active.delete(controller);
    }
  }

  /** Abortable pause used between retries; no timer outlives the caller. */
  function pause(ms, signal) {
    if (!(ms > 0)) return Promise.resolve();
    return new Promise((resolve) => {
      let timer = null;
      const done = () => {
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', done);
        resolve();
      };
      timer = setTimeout(done, Math.ceil(ms));
      if (signal) {
        if (signal.aborted) return done();
        signal.addEventListener('abort', done, { once: true });
      }
    });
  }

  /**
   * Fetch with full-jitter backoff on 429/5xx and network errors, at most
   * three attempts. Never throws; returns the canonical envelope.
   */
  async function fetchWithRetry(url, opts = {}) {
    try {
      if (closed) return failure(new HttpFailure('The HTTP client is closed.', { code: CODES.unavailable }));
      if (!doFetch) {
        return failure(new HttpFailure('Networking is unavailable in this process.', { code: CODES.unavailable }));
      }
      if (opts.respectRobots || (opts.respectRobots !== false && respectRobotsDefault)) {
        const allowed = await robotsAllowed(url, {
          userAgent: opts.userAgent,
          timeoutMs: opts.robotsTimeoutMs
        });
        if (!allowed) {
          return failure(new HttpFailure('This site asks that this path not be crawled.', { code: CODES.blocked }));
        }
      }

      const configured = Number(opts.maxAttempts);
      const attempts = Math.min(
        MAX_ATTEMPTS,
        Number.isFinite(configured) && configured > 0 ? Math.max(1, Math.floor(configured)) : MAX_ATTEMPTS
      );
      let last = null;
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
          return await attemptOnce(url, opts);
        } catch (err) {
          last = err;
          const canRetry = !!(err && err.retryable) &&
            !(opts.signal && opts.signal.aborted) &&
            !closed;
          if (!canRetry || attempt >= attempts) break;
          const wait = retryDelay(attempt, err.retryAfterMs);
          safeLog(log, `[ldr-http] retry ${attempt}/${attempts} in ${wait}ms (${err.code})`);
          await pause(wait, opts.signal || null);
        }
      }
      return failure(last || new Error('The request failed.'));
    } catch (err) {
      return failure(err);
    }
  }

  /** Fetch text. All failures (including blocked URLs) come back as envelopes. */
  async function getText(url, opts = {}) {
    try {
      return await fetchWithRetry(url, opts);
    } catch (err) {
      return failure(err);
    }
  }

  /** Fetch text and parse JSON. Invalid JSON is an `invalid` failure. */
  async function getJson(url, opts = {}) {
    try {
      const result = await fetchWithRetry(url, opts);
      if (!result.ok) return result;
      try {
        return { ...result, json: JSON.parse(result.text) };
      } catch (_) {
        return {
          ...result,
          ok: false,
          error: 'That source did not return valid JSON.',
          code: CODES.invalid
        };
      }
    } catch (err) {
      return failure(err);
    }
  }

  /**
   * RFC 9309-subset robots decision for one URL. Cached per origin; missing or
   * unreachable robots.txt is allowed (and logged). Always resolves to a bool.
   */
  async function robotsAllowed(url, opts = {}) {
    try {
      if (closed) return true;
      const checked = contracts.assertPublicUrl(url);
      const origin = new URL(checked).origin;

      const cached = robotsCache.get(origin);
      if (cached && cached.expires > Date.now()) return cached.allowed;
      if (robotsInflight.has(origin)) return await robotsInflight.get(origin);

      const task = (async () => {
        const agent = String(opts.userAgent || userAgent);
        let allowed = true;
        let groups = [];
        try {
          const result = await attemptOnce(`${origin}/robots.txt`, {
            timeoutMs: Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : Math.min(defaultTimeoutMs, 5000),
            maxBytes: ROBOTS_MAX_BYTES,
            headers: { 'user-agent': agent }
          });
          groups = parseRobots(result.text);
          allowed = robotsAllows(checked, groups, agent);
        } catch (err) {
          const missing = err && (err.status === 404 || err.status === 410);
          safeLog(log, missing
            ? `[ldr-http] no robots.txt at ${origin} (allowed)`
            : `[ldr-http] robots.txt unreachable at ${origin} (allowed): ${err && err.message ? err.message : err}`);
        }
        if (!closed) robotsCache.set(origin, { expires: Date.now() + robotsTtlMs, allowed, groups });
        return allowed;
      })();

      robotsInflight.set(origin, task);
      try {
        return await task;
      } finally {
        if (robotsInflight.get(origin) === task) robotsInflight.delete(origin);
      }
    } catch (err) {
      safeLog(log, `[ldr-http] robots check failed (allowed): ${err && err.message ? err.message : err}`);
      return true;
    }
  }

  /** Abort every in-flight request and forget cached robots decisions. */
  function close() {
    if (closed) return;
    closed = true;
    for (const controller of Array.from(active)) {
      try { controller.abort(); } catch (_) { /* ignore */ }
    }
    active.clear();
    robotsCache.clear();
    robotsInflight.clear();
  }

  return { getJson, getText, robotsAllowed, fetchWithRetry, close };
}

module.exports = {
  createHttpClient,
  HttpFailure,
  headerValue,
  headerObject,
  parseRetryAfter,
  backoffMs,
  retryDelay,
  readCapped,
  parseRobots,
  compileRule,
  robotsAllows,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_BYTES,
  MAX_REDIRECTS,
  MAX_ATTEMPTS
};
