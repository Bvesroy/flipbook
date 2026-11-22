/* ============================================================================
   Research Librarian: settings.

   One JSON blob in `library_state`, normalised on the way in and on the way out.
   A hand-edited file, a value written by an older build, or a number typed into
   a field cannot put an invalid provider id, a negative budget or a 2-second
   timeout into a background worker.

   Provider selection is by identifier, never by vendor. `auto` means "whatever
   the reader already configured for Flipbook AI": the active provider for fast
   work, the embedding provider for vectors. A Liquid AI endpoint, a Gemini Flash
   endpoint, a local Ollama model and any OpenAI-compatible server are all just
   provider ids in `ai_assistant`, so adding one requires no change here.
   ========================================================================== */

const { SETTINGS_KEY, LIMITS } = require('./contracts');

const AGENT_IDS = Object.freeze([
  'classification',
  'metadata',
  'relationship',
  'recommendation',
  'quality',
  'interest'
]);

const DEFAULTS = Object.freeze({
  enabled: true,
  // Background analysis runs after an import and on the next idle start. The
  // reader never waits for it, and turning it off stops scheduling only — it
  // does not delete anything already learned.
  autoProcess: true,
  processOnImport: true,
  // Remote providers need two independent opt-ins: Flipbook AI's own per-provider
  // consent, and this switch. A library imported before either existed must not
  // start leaving the machine because a feature was updated.
  useRemoteProviders: false,
  requireConsent: true,
  fastProviderId: 'auto',
  fastModel: '',
  deepProviderId: 'auto',
  deepModel: '',
  embedProviderId: 'auto',
  embedModel: '',
  // Escalate a low-confidence classification to the deep tier at most once.
  escalateLowConfidence: true,
  reviewThreshold: 0.55,
  duplicateThreshold: 0.92,
  relationshipFloor: LIMITS.relationshipFloor,
  maxRelationships: LIMITS.maxRelationshipsPerDoc,
  recommendationLimit: LIMITS.maxRecommendations,
  maxConcurrent: 2,
  batchSize: LIMITS.batchSize,
  maxTextChars: LIMITS.maxTextChars,
  timeoutMs: LIMITS.defaultTimeoutMs,
  retries: 1,
  dailyTokenBudget: 1500000,
  dailyCostBudgetUsd: 2,
  interestRefreshHours: 12,
  // Tags and folders are only written when the reader explicitly accepts a
  // proposal. These switches are for a reader who wants the high-confidence ones
  // filled in without a click; they are off by default.
  autoApplyTags: false,
  autoApplyCategories: false,
  enabledAgents: AGENT_IDS.reduce((out, id) => ({ ...out, [id]: true }), {}),
  // Model prices, USD per million tokens. An empty map means "unknown" for a
  // hosted model, and the ledger records a null cost rather than pretending the
  // call was free. Local providers are free and are reported as 0.
  pricing: {}
});

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampInt(value, min, max, fallback) {
  return Math.round(clamp(value, min, max, fallback));
}

function bool(value, fallback) {
  if (value === true || value === false) return value;
  return fallback;
}

function providerId(value) {
  if (value === 'auto') return 'auto';
  if (typeof value !== 'string') return 'auto';
  const clean = value.trim().slice(0, 80);
  return clean || 'auto';
}

function modelId(value) {
  return typeof value === 'string' ? value.trim().slice(0, 160) : '';
}

function pricingMap(value) {
  const out = {};
  if (!value || typeof value !== 'object') return out;
  for (const [model, entry] of Object.entries(value)) {
    if (!model || !entry || typeof entry !== 'object') continue;
    const input = Number(entry.input);
    const output = Number(entry.output);
    if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
    if (input < 0 || output < 0) continue;
    out[String(model).slice(0, 160)] = {
      input: Math.min(1000, input),
      output: Math.min(1000, output)
    };
  }
  return out;
}

function normalizeSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const enabledAgents = {};
  for (const id of AGENT_IDS) {
    enabledAgents[id] = value.enabledAgents && value.enabledAgents[id] === false ? false : true;
  }
  return {
    enabled: bool(value.enabled, DEFAULTS.enabled),
    autoProcess: bool(value.autoProcess, DEFAULTS.autoProcess),
    processOnImport: bool(value.processOnImport, DEFAULTS.processOnImport),
    useRemoteProviders: bool(value.useRemoteProviders, DEFAULTS.useRemoteProviders),
    requireConsent: bool(value.requireConsent, DEFAULTS.requireConsent),
    fastProviderId: providerId(value.fastProviderId),
    fastModel: modelId(value.fastModel),
    deepProviderId: providerId(value.deepProviderId),
    deepModel: modelId(value.deepModel),
    embedProviderId: providerId(value.embedProviderId),
    embedModel: modelId(value.embedModel),
    escalateLowConfidence: bool(value.escalateLowConfidence, DEFAULTS.escalateLowConfidence),
    reviewThreshold: clamp(value.reviewThreshold, 0.05, 0.99, DEFAULTS.reviewThreshold),
    duplicateThreshold: clamp(value.duplicateThreshold, 0.5, 1, DEFAULTS.duplicateThreshold),
    relationshipFloor: clamp(value.relationshipFloor, 0.05, 1, DEFAULTS.relationshipFloor),
    maxRelationships: clampInt(value.maxRelationships, 1, 30, DEFAULTS.maxRelationships),
    recommendationLimit: clampInt(value.recommendationLimit, 1, 40, DEFAULTS.recommendationLimit),
    maxConcurrent: clampInt(value.maxConcurrent, 1, 8, DEFAULTS.maxConcurrent),
    batchSize: clampInt(value.batchSize, 1, 100, DEFAULTS.batchSize),
    maxTextChars: clampInt(value.maxTextChars, 2000, 40000, DEFAULTS.maxTextChars),
    timeoutMs: clampInt(value.timeoutMs, 3000, 180000, DEFAULTS.timeoutMs),
    retries: clampInt(value.retries, 0, 3, DEFAULTS.retries),
    dailyTokenBudget: clampInt(value.dailyTokenBudget, 0, 100000000, DEFAULTS.dailyTokenBudget),
    dailyCostBudgetUsd: clamp(value.dailyCostBudgetUsd, 0, 1000, DEFAULTS.dailyCostBudgetUsd),
    interestRefreshHours: clampInt(value.interestRefreshHours, 1, 720, DEFAULTS.interestRefreshHours),
    autoApplyTags: bool(value.autoApplyTags, DEFAULTS.autoApplyTags),
    autoApplyCategories: bool(value.autoApplyCategories, DEFAULTS.autoApplyCategories),
    enabledAgents,
    pricing: pricingMap(value.pricing)
  };
}

function readSettings(store) {
  let raw = null;
  try {
    const stored = store.getState(SETTINGS_KEY);
    raw = stored ? JSON.parse(stored) : null;
  } catch (err) {
    raw = null;
  }
  return normalizeSettings(raw);
}

function writeSettings(store, current, patch = {}) {
  const merged = normalizeSettings({
    ...current,
    ...patch,
    enabledAgents: { ...current.enabledAgents, ...(patch.enabledAgents || {}) },
    pricing: patch.pricing || current.pricing
  });
  store.setState(SETTINGS_KEY, JSON.stringify(merged));
  return merged;
}

/** What the renderer may know. Provider secrets are never part of this object;
 *  they live in the Keychain and are read only by the provider manager. */
function publicSettings(settings, extra = {}) {
  return {
    ...settings,
    disclosure: require('./contracts').DISCLOSURE,
    agentIds: AGENT_IDS,
    ...extra
  };
}

module.exports = {
  AGENT_IDS,
  DEFAULTS,
  normalizeSettings,
  readSettings,
  writeSettings,
  publicSettings
};
