/* ============================================================================
   Google Gemini provider.

   Speaks the Gemini REST API (`v1beta`):
     - `models/{model}:generateContent` for non-streaming chat
     - `models/{model}:streamGenerateContent?alt=sse` for streaming chat
     - `models/{embedModel}:embedContent` for embeddings
     - `models` for health / model discovery

   Secrets rule: Gemini's REST API takes `?key=…` in the query string, so every
   network error and response body is passed through `redact` with `[apiKey]`
   before it can leave this module.
   ========================================================================== */

const { AI_ERROR } = require('../contracts');
const {
  AIProviderError,
  postJson,
  postStream,
  getJson,
  sseData,
  isLocalUrl,
  redact
} = require('./base');

const DEFAULT_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_EMBED_MODEL = 'text-embedding-004';

function trimBase(baseUrl) {
  return String(baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
}

function normalizeModelName(model) {
  return String(model || '').trim().replace(/^models\//, '');
}

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : (part && typeof part.text === 'string' ? part.text : '')))
      .filter(Boolean)
      .join('\n');
  }
  if (content == null) return '';
  return String(content);
}

function toGeminiPayload(messages) {
  const systemParts = [];
  const contents = [];

  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg) continue;
    const text = extractText(msg.content);
    if (!text) continue;
    if (msg.role === 'system') {
      systemParts.push({ text });
    } else {
      const role = msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user';
      contents.push({ role, parts: [{ text }] });
    }
  }

  return {
    systemInstruction: systemParts.length > 0 ? { parts: systemParts } : undefined,
    contents
  };
}

function extractCandidateText(json) {
  const candidate = json && Array.isArray(json.candidates) ? json.candidates[0] : null;
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts
    : [];
  return parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
}

function mapUsage(usageMetadata) {
  if (!usageMetadata || typeof usageMetadata !== 'object') return null;
  return {
    promptTokens: usageMetadata.promptTokenCount ?? null,
    completionTokens: usageMetadata.candidatesTokenCount ?? null,
    totalTokens: usageMetadata.totalTokenCount ?? null
  };
}

