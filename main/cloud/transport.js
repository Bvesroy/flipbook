/* ============================================================================
   Cloud Explorer: the one HTTP path every provider uses.

   Three things are enforced here rather than in each adapter, because an
   adapter that forgets any of them leaks something:

   1. **No token in a log.** Every log line and every error message goes through
      `redactUrl`/`redactHeaders`. Query strings are dropped wholesale, because
      a query string is where signed download URLs live (OneDrive's preauth
      URL, Google's alt=media token variants, Dropbox's `dl=1` links). A host
      and a path are useful in a bug report; a token is a liability.

   2. **Retry that cannot storm.** Exponential backoff with full jitter, a hard
      attempt ceiling, `Retry-After` honoured in both of its RFC forms, and
      only idempotent methods retried unless the caller explicitly opts in.
      A 401 is never retried: retrying it just burns the refresh token budget.

   3. **Bounded reads.** A provider that answers with a 2 GB JSON body or an
      endless stream cannot exhaust the main process. JSON/text reads have a
      byte ceiling; downloads are streamed and the caller owns the bytes.

   `fetchImpl` is injectable so the tests exercise this module over a real HTTP
   server without monkey-patching a global.
   ========================================================================== */

const { CloudError } = require('./errors');
const { ERROR_CODES, HTTP_ERROR_CODES, RETRY } = require('./constants');

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_STREAM_TIMEOUT_MS = 120000;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;

/** Headers that must never reach a log line, an error, or the renderer. */
const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'dropbox-api-arg'
]);

/** Parameters whose values are credentials even though they sit in a URL. */
const SENSITIVE_QUERY = /^(access_token|token|code|refresh_token|id_token|sig|signature|key|secret|auth|authorization|code_verifier|client_secret)$/i;

/**
 * URL safe for a log: scheme, host, path. Query becomes a marker.
 *
 * The marker keeps the fact that *a* query existed (which is diagnostically
 * useful — "this URL was signed") without the values.
 */
function redactUrl(value) {
  try {
    const url = new URL(String(value));
    const hadQuery = url.search.length > 1;
    const keys = hadQuery
      ? Array.from(url.searchParams.keys()).filter((k) => !SENSITIVE_QUERY.test(k))
      : [];
    url.search = '';
    url.hash = '';
    const safe = `${url.protocol}//${url.host}${url.pathname}`;
    if (!hadQuery) return safe;
    return `${safe}?${keys.length ? `${keys.map((k) => `${k}=<redacted>`).join('&')}` : '<redacted>'}`;
  } catch (_) {
    return '<unparseable-url>';
  }
}

/** A headers object safe for a log: names kept, sensitive values replaced. */
function redactHeaders(headers) {
  const out = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const lower = name.toLowerCase();
    out[lower] = SENSITIVE_HEADERS.has(lower) ? '<redacted>' : String(value);
  }
  return out;
}

/** Parse Retry-After: delta-seconds or an HTTP date. Returns ms or null. */
function retryAfterMs(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Math.min(Number(raw) * 1000, RETRY.MAX_RETRY_AFTER_MS);
  const when = Date.parse(raw);
  if (Number.isNaN(when)) return null;
  const delta = when - Date.now();
  return delta > 0 ? Math.min(delta, RETRY.MAX_RETRY_AFTER_MS) : 0;
}

/** Exponential delay with full jitter. attempt is 1-based. */
function backoffMs(attempt, retryAfter) {
  if (retryAfter != null) return retryAfter;
  const exp = Math.min(RETRY.BASE_MS * 2 ** (attempt - 1), RETRY.MAX_MS);
  const jittered = exp * (1 - RETRY.JITTER + Math.random() * RETRY.JITTER * 2);
  return Math.max(0, Math.round(jittered));
}

function codeForStatus(status, fallback) {
  return HTTP_ERROR_CODES[status] || fallback || ERROR_CODES.INTERNAL;
}

function sleep(ms, signal) {
  if (!ms) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CloudError(ERROR_CODES.CANCELLED, 'The request was cancelled.', { retryable: false }));
    };
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** Combine a caller's signal with a timeout signal, and report which fired. */
function withTimeout(signal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  };
}

