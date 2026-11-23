/* ============================================================================
   Settings persistence.

   One versioned document for values, plus separate documents for history,
   profiles and interface state. Writes are debounced, read back and compared:
   the UI is only allowed to say “Saved” when the bytes are actually in storage.
   ========================================================================== */
(function (root) {
  'use strict';

  const NS = (root.FlipbookSettings = root.FlipbookSettings || {});

  const VERSION = 2;
  const KEYS = {
    values: 'flipbook.settings.v2',
    legacyValues: 'flipbook.settings',
    history: 'flipbook.settings.history.v1',
    profiles: 'flipbook.settings.profiles.v1',
    ui: 'flipbook.settings.ui.v1',
    search: 'flipbook.settings.search.v1',
    shortcuts: 'flipbook.settings.shortcuts.v1'
  };

  const LEGACY_MAP = {
    'flipbook.paper': 'reader.paper',
    'flipbook.pageSound': 'reader.pageSound',
    'flipbook.readingZoom': 'reader.defaultZoom',
    'flipbook.zoomSensitivity': 'reader.zoomSensitivity',
    'flipbook.scrollSensitivity': 'reader.scrollSensitivity',
    'flipbook.layout': 'general.defaultLayout',
    'flipbook.sort': 'general.defaultSort',
    'flipbook.sortOrder': 'general.sortOrder'
  };

  function isQuotaError(err) {
    return Boolean(err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014));
  }

  function createPersistence(options = {}) {
    const storage = options.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    const debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : 220;
    const registry = options.registry || NS.registry;

    if (!storage) {
      const noop = () => {};
      return {
        available: false,
        load: () => ({ values: registry ? registry.defaults() : {}, migrated: [], version: VERSION }),
        save: () => Promise.resolve(false),
        flush: () => Promise.resolve(false),
        status: () => ({ state: 'error', error: 'Storage is unavailable.', at: Date.now() }),
        onChange: noop,
        read: (_key, fallback) => fallback,
        write: () => Promise.resolve(false),
        remove: noop,
        keys: KEYS
      };
    }

    let dirty = false;
    let timer = null;
    let pending = null;
    let inFlight = null;
    let state = 'idle';
    let lastError = null;
    let savedAt = null;
    const listeners = new Set();
    let valuesRef = null;

    function emit() {
      const status = api.status();
      for (const fn of listeners) {
        try {
          fn(status);
        } catch (_) {
          /* a listener must not break a save */
        }
      }
    }

    function setState(next, error = null) {
      state = next;
      lastError = error;
      if (next === 'saved') savedAt = Date.now();
      emit();
    }

    function rawRead(key, fallback = null) {
      try {
        const text = storage.getItem(key);
        if (text == null) return fallback;
        return JSON.parse(text);
      } catch (_) {
        return fallback;
      }
    }

    function rawWrite(key, value) {
      const text = JSON.stringify(value);
      storage.setItem(key, text);
      const check = storage.getItem(key);
      if (check !== text) throw new Error('The write could not be verified.');
      return text.length;
    }

    function migrateLegacy(values, migrated, hasExplicitV2 = new Set()) {
      // Values already present in v2 always win over the old keys.
      for (const [legacyKey, settingId] of Object.entries(LEGACY_MAP)) {
        let raw;
        try {
          raw = storage.getItem(legacyKey);
        } catch (_) {
          raw = null;
        }
        if (raw == null) continue;
        if (hasExplicitV2.has(settingId)) continue;
        let parsed = raw;
        if (settingId === 'reader.pageSound') parsed = raw === 'true';
        else if (settingId === 'reader.defaultZoom') parsed = Number(raw);
        const result = registry ? registry.validate(settingId, parsed) : { ok: true, value: parsed };
        if (result.ok) {
          values[settingId] = result.value;
          migrated.push(settingId);
        }
      }
      return values;
    }

    function load() {
      const document = rawRead(KEYS.values, null);
      const values = registry ? registry.defaults() : {};
      const migrated = [];
      const hasExplicitV2 = new Set();

      // v1 stored a flat object under `flipbook.settings`.
      const legacyDoc = !document ? rawRead(KEYS.legacyValues, null) : null;
      if (legacyDoc && typeof legacyDoc === 'object') {
        for (const [id, value] of Object.entries(legacyDoc.values || legacyDoc)) {
          if (!registry || !registry.settingById.has(id)) continue;
          const result = registry.validate(id, value);
          if (result.ok) values[id] = result.value;
        }
      }

      if (document && typeof document === 'object' && document.values && typeof document.values === 'object') {
        for (const [id, value] of Object.entries(document.values)) {
          if (!registry || !registry.settingById.has(id)) continue;
          const result = registry.validate(id, value);
          if (result.ok) {
            values[id] = result.value;
            hasExplicitV2.add(id);
          }
        }
      }

      migrateLegacy(values, migrated, hasExplicitV2);
      valuesRef = values;
      return { values, migrated, version: VERSION };
    }

    function writeNow() {
      if (!dirty || !valuesRef) return Promise.resolve(true);
      if (inFlight) return inFlight;
      dirty = false;
      setState('saving');
      inFlight = Promise.resolve()
        .then(() => {
          const doc = { version: VERSION, updatedAt: Date.now(), values: valuesRef };
          rawWrite(KEYS.values, doc);
          setState('saved');
          return true;
        })
        .catch((err) => {
          dirty = true;
          const message = isQuotaError(err)
            ? 'There is no room left in local storage. Free some space, then retry.'
            : err && err.message
              ? err.message
              : 'The settings could not be saved.';
          setState('error', message);
          return false;
        })
        .finally(() => {
          inFlight = null;
          if (dirty && state !== 'error') schedule();
        });
      return inFlight;
    }

    function schedule() {
      dirty = true;
      if (timer) clearTimeout(timer);
      setState('pending');
      timer = setTimeout(() => {
        timer = null;
        void writeNow();
      }, debounceMs);
    }

    function save(values) {
      valuesRef = values;
      schedule();
      if (!pending) {
        pending = new Promise((resolve) => {
          const off = api.onChange((status) => {
            if (status.state === 'saved') {
              off();
              pending = null;
              resolve(true);
            } else if (status.state === 'error') {
              off();
              pending = null;
              resolve(false);
            }
          });
        });
      }
      return pending;
    }

    function flush() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      return writeNow();
    }

    function status() {
      return { state, error: lastError, at: savedAt, dirty };
    }

    function onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }

    function read(key, fallback) {
      return rawRead(key, fallback);
    }

    function write(key, value) {
      try {
        rawWrite(key, value);
        return Promise.resolve(true);
      } catch (err) {
        setState('error', isQuotaError(err) ? 'There is no room left in local storage.' : err.message);
        return Promise.resolve(false);
      }
    }

    function remove(key) {
      try {
        storage.removeItem(key);
      } catch (_) {
        /* nothing useful to do */
      }
    }

    function clearAll() {
      for (const key of Object.values(KEYS)) remove(key);
      dirty = false;
      if (timer) clearTimeout(timer);
      timer = null;
      valuesRef = registry ? registry.defaults() : {};
      setState('idle');
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => {
        if (dirty) void writeNow();
      });
    }

    const api = {
      available: true,
      load,
      save,
      flush,
      status,
      onChange,
      read,
      write,
      remove,
      clearAll,
      keys: KEYS,
      version: VERSION
    };
    return api;
  }

  NS.persistence = { createPersistence, KEYS, VERSION, LEGACY_MAP };
  if (typeof module === 'object' && module.exports) module.exports = NS.persistence;
})(typeof window !== 'undefined' ? window : globalThis);
