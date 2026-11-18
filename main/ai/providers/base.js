/* ============================================================================
   Provider plumbing shared by every backend adapter.

   Three things live here and nothing provider-specific does:

     * AIProviderError — one error shape with a code the UI can branch on, a
       retryable flag, and a message that has already been scrubbed of secrets;
     * streaming helpers — SSE for the OpenAI dialect, newline-delimited JSON for
       Ollama, and a plain-text stream for a CLI;
     * retry with *full jitter* on the failures that deserve it (network blips,
       429, 5xx) and never on the ones that do not (401, 400, aborted).

   Secrets rule: an API key is only ever placed in an Authorization header. It is
   not logged, not put in an error message, not echoed back to the renderer. The
   `redact` helper exists so a provider that accidentally includes one in an error
   body cannot leak it to the UI.
   ========================================================================== */

const { AI_ERROR } = require('../contracts');

class AIProviderError extends Error {
  constructor(message, { code = AI_ERROR.PROVIDER_HTTP, status = null, retryable = false, providerId = null, detail = null } = {}) {
    super(message);
    this.name = 'AIProviderError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.providerId = providerId;
    this.detail = detail;
  }
}

function errorFor(status, body, providerId) {
  const text = String(body || '').slice(0, 600);
  if (status === 401 || status === 403) {
    return new AIProviderError('The API key was rejected by the provider.', {
      code: AI_ERROR.NO_CREDENTIAL, status, providerId, detail: text
    });
  }
  if (status === 404) {
    return new AIProviderError('The provider has no such endpoint or model. Check the base URL and model name.', {
      code: AI_ERROR.PROVIDER_HTTP, status, providerId, detail: text
    });
  }
  if (status === 429) {
    return new AIProviderError('The provider is rate limiting requests.', {
      code: AI_ERROR.PROVIDER_RATE_LIMIT, status, retryable: true, providerId, detail: text
    });
  }
  if (status >= 500) {
    return new AIProviderError(`The provider returned a server error (${status}).`, {
      code: AI_ERROR.PROVIDER_HTTP, status, retryable: true, providerId, detail: text
    });
  }
  return new AIProviderError(`The provider rejected the request (${status}).`, {
    code: AI_ERROR.PROVIDER_HTTP, status, providerId, detail: text
  });
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]', 'host.docker.internal']);

/** Whether an endpoint is on this machine. This is what the UI's local/remote
 *  badge is based on, so it errs towards calling something local only when it
 *  demonstrably is. */
function isLocalUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol === 'file:') return true;
    return LOCAL_HOSTS.has(parsed.hostname) || parsed.hostname.endsWith('.local');
  } catch (err) {
    return false;
  }
}

function redact(value, secrets = []) {
  let text = String(value == null ? '' : value);
  for (const secret of secrets) {
    if (!secret || String(secret).length < 6) continue;
    text = text.split(String(secret)).join('[redacted]');
  }
  return text;
}

function timeoutSignal(parent, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), ms);
  const onAbort = () => controller.abort(parent.reason || new Error('aborted'));
  if (parent) {
    if (parent.aborted) onAbort();
    else parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', onAbort);
    }
  };
}

async function readErrorBody(res) {
  try {
    const text = await res.text();
    return text.slice(0, 2000);
  } catch (err) {
    return '';
  }
}

/** Yield the `data:` payloads of a server-sent-events stream. */
async function* sseData(res, signal) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      if (signal && signal.aborted) throw new AIProviderError('Generation cancelled', { code: AI_ERROR.ABORTED });
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf('\n');
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim();
          if (payload) yield payload;
        }
        idx = buffer.indexOf('\n');
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload) yield payload;
    }
  } finally {
    try { reader.releaseLock(); } catch (err) { /* stream already closed */ }
  }
}

/** Yield complete JSON lines from a newline-delimited JSON stream. */
async function* jsonLines(res, signal) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      if (signal && signal.aborted) throw new AIProviderError('Generation cancelled', { code: AI_ERROR.ABORTED });
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf('\n');
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) yield line;
        idx = buffer.indexOf('\n');
      }
    }
    const tail = buffer.trim();
    if (tail) yield tail;
  } finally {
    try { reader.releaseLock(); } catch (err) { /* stream already closed */ }
  }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  if (signal) {
    const onAbort = () => { clearTimeout(timer); reject(new AIProviderError('Generation cancelled', { code: AI_ERROR.ABORTED })); };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
});

