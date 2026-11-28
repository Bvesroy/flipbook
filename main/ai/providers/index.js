/* ============================================================================
   AIProviderManager.

   Resolves the *active* provider from settings + Keychain and hands the caller a
   live adapter. This is the only place that knows which adapter matches which
   kind, and the only place that touches a credential.

   Changing the model, the endpoint or the provider takes effect on the next
   request: the manager builds adapters per call rather than caching one at start
   up, so a reader can switch from a local Ollama model to a remote endpoint in
   Settings and ask the next question without restarting Flipbook.
   ========================================================================== */

const { AI_ERROR, EMBEDDING_KINDS } = require('../contracts');
const { AIProviderError } = require('./base');
const { createOpenAIProvider } = require('./openai');
const { createOllamaProvider } = require('./ollama');
const { createOpencodeProvider } = require('./opencode');
const { createGeminiProvider } = require('./gemini');
const { providerDescriptor, localOf, embeddingProviderId } = require('../config');

function createProviderManager({
  getSettings,
  credentials,
  fetchImpl = globalThis.fetch,
  logger = () => {},
  spawnImpl = undefined,
  execImpl = undefined
} = {}) {
  const cache = new Map();

  function build(providerId, settings) {
    const p = settings.providers[providerId];
    if (!p) throw new AIProviderError(`There is no provider called “${providerId}”.`, { code: AI_ERROR.NOT_CONFIGURED, providerId });
    if (!p.enabled) throw new AIProviderError(`${p.label} is disabled in Settings.`, { code: AI_ERROR.NOT_CONFIGURED, providerId });
    if (p.kind === 'openai' && !p.baseUrl) {
      throw new AIProviderError(`${p.label} has no base URL. Set one in Settings.`, { code: AI_ERROR.NOT_CONFIGURED, providerId });
    }
    return { config: p, providerId };
  }

  async function keyFor(providerId, config) {
    if (!config.needsKey) return null;
    const key = await credentials.get(providerId);
    if (!key) {
      throw new AIProviderError(
        `No API key is saved for ${config.label}. Add one in Settings → Flipbook AI.`,
        { code: AI_ERROR.NO_CREDENTIAL, providerId }
      );
    }
    return key;
  }

  /**
   * Build a live adapter.
   * @param {string} [providerId] defaults to the active provider
   */
  async function resolve(providerId = null) {
    const settings = getSettings();
    const id = providerId || settings.activeProviderId;
    const key = cacheKey(id, settings);
    if (cache.has(key)) return cache.get(key);

    const { config } = build(id, settings);
    const apiKey = await keyFor(id, config);
    let provider;
    if (config.kind === 'ollama') {
      provider = createOllamaProvider({
        id,
        label: config.label,
        baseUrl: config.baseUrl,
        model: config.model,
        embedModel: config.embedModel,
        fetchImpl
      });
    } else if (config.kind === 'gemini') {
      provider = createGeminiProvider({
        id,
        label: config.label,
        baseUrl: config.baseUrl,
        model: config.model,
        embedModel: config.embedModel,
        apiKey,
        fetchImpl
      });
    } else if (config.kind === 'opencode') {
      provider = createOpencodeProvider({
        id,
        label: config.label,
        baseUrl: config.baseUrl,
        model: config.model,
        transport: config.transport,
        binPath: config.binPath,
        fetchImpl,
        ...(spawnImpl ? { spawnImpl } : {}),
        ...(execImpl ? { execImpl } : {})
      });
    } else {
      provider = createOpenAIProvider({
        id,
        label: config.label,
        baseUrl: config.baseUrl,
        model: config.model,
        embedModel: config.embedModel,
        apiKey,
        // Only a hosted endpoint needs a key; a local server is a valid,
        // keyless OpenAI-compatible target.
        requiresKey: config.needsKey !== false,
        fetchImpl
      });
    }
    // The cache key already encodes every input to the adapter, so an entry can
    // be dropped rather than invalidated carefully.
    cache.set(key, provider);
    return provider;
  }

  function cacheKey(id, settings) {
    const p = settings.providers[id] || {};
    return [id, p.kind, p.baseUrl, p.model, p.embedModel, p.transport, p.binPath].join('|');
  }

  /** The provider used for embeddings while indexing. Falls back to the active
   *  provider when it can embed; returns null when nothing can, and the indexer
   *  then runs keyword-only rather than failing. */
  async function embedder() {
    const settings = getSettings();
    const id = embeddingProviderId(settings);
    if (!id) return null;
    const p = settings.providers[id];
    if (!p || !p.enabled || !(EMBEDDING_KINDS.includes(p.kind) || p.kind === 'gemini')) return null;
    try {
      const provider = await resolve(id);
      return { id, provider, model: p.embedModel || null };
    } catch (err) {
      logger(`embedding provider unavailable: ${err.message}`);
      return null;
    }
  }

  async function list() {
    const settings = getSettings();
    const out = [];
    for (const id of Object.keys(settings.providers)) {
      const info = await credentials.describe(id).catch(() => ({ configured: false, hint: null }));
      const descriptor = providerDescriptor(id, settings, {
        configured: settings.providers[id].needsKey ? info.configured : true,
        hint: info.hint
      });
      if (descriptor) out.push({ ...descriptor, active: id === settings.activeProviderId });
    }
    return out;
  }

  async function describe(id) {
    const settings = getSettings();
    const target = id || settings.activeProviderId;
    const info = await credentials.describe(target).catch(() => ({ configured: false, hint: null }));
    return providerDescriptor(target, settings, {
      configured: settings.providers[target] ? (settings.providers[target].needsKey ? info.configured : true) : false,
      hint: info.hint
    });
  }

  async function test(id = null) {
    let provider;
    try {
      provider = await resolve(id);
    } catch (err) {
      return { ok: false, message: err.message, code: err.code || AI_ERROR.NOT_CONFIGURED };
    }
    const health = await provider.health();
    return {
      ...health,
      providerId: provider.id,
      model: provider.model || null,
      canEmbed: provider.canEmbed,
      privacyNote: provider.privacyNote
    };
  }

  async function models(id = null) {
    try {
      const provider = await resolve(id);
      const list2 = await provider.models();
      return { ok: true, models: Array.isArray(list2) ? list2 : [], providerId: provider.id };
    } catch (err) {
      return { ok: false, models: [], message: err.message, code: err.code || AI_ERROR.NOT_CONFIGURED };
    }
  }

  return { resolve, embedder, list, describe, test, models, localOf, clearCache: () => cache.clear() };
}

module.exports = { createProviderManager };
