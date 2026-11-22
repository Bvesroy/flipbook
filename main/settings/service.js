/* ============================================================================
   Settings: the service — the single writer.

   Every preference in the app flows through this module or it does not exist in
   the settings programme. It owns:

     - the validated write path (registry descriptor → coerce → check → persist);
     - persistence over the existing `library_state` key/value table, one JSON
       value per setting id, under `settings.<id>`;
     - change subscriptions with prefix matching and per-callback isolation;
     - profiles (diff activation, preservation of unrelated settings);
     - history + undo (through the same write path, so undo is undoable);
     - customisation state (pinned, sidebar order, hidden categories, recent);
     - export/import envelopes that never carry secrets.

   It does not own the renderer's presentation, the themes, or any feature
   behaviour. Agents read through the client in the renderer or through `get()`
   here; nothing else reads `settings.*` from the store.
   ========================================================================== */

const { createRegistry } = require('./registry');
const { createHistoryStore } = require('./history');
const { createProfileStore } = require('./profiles');
const { migrate, importLegacy, parkedValues, clearParked, CURRENT_VERSION } = require('./migrations');
const { validateValue } = require('./validate');

const PREFIX = 'settings.';
const ORPHANS_KEY = 'prefs.orphans';
const RECENT_KEY = 'prefs.recent';
const CUSTOM_KEY = 'prefs.customisation';
const RECENT_LIMIT = 12;

function readJSON(store, key, fallback) {
  const raw = store.getState(key);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === undefined ? fallback : parsed;
  } catch (_) {
    return fallback;
  }
}

function writeJSON(store, key, value) {
  if (value === undefined || value === null || (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0)) {
    store.setState(key, '');
    return;
  }
  store.setState(key, JSON.stringify(value));
}