/** Read at most `maxBytes` from a Response body, failing rather than truncating. */
async function readBounded(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new CloudError(
      ERROR_CODES.PROVIDER_UNSUPPORTED,
      `The provider answered with ${declared} bytes where ${maxBytes} were allowed.`,
      { details: { declared, maxBytes } }
    );
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'The provider answer was too large.');
    }
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'The provider answer was too large.', {
          details: { maxBytes }
        });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try {
      reader.releaseLock();
    } catch (_) {}
  }
  return Buffer.concat(chunks, total);
}

/**
 * @param {object} [options]
 * @param {Function} [options.fetchImpl] injectable for tests
 * @param {Function} [options.log] receives one redacted string per event
 * @param {number} [options.attempts]
 */
function createTransport(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new CloudError(ERROR_CODES.INTERNAL, 'This build has no fetch implementation.');
  }
  const log = typeof options.log === 'function' ? options.log : () => {};
  const attempts = Number.isInteger(options.attempts) ? options.attempts : RETRY.ATTEMPTS;

  /**
   * Perform one request, retrying transient failures.
   *
   * @param {string} url
   * @param {object} request
   * @param {string} [request.method]
   * @param {object} [request.headers]
   * @param {string|Buffer|Uint8Array|object} [request.body] object => JSON
   * @param {AbortSignal} [request.signal]
   * @param {number} [request.timeoutMs]
   * @param {boolean} [request.idempotent] default: GET/HEAD
   * @param {boolean} [request.followRedirects] default true
   * @param {number} [request.maxBytes]
   * @param {'json'|'text'|'buffer'|'none'} [request.parse] default by content-type
   * @param {string} [request.provider] for error attribution
   */
  async function request(url, request = {}) {
    const method = (request.method || 'GET').toUpperCase();
    const idempotent = request.idempotent != null
      ? Boolean(request.idempotent)
      : (method === 'GET' || method === 'HEAD');
    const timeoutMs = Number.isFinite(request.timeoutMs) ? request.timeoutMs : DEFAULT_TIMEOUT_MS;
    const provider = request.provider || null;

    const headers = { ...(request.headers || {}) };
    let body = request.body;
    if (body && typeof body === 'object' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer) && typeof body.pipe !== 'function') {
      body = JSON.stringify(body);
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    }

    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const budget = withTimeout(request.signal, timeoutMs);
      let response = null;
      try {
        response = await fetchImpl(url, {
          method,
          headers,
          body,
          signal: budget.signal,
          redirect: request.followRedirects === false ? 'manual' : 'follow'
        });
      } catch (err) {
        budget.dispose();
        if (request.signal && request.signal.aborted) {
          throw new CloudError(ERROR_CODES.CANCELLED, 'The request was cancelled.', { provider, retryable: false, cause: err });
        }
        if (budget.timedOut()) {
          lastError = new CloudError(ERROR_CODES.NETWORK, 'The provider did not answer in time.', {
            provider, retryable: true, details: { timeoutMs }
          });
        } else {
          lastError = new CloudError(ERROR_CODES.NETWORK, `The provider could not be reached (${redactUrl(url)}).`, {
            provider, retryable: true, cause: err
          });
        }
        if (!idempotent || attempt === attempts) throw lastError;
        const delay = backoffMs(attempt, null);
        log(`cloud: ${provider || 'http'} ${method} ${redactUrl(url)} failed (${lastError.code}); retry ${attempt + 1}/${attempts} in ${delay}ms`);
        await sleep(delay, request.signal);
        continue;
      }

      try {
        if (response.status >= 200 && response.status < 300) {
          const parsed = await parseResponse(response, request, budget);
          budget.dispose();
          return parsed;
        }

        if (response.status >= 300 && response.status < 400) {
          budget.dispose();
          const location = response.headers.get('location');
          if (request.followRedirects === false) {
            return { status: response.status, headers: response.headers, location: location || null, redirected: true };
          }
          throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'The provider redirected unexpectedly.', {
            provider, status: response.status, details: { to: location ? redactUrl(location) : null }
          });
        }

        const error = await errorFromResponse(response, { provider, url, method, budget });
        budget.dispose();
        lastError = error;
        if (!isRetryableStatus(response.status) || !idempotent || attempt === attempts) throw error;
        const delay = backoffMs(attempt, retryAfterMs(response.headers.get('retry-after')));
        log(`cloud: ${provider || 'http'} ${method} ${redactUrl(url)} -> ${response.status} ${error.code}; retry ${attempt + 1}/${attempts} in ${delay}ms`);
        await sleep(delay, request.signal);
      } catch (err) {
        budget.dispose();
        if (err instanceof CloudError) {
          if (err.code === ERROR_CODES.CANCELLED) throw err;
          if (lastError !== err) throw err;
        }
        throw lastError || CloudError.from(err);
      }
    }
    throw lastError || new CloudError(ERROR_CODES.INTERNAL, 'The request failed after every attempt.');
  }

  async function parseResponse(response, request, budget) {
    const parse = request.parse || 'auto';
    if (parse === 'none' || request.method === 'HEAD') {
      return { status: response.status, headers: response.headers, body: null };
    }
    if (parse === 'buffer') {
      return { status: response.status, headers: response.headers, body: await readBounded(response, request.maxBytes || MAX_JSON_BYTES) };
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const wantsText = parse === 'text' || (parse === 'auto' && !contentType.includes('json'));
    if (wantsText) {
      const buffer = await readBounded(response, request.maxBytes || MAX_TEXT_BYTES);
      return { status: response.status, headers: response.headers, text: buffer.toString('utf8'), body: buffer };
    }
    const buffer = await readBounded(response, request.maxBytes || MAX_JSON_BYTES);
    const text = buffer.toString('utf8');
    if (!text) return { status: response.status, headers: response.headers, json: null, text: '', body: buffer };
    try {
      return { status: response.status, headers: response.headers, json: JSON.parse(text), text, body: buffer };
    } catch (err) {
      if (budget && budget.timedOut()) {
        throw new CloudError(ERROR_CODES.NETWORK, 'The provider did not answer in time.', {
          provider: request.provider || null, retryable: true
        });
      }
      throw new CloudError(ERROR_CODES.PROVIDER_UNSUPPORTED, 'The provider answered with something that is not JSON.', {
        provider: request.provider || null,
        details: { snippet: text.slice(0, 160) }
      });
    }
  }

  /**
   * Open a download as a stream, without buffering it.
   *
   * Redirects are *not* followed by default: OneDrive answers with a 302 to a
   * pre-authenticated URL, and following it automatically would carry the
   * `Authorization` header to a host that did not ask for it. The adapter
   * calls `location` with no auth header instead.
   */
  async function stream(url, request = {}) {
    const { signal, timeoutMs = DEFAULT_STREAM_TIMEOUT_MS } = request;
    const budget = withTimeout(signal, timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: request.method || 'GET',
        headers: request.headers || {},
        signal: budget.signal,
        redirect: request.followRedirects === false ? 'manual' : 'follow'
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        // A redirect streaming response is never read. Undici will not reuse a
        // socket whose response body is still open, so a caller that then
        // streams the redirect target (the OneDrive download path) otherwise
        // gets a terminated stream. Release it explicitly.
        if (response.body && typeof response.body.cancel === 'function') {
          await response.body.cancel().catch(() => {});
        }
        if (request.followRedirects !== false && location) {
          // fetch already followed it; a remaining 3xx means it declined to.
          return { status: response.status, redirected: true, location };
        }
        budget.dispose();
        return { status: response.status, redirected: true, location: location || null, headers: response.headers };
      }
      if (!response.ok) {
        const error = await errorFromResponse(response, { provider: request.provider || null, url, method: 'GET', budget });
        budget.dispose();
        throw error;
      }
      const length = Number(response.headers.get('content-length'));
      return {
        status: response.status,
        headers: response.headers,
        stream: response.body,
        length: Number.isFinite(length) && length >= 0 ? length : null,
        etag: response.headers.get('etag') || null,
        lastModified: response.headers.get('last-modified') || null,
        contentType: response.headers.get('content-type') || null,
        // The caller must call this when it is finished, so the timeout timer
        // does not outlive the response on a long download.
        dispose: () => budget.dispose(),
        timedOut: () => budget.timedOut()
      };
    } catch (err) {
      budget.dispose();
      if (err instanceof CloudError) throw err;
      if (signal && signal.aborted) {
        throw new CloudError(ERROR_CODES.CANCELLED, 'The download was cancelled.', { provider: request.provider || null, retryable: false });
      }
      if (budget.timedOut()) {
        throw new CloudError(ERROR_CODES.NETWORK, 'The provider did not start sending the file in time.', {
          provider: request.provider || null, retryable: true
        });
      }
      throw new CloudError(ERROR_CODES.NETWORK, `The download could not be started (${redactUrl(url)}).`, {
        provider: request.provider || null, retryable: true, cause: err
      });
    }
  }

  return { request, stream, redactUrl, redactHeaders };
}