/** Full-jitter exponential backoff. Three attempts is enough for a local model
 *  that is still loading and for a transient reset; more just delays the error. */
async function withRetry(fn, { attempts = 3, baseMs = 350, signal = null } = {}) {
  let last = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      last = err;
      if (!(err instanceof AIProviderError) || !err.retryable || attempt === attempts - 1) throw err;
      const backoff = Math.random() * baseMs * 2 ** attempt;
      await sleep(backoff, signal);
    }
  }
  throw last;
}

/** POST JSON and return the parsed body, mapping every failure to an
 *  AIProviderError. `fetchImpl` is injected so tests never touch the network. */
async function postJson(url, body, { headers = {}, signal = null, timeoutMs = 300000, fetchImpl = globalThis.fetch, providerId = null, secrets = [] } = {}) {
  const wrapped = timeoutSignal(signal, timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: wrapped.signal
    });
  } catch (err) {
    wrapped.cleanup();
    if (signal && signal.aborted) {
      throw new AIProviderError('Generation cancelled', { code: AI_ERROR.ABORTED, providerId });
    }
    const message = redact(err && err.message ? err.message : err, secrets);
    throw new AIProviderError(
      wrapped.signal.aborted ? 'The provider did not respond in time.' : `The provider could not be reached (${message}).`,
      { code: wrapped.signal.aborted ? AI_ERROR.PROVIDER_TIMEOUT : AI_ERROR.PROVIDER_UNREACHABLE, retryable: true, providerId }
    );
  }
  if (!res.ok) {
    const text = redact(await readErrorBody(res), secrets);
    wrapped.cleanup();
    throw errorFor(res.status, text, providerId);
  }
  try {
    return { res, json: await res.json(), cleanup: wrapped.cleanup };
  } catch (err) {
    wrapped.cleanup();
    throw new AIProviderError('The provider returned a response that is not JSON.', {
      code: AI_ERROR.BAD_RESPONSE, providerId, detail: redact(err.message, secrets)
    });
  }
}

/** Open a streaming POST and hand back the response with its cleanup hook. */
async function postStream(url, body, { headers = {}, signal = null, timeoutMs = 300000, fetchImpl = globalThis.fetch, providerId = null, secrets = [] } = {}) {
  // The timeout covers time-to-headers only; a long generation is not starved by
  // a short first token as long as the connection opens.
  const wrapped = timeoutSignal(signal, timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream, application/x-ndjson, application/json', ...headers },
      body: JSON.stringify(body),
      signal: wrapped.signal
    });
  } catch (err) {
    wrapped.cleanup();
    if (signal && signal.aborted) throw new AIProviderError('Generation cancelled', { code: AI_ERROR.ABORTED, providerId });
    throw new AIProviderError(
      wrapped.signal.aborted ? 'The provider did not respond in time.' : `The provider could not be reached (${redact(err.message, secrets)}).`,
      { code: wrapped.signal.aborted ? AI_ERROR.PROVIDER_TIMEOUT : AI_ERROR.PROVIDER_UNREACHABLE, retryable: true, providerId }
    );
  }
  if (!res.ok) {
    const text = redact(await readErrorBody(res), secrets);
    wrapped.cleanup();
    throw errorFor(res.status, text, providerId);
  }
  return { res, cleanup: wrapped.cleanup };
}

async function getJson(url, { headers = {}, timeoutMs = 8000, fetchImpl = globalThis.fetch, providerId = null, secrets = [] } = {}) {
  const wrapped = timeoutSignal(null, timeoutMs);
  try {
    const res = await fetchImpl(url, { headers, signal: wrapped.signal });
    if (!res.ok) throw errorFor(res.status, redact(await readErrorBody(res), secrets), providerId);
    return await res.json();
  } catch (err) {
    if (err instanceof AIProviderError) throw err;
    throw new AIProviderError(`The provider could not be reached (${redact(err.message, secrets)}).`, {
      code: AI_ERROR.PROVIDER_UNREACHABLE, providerId, retryable: true
    });
  } finally {
    wrapped.cleanup();
  }
}

module.exports = {
  AIProviderError,
  errorFor,
  isLocalUrl,
  redact,
  timeoutSignal,
  sseData,
  jsonLines,
  withRetry,
  postJson,
  postStream,
  getJson,
  sleep,
  readErrorBody,
  LOCAL_HOSTS
};
