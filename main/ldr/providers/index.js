/* ============================================================================
   Local Deep Research bridge — LLM provider registry.

   A single CommonJS module: five wire adapters (Ollama native, three OpenAI
   dialects, Anthropic messages) plus a deterministic offline summariser so the
   research strategies still produce an honest result with no model installed.

   Design rules:
     * Node built-ins + fetch only. No SDKs, no new dependencies.
     * Credentials are read from `provider-config` and never logged, returned,
       or embedded in a descriptor. Every log/error string passes through
       `redact()` and URLs are stripped of query/fragment.
     * Nothing throws across `complete()`: every path returns the success or
       failure envelope defined in docs/ldr-integration.md.
     * Offline output is labelled in three places (provider id, model id, and a
       text prefix) so a caller can never mistake it for model output.
   ========================================================================== */

'use strict';

const DEFAULT_TIMEOUT_MS = 60000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 300000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_MESSAGES = 32;
const MAX_MESSAGE_CHARS = 12000;
const MAX_INPUT_CHARS = 120000;
const MAX_SUMMARY_SENTENCES = 3;
const MAX_SUMMARY_CHARS = 600;
const DETERMINISTIC_MODEL = 'extractive-offline-v1';
const OFFLINE_LABEL = '[Deterministic offline summary — no LLM configured]';
const ANTHROPIC_VERSION = '2023-06-01';
const BAD_REQUEST_STATUSES = new Set([400, 401, 403, 404, 405, 409, 422]);

const PROVIDERS = Object.freeze([
  Object.freeze({ id: 'ollama', label: 'Ollama', kind: 'local', requiresKey: false, defaultBaseUrl: 'http://127.0.0.1:11434', models: Object.freeze([]) }),
  Object.freeze({ id: 'lmstudio', label: 'LM Studio', kind: 'local', requiresKey: false, defaultBaseUrl: 'http://127.0.0.1:1234/v1', models: Object.freeze([]) }),
  Object.freeze({ id: 'llamacpp', label: 'llama.cpp server', kind: 'local', requiresKey: false, defaultBaseUrl: 'http://127.0.0.1:8080/v1', models: Object.freeze([]) }),
  Object.freeze({ id: 'openai-compatible', label: 'OpenAI-compatible', kind: 'cloud', requiresKey: true, defaultBaseUrl: 'https://api.openai.com/v1', models: Object.freeze([]) }),
  Object.freeze({ id: 'anthropic-compatible', label: 'Anthropic-compatible', kind: 'cloud', requiresKey: true, defaultBaseUrl: 'https://api.anthropic.com/v1', models: Object.freeze([]) }),
  Object.freeze({ id: 'deterministic', label: 'Deterministic offline summary', kind: 'local', requiresKey: false, defaultBaseUrl: '', models: Object.freeze([]) })
]);

const ALIASES = Object.freeze({
  'lm-studio': 'lmstudio',
  'lm_studio': 'lmstudio',
  'llama-cpp': 'llamacpp',
  'llama_cpp': 'llamacpp',
  openai: 'openai-compatible',
  anthropic: 'anthropic-compatible',
  offline: 'deterministic',
  none: 'deterministic'
});

const STOPWORDS = new Set(('a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my no not of on or our she so than that the their them then there these they this to was we were what when where which who why will with would you your').split(' '));

/* ------------------------------------------------------------------ helpers */

