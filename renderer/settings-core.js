/* ============================================================================
   SettingsCore — the renderer's only door to the settings service.

   Main is the authority: the registry and the stored values live there. This
   module keeps a read-through cache so a feature can ask for a value in a hot
   path (a page turn, a list render) without an IPC round trip, and it keeps the
   cache correct by applying the main process's `settings:changed` broadcast.

   Two behaviours worth knowing:

     - `get()` never returns undefined for a registered id. Before `ready()` it
       answers from the descriptor default, which is what a feature module loading
       early needs: a sensible value, not a crash or a spinner.
     - A write is optimistic: the cache changes, subscribers run, then the service
       confirms. A rejected value reverts and the promise carries the message, so
       a control can show why without a second round trip.

   The legacy localStorage preferences are sent once, here, because the renderer
   is the only process that can read them.
   ========================================================================== */

(() => {
  const bridge = (window.flipbook && window.flipbook.settings) || null;

  /** The preferences the old sheet kept in localStorage, keyed as it kept them. */
  const LEGACY_KEYS = [
    'flipbook.pageSound',
    'flipbook.zoomSensitivity',
    'flipbook.scrollSensitivity',
    'flipbook.paper',
    'flipbook.readingZoom',
    'flipbook.layout',
    'flipbook.sort',
    'flipbook.sortOrder',
    'flipbook.confirmDelete',
    'flipbook.scrapeEpub'
  ];

  const values = new Map();
  const descriptors = new Map();
  const categories = [];
  const listeners = new Set();

  let readyPromise = null;
  let ready = false;
  let degraded = false;
  let activeProfile = null;

  function remember(registry) {
    for (const descriptor of (registry && registry.descriptors) || []) {
      descriptors.set(descriptor.id, descriptor);
    }
    for (const category of (registry && registry.categories) || []) categories.push(category);
  }

  function notify(changes) {
    for (const entry of listeners) {
      if (entry.prefix && !changes.some((change) => change.id.startsWith(entry.prefix))) continue;
      try {
        entry.fn(changes);
      } catch (err) {
        console.error('[settings] subscriber threw', err);
      }
    }
  }

  function collectLegacy() {
    const legacy = {};
    for (const key of LEGACY_KEYS) {
      try {
        const raw = localStorage.getItem(key);
        if (raw !== null && raw !== '') legacy[key] = raw;
      } catch (_) {
        /* storage can be unavailable in a sandboxed window; nothing to import */
      }
    }
    return legacy;
  }

  function init() {
    if (!bridge) {
      degraded = true;
      ready = true;
      return Promise.resolve({ degraded: true, schemaVersion: 0 });
    }
    readyPromise = (async () => {
      const status = await bridge.ready();
      if (!status || status.ok === false) {
        degraded = true;
        ready = true;
        return { degraded: true, schemaVersion: 0 };
      }

      const registry = await bridge.registry();
      if (registry && registry.ok !== false) remember(registry);

      const stored = await bridge.getAll();
      if (stored && stored.values) {
        for (const [id, value] of Object.entries(stored.values)) values.set(id, value);
      }

      const profiles = await bridge.profiles().catch(() => null);
      if (profiles && profiles.ok !== false) activeProfile = profiles.active;

      bridge.onChanged((payload) => {
        const changes = (payload && payload.changes) || [];
        for (const change of changes) values.set(change.id, change.value);
        if (changes.length) notify(changes);
      });

      const legacy = collectLegacy();
      if (Object.keys(legacy).length) {
        const result = await bridge.migrateLegacy(legacy).catch(() => null);
        if (result && result.imported) {
          const refreshed = await bridge.getAll();
          if (refreshed && refreshed.values) {
            for (const [id, value] of Object.entries(refreshed.values)) values.set(id, value);
          }
        }
      }

      ready = true;
      return { degraded, schemaVersion: status.schemaVersion || 0 };
    })();
    return readyPromise;
  }

  /** Values are typed already; the descriptor default is the pre-ready answer. */
  function get(id) {
    if (values.has(id)) return values.get(id);
    const descriptor = descriptors.get(id);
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

  function getAll(filter = {}) {
    const out = {};
    const source = filter.category
      ? [...descriptors.values()].filter((descriptor) => descriptor.category === filter.category)
      : [...descriptors.values()];
    for (const descriptor of source) out[descriptor.id] = get(descriptor.id);
    return out;
  }

  async function set(id, value) {
    const previous = get(id);
    values.set(id, value);
    notify([{ id, value, previous, origin: 'user' }]);

    if (!bridge) return { ok: false, message: 'Settings are unavailable in this window.' };
    const result = await bridge.set(id, value);
    if (result && result.ok === false) {
      values.set(id, previous);
      notify([{ id, value: previous, previous: value, origin: 'revert' }]);
      return result;
    }
    if (result && 'value' in result) values.set(id, result.value);
    return result || { ok: true };
  }

  async function setMany(patch) {
    if (!bridge) return { ok: false, message: 'Settings are unavailable in this window.' };
    const result = await bridge.setMany(patch);
    if (result && result.ok !== false && result.changed) {
      for (const change of result.changed) values.set(change.id, change.value);
    }
    return result || { ok: true };
  }

  function on(prefix, fn) {
    const entry = { prefix: prefix || '', fn };
    listeners.add(entry);
    return () => listeners.delete(entry);
  }

  const call = (name, ...args) => (bridge && bridge[name] ? bridge[name](...args) : Promise.resolve({ ok: false, message: 'Settings are unavailable in this window.' }));

  window.SettingsCore = {
    // lifecycle
    ready() {
      return readyPromise || init();
    },
    get isReady() {
      return ready;
    },
    get degraded() {
      return degraded;
    },
    get activeProfile() {
      return activeProfile;
    },

    // values
    get,
    getMany,
    getAll,
    has: (id) => descriptors.has(id),
    descriptor: (id) => descriptors.get(id) || null,
    descriptors: () => [...descriptors.values()],
    categories: () => categories.slice(),

    // writes
    set,
    setMany,
    reset: (id) => call('reset', id),
    resetCategory: (category) => call('resetCategory', category),
    resetAll: (options) => call('resetAll', options),

    // subscription
    on,

    // search
    search: (query, options) => call('search', query, options),

    // profiles
    profiles: () => call('profiles'),
    profile: (id) => call('profile', id),
    async activateProfile(id) {
      const result = await call('activateProfile', id);
      if (result && result.ok !== false) activeProfile = id;
      return result;
    },
    createProfile: (input) => call('createProfile', input),
    duplicateProfile: (id, name) => call('duplicateProfile', id, name),
    updateProfile: (id, patch) => call('updateProfile', id, patch),
    removeProfile: (id) => call('removeProfile', id),
    exportProfile: (id) => call('exportProfile', id),
    importProfile: (document) => call('importProfile', document),

    // history
    history: (options) => call('history', options),
    undo: (count) => call('undo', count),
    undoBatch: (batchId) => call('undoBatch', batchId),

    // customisation
    customisation: () => call('customisation'),
    patchCustomisation: (patch) => call('patchCustomisation', patch),
    visited: (id) => call('visited', id),

    // backup integration
    exportSettings: () => call('export'),
    importSettings: (document, options) => call('import', document, options)
  };
})();
