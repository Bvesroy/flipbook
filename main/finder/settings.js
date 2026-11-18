/* ============================================================================
   PDF Finder: user settings.

   Two halves with different homes, on purpose:

     - behaviour (concurrency, timeouts, enabled sources, priorities, modes,
       destination, retry counts) is ordinary preference data and lives in the
       library's `library_state` table;
     - secrets (API keys, proxy URL) live in the Keychain, and this file only
       records *whether* one is set.

   Every numeric value is clamped on read as well as on write, because a
   settings row is not a trusted input: an out-of-range value must degrade to
   the documented default, not to a negative timeout.
   ========================================================================== */

const path = require('node:path');
const { DEFAULTS, LIMITS, PROVIDERS, SETTINGS_KEY } = require('./constants');
const { validateProxyUrl, validateEmail, ACCOUNTS } = require('./credentials');

function clamp(value, { min, max }, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function coerceBoolean(value, fallback) {
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

/** Keep only known provider ids, in the documented order, without duplicates. */
function coerceSources(value) {
  if (!Array.isArray(value)) return DEFAULTS.enabledSources.slice();
  const wanted = new Set(value.map((v) => String(v)));
  const kept = PROVIDERS.filter((id) => wanted.has(id));
  return kept.length ? kept : DEFAULTS.enabledSources.slice();
}

/** Priorities are integers inside a sane band; unknown providers are dropped. */
function coercePriorities(value) {
  const out = { ...DEFAULTS.priorities };
  if (!value || typeof value !== 'object') return out;
  for (const id of PROVIDERS) {
    const candidate = Number(value[id]);
    if (Number.isFinite(candidate)) out[id] = Math.min(200, Math.max(1, Math.round(candidate)));
  }
  return out;
}

/** A destination must be absolute; a relative path would land in the bundle. */
function coerceDownloadDir(value, fallback) {
  const text = String(value || '').trim();
  if (!text || !path.isAbsolute(text)) return fallback;
  return text;
}

function normalizeSettings(raw, { defaultDownloadDir }) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    concurrency: clamp(input.concurrency, LIMITS.concurrency, DEFAULTS.concurrency),
    requestDelayMs: clamp(input.requestDelayMs, LIMITS.requestDelayMs, DEFAULTS.requestDelayMs),
    domainGapMs: clamp(input.domainGapMs, LIMITS.domainGapMs, DEFAULTS.domainGapMs),
    requestTimeoutMs: clamp(input.requestTimeoutMs, LIMITS.requestTimeoutMs, DEFAULTS.requestTimeoutMs),
    maxDownloadBytes: clamp(input.maxDownloadBytes, LIMITS.maxDownloadBytes, DEFAULTS.maxDownloadBytes),
    retries: clamp(input.retries, LIMITS.retries, DEFAULTS.retries),
    fastMode: coerceBoolean(input.fastMode, DEFAULTS.fastMode),
    ultraFast: coerceBoolean(input.ultraFast, DEFAULTS.ultraFast),
    useJsBrowser: coerceBoolean(input.useJsBrowser, DEFAULTS.useJsBrowser),
    institutionalProxyEnabled: coerceBoolean(input.institutionalProxyEnabled, DEFAULTS.institutionalProxyEnabled),
    enabledSources: coerceSources(input.enabledSources),
    priorities: coercePriorities(input.priorities),
    downloadDir: coerceDownloadDir(input.downloadDir, defaultDownloadDir)
  };
}

/**
 * @param {object} options
 * @param {object} options.store          - Flipbook store (getState/setState)
 * @param {object} options.credentials    - createCredentialStore() instance
 * @param {string} options.defaultDownloadDir - absolute application-support folder
 */
