/* ============================================================================
   Discovery v2 — state container.

   One immutable-ish snapshot for the unified UI. Subscribers get a fresh copy;
   callers can only change it through set()/update(). Only an explicit whitelist
   of UI preferences is persisted, and persistence goes exclusively through the
   injected settings bridge (the app's single settings authority). If that
   bridge is absent the container still works, with an in-memory fallback that
   never touches localStorage.

   No DOM and no auto-mounting at require time.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.createState = api.createState;
    root.FDE.DEFAULT_DISCOVERY_STATE = api.DEFAULT_DISCOVERY_STATE;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  /** @type {Readonly<object>} the canonical renderer-side shape */
  const DEFAULT_DISCOVERY_STATE = {
    query: {
      text: '', expanded: [], intent: 'keyword', operators: {}, filters: {},
      scope: 'all', sources: [], sort: 'relevance', advanced: {}
    },
    workspace: 'feed',       // 'feed' | 'graph' | 'wikipedia' | 'academic' | 'engines' | 'openlib' | 'browser' | 'assistant' | 'downloads'
    sourceGroup: 'all',      // 'all' | 'academic' | 'wikipedia' | 'books' | 'web' | 'library'
    results: [],
    status: 'idle',          // idle | searching | complete | partial | failed | cancelled
    error: null,
    warnings: [],
    progress: {},            // source -> { status, count, ms, error }
    sources: [],
    recentSearches: [],
    suggestions: [],
    history: [],
    preferences: {
      density: 'comfortable',
      layout: 'cards',       // 'cards' | 'compact' | 'grouped'
      showAbstract: true,
      pageSize: 50,
      virtualizeThreshold: 200
    },
    selection: { resultId: null, nodeId: null },
    browserContext: null,    // { title, url, text } captured for Assistant
    graph: null,
    updatedAt: null
  };

  const PERSISTED = ['preferences', 'recentSearches'];
  const DEFAULT_PREFIX = 'discovery.v2.';

  function isPlainObject(value) {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    try {
      if (typeof structuredClone === 'function') return structuredClone(value);
    } catch (_) { /* non-cloneable host object; fall through */ }
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      if (Array.isArray(value)) return value.slice();
      const copy = {};
      for (const key of Object.keys(value)) copy[key] = value[key];
      return copy;
    }
  }

  function merge(base, patch) {
    if (!isPlainObject(patch)) return clone(base);
    const out = isPlainObject(base) ? clone(base) : {};
    for (const key of Object.keys(patch)) {
      const value = patch[key];
      out[key] = isPlainObject(value) && isPlainObject(out[key]) ? merge(out[key], value) : clone(value);
    }
    return out;
  }

  /** IPC/settings bridges may return a bare value or an {ok, data|value} envelope. */
  function unwrap(result) {
    if (result && typeof result === 'object' && Object.prototype.hasOwnProperty.call(result, 'ok')) {
      if (result.ok === false) return undefined;
      if (result.data !== undefined) return result.data;
      if (result.value !== undefined) return result.value;
      if (result.values !== undefined) return result.values;
      return undefined;
    }
    return result;
  }

  function shallowEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const ak = Object.keys(a); const bk = Object.keys(b);
    if (ak.length !== bk.length) return false;
    return ak.every((key) => Object.is(a[key], b[key]));
  }

  /**
   * @param {object} [opts]
   * @param {object} [opts.initial]       initial state (partial, merged over defaults)
   * @param {object} [opts.settings]      injected settings bridge: get/set or getMany/setMany
   * @param {string} [opts.prefix]        settings id prefix; ids are settings-id-shaped
   * @param {number} [opts.persistDelayMs] debounce for preference writes
   */
  function createState(opts) {
    const options = opts || {};
    const settings = options.settings || null;
    const prefix = typeof options.prefix === 'string' ? options.prefix : DEFAULT_PREFIX;
    const delay = Number.isFinite(options.persistDelayMs) ? Math.max(0, options.persistDelayMs) : 180;
    const memory = Object.create(null); // fallback only, never localStorage
    const subscribers = new Set();
    const selectors = new Set();
    const pending = new Map();
    let data = merge(DEFAULT_DISCOVERY_STATE, options.initial || {});
    let timer = null;
    let destroyed = false;

    function get() { return clone(data); }

    function notify(keys) {
      const snapshot = get();
      for (const fn of Array.from(subscribers)) {
        try { fn(snapshot, keys); } catch (_) { /* a bad subscriber cannot break state */ }
      }
      for (const entry of Array.from(selectors)) {
        let next;
        try { next = entry.selector(snapshot); } catch (_) { continue; }
        if (!shallowEqual(next, entry.last)) {
          entry.last = next;
          try { entry.fn(next, snapshot); } catch (_) { /* isolated */ }
        }
      }
    }

    function readSetting(id) {
      if (!settings) return memory[id];
      try {
        if (typeof settings.get === 'function') {
          const value = unwrap(settings.get(id));
          return value === undefined && memory[id] !== undefined ? memory[id] : value;
        }
        if (typeof settings.getMany === 'function') {
          const values = unwrap(settings.getMany([id]));
          if (values && typeof values === 'object') return values[id] !== undefined ? values[id] : memory[id];
        }
      } catch (_) { /* fall back to memory */ }
      return memory[id];
    }

    function writeSetting(id, value) {
      memory[id] = value;
      if (!settings) return Promise.resolve({ ok: false, error: { code: 'NO_SETTINGS_BRIDGE' } });
      try {
        if (typeof settings.set === 'function') return Promise.resolve(settings.set(id, value)).then(unwrap, () => ({ ok: false }));
        if (typeof settings.setMany === 'function') {
          const patch = {}; patch[id] = value;
          return Promise.resolve(settings.setMany(patch)).then(unwrap, () => ({ ok: false }));
        }
      } catch (_) { /* bridge threw synchronously */ }
      return Promise.resolve({ ok: false, error: { code: 'NO_SETTINGS_WRITER' } });
    }

    function flush() {
      if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
      timer = null;
      if (!pending.size) return Promise.resolve(true);
      const batch = Array.from(pending.entries());
      pending.clear();
      return Promise.all(batch.map(([id, value]) => writeSetting(id, value).catch(() => false)))
        .then((results) => results.every(Boolean));
    }

    function schedulePersist(keys) {
      const changed = keys.filter((key) => PERSISTED.indexOf(key) !== -1);
      if (!changed.length) return;
      for (const key of changed) pending.set(prefix + key, clone(data[key]));
      if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
      if (typeof setTimeout === 'function') {
        timer = setTimeout(flush, delay);
      } else {
        Promise.resolve().then(flush);
      }
    }

    function set(patch) {
      if (destroyed) return get();
      if (!isPlainObject(patch)) return get();
      const keys = Object.keys(patch);
      if (!keys.length) return get();
      data = merge(data, patch);
      data.updatedAt = new Date().toISOString();
      notify(keys);
      schedulePersist(keys);
      return get();
    }

    function update(fn) {
      if (typeof fn !== 'function') return get();
      const patch = fn(get());
      return isPlainObject(patch) ? set(patch) : get();
    }

    function subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    }

    /** select(selector) reads a derived value; select(selector, fn) subscribes to changes. */
    function select(selector, fn) {
      if (typeof selector !== 'function') return undefined;
      const snapshot = get();
      if (typeof fn !== 'function') {
        try { return selector(snapshot); } catch (_) { return undefined; }
      }
      const entry = { selector, fn, last: undefined };
      try { entry.last = selector(snapshot); } catch (_) { entry.last = undefined; }
      selectors.add(entry);
      return () => selectors.delete(entry);
    }

    /** Load persisted preferences; safe to call more than once. */
    function hydrate() {
      const reads = PERSISTED.map((key) => {
        const id = prefix + key;
        let value;
        try { value = readSetting(id); } catch (_) { return Promise.resolve([key, undefined]); }
        if (value && typeof value.then === 'function') {
          return value.then((v) => [key, unwrap(v)], () => [key, undefined]);
        }
        return Promise.resolve([key, unwrap(value)]);
      });
      return Promise.all(reads).then((entries) => {
        if (destroyed) return get();
        const patch = {};
        let found = false;
        for (const [key, value] of entries) {
          if (value === undefined || value === null) continue;
          const fallback = DEFAULT_DISCOVERY_STATE[key];
          patch[key] = isPlainObject(fallback) && isPlainObject(value) ? merge(fallback, value) : clone(value);
          found = true;
        }
        if (found) {
          data = merge(data, patch);
          notify(Object.keys(patch));
        }
        return get();
      }).catch(() => get());
    }

    function destroy() {
      if (destroyed) return Promise.resolve(true);
      destroyed = true;
      subscribers.clear();
      selectors.clear();
      return flush();
    }

    hydrate(); // fire-and-forget; subscribers are notified when values land

    return {
      get, set, update, subscribe, select, hydrate, flush, destroy,
      get destroyed() { return destroyed; },
      get persistedKeys() { return PERSISTED.slice(); }
    };
  }

  return { createState, DEFAULT_DISCOVERY_STATE, PERSISTED };
});