function failure(error, code) {
  return { ok: false, error: String(error || 'The request failed.'), code: code === 'invalid' ? 'invalid' : 'unavailable' };
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function boolish(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  return !/^(false|0|no|off)$/i.test(String(value).trim());
}

/** Last line of defence: remove keys from anything that could reach a log. */
function redact(text, secrets = []) {
  let out = String(text == null ? '' : text);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  return out
    .replace(/(Bearer\s+)[^\s"',}]+/gi, '$1[redacted]')
    .replace(/(x-api-key\s*[:=]\s*)[^\s"',}]+/gi, '$1[redacted]')
    .replace(/\b(sk|rk)-[A-Za-z0-9_-]{6,}/g, '$1-[redacted]');
}

function makeLogger(log, secrets = []) {
  return (message) => {
    try {
      log(redact(message, secrets));
    } catch (_) {
      /* a throwing logger must never break a provider call */
    }
  };
}

/**
 * Accept both flat dotted keys (`config.get('provider-config.ollama.model')`)
 * and one nested object (`config.get('provider-config')`). A missing or
 * throwing config.get simply yields the fallback: LDR must boot keyless.
 */
function makeConfigReader(config) {
  const source = config && typeof config === 'object' ? config : {};
  const getter = typeof source.get === 'function' ? (key) => source.get(key) : null;

  function raw(key) {
    try {
      if (getter) return getter(key);
    } catch (_) {
      return undefined;
    }
    return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
  }

  return function read(keyPath, fallback) {
    const direct = raw(keyPath);
    if (direct !== undefined && direct !== null && direct !== '') return direct;
    const parts = String(keyPath).split('.');
    let node = raw(parts[0]);
    for (let i = 1; i < parts.length && node && typeof node === 'object'; i += 1) {
      node = node[parts[i]];
    }
    if (node !== undefined && node !== null && node !== '') return node;
    return fallback;
  };
}

function normalizeBase(value, fallback) {
  const candidate = String(value == null || value === '' ? fallback : value).trim();
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch (_) {
    return null;
  }
}

function descriptorFor(id) {
  const canonical = ALIASES[id] || id;
  return PROVIDERS.find((p) => p.id === canonical) || null;
}

function publicDescriptor(descriptor) {
  return {
    id: descriptor.id,
    label: descriptor.label,
    kind: descriptor.kind,
    requiresKey: descriptor.requiresKey,
    defaultBaseUrl: descriptor.defaultBaseUrl,
    models: []
  };
}

function normalizeMessages(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw Object.assign(new Error('messages must be a non-empty array of { role, content } objects.'), { code: 'invalid' });
  }
  const out = [];
  let total = 0;
  for (const message of raw.slice(-MAX_MESSAGES)) {
    if (!message || typeof message !== 'object') continue;
    let content = message.content;
    if (Array.isArray(content)) {
      content = content.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('\n');
    }
    content = String(content == null ? '' : content).replace(/\u0000/g, '').trim().slice(0, MAX_MESSAGE_CHARS);
    if (!content) continue;
    const role = message.role === 'system' || message.role === 'assistant' ? message.role : 'user';
    total += content.length;
    if (total > MAX_INPUT_CHARS) break;
    out.push({ role, content });
  }
  if (!out.length) {
    throw Object.assign(new Error('messages must contain at least one non-empty content value.'), { code: 'invalid' });
  }
  return out;
}

function normalizeUsage(raw, promptFallback = 0, completionFallback = 0) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const first = (...names) => {
    for (const name of names) {
      const value = source[name];
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
    return undefined;
  };
  const promptTokens = first('promptTokens', 'prompt_tokens', 'input_tokens', 'inputTokens') ?? promptFallback;
  const completionTokens = first('completionTokens', 'completion_tokens', 'output_tokens', 'outputTokens') ?? completionFallback;
  const statedTotal = first('totalTokens', 'total_tokens', 'total_tokens_analytics');
  return {
    promptTokens,
    completionTokens,
    totalTokens: statedTotal === undefined ? promptTokens + completionTokens : statedTotal
  };
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

/* ------------------------------------------------------- deterministic mode */

/** Frequency-ranked extractive summary: bounded, offline, never invented. */
function extractiveSummary(messages) {
  const conversational = messages.filter((m) => m.role !== 'system').map((m) => m.content).join(' ').trim();
  const source = (conversational || messages.map((m) => m.content).join(' ')).replace(/\s+/g, ' ').trim();
  if (!source) return 'No text was supplied to summarise.';

  const sentences = source
    .split(/(?:[.!?]+\s+|\n+)/)
    .map((part) => part.trim())
    .filter((part) => part.length > 2);
  if (!sentences.length) sentences.push(source);

  const words = (text) => String(text).toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) || [];
  const frequency = new Map();
  for (const word of words(source)) {
    if (word.length < 3 || STOPWORDS.has(word)) continue;
    frequency.set(word, (frequency.get(word) || 0) + 1);
  }

  const ranked = sentences
    .map((sentence, index) => {
      const score = words(sentence).reduce((sum, word) => sum + (frequency.get(word) || 0), 0) / Math.sqrt(sentence.length);
      return { sentence, index, score };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index);

  let summary = ranked.slice(0, MAX_SUMMARY_SENTENCES)
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.sentence)
    .join('. ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!summary) summary = source.slice(0, MAX_SUMMARY_CHARS);
  if (summary.length > MAX_SUMMARY_CHARS - OFFLINE_LABEL.length - 1) {
    summary = summary.slice(0, MAX_SUMMARY_CHARS - OFFLINE_LABEL.length - 2).replace(/\s+\S*$/, '') + '…';
  }
  if (!/[.!?…]$/.test(summary)) summary += '.';
  return `${OFFLINE_LABEL} ${summary}`.slice(0, MAX_SUMMARY_CHARS);
}

function deterministicResult(messages) {
  const input = messages.map((m) => m.content).join(' ');
  const text = extractiveSummary(messages);
  return {
    ok: true,
    text,
    usage: normalizeUsage(null, estimateTokens(input), estimateTokens(text)),
    provider: 'deterministic',
    model: DETERMINISTIC_MODEL,
    offline: true,
    label: 'Deterministic offline summary (no LLM configured)'
  };
}

/* ---------------------------------------------------------- network plumbing */

/** Read the whole body while enforcing a hard byte cap as chunks arrive. */
async function readBounded(res, maxBytes) {
  if (res && res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength || value.length || 0;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch (_) { /* already closed */ }
          throw Object.assign(new Error(`Provider response exceeded ${maxBytes} bytes.`), { code: 'unavailable' });
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      try { reader.releaseLock(); } catch (_) { /* already released */ }
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = res && typeof res.text === 'function' ? await res.text() : '';
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw Object.assign(new Error(`Provider response exceeded ${maxBytes} bytes.`), { code: 'unavailable' });
  }
  return text;
}

/** Combine the caller's cancellation with our own timeout, without leaking a timer. */
function withDeadline(signal, timeoutMs) {
  const controller = new AbortController();
  let timer = null;
  let timedOut = false;
  const onAbort = () => {
    try { controller.abort(signal && signal.reason !== undefined ? signal.reason : undefined); } catch (_) { /* noop */ }
  };
  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      try { controller.abort(new Error('timeout')); } catch (_) { /* noop */ }
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup() {
      if (timer) clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
    }
  };
}

function providerErrorMessage(text, secrets) {
  try {
    const json = JSON.parse(text);
    const candidate = json && (json.error || json.message || json.detail);
    if (typeof candidate === 'string') return redact(candidate, secrets).slice(0, 200);
    if (candidate && typeof candidate === 'object' && typeof candidate.message === 'string') {
      return redact(candidate.message, secrets).slice(0, 200);
    }
  } catch (_) {
    /* never echo an unparsable body: it may contain a credential */
  }
  return '';
}

async function postJson(url, body, options) {
  const { fetchImpl, headers = {}, timeoutMs, maxBytes, signal, secrets = [] } = options;
  const deadline = withDeadline(signal, timeoutMs);
  try {
    if (typeof fetchImpl !== 'function') {
      throw Object.assign(new Error('No fetch implementation is available.'), { code: 'unavailable' });
    }
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json; charset=utf-8' }, headers),
      body: JSON.stringify(body),
      signal: deadline.signal
    });
    const text = await readBounded(res, maxBytes);
    if (!res || !res.ok) {
      const status = res && res.status ? res.status : 0;
      const detail = providerErrorMessage(text, secrets);
      throw Object.assign(
        new Error(detail || `Provider returned HTTP ${status || 'an unknown status'}.`),
        { code: BAD_REQUEST_STATUSES.has(status) ? 'invalid' : 'unavailable', status }
      );
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      throw Object.assign(new Error('Provider returned a non-JSON response.'), { code: 'unavailable' });
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      throw Object.assign(new Error('Provider returned an unexpected response shape.'), { code: 'unavailable' });
    }
    if (json.error) {
      const detail = providerErrorMessage(text, secrets);
      throw Object.assign(new Error(detail || 'The provider reported an error.'), { code: 'unavailable' });
    }
    return json;
  } catch (err) {
    if (deadline.timedOut()) {
      throw Object.assign(new Error(`Provider timed out after ${timeoutMs} ms.`), { code: 'unavailable' });
    }
    if ((err && err.name === 'AbortError') || (signal && signal.aborted)) {
      throw Object.assign(new Error('The request was cancelled.'), { code: 'unavailable' });
    }
    if (err && err.code) throw err;
    throw Object.assign(new Error(`Could not reach the provider: ${redact(err && err.message, secrets)}`), { code: 'unavailable' });
  } finally {
    deadline.cleanup();
  }
}

function textFromParts(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part.text === 'string') return part.text;
      if (part && part.type === 'text' && typeof part.content === 'string') return part.content;
      return '';
    }).join('');
  }
  return '';
}