function createSettingsService(options = {}) {
  const store = options.store;
  const credentials = options.credentials;
  const defaultDownloadDir = options.defaultDownloadDir;
  if (!defaultDownloadDir || !path.isAbsolute(defaultDownloadDir)) {
    throw new Error('createSettingsService needs an absolute default download directory');
  }

  function readState() {
    if (!store || typeof store.getState !== 'function') return null;
    const raw = store.getState(SETTINGS_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function writeState(settings) {
    if (!store || typeof store.setState !== 'function') return;
    store.setState(SETTINGS_KEY, JSON.stringify(settings));
  }

  function load() {
    return normalizeSettings(readState(), { defaultDownloadDir });
  }

  /**
   * Apply a patch, validate it, persist the non-secret half, and report the
   * result. A rejected proxy URL is returned as an error rather than silently
   * stored.
   */
  function save(patch = {}) {
    const current = load();
    const merged = { ...current };

    if ('concurrency' in patch) merged.concurrency = clamp(patch.concurrency, LIMITS.concurrency, current.concurrency);
    if ('requestDelayMs' in patch) merged.requestDelayMs = clamp(patch.requestDelayMs, LIMITS.requestDelayMs, current.requestDelayMs);
    if ('domainGapMs' in patch) merged.domainGapMs = clamp(patch.domainGapMs, LIMITS.domainGapMs, current.domainGapMs);
    if ('requestTimeoutMs' in patch) merged.requestTimeoutMs = clamp(patch.requestTimeoutMs, LIMITS.requestTimeoutMs, current.requestTimeoutMs);
    if ('maxDownloadBytes' in patch) merged.maxDownloadBytes = clamp(patch.maxDownloadBytes, LIMITS.maxDownloadBytes, current.maxDownloadBytes);
    if ('retries' in patch) merged.retries = clamp(patch.retries, LIMITS.retries, current.retries);
    for (const key of ['fastMode', 'ultraFast', 'useJsBrowser', 'institutionalProxyEnabled']) {
      if (key in patch) merged[key] = coerceBoolean(patch[key], current[key]);
    }
    if ('enabledSources' in patch) merged.enabledSources = coerceSources(patch.enabledSources);
    if ('priorities' in patch) merged.priorities = coercePriorities({ ...current.priorities, ...patch.priorities });
    if ('downloadDir' in patch) merged.downloadDir = coerceDownloadDir(patch.downloadDir, current.downloadDir);

    const normalized = normalizeSettings(merged, { defaultDownloadDir });
    writeState(normalized);
    return { ok: true, settings: normalized };
  }

  /** The secrets the pipeline needs, loaded on demand and never persisted. */
  async function secrets() {
    if (!credentials) {
      return { unpaywallEmail: '', coreApiKey: '', openalexApiKey: '', semanticscholarApiKey: '', institutionalProxyUrl: '', institutionalProxyHost: '' };
    }
    const [email, core, openalex, s2, proxy] = await Promise.all([
      credentials.get(ACCOUNTS.unpaywallEmail),
      credentials.get(ACCOUNTS.coreApiKey),
      credentials.get(ACCOUNTS.openalexApiKey),
      credentials.get(ACCOUNTS.semanticscholarApiKey),
      credentials.get(ACCOUNTS.institutionalProxyUrl)
    ]);
    const proxyCheck = validateProxyUrl(proxy);
    return {
      unpaywallEmail: email,
      coreApiKey: core,
      openalexApiKey: openalex,
      semanticscholarApiKey: s2,
      institutionalProxyUrl: proxyCheck.ok ? proxyCheck.value : '',
      institutionalProxyHost: proxyCheck.ok ? proxyCheck.host || '' : ''
    };
  }

  /**
   * Store one credential. Names are the friendly keys the UI uses; the accounts
   * they map to are fixed here so a renderer cannot invent a Keychain entry.
   */
  async function setCredential(friendly, value) {
    if (!credentials) return { ok: false, message: 'Credentials are not available.' };
    const account = ACCOUNTS[friendly];
    if (!account) return { ok: false, message: 'Unknown credential.' };
    if (friendly === 'unpaywallEmail') {
      const check = validateEmail(value);
      if (!check.ok) return { ok: false, message: check.message };
      if (!check.value) {
        await credentials.remove(account);
        return { ok: true, has: false };
      }
      const stored = await credentials.set(account, check.value);
      return { ...stored, has: true };
    }
    if (friendly === 'institutionalProxyUrl') {
      const check = validateProxyUrl(value);
      if (!check.ok) return { ok: false, message: check.message };
      if (!check.value) {
        await credentials.remove(account);
        return { ok: true, has: false };
      }
      const stored = await credentials.set(account, check.value);
      return { ...stored, has: true };
    }
    const stored = await credentials.set(account, value);
    return { ...stored, has: Boolean(String(value || '').trim()) };
  }

  async function clearCredential(friendly) {
    if (!credentials) return { ok: false };
    const account = ACCOUNTS[friendly];
    if (!account) return { ok: false, message: 'Unknown credential.' };
    await credentials.remove(account);
    return { ok: true, has: false };
  }

  /**
   * What the renderer is allowed to see: settings plus presence flags. No secret
   * value crosses this boundary, not even a masked one.
   */
  async function describe() {
    const settings = load();
    const credentialStatus = credentials
      ? await credentials.status()
      : {
        unpaywallEmail: { has: false }, coreApiKey: { has: false }, openalexApiKey: { has: false },
        semanticscholarApiKey: { has: false }, institutionalProxyUrl: { has: false },
        keychain: { available: false, warning: '' }
      };
    return {
      settings,
      credentials: credentialStatus,
      defaults: DEFAULTS,
      limits: LIMITS,
      providers: PROVIDERS
    };
  }

  return { load, save, secrets, describe, setCredential, clearCredential, defaultDownloadDir, SETTINGS_KEY };
}

module.exports = {
  createSettingsService,
  normalizeSettings,
  clamp,
  coerceBoolean,
  coerceSources,
  coercePriorities
};
