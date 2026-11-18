/* ============================================================================
   PDF Finder: the only code that touches the network.

   Everything above this file decides *what* to fetch. This file decides whether
   it is allowed to, how long it may take, how much may arrive, and how a
   failure is named.

   Shape:
     - redirects are followed by hand (`redirect: 'manual'`), so every hop is
       re-validated and https can never be downgraded to http;
     - DNS is checked before each hop, because a public-looking hostname may
       resolve to a private address;
     - a request has a timeout AND a byte ceiling; a body that exceeds the
       ceiling is abandoned, not buffered;
     - per-domain pacing happens before the request starts, and the outcome is
       reported back to the limiter so the next request to that host is spaced
       further apart after a 429 or a verification page;
     - the response is returned either buffered, streamed, or discarded, so the
       downloader can keep a file stream without this module knowing about files.
   ========================================================================== */

const { checkUrl, checkDns, nextRedirect, headersForHop, redactUrl, normalizeHost } = require('./security');
const { FinderError, classifyError, cancellationError } = require('./errors');
const { USER_AGENT } = require('./constants');

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;      // API/HTML payloads
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/** Case-insensitive header read from a fetch Headers object or a plain object. */
function headerValue(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return String(headers.get(name) || '');
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (String(key).toLowerCase() === wanted) return String(value == null ? '' : value);
  }
  return '';
}

/** All headers as a plain lower-cased object, for logging and tests. */
function headerObject(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof headers.forEach === 'function') {
    headers.forEach((value, key) => {
      out[String(key).toLowerCase()] = String(value);
    });
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    out[String(key).toLowerCase()] = String(value == null ? '' : value);
  }
  return out;
}

/** Link-header rel="next" pagination, used by the CORE/Unpaywall style APIs. */
function nextLink(headers) {
  const link = headerValue(headers, 'link');
  if (!link) return null;
  const match = link.match(/<([^>]+)>\s*;\s*rel="?next"?/i);
  return match ? match[1] : null;
}

/** Read a response body with a hard ceiling; never buffer past `maxBytes`. */
async function readCapped(response, maxBytes, host) {
  const reader = response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null;
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new FinderError('That response is larger than this app will read.', { reason: 'invalid', detail: host });
    }
    return buffer;
  }
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.length;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch (_) { /* ignore */ }
      throw new FinderError('That response is larger than this app will read.', { reason: 'invalid', detail: host });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * @param {object} options
 * @param {Function} [options.fetchImpl]  - injectable fetch (tests)
 * @param {object}   [options.limiter]    - createDomainLimiter() instance
 * @param {object}   [options.dns]        - { lookup } resolver override
 * @param {Function} [options.log]        - (message) => void
 */
