/* ============================================================================
   Research Ingest: the settings a session runs with.

   One JSON document in `library_state`, under one key. Reading it always
   produces a complete, clamped settings object — a saved value from an older
   build, a hand-edited file, or a renderer payload with the wrong types all
   resolve to the same shape, so no downstream module has to defend itself.

   Two product rules live here rather than in the UI:

     * **manual review is the default.** `autoImport` is false unless the reader
       turned it on, because importing on someone's behalf is a decision, not a
       convenience;
     * **a ceiling cannot be raised from the renderer.** `LIMITS` is applied on
       save as well as on read, so a payload asking for 40 parallel downloads
       gets 6.

   The storage measurement is injected (`usage`), not computed here: bytes on
   disk are the session store's fact, not the settings file's.
   ========================================================================== */

const {
  DEFAULTS,
  LIMITS,
  DEPTHS,
  DEPTH_IDS,
  SETTINGS_KEY,
  SOURCE_TIERS,
  EXPORT_FORMATS,
  normalizeSettings
} = require('./contracts');

/**
 * @param {object} options
 * @param {object} options.store - the library store (library_state)
 * @param {Function} [options.usage] - () => bytes used by imported documents
 * @param {Function} [options.log]
 */
function createIngestSettings(options = {}) {
  const store = options.store;
  const usage = typeof options.usage === 'function' ? options.usage : () => 0;
  const log = typeof options.log === 'function' ? options.log : () => {};

  if (!store) throw new Error('createIngestSettings needs a store');

  let cached = null;

  function read() {
    let raw = null;
    try {
      raw = typeof store.getState === 'function' ? store.getState(SETTINGS_KEY) : null;
    } catch (err) {
      log(`[ingest] settings could not be read: ${err && err.message}`);
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (err) {
      // A corrupt settings value must not stop a research run; it must be
      // reported and replaced the next time something is saved.
      log('[ingest] settings were corrupt and have been ignored');
      return null;
    }
  }

  function load() {
    if (cached) return { ...cached };
    cached = normalizeSettings(read() || DEFAULTS);
    return { ...cached };
  }

  /**
   * Merge a patch and persist it.
   *
   * `changed` lists the fields that actually differ afterwards, which is what
   * the settings panel uses to say "Download concurrency changed" instead of
   * re-rendering silently.
   */
  function save(patch = {}) {
    const before = load();
    const next = normalizeSettings({ ...before, ...(patch && typeof patch === 'object' ? patch : {}) });
    const changed = Object.keys(next).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(before[key]));
    cached = next;
    try {
      if (typeof store.setState === 'function') store.setState(SETTINGS_KEY, JSON.stringify(next));
    } catch (err) {
      log(`[ingest] settings could not be saved: ${err && err.message}`);
      return { ok: false, error: 'The settings could not be saved.', settings: { ...next }, changed };
    }
    return { ok: true, settings: { ...next }, changed };
  }

  function reset() {
    cached = normalizeSettings(DEFAULTS);
    try {
      if (typeof store.setState === 'function') store.setState(SETTINGS_KEY, JSON.stringify(cached));
    } catch (err) {
      log(`[ingest] settings could not be reset: ${err && err.message}`);
    }
    return { ok: true, settings: { ...cached }, changed: Object.keys(DEFAULTS) };
  }

  /** Everything the settings panel needs, in one payload. */
  function describe() {
    const settings = load();
    let usedBytes = 0;
    try {
      usedBytes = Math.max(0, Number(usage()) || 0);
    } catch (err) {
      log(`[ingest] storage usage could not be measured: ${err && err.message}`);
    }
    const limitBytes = settings.storageLimitBytes;
    return {
      settings,
      defaults: { ...DEFAULTS },
      limits: {
        maxDiscover: LIMITS.maxDiscover,
        maxImport: LIMITS.maxImport,
        maxConcurrentDownloads: LIMITS.maxConcurrentDownloads,
        maxAttemptsPerDocument: LIMITS.maxAttemptsPerDocument,
        storageLimitBytes: LIMITS.storageLimitBytes,
        maxFileBytes: LIMITS.maxFileBytes,
        requestTimeoutMs: LIMITS.requestTimeoutMs
      },
      depths: DEPTH_IDS.map((id) => DEPTHS[id]),
      tiers: SOURCE_TIERS,
      exports: EXPORT_FORMATS,
      storage: {
        usedBytes,
        limitBytes,
        remainingBytes: Math.max(0, limitBytes - usedBytes),
        overLimit: usedBytes >= limitBytes
      }
    };
  }

  return { load, save, reset, describe, KEY: SETTINGS_KEY };
}

module.exports = { createIngestSettings };
