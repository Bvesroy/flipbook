/* ============================================================================
   OpenAI-compatible provider.

   One adapter for the whole family: OpenAI itself, OpenRouter, Groq, LM Studio,
   llama.cpp's `--server`, vLLM, LocalAI, and anything else exposing
   `/chat/completions` and `/embeddings`. The dialect is stable enough that the
   only per-host differences are the base URL, the model name and whether a key
   is required at all.

   Streaming is server-sent events: `data: {"choices":[{"delta":{"content":"…"}}]}`.
   A `data: [DONE]` sentinel ends the stream, and a provider that closes the
   connection without one is treated as finished rather than as an error.
   ========================================================================== */

const { AI_ERROR } = require('../contracts');
const { AIProviderError, postJson, postStream, getJson, sseData, isLocalUrl, redact } = require('./base');

function trimBase(baseUrl) {
  return String(baseUrl || '').replace(/\/+$/, '');
}

function createOpenAIProvider({
  id = 'openai',
  label = 'OpenAI-compatible',
  baseUrl,
  model,
  embedModel,
  apiKey = null,
  // A local server (LM Studio, llama.cpp, vLLM) needs no key; a hosted endpoint
  // does, and being told so before the request is better than a 401.
  requiresKey = true,
  fetchImpl = globalThis.fetch,
  timeoutMs = 300000,
  temperature = 0.2,
  maxTokens = 1400
} = {}) {
  const base = trimBase(baseUrl);
  if (!base) throw new AIProviderError('No base URL is configured for this provider.', { code: AI_ERROR.NOT_CONFIGURED, providerId: id });

  const secrets = apiKey ? [apiKey] : [];
  const headers = () => {
    const h = {};
    if (apiKey) h.authorization = `Bearer ${apiKey}`;
    return h;
  };
  const url = (suffix) => `${base}${suffix}`;

  async function chat({ messages, signal = null, onDelta = null, modelOverride = null, temperatureOverride = null, maxTokensOverride = null }) {
    const requested = modelOverride || model;
    if (!requested) throw new AIProviderError('No model is selected for this provider.', { code: AI_ERROR.NOT_CONFIGURED, providerId: id });
    // Checked before the request so the reader is told what to fix. A missing key
    // is not a rejected key, and the two messages point at different actions.
    if (!apiKey && requiresKey) {
      throw new AIProviderError(
        'No API key is stored for this provider. Add one in Settings → Flipbook AI.',
        { code: AI_ERROR.NO_CREDENTIAL, providerId: id }
      );
    }
    const body = {
      model: requested,
      messages,
      stream: true,
      temperature: Number.isFinite(temperatureOverride) ? temperatureOverride : temperature,
      max_tokens: Number.isFinite(maxTokensOverride) ? maxTokensOverride : maxTokens
    };
    const { res, cleanup } = await postStream(url('/chat/completions'), body, {
      headers: headers(), signal, fetchImpl, providerId: id, secrets, timeoutMs
    });

    let text = '';
    let usage = null;
    try {
      for await (const payload of sseData(res, signal)) {
        if (payload === '[DONE]') break;
        let json;
        try {
          json = JSON.parse(payload);
        } catch (err) {
          continue; // keep-alive or a comment line
        }
        if (json.error) {
          throw new AIProviderError(redact(json.error.message || 'The provider reported an error.', secrets), {
            code: AI_ERROR.PROVIDER_HTTP, providerId: id
          });
        }
        if (json.usage) usage = json.usage;
        const choice = json.choices && json.choices[0];
        const delta = choice && (choice.delta || choice.message);
        const piece = delta && typeof delta.content === 'string' ? delta.content : '';
        if (piece) {
          text += piece;
          if (onDelta) onDelta(piece);
        }
      }
    } finally {
      cleanup();
    }
    return { text, usage, model: requested };
  }

  async function embed({ texts, signal = null, modelOverride = null }) {
    const wanted = modelOverride || embedModel;
    if (!wanted) throw new AIProviderError('No embedding model is configured for this provider.', { code: AI_ERROR.NOT_CONFIGURED, providerId: id });
    const input = texts.map((t) => String(t).slice(0, 8000));
    const { json, cleanup } = await postJson(url('/embeddings'), { model: wanted, input }, {
      headers: headers(), signal, fetchImpl, providerId: id, secrets
    });
    cleanup();
    if (!json || !Array.isArray(json.data)) {
      throw new AIProviderError('The embedding endpoint returned an unexpected shape.', { code: AI_ERROR.BAD_RESPONSE, providerId: id });
    }
    const vectors = json.data
      .slice()
      .sort((a, b) => (a.index || 0) - (b.index || 0))
      .map((row) => row.embedding);
    return { vectors, model: wanted, dimensions: vectors[0] ? vectors[0].length : 0 };
  }

  async function health() {
    try {
      const json = await getJson(url('/models'), { headers: headers(), fetchImpl, providerId: id, secrets });
      const models = Array.isArray(json && json.data)
        ? json.data.map((m) => m.id || m.name).filter(Boolean)
        : [];
      return { ok: true, models, message: `Reached ${base}`, local: isLocalUrl(base) };
    } catch (err) {
      return { ok: false, models: [], message: err.message, code: err.code || AI_ERROR.PROVIDER_UNREACHABLE, local: isLocalUrl(base) };
    }
  }

  return {
    id,
    kind: 'openai',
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
    models: async () => (await health()).models
  };
}

module.exports = { createOpenAIProvider, trimBase };
