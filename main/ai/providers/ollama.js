/* ============================================================================
   Ollama provider — the local-first path.

   Ollama's native API is not the OpenAI dialect: `/api/chat` streams
   newline-delimited JSON, each line carrying `message.content` and, at the end,
   `done: true`. Embeddings come from `/api/embed` (current) with
   `/api/embeddings` (older, one prompt at a time) as a fallback, because a
   machine running an older Ollama should still be indexable.

   Defaults point at 127.0.0.1 and the model is whatever the reader picks; if the
   server is not running, `health()` says so in one sentence instead of letting a
   chat fail with a stack trace.
   ========================================================================== */

const { AI_ERROR } = require('../contracts');
const { AIProviderError, postJson, postStream, getJson, jsonLines, isLocalUrl, redact, errorFor } = require('./base');

const DEFAULT_BASE = 'http://127.0.0.1:11434';

function createOllamaProvider({
  id = 'ollama',
  label = 'Ollama (local)',
  baseUrl = DEFAULT_BASE,
  model = 'llama3.2',
  embedModel = 'nomic-embed-text',
  fetchImpl = globalThis.fetch,
  timeoutMs = 300000,
  temperature = 0.2
} = {}) {
  const base = String(baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
  const url = (suffix) => `${base}${suffix}`;

  async function chat({ messages, signal = null, onDelta = null, modelOverride = null, maxTokensOverride = null }) {
    const requested = modelOverride || model;
    if (!requested) throw new AIProviderError('No Ollama model is selected.', { code: AI_ERROR.NOT_CONFIGURED, providerId: id });
    const body = {
      model: requested,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true,
      options: { temperature, num_predict: Number.isFinite(maxTokensOverride) ? maxTokensOverride : 1400 }
    };
    let res;
    let cleanup;
    try {
      ({ res, cleanup } = await postStream(url('/api/chat'), body, {
        signal, fetchImpl, providerId: id, timeoutMs
      }));
    } catch (err) {
      if (err && err.code === AI_ERROR.PROVIDER_UNREACHABLE) {
        throw new AIProviderError(
          `Ollama is not reachable at ${baseUrl}. Start it with “ollama serve”, or choose another provider in Settings.`,
          { code: AI_ERROR.PROVIDER_UNREACHABLE, providerId: id, cause: err }
        );
      }
      throw err;
    }
    let text = '';
    let usage = null;
    try {
      for await (const line of jsonLines(res, signal)) {
        let json;
        try {
          json = JSON.parse(line);
        } catch (err) {
          continue;
        }
        if (json.error) {
          throw new AIProviderError(String(json.error), { code: AI_ERROR.PROVIDER_HTTP, providerId: id });
        }
        const piece = json.message && typeof json.message.content === 'string' ? json.message.content : '';
        if (piece) {
          text += piece;
          if (onDelta) onDelta(piece);
        }
        if (json.done) {
          usage = {
            promptTokens: json.prompt_eval_count || null,
            completionTokens: json.eval_count || null
          };
          break;
        }
      }
    } finally {
      cleanup();
    }
    return { text, usage, model: requested };
  }

  async function embed({ texts, signal = null, modelOverride = null }) {
    const wanted = modelOverride || embedModel;
    if (!wanted) throw new AIProviderError('No Ollama embedding model is configured.', { code: AI_ERROR.NOT_CONFIGURED, providerId: id });

    // Current API: one request, many inputs.
    try {
      const { json, cleanup } = await postJson(url('/api/embed'), { model: wanted, input: texts }, {
        signal, fetchImpl, providerId: id
      });
      cleanup();
      if (json && Array.isArray(json.embeddings)) {
        return { vectors: json.embeddings, model: wanted, dimensions: json.embeddings[0] ? json.embeddings[0].length : 0 };
      }
    } catch (err) {
      if (err instanceof AIProviderError && err.status && err.status !== 404) throw err;
      // Older server: fall through to the per-prompt endpoint.
    }

    const vectors = [];
    for (const text of texts) {
      const { json, cleanup } = await postJson(url('/api/embeddings'), { model: wanted, prompt: String(text).slice(0, 8000) }, {
        signal, fetchImpl, providerId: id
      });
      cleanup();
      if (!json || !Array.isArray(json.embedding)) {
        throw new AIProviderError('Ollama returned no embedding vector.', { code: AI_ERROR.BAD_RESPONSE, providerId: id });
      }
      vectors.push(json.embedding);
    }
    return { vectors, model: wanted, dimensions: vectors[0] ? vectors[0].length : 0 };
  }

  async function health() {
    try {
      const json = await getJson(url('/api/tags'), { fetchImpl, providerId: id, timeoutMs: 4000 });
      const models = Array.isArray(json && json.models)
        ? json.models.map((m) => m.name || m.model).filter(Boolean)
        : [];
      return { ok: true, models, message: `Ollama is running at ${base}`, local: true };
    } catch (err) {
      return {
        ok: false,
        models: [],
        message: `Ollama is not reachable at ${base}. Start it with “ollama serve”.`,
        code: err.code || AI_ERROR.PROVIDER_UNREACHABLE,
        local: true
      };
    }
  }

  return {
    id,
    kind: 'ollama',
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

module.exports = { createOllamaProvider, DEFAULT_BASE, errorFor, redact };