function createHttpClient(options = {}) {
  const doFetch = options.fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('createHttpClient needs a fetch implementation');
  const limiter = options.limiter || null;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const resolver = options.dns || null;

  /**
   * Perform one request, following safe redirects.
   *
   * @param {string} url
   * @param {object} [opts]
   * @param {'GET'|'HEAD'|'POST'} [opts.method]
   * @param {object}   [opts.headers]
   * @param {AbortSignal} [opts.signal]
   * @param {number}   [opts.timeoutMs]
   * @param {number}   [opts.maxBytes]
   * @param {'buffer'|'stream'|'none'} [opts.body]
   * @param {string}   [opts.allowPrivateHost]
   * @param {boolean}  [opts.pace=true]     - honour the domain limiter
   */
  async function request(url, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    const bodyMode = opts.body || 'buffer';
    const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
    const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : DEFAULT_MAX_BYTES;
    const maxRedirects = Number.isFinite(opts.maxRedirects) ? opts.maxRedirects : 5;
    const allowPrivateHost = opts.allowPrivateHost ? normalizeHost(opts.allowPrivateHost) : '';
    const externalSignal = opts.signal || null;
    const pace = opts.pace !== false;

    let current = String(url);
    let headers = { 'user-agent': USER_AGENT, ...(opts.headers || {}) };

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const checked = checkUrl(current, { allowPrivateHost });
      if (!checked.ok) {
        throw new FinderError(checked.reason, { reason: 'unsupported', detail: redactUrl(current) });
      }
      const host = normalizeHost(checked.url.hostname);

      const dnsResult = await checkDns(host, { allowPrivateHost, ...(resolver ? { resolver } : {}) });
      if (!dnsResult.ok) {
        throw new FinderError(dnsResult.reason || 'Unsafe destination', { reason: 'unsupported', detail: host });
      }

      if (externalSignal && externalSignal.aborted) throw cancellationError();
      if (pace && limiter) {
        if (limiter.isCoolingDown(host)) {
          throw new FinderError('That site asked us to wait before trying again.', {
            reason: 'blocked',
            retryAfterMs: limiter.cooldownRemaining(host),
            detail: host
          });
        }
        await limiter.wait(host, { signal: externalSignal });
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onExternalAbort = () => controller.abort();
      if (externalSignal) externalSignal.addEventListener('abort', onExternalAbort, { once: true });

      let response;
      try {
        response = await doFetch(checked.url.href, {
          method,
          headers,
          redirect: 'manual',
          signal: controller.signal
        });
      } catch (err) {
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
        if (externalSignal && externalSignal.aborted) throw cancellationError();
        const reason = controller.signal.aborted ? 'timeout' : classifyError(err);
        if (limiter) limiter.noteFailure(host, reason);
        throw new FinderError(
          reason === 'timeout' ? 'The site did not respond in time.' : 'The request could not be completed.',
          { reason, detail: host, cause: err }
        );
      } finally {
        clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      }

      const status = Number(response.status) || 0;
      const location = headerValue(response.headers, 'location');

      if (REDIRECT_STATUS.has(status) && location) {
        // Drain the redirect body so the connection can be reused.
        try { await response.arrayBuffer(); } catch (_) { /* ignore */ }
        const decision = nextRedirect(current, location, { allowPrivateHost });
        if (!decision.ok) {
          throw new FinderError(decision.reason, { reason: 'unsupported', detail: `${host} -> ${redactUrl(location)}` });
        }
        headers = headersForHop(headers, current, decision.url.href);
        current = decision.url.href;
        continue;
      }

      if (status === 429 || status === 503) {
        const retryAfter = Number(headerValue(response.headers, 'retry-after')) || null;
        if (limiter) {
          limiter.noteFailure(host, 'blocked');
          limiter.penalize(host, Math.min((retryAfter ? retryAfter * 1000 : 30000), 10 * 60 * 1000));
        }
        return {
          ok: false,
          reason: 'blocked',
          status,
          url: current,
          host,
          retryAfterMs: retryAfter ? retryAfter * 1000 : null,
          headers: headerObject(response.headers)
        };
      }

      if (status === 401 || status === 403) {
        if (limiter) limiter.noteFailure(host, 'auth');
        return { ok: false, reason: 'auth', status, url: current, host, headers: headerObject(response.headers) };
      }

      if (status >= 500) {
        if (limiter) limiter.noteFailure(host, 'network');
        return { ok: false, reason: 'network', status, url: current, host, headers: headerObject(response.headers) };
      }

      if (status >= 400) {
        return { ok: false, reason: status === 404 || status === 410 ? 'nopdf' : 'network', status, url: current, host, headers: headerObject(response.headers) };
      }

      if (limiter) limiter.noteSuccess(host);

      const contentType = headerValue(response.headers, 'content-type').toLowerCase();
      const contentLength = Number(headerValue(response.headers, 'content-length')) || null;

      if (bodyMode === 'none') {
        try { await response.arrayBuffer(); } catch (_) { /* ignore */ }
        return {
          ok: true,
          status,
          url: current,
          host,
          contentType,
          contentLength,
          headers: headerObject(response.headers),
          link: nextLink(response.headers)
        };
      }

      if (contentLength && contentLength > maxBytes) {
        try { response.body?.cancel?.(); } catch (_) { /* ignore */ }
        throw new FinderError('That response is larger than this app will read.', { reason: 'invalid', detail: host });
      }

      if (bodyMode === 'stream') {
        return {
          ok: true,
          status,
          url: current,
          host,
          contentType,
          contentLength,
          headers: headerObject(response.headers),
          response,
          reader: response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null
        };
      }

      const bytes = await readCapped(response, maxBytes, host);
      return {
        ok: true,
        status,
        url: current,
        host,
        contentType,
        contentLength,
        headers: headerObject(response.headers),
        link: nextLink(response.headers),
        bytes
      };
    }

    throw new FinderError('Too many redirects', { reason: 'unsupported', detail: redactUrl(url) });
  }

  /** Convenience: a request whose body is decoded as text. */
  async function getText(url, opts = {}) {
    const res = await request(url, { ...opts, body: 'buffer' });
    if (!res.ok) return res;
    return { ...res, text: res.bytes ? res.bytes.toString('utf8') : '' };
  }

  /** Convenience: a request whose body is parsed as JSON. */
  async function getJson(url, opts = {}) {
    const res = await getText(url, opts);
    if (!res.ok) return res;
    try {
      return { ...res, json: JSON.parse(res.text) };
    } catch (_) {
      return { ...res, ok: false, reason: 'network', status: res.status, json: null, text: res.text };
    }
  }

  return { request, getText, getJson };
}

module.exports = {
  createHttpClient,
  headerValue,
  headerObject,
  nextLink,
  readCapped,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_BYTES
};