function createGeminiProvider({
  id = 'gemini',
  label = 'Google Gemini',
  baseUrl = DEFAULT_BASE,
  model = DEFAULT_MODEL,
  embedModel = DEFAULT_EMBED_MODEL,
  apiKey = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 300000,
  temperature = 0.2,
  maxTokens = 1400
} = {}) {
  const base = trimBase(baseUrl);
  const secrets = apiKey ? [apiKey] : [];

  const endpoint = (path) => {
    const sep = path.includes('?') ? '&' : '?';
    return `${base}${path}${sep}key=${encodeURIComponent(apiKey || '')}`;
  };

  function requireKey() {
    if (!apiKey) {
      throw new AIProviderError(
        'No API key is stored for this provider. Add one in Settings → Flipbook AI.',
        { code: AI_ERROR.NO_CREDENTIAL, providerId: id }
      );
    }
  }

  async function chat({
    messages,
    signal = null,
    onDelta = null,
    modelOverride = null,
    temperatureOverride = null,
    maxTokensOverride = null
  } = {}) {
    const requested = normalizeModelName(modelOverride || model);
    if (!requested) {
      throw new AIProviderError('No model is selected for this provider.', {
        code: AI_ERROR.NOT_CONFIGURED,
        providerId: id
      });
    }
    requireKey();

    const { systemInstruction, contents } = toGeminiPayload(messages);
    const body = {
      ...(systemInstruction ? { systemInstruction } : {}),
      contents,
      generationConfig: {
        temperature: Number.isFinite(temperatureOverride) ? temperatureOverride : temperature,
        maxOutputTokens: Number.isFinite(maxTokensOverride) ? maxTokensOverride : maxTokens
      }
    };

    if (typeof onDelta === 'function') {
      const { res, cleanup } = await postStream(
        endpoint(`/models/${encodeURIComponent(requested)}:streamGenerateContent?alt=sse`),
        body,
        { signal, fetchImpl, providerId: id, secrets, timeoutMs }
      );

      let text = '';
      let usage = null;
      try {
        for await (const payload of sseData(res, signal)) {
          if (payload === '[DONE]') break;
          let json;
          try {
            json = JSON.parse(payload);
          } catch (err) {
            continue;
          }
          if (json.error) {
            throw new AIProviderError(
              redact(json.error.message || 'The provider reported an error.', secrets),
              { code: AI_ERROR.PROVIDER_HTTP, providerId: id }
            );
          }
          if (json.usageMetadata) usage = mapUsage(json.usageMetadata);
          const piece = extractCandidateText(json);
          if (piece) {
            text += piece;
            onDelta(piece);
          }
        }
      } finally {
        cleanup();
      }
      return { text, usage, model: requested };
    }

    const { json, cleanup } = await postJson(
      endpoint(`/models/${encodeURIComponent(requested)}:generateContent`),
      body,
      { signal, fetchImpl, providerId: id, secrets, timeoutMs }
    );
    cleanup();
    if (json && json.error) {
      throw new AIProviderError(
        redact(json.error.message || 'The provider reported an error.', secrets),
        { code: AI_ERROR.PROVIDER_HTTP, providerId: id }
      );
    }
    const text = extractCandidateText(json);
    const usage = mapUsage(json && json.usageMetadata);
    return { text, usage, model: requested };
  }

  async function embed({ texts = null, input = null, signal = null, modelOverride = null } = {}) {
    const wanted = normalizeModelName(modelOverride || embedModel || DEFAULT_EMBED_MODEL);
    if (!wanted) {
      throw new AIProviderError('No embedding model is configured for this provider.', {
        code: AI_ERROR.NOT_CONFIGURED,
        providerId: id
      });
    }
    requireKey();

    const rawList = Array.isArray(texts)
      ? texts
      : (Array.isArray(input) ? input : (input != null ? [input] : []));

    const vectors = [];
    for (const item of rawList) {
      const { json, cleanup } = await postJson(
        endpoint(`/models/${encodeURIComponent(wanted)}:embedContent`),
        {
          model: `models/${wanted}`,
          content: { parts: [{ text: String(item).slice(0, 8000) }] }
        },
        { signal, fetchImpl, providerId: id, secrets, timeoutMs }
      );
      cleanup();
      const values = json && json.embedding && Array.isArray(json.embedding.values)
        ? json.embedding.values
        : null;
      if (!values) {
        throw new AIProviderError('The embedding endpoint returned an unexpected shape.', {
          code: AI_ERROR.BAD_RESPONSE,
          providerId: id
        });
      }
      vectors.push(values);
    }

    return {
      vectors,
      model: wanted,
      dimensions: vectors[0] ? vectors[0].length : 0
    };
  }

  async function health() {
    if (!apiKey) {
      return {
        ok: false,
        models: [],
        message: 'No API key is stored for this provider. Add one in Settings → Flipbook AI.',
        code: AI_ERROR.NO_CREDENTIAL,
        local: isLocalUrl(base)
      };
    }
    try {
      const json = await getJson(endpoint('/models'), { fetchImpl, providerId: id, secrets });
      const models = Array.isArray(json && json.models)
        ? json.models.map((m) => normalizeModelName(m && m.name)).filter(Boolean)
        : [];
      return { ok: true, models, message: `Reached ${base}`, local: isLocalUrl(base) };
    } catch (err) {
      return {
        ok: false,
        models: [],
        message: redact(err && err.message ? err.message : 'Unable to reach Gemini.', secrets),
        code: (err && err.code) || AI_ERROR.PROVIDER_UNREACHABLE,
        local: isLocalUrl(base)
      };
    }
  }

  return {
    id,
    kind: 'gemini',
    label,
    baseUrl: base,
    model,
    embedModel,
    local: isLocalUrl(base),
    canStream: true,
    canEmbed: true,
    capabilities: { stream: true, embeddings: true, models: true },
    privacyNote: isLocalUrl(base)
      ? `Runs on this machine at ${base}. Nothing leaves the computer.`
      : `Sends the passages each answer needs to ${base}.`,
    chat,
    embed,
    health,
    test: health,
    models: async () => (await health()).models
  };
}

module.exports = {
  createGeminiProvider,
  AIProviderError,
  redact,
  DEFAULT_BASE,
  DEFAULT_MODEL,
  DEFAULT_EMBED_MODEL
};