/** Retry statuses. 401/403/404/409/412 are decisions, not weather. */
function isRetryableStatus(status) {
  return [408, 425, 429, 500, 502, 503, 504].includes(status);
}

/**
 * Turn a provider error response into a CloudError with the provider's own
 * message when it gave one, without echoing the request.
 */
async function errorFromResponse(response, context) {
  let message = '';
  let details = null;
  try {
    const raw = await readBounded(response, 64 * 1024);
    const text = raw.toString('utf8');
    if (text) {
      try {
        const json = JSON.parse(text);
        // Every provider puts its message somewhere different; all of these are
        // safe to show because none of them contains the request's token.
        message = json.error_description
          || (json.error && (json.error.message || json.error.summary || json.error))
          || json.message
          || json.error_summary
          || '';
        if (typeof message !== 'string') message = JSON.stringify(message);
        // Keep the provider's own discriminator as a string. Providers put it
        // in different places (Google: error.errors[].reason, Dropbox:
        // error['.tag'], Microsoft: error.code), and a classifier that receives
        // an object or a numeric HTTP code cannot match any of them.
        const errorBody = json.error;
        const providerCode = typeof errorBody === 'string'
          ? errorBody
          : (errorBody && (errorBody.code || errorBody['.tag'])) || json.error_code || null;
        details = {
          providerCode,
          reason: errorBody && Array.isArray(errorBody.errors)
            ? errorBody.errors.slice(0, 5)
            : (errorBody && errorBody['.tag'] ? errorBody['.tag'] : null),
          summary: json.error_summary || null
        };
      } catch (_) {
        message = text.slice(0, 300);
      }
    }
  } catch (_) {
    // A failed body read must not hide the status.
  }
  const code = codeForStatus(response.status, ERROR_CODES.PROVIDER_UNSUPPORTED);
  const fallback = {
    [ERROR_CODES.AUTH_REQUIRED]: 'The account needs to be reconnected.',
    [ERROR_CODES.PERMISSION_DENIED]: 'The provider refused this request for this account.',
    [ERROR_CODES.NOT_FOUND]: 'That item no longer exists at the provider.',
    [ERROR_CODES.RATE_LIMITED]: 'The provider is rate limiting Flipbook. It will retry.',
    [ERROR_CODES.CONFLICT]: 'The item changed at the provider.',
    [ERROR_CODES.QUOTA]: 'The provider reported a storage or request quota problem.'
  }[code] || 'The provider rejected the request.';
  return new CloudError(code, message && message.length > 0 ? message : fallback, {
    status: response.status,
    provider: context.provider || null,
    retryable: isRetryableStatus(response.status),
    details
  });
}

module.exports = {
  createTransport,
  redactUrl,
  redactHeaders,
  retryAfterMs,
  backoffMs,
  readBounded,
  isRetryableStatus,
  SENSITIVE_HEADERS
};