function contentText(json, dialect) {
  if (dialect === 'ollama') return textFromParts(json.message && json.message.content);
  if (dialect === 'anthropic') {
    return (Array.isArray(json.content) ? json.content : [])
      .filter((block) => block && block.type === 'text')
      .map((block) => typeof block.text === 'string' ? block.text : '')
      .join('');
  }
  const choice = Array.isArray(json.choices) ? json.choices[0] : null;
  if (!choice) return '';
  return textFromParts(choice.message && choice.message.content) || textFromParts(choice.text);
}

/* ------------------------------------------------------------------ registry */

function createProviderRegistry({ config = {}, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const read = makeConfigReader(config);

  function settingsFor(id) {
    const bag = read('provider-config', {});
    const root = bag && typeof bag === 'object' && !Array.isArray(bag) ? bag : {};
    const own = root[id] && typeof root[id] === 'object' && !Array.isArray(root[id]) ? root[id] : {};
    const keyBag = read('provider-config.apiKeys', {});

    function field(names, fallback) {
      for (const name of names) {
        const dotted = read(`provider-config.${id}.${name}`);
        if (dotted !== undefined && dotted !== null && dotted !== '') return dotted;
        if (own[name] !== undefined && own[name] !== null && own[name] !== '') return own[name];
      }
      return fallback;
    }

    const apiKeyBagValue = keyBag && typeof keyBag === 'object' && !Array.isArray(keyBag) ? keyBag[id] : undefined;
    return {
      apiKey: String(field(['apiKey', 'apikey', 'key', 'token'], apiKeyBagValue) || ''),
      baseUrl: field(['baseUrl', 'baseURL', 'url', 'endpoint'], undefined),
      model: String(field(['model', 'chatModel', 'defaultModel'], read('provider-config.defaultModel', '')) || ''),
      timeoutMs: clampNumber(field(['timeoutMs', 'timeout'], DEFAULT_TIMEOUT_MS), MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
      maxBytes: clampNumber(field(['maxResponseBytes', 'maxBytes'], MAX_RESPONSE_BYTES), 1024, 16 * 1024 * 1024, MAX_RESPONSE_BYTES),
      requiresKeyOverride: field(['requiresKey', 'needsKey'], undefined)
    };
  }

  function list() {
    return PROVIDERS.map(publicDescriptor);
  }

  function resolve(id) {
    const descriptor = descriptorFor(String(id == null ? '' : id).trim().toLowerCase());
    return descriptor ? publicDescriptor(descriptor) : null;
  }

  async function complete(params = {}) {
    let messages;
    try {
      messages = normalizeMessages(params && params.messages);
    } catch (err) {
      return failure(err && err.message, err && err.code === 'invalid' ? 'invalid' : 'invalid');
    }

    const requestedId = String(!params || params.provider == null ? '' : params.provider).trim().toLowerCase();
    let id = requestedId || 'deterministic';
    const descriptor = descriptorFor(id);
    if (!descriptor) {
      return failure(`Unknown provider "${requestedId}". Available: ${PROVIDERS.map((p) => p.id).join(', ')}.`, 'unavailable');
    }
    // Canonicalise before any config lookup: `anthropic` and `anthropic-compatible`
    // must read the same provider-config keys and report the same provider id.
    id = descriptor.id;
    if (id === 'deterministic') return deterministicResult(messages);

    const settings = settingsFor(id);
    const secrets = settings.apiKey ? [settings.apiKey] : [];
    const safeLog = makeLogger(log, secrets);
    const model = String(params && params.model ? params.model : settings.model || '').trim();

    // The offline provider exists so an unconfigured install still works. When
    // no model is configured at all, degrade honestly and say so in the result.
    if (!model) {
      safeLog(`provider ${id}: no model configured; returning deterministic offline summary`);
      return deterministicResult(messages);
    }

    const requiresKey = descriptor.requiresKey && boolish(settings.requiresKeyOverride, true);
    if (requiresKey && !settings.apiKey) {
      return failure(`${descriptor.label} needs an API key. Set provider-config.${id}.apiKey.`, 'invalid');
    }

    const baseUrl = normalizeBase(settings.baseUrl, descriptor.defaultBaseUrl);
    if (!baseUrl) {
      return failure(`${descriptor.label} has an invalid base URL.`, 'invalid');
    }

    const maxTokens = Math.round(clampNumber(params && params.maxTokens, 1, 8192, 1024));
    const temperature = clampNumber(params && params.temperature, 0, 2, 0.2);
    const request = { timeoutMs: settings.timeoutMs, maxBytes: settings.maxBytes, signal: params && params.signal, secrets, fetchImpl };

    let url;
    let body;
    let headers = {};
    let dialect;

    if (id === 'ollama') {
      dialect = 'ollama';
      url = `${baseUrl}/api/chat`;
      body = {
        model,
        messages,
        stream: false,
        options: { temperature, num_predict: maxTokens }
      };
    } else if (id === 'anthropic-compatible') {
      dialect = 'anthropic';
      url = `${baseUrl}/messages`;
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      headers = {
        'x-api-key': settings.apiKey,
        'anthropic-version': ANTHROPIC_VERSION
      };
      body = {
        model,
        max_tokens: maxTokens,
        temperature,
        messages: messages.filter((m) => m.role !== 'system'),
        ...(system ? { system } : {})
      };
    } else {
      dialect = 'openai';
      url = `${baseUrl}/chat/completions`;
      if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`;
      body = { model, messages, temperature, max_tokens: maxTokens, stream: false };
    }

    try {
      const json = await postJson(url, body, Object.assign(request, { headers }));
      const text = contentText(json, dialect);
      if (!text || !text.trim()) {
        return failure(`${descriptor.label} returned an empty response.`, 'unavailable');
      }
      const usage = dialect === 'ollama'
        ? normalizeUsage(null, json.prompt_eval_count, json.eval_count)
        : normalizeUsage(json.usage);
      return {
        ok: true,
        text,
        usage,
        provider: id,
        model: String(json.model || model)
      };
    } catch (err) {
      const code = err && err.code === 'invalid' ? 'invalid' : 'unavailable';
      safeLog(`provider ${id} request failed (${code}): ${err && err.message ? err.message : 'unknown error'}`);
      return failure(err && err.message, code);
    }
  }

  return { list, resolve, complete };
}

module.exports = { createProviderRegistry, PROVIDERS, PROVIDER_IDS: PROVIDERS.map((p) => p.id) };
