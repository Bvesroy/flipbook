/* ============================================================================
   AI assistant settings.

   Secrets are not here. This module holds only what is safe in the store's
   settings table: which provider is active, which model, where the endpoint is,
   how big the context may be, and whether the reader has consented to sending
   excerpts off this machine. API keys live in the Keychain (credentials.js) and
   are never read into this object.

   Every value is normalized on the way in and on the way out. A settings file
   edited by hand, or written by an older build, cannot put a malformed URL or a
   40 000-character context into the prompt builder.
   ========================================================================== */

const { LIMITS, PROVIDER_KINDS, EMBEDDING_KINDS } = require('./contracts');

const ALL_PROVIDER_KINDS = Object.freeze([...new Set([...PROVIDER_KINDS, 'gemini'])]);
const ALL_EMBEDDING_KINDS = Object.freeze([...new Set([...EMBEDDING_KINDS, 'gemini'])]);

const SETTINGS_KEY = 'ai_assistant';

const DEFAULT_SETTINGS = Object.freeze({
  activeProviderId: 'ollama',
  embedProviderId: 'auto',
  streaming: true,
  topK: LIMITS.defaultTopK,
  maxContextChars: LIMITS.defaultContextChars,
  allowExternalKnowledge: false,
  followSources: true,
  shortcut: 'CmdOrCtrl+Shift+A',
  consent: {},
  providers: {
    ollama: {
      kind: 'ollama',
      label: 'Ollama (local)',
      baseUrl: 'http://127.0.0.1:11434',
      model: 'llama3.2',
      embedModel: 'nomic-embed-text',
      enabled: true,
      needsKey: false,
      transport: 'http'
    },
    openai: {
      kind: 'openai',
      label: 'OpenAI-compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      embedModel: 'text-embedding-3-small',
      enabled: true,
      needsKey: true,
      transport: 'http'
    },
    gemini: {
      kind: 'gemini',
      label: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash',
      embedModel: 'text-embedding-004',
      enabled: true,
      needsKey: true,
      transport: 'http'
    },
    opencode: {
      kind: 'opencode',
      label: 'CLI agent',
      baseUrl: 'http://127.0.0.1:4096',
      model: '',
      embedModel: '',
      enabled: true,
      needsKey: false,
      transport: 'auto'
    },
    custom: {
      kind: 'openai',
      label: 'Custom endpoint',
      baseUrl: '',
      model: '',
      embedModel: '',
      enabled: false,
      needsKey: true,
      transport: 'http'
    }
  }
});

function isSafeUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return text.replace(/\/+$/, '');
  } catch (err) {
    return '';
  }
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeProvider(id, raw, preset) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const kind = ALL_PROVIDER_KINDS.includes(value.kind) ? value.kind : preset.kind;
  const transport = value.transport === 'cli' || value.transport === 'http' || value.transport === 'auto'
    ? value.transport
    : (preset.transport || 'http');
  return {
    kind,
    label: typeof value.label === 'string' && value.label.trim() ? value.label.trim().slice(0, 60) : preset.label,
    baseUrl: value.baseUrl === '' ? '' : (isSafeUrl(value.baseUrl) || preset.baseUrl),
    model: typeof value.model === 'string' ? value.model.trim().slice(0, 120) : preset.model,
    embedModel: typeof value.embedModel === 'string' ? value.embedModel.trim().slice(0, 120) : preset.embedModel,
    enabled: value.enabled !== false,
    needsKey: (kind === 'openai' || kind === 'gemini') ? value.needsKey !== false : false,
    transport,
    binPath: typeof value.binPath === 'string' ? value.binPath : ''
  };
}

function normalizeSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const providers = {};
  for (const [id, preset] of Object.entries(DEFAULT_SETTINGS.providers)) {
    providers[id] = normalizeProvider(id, value.providers && value.providers[id], preset);
  }
  const providerIds = Object.keys(providers).filter((id) => providers[id].enabled);
  const activeProviderId = providers[value.activeProviderId] ? value.activeProviderId : (providerIds[0] || 'ollama');
  const active = providers[activeProviderId];
  const embedProviderId = value.embedProviderId === 'auto' || (providers[value.embedProviderId] && ALL_EMBEDDING_KINDS.includes(providers[value.embedProviderId].kind))
    ? value.embedProviderId || 'auto'
    : 'auto';

  const consent = {};
  if (value.consent && typeof value.consent === 'object') {
    for (const [id, entry] of Object.entries(value.consent)) {
      if (!providers[id]) continue;
      if (entry === true) consent[id] = { approved: true, approvedAt: null };
      else if (entry && typeof entry === 'object') {
        consent[id] = { approved: entry.approved === true, approvedAt: typeof entry.approvedAt === 'string' ? entry.approvedAt : null };
      }
    }
  }

  return {
    activeProviderId,
    embedProviderId,
    streaming: value.streaming !== false,
    topK: clampInt(value.topK, 3, LIMITS.maxTopK, LIMITS.defaultTopK),
    maxContextChars: clampInt(value.maxContextChars, 3000, LIMITS.maxContextChars, LIMITS.defaultContextChars),
    allowExternalKnowledge: value.allowExternalKnowledge === true,
    followSources: value.followSources !== false,
    shortcut: typeof value.shortcut === 'string' && value.shortcut.trim() ? value.shortcut.trim().slice(0, 60) : DEFAULT_SETTINGS.shortcut,
    consent,
    providers,
    active: active || null
  };
}

function loadSettings(store) {
  let raw = null;
  try {
    const stored = store.getState(SETTINGS_KEY);
    if (stored) raw = JSON.parse(stored);
  } catch (err) {
    raw = null;
  }
  return normalizeSettings(raw);
}

function saveSettings(store, patch) {
  const current = loadSettings(store);
  const merged = normalizeSettings({
    ...current,
    ...patch,
    providers: { ...current.providers, ...(patch && patch.providers ? patch.providers : {}) },
    consent: { ...current.consent, ...(patch && patch.consent ? patch.consent : {}) }
  });
  store.setState(SETTINGS_KEY, JSON.stringify({
    activeProviderId: merged.activeProviderId,
    embedProviderId: merged.embedProviderId,
    streaming: merged.streaming,
    topK: merged.topK,
    maxContextChars: merged.maxContextChars,
    allowExternalKnowledge: merged.allowExternalKnowledge,
    followSources: merged.followSources,
    shortcut: merged.shortcut,
    consent: merged.consent,
    providers: merged.providers
  }));
  return merged;
}

/** The provider that should produce embeddings for indexing. "auto" means the
 *  active provider when it can embed, otherwise any enabled provider that can. */
function embeddingProviderId(settings) {
  if (settings.embedProviderId && settings.embedProviderId !== 'auto') return settings.embedProviderId;
  const active = settings.providers[settings.activeProviderId];
  if (active && ALL_EMBEDDING_KINDS.includes(active.kind) && active.enabled) return settings.activeProviderId;
  for (const [id, p] of Object.entries(settings.providers)) {
    if (p.enabled && ALL_EMBEDDING_KINDS.includes(p.kind)) return id;
  }
  return null;
}

/** What the renderer is allowed to know about a provider. No secrets. */
function providerDescriptor(id, settings, { configured = false, hint = null } = {}) {
  const p = settings.providers[id];
  if (!p) return null;
  const canEmbed = ALL_EMBEDDING_KINDS.includes(p.kind);
  return {
    id,
    kind: p.kind,
    label: p.label,
    baseUrl: p.baseUrl,
    model: p.model,
    embedModel: p.embedModel,
    transport: p.transport,
    enabled: p.enabled,
    needsKey: p.needsKey,
    canEmbed,
    canStream: p.kind !== 'opencode' || p.transport !== 'http',
    configured,
    hint,
    local: localOf(p),
    consent: settings.consent[id] || { approved: false, approvedAt: null }
  };
}

function localOf(provider) {
  const url = String(provider.baseUrl || '');
  try {
    const host = new URL(url).hostname;
    return ['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0', 'host.docker.internal'].includes(host) || host.endsWith('.local');
  } catch (err) {
    return provider.kind === 'ollama' && !url;
  }
}

module.exports = {
  SETTINGS_KEY,
  DEFAULT_SETTINGS,
  normalizeSettings,
  loadSettings,
  saveSettings,
  embeddingProviderId,
  providerDescriptor,
  isSafeUrl,
  localOf
};