function sameValue(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

function createSettingsService({
  store,
  now = () => Date.now(),
  log = () => {},
  historyLimit = 200,
  registry = null
} = {}) {
  if (!store || typeof store.getState !== 'function' || typeof store.setState !== 'function') {
    throw new Error('settings service needs a store with getState/setState (main/store.js provides one)');
  }

  const registryApi = registry || createRegistry();
  const history = createHistoryStore({ store, now, limit: historyLimit });
  const profiles = createProfileStore({ store, now });

  const listeners = new Set();
  /** Current values, id → coerced value. Loaded once at ready(). */
  const values = new Map();
  const defaults = new Map();
  let readyPromise = null;
  let started = false;

  // ------------------------------------------------------------------ startup

  function start() {
    if (started) return;
    started = true;
    migrate({ store, log });

    // Load persisted values; a row whose value is corrupt or no longer valid
    // falls back to the default and is parked instead of silently ignored —
    // a parked value can be inspected and re-adopted.
    const rows = store.statePrefix ? store.statePrefix(PREFIX) : {};
    const orphans = {};
    for (const [key, raw] of Object.entries(rows)) {
      const id = key.slice(PREFIX.length);
      if (!id.includes('.')) continue;
      const descriptor = registryApi.getDescriptor(id);
      if (!descriptor) {
        orphans[id] = raw;
        continue;
      }
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (_) {
        parsed = undefined;
      }
      const checked = validateValue(descriptor, parsed === undefined ? descriptor.default : parsed);
      if (checked.ok) {
        values.set(id, checked.value);
      } else {
        values.set(id, descriptor.default);
        orphans[id] = raw;
        log(`settings: ignoring invalid persisted value for "${id}" (${checked.message})`);
      }
    }
    for (const descriptor of registryApi.listDescriptors()) {
      defaults.set(descriptor.id, descriptor.default);
      if (!values.has(descriptor.id)) values.set(descriptor.id, descriptor.default);
    }
    if (Object.keys(orphans).length) writeJSON(store, ORPHANS_KEY, { ...readJSON(store, ORPHANS_KEY, {}), ...orphans });
  }

  function ready() {
    if (!readyPromise) {
      readyPromise = Promise.resolve().then(() => {
        start();
        return { schemaVersion: CURRENT_VERSION, degraded: false };
      });
    }
    return readyPromise;
  }

  // -------------------------------------------------------------------- reads

  function get(id) {
    if (values.has(id)) return values.get(id);
    const descriptor = registryApi.getDescriptor(id);
    return descriptor ? descriptor.default : undefined;
  }

  function getMany(ids) {
    const out = {};
    for (const id of ids || []) {
      const value = get(id);
      if (value !== undefined) out[id] = value;
    }
    return out;
  }

  function getAll({ category = null, owner = null } = {}) {
    const out = {};
    for (const descriptor of registryApi.listDescriptors({ category, owner })) {
      out[descriptor.id] = get(descriptor.id);
    }
    return out;
  }

  function hasSetting(id) {
    return !!registryApi.getDescriptor(id);
  }

  function coerce(id, raw) {
    const descriptor = registryApi.getDescriptor(id);
    if (!descriptor) return { ok: false, message: `Unknown setting "${id}".` };
    return validateValue(descriptor, raw);
  }

  /**
   * Whether this change belongs in the history. The preference is read through
   * the same value map as everything else, so turning it off takes effect on the
   * next write without a restart.
   */
  function recordsHistory() {
    if (!registryApi.getDescriptor('privacy.history.settingsChanges')) return true;
    return get('privacy.history.settingsChanges') !== false;
  }

  function satisfy(id) {
    const descriptor = registryApi.getDescriptor(id);
    return !!descriptor && !descriptor.unavailable;
  }

  // -------------------------------------------------------------------- writes

  function persist(id, value) {
    store.setState(PREFIX + id, JSON.stringify(value));
    values.set(id, value);
  }

  /** One validated write. Returns `{ ok, value, changed }` or `{ ok:false, message }`. */
  function set(id, raw, { origin = 'user', recordHistory = true } = {}) {
    const descriptor = registryApi.getDescriptor(id);
    if (!descriptor) return { ok: false, message: `Unknown setting "${id}".` };
    const checked = validateValue(descriptor, raw);
    if (!checked.ok) return { ok: false, message: checked.message };
    if (sameValue(checked.value, get(id))) return { ok: true, value: get(id), changed: false };
    const previous = get(id);
    persist(id, checked.value);
    if (recordHistory && recordsHistory()) history.append({ id, previous, value: checked.value, origin });
    emit([buildChange(id, checked.value, previous, origin)]);
    return { ok: true, value: checked.value, changed: true };
  }

  /**
   * Atomically-validated batch write: every id is checked before any is written,
   * so a single invalid value rejects the whole patch without a half-applied
   * profile switch or restore.
   */
  function setMany(patch = {}, { origin = 'user', batchId = null, recordHistory = true } = {}) {
    const errors = [];
    const pending = [];
    for (const [id, raw] of Object.entries(patch)) {
      const checked = coerce(id, raw);
      if (!checked.ok) errors.push({ id, message: checked.message });
      else pending.push({ id, value: checked.value });
    }
    if (errors.length) return { ok: false, errors };

    const changed = [];
    const batch = batchId || (Object.keys(patch).length > 1 && origin ? `${origin}:${Date.now().toString(36)}` : null);
    for (const { id, value } of pending) {
      const previous = get(id);
      if (sameValue(value, previous)) continue;
      persist(id, value);
      if (recordHistory && recordsHistory()) history.append({ id, previous, value, origin, batchId: batch });
      changed.push({ id, value, previous, origin });
    }
    if (changed.length) emit(changed);
    return { ok: true, changed };
  }

  function reset(id, options = {}) {
    const descriptor = registryApi.getDescriptor(id);
    if (!descriptor) return { ok: false, message: `Unknown setting "${id}".` };
    return set(id, descriptor.default, { origin: 'reset', ...options });
  }

  function resetCategory(category, options = {}) {
    const descriptors = registryApi.listDescriptors({ category });
    const patch = {};
    for (const descriptor of descriptors) patch[descriptor.id] = descriptor.default;
    return setMany(patch, { origin: 'reset', ...options });
  }

  function resetAll({ keepProfiles = true, keepCustomisation = true } = {}) {
    const result = setMany(registryApi.getDefaults(), { origin: 'reset', batchId: `reset:${Date.now().toString(36)}` });
    if (!keepCustomisation) {
      store.setState(CUSTOM_KEY, '');
      store.setState(RECENT_KEY, '');
    }
    if (!keepProfiles) {
      for (const profile of profiles.list()) {
        if (profile.builtin) profiles.update(profile.id, { overrides: {} });
        else profiles.remove(profile.id);
      }
    }
    return result;
  }

  // ---------------------------------------------------------------- emission

  function buildChange(id, value, previous, origin) {
    return { id, value, previous, origin };
  }

  function emit(changes) {
    for (const listener of listeners) {
      try {
        listener(changes);
      } catch (err) {
        log(`settings: a subscriber threw: ${err && err.message}`);
      }
    }
  }

  /**
   * Subscribe to a prefix. `on('reader.', fn)` fires for every changed id that
   * starts with `reader.`. Returns an unsubscribe function; the renderer mounts
   * long-lived sheets, so unsubscribing is mandatory, not optional.
   */
  function on(prefix, fn) {
    if (typeof fn !== 'function') throw new Error('settings.on needs a callback');
    const listener = (changes) => {
      const relevant = changes.filter((change) => change.id.startsWith(prefix || ''));
      if (relevant.length) {
        try {
          fn(relevant);
        } catch (err) {
          log(`settings: subscriber for "${prefix}" threw: ${err && err.message}`);
        }
      }
    };
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // ---------------------------------------------------------------- profiles

  function listProfiles() {
    return profiles.list();
  }

  function getProfile(id) {
    return profiles.get(id);
  }

  function activeProfile() {
    return profiles.get(profiles.activeId());
  }

  /**
   * Activate a profile. Only the union of the previous and next profiles'
   * overrides is touched; a setting neither profile mentions is left alone.
   * The whole switch is one history batch so a single undo restores it.
   */
  function activateProfile(id) {
    const next = profiles.get(id);
    const previous = profiles.get(profiles.activeId());
    if (!next) return { ok: false, message: 'That profile no longer exists.' };

    const previousOverrides = previous ? previous.overrides || {} : {};
    const nextOverrides = next.overrides || {};
    const ids = new Set([...Object.keys(previousOverrides), ...Object.keys(nextOverrides)]);
    const patch = {};
    const skipped = [];
    for (const settingId of ids) {
      if (nextOverrides[settingId] !== undefined) {
        if (hasSetting(settingId)) patch[settingId] = nextOverrides[settingId];
        else skipped.push(settingId);
      } else if (hasSetting(settingId)) {
        const descriptor = registryApi.getDescriptor(settingId);
        patch[settingId] = descriptor.default;
      }
    }
    const batchId = `profile:${Date.now().toString(36)}`;
    const result = setMany(patch, { origin: 'profile', batchId });
    if (result.ok) profiles.setActive(id);
    return { ok: result.ok, changed: result.ok ? result.changed : [], skipped, errors: result.errors || [] };
  }

  function createProfile(input) {
    return profiles.create(input);
  }

  function duplicateProfile(id, name) {
    return profiles.duplicate(id, name);
  }

  function updateProfile(id, patch) {
    return profiles.update(id, patch);
  }

  function removeProfile(id) {
    return profiles.remove(id);
  }

  function exportProfile(id) {
    return profiles.exportProfile(id);
  }

  function importProfile(document) {
    return profiles.importProfile(document);
  }

  // ----------------------------------------------------------------- history

  function listHistory(options) {
    return history.list(options);
  }

  /** Undo the last `count` entries by re-applying their `previous` values. */
  function undo(count = 1) {
    const entries = history.list({ limit: Math.max(1, count) });
    return restoreEntries(entries, 'undo');
  }

  /** Undo one batched change (a profile switch or a restore) as a unit. */
  function undoBatch(batchId) {
    const entries = history.batch(batchId);
    return restoreEntries(entries, 'undo');
  }

  function restoreEntries(entries, origin) {
    if (!entries.length) return { ok: true, changed: [] };
    const patch = {};
    // Latest first; the *previous value of the earliest entry in the run* is the
    // correct restore target for an id written several times in a row.
    const target = new Map();
    for (const entry of entries) target.set(entry.id, entry.previous);
    for (const [id, previous] of target) patch[id] = previous;
    return setMany(patch, { origin, batchId: `undo:${Date.now().toString(36)}` });
  }

  // ------------------------------------------------------------ customisation

  function customisation() {
    const base = {
      pinned: [],
      sidebarOrder: [],
      hiddenCategories: [],
      recent: []
    };
    return { ...base, ...readJSON(store, CUSTOM_KEY, {}) };
  }

  function patchCustomisation(patch = {}) {
    const next = { ...customisation(), ...patch };
    writeJSON(store, CUSTOM_KEY, next);
    return next;
  }

  /** Remember that a setting was opened; newest first, capped. */
  function noteVisited(id) {
    if (!hasSetting(id)) return customisation();
    const current = customisation();
    const recent = [id, ...(current.recent || []).filter((entry) => entry !== id)].slice(0, RECENT_LIMIT);
    return patchCustomisation({ recent });
  }

  // ---------------------------------------------------------------- export

  /** Envelope for backups: exportable values only. Secrets never live here. */
  function exportSettings() {
    const valuesOut = {};
    const omitted = [];
    for (const descriptor of registryApi.listDescriptors()) {
      if (descriptor.exportable === false) {
        omitted.push(descriptor.id);
        continue;
      }
      if (descriptor.unavailable) continue;
      valuesOut[descriptor.id] = get(descriptor.id);
    }
    return {
      format: 'flipbook-settings',
      schemaVersion: CURRENT_VERSION,
      exportedAt: new Date(now()).toISOString(),
      values: valuesOut,
      omitted,
      profiles: profiles.list().map((profile) => ({ ...profile })),
      customisation: customisation()
    };
  }

  /**
   * Import an envelope. With `dryRun` nothing is written; the report is still
   * complete, and validation failures are listed per id so the UI can show them.
   */
  function importSettings(document, { dryRun = false } = {}) {
    const errors = [];
    if (!document || document.format !== 'flipbook-settings') {
      return { ok: false, errors: [{ message: 'That is not a Flipbook settings export.' }] };
    }
    if (document.schemaVersion > CURRENT_VERSION) {
      return { ok: false, errors: [{ message: `That export is from a newer Flipbook (schema ${document.schemaVersion}).` }] };
    }

    const patch = {};
    for (const [id, raw] of Object.entries(document.values || {})) {
      if (!hasSetting(id)) {
        errors.push({ id, message: `Unknown setting "${id}" — skipped.` });
        continue;
      }
      const checked = coerce(id, raw);
      if (!checked.ok) {
        errors.push({ id, message: `${id}: ${checked.message}` });
        continue;
      }
      patch[id] = checked.value;
    }
    const pendingProfiles = (document.profiles || []).filter((profile) => !profile.builtin);

    if (dryRun) {
      return {
        ok: errors.length === 0,
        errors,
        report: { settings: Object.keys(patch).length, skipped: errors.length, profiles: pendingProfiles.length }
      };
    }

    const batchId = `restore:${Date.now().toString(36)}`;
    const written = setMany(patch, { origin: 'restore', batchId });
    const restoredProfiles = [];
    for (const profile of pendingProfiles) {
      try {
        restoredProfiles.push(profiles.create({
          name: profile.name,
          description: profile.description || '',
          icon: profile.icon,
          overrides: profile.overrides || {}
        }));
      } catch (err) {
        errors.push({ id: profile.id, message: err.message });
      }
    }
    if (document.customisation) patchCustomisation(document.customisation);

    const messages = errors.map((e) => e.message);
    return {
      ok: written.ok && errors.length === 0,
      errors,
      message: messages.length ? messages.join(' ') : null,
      report: {
        settings: written.ok ? written.changed.length : 0,
        skipped: errors.length,
        profiles: restoredProfiles.length
      }
    };
  }

  /** Adopt values parked for ids that have now registered (called by modules at boot). */
  function adoptParked() {
    const parked = parkedValues(store);
    const ids = Object.keys(parked);
    if (!ids.length) return { adopted: 0 };
    const patch = {};
    const adoptedIds = [];
    for (const id of ids) {
      // An unavailable descriptor keeps its parked value: adopting it would put a
      // value in the store that nothing reads and that any later reset would
      // silently discard.
      if (hasSetting(id) && satisfy(id)) {
        patch[id] = parked[id];
        adoptedIds.push(id);
      }
    }
    if (Object.keys(patch).length) setMany(patch, { origin: 'migration' });
    clearParked(store, adoptedIds);
    return { adopted: adoptedIds.length };
  }

  // ------------------------------------------------------------------- debug

  function inspect() {
    return {
      size: registryApi.size(),
      categories: registryApi.categories().length,
      values: values.size,
      listeners: listeners.size,
      profile: activeProfile()?.id || null,
      history: history.size(),
      schemaVersion: CURRENT_VERSION
    };
  }

  // Load synchronously: a feature module may ask for a value in the same tick in
  // which the service is constructed (the reader does), and a default that
  // silently replaces a stored preference for one frame is a bug that looks
  // like a settings reset.
  start();

  const api = {
    // registry
    registry: registryApi,
    registerDescriptors: (moduleId, descriptors, owner) => registryApi.registerDescriptors(moduleId, descriptors, owner),
    search: (query, options) => registryApi.search(query, options),
    categories: () => registryApi.categories(),

    // reads
    ready,
    get,
    getMany,
    getAll,
    hasSetting,
    coerce,
    satisfy,

    // writes
    set,
    setMany,
    reset,
    resetCategory,
    resetAll,

    // subscription
    on,

    // profiles
    listProfiles,
    getProfile,
    activeProfile,
    activateProfile,
    createProfile,
    duplicateProfile,
    updateProfile,
    removeProfile,
    exportProfile,
    importProfile,

    // history
    listHistory,
    undo,
    undoBatch,

    // customisation
    customisation,
    patchCustomisation,
    noteVisited,

    // backup integration
    exportSettings,
    importSettings,
    adoptParked,
    parkedValues: () => parkedValues(store),

    // legacy migration gate
    importLegacy: (legacy, options) => importLegacy({ store, service: api, legacy, log, ...options }),

    inspect
  };

  return api;
}

module.exports = { createSettingsService };