/* ============================================================================
   Settings store.

   The single in-memory source of truth. Values are validated before they are
   accepted, written through one debounced persistence layer, and announced to
   subscribers with enough context to undo or replay the change.
   ========================================================================== */
(function (root) {
  'use strict';

  const NS = (root.FlipbookSettings = root.FlipbookSettings || {});

  function createStore({ registry, persistence, history, now = Date.now } = {}) {
    if (!registry) throw new Error('Flipbook settings store: a registry is required');
    if (!persistence) throw new Error('Flipbook settings store: persistence is required');

    const loaded = persistence.load();
    const values = loaded.values;
    const valueListeners = new Set();
    const batchListeners = new Set();
    const idListeners = new Map();
    const statusListeners = new Set();

    const uiKey = persistence.keys ? persistence.keys.ui : 'flipbook.settings.ui.v1';
    const defaultUi = {
      profileId: 'reading',
      pinned: [],
      hidden: [],
      order: [],
      collapsed: [],
      recent: [],
      searchRecent: []
    };
    const ui = { ...defaultUi, ...(persistence.read(uiKey, null) || {}) };
    ui.pinned = Array.isArray(ui.pinned) ? ui.pinned.filter((id) => registry.settingById.has(id)) : [];
    ui.hidden = Array.isArray(ui.hidden) ? ui.hidden.filter((id) => registry.categoryById.has(id)) : [];
    ui.order = Array.isArray(ui.order) ? ui.order.filter((id) => registry.categoryById.has(id)) : [];
    ui.collapsed = Array.isArray(ui.collapsed) ? ui.collapsed.filter((id) => registry.categoryById.has(id)) : [];
    ui.recent = Array.isArray(ui.recent) ? ui.recent.filter((id) => registry.categoryById.has(id)).slice(0, 8) : [];
    ui.searchRecent = Array.isArray(ui.searchRecent) ? ui.searchRecent.slice(0, 12) : [];

    // Mirror pairs (accessibility.reduceTransparency ↔ appearance.transparency)
    // are kept in step in both directions.
    const mirrors = [];
    for (const def of registry.settings) {
      if (def.mirrorOf && registry.settingById.has(def.mirrorOf)) {
        mirrors.push({ from: def.id, to: def.mirrorOf, invert: Boolean(def.mirrorInvert) });
        mirrors.push({ from: def.mirrorOf, to: def.id, invert: Boolean(def.mirrorInvert) });
      }
    }

    function emitValue(change) {
      for (const fn of valueListeners) {
        try {
          fn(change);
        } catch (err) {
          console.error('Settings listener failed', err);
        }
      }
      const set = idListeners.get(change.id);
      if (set) {
        for (const fn of set) {
          try {
            fn(change.newValue, change);
          } catch (err) {
            console.error('Settings listener failed', err);
          }
        }
      }
    }

    function emitBatch(changes, meta) {
      for (const fn of batchListeners) {
        try {
          fn(changes, meta || {});
        } catch (err) {
          console.error('Settings batch listener failed', err);
        }
      }
    }

    function persist() {
      void persistence.save(values);
    }

    function get(id) {
      if (Object.prototype.hasOwnProperty.call(values, id)) return values[id];
      const def = registry.settingById.get(id);
      return def ? registry.clone(def.default) : undefined;
    }

    function getAll() {
      return { ...values };
    }

    function applyOne(id, rawValue, meta, changes) {
      const def = registry.settingById.get(id);
      if (!def) return { ok: false, error: `Unknown setting “${id}”.` };
      if (def.readOnly) {
        return { ok: false, error: 'This value is fixed in this build.', unchanged: true };
      }
      const result = registry.validate(id, rawValue);
      if (!result.ok) return result;
      const oldValue = get(id);
      if (JSON.stringify(oldValue) === JSON.stringify(result.value)) {
        return { ok: true, value: result.value, unchanged: true };
      }
      values[id] = result.value;
      const change = {
        id,
        category: def.category,
        title: def.title,
        oldValue,
        newValue: result.value,
        at: now(),
        source: (meta && meta.source) || 'manual'
      };
      changes.push(change);
      return { ok: true, value: result.value, change };
    }

    function expandMirrors(id, value, changes) {
      for (const mirror of mirrors.filter((item) => item.from === id)) {
        if (registry.settingById.get(mirror.to).readOnly) continue;
        const next = mirror.invert ? !value : value;
        const result = applyOne(mirror.to, next, { source: 'mirror' }, changes);
        if (!result.ok) continue;
      }
    }

    /** Apply a patch atomically enough for the UI: every value is validated
     *  first, then all accepted values are written and announced together. */
    function patch(input, meta = {}) {
      if (!input || typeof input !== 'object') return { ok: false, applied: [], errors: [{ id: null, error: 'Expected an object.' }] };
      const changes = [];
      const errors = [];
      const applied = [];

      // Validate first so a bad value cannot leave a half-applied profile.
      for (const [id, value] of Object.entries(input)) {
        const def = registry.settingById.get(id);
        if (!def) {
          errors.push({ id, error: `Unknown setting “${id}”.` });
          continue;
        }
        if (def.readOnly) {
          if (JSON.stringify(get(id)) === JSON.stringify(value) || JSON.stringify(def.default) === JSON.stringify(value)) {
            continue;
          }
          errors.push({ id, error: 'This value is fixed in this build.' });
          continue;
        }
        const check = registry.validate(id, value);
        if (!check.ok) {
          errors.push({ id, error: check.error });
          continue;
        }
        applied.push([id, check.value]);
      }

      if (!applied.length) {
        return { ok: false, applied: [], errors };
      }

      for (const [id, value] of applied) {
        const result = applyOne(id, value, meta, changes);
        if (!result.ok) {
          errors.push({ id, error: result.error });
          continue;
        }
        expandMirrors(id, result.value, changes);
      }

      if (changes.length) {
        persist();
        if (history && meta.record !== false) {
          history.record(changes, {
            source: meta.source || 'manual',
            profileId: meta.profileId || null,
            profileName: meta.profileName || null
          });
        }
        for (const change of changes) emitValue(change);
        emitBatch(changes, meta);
      }

      return { ok: errors.length === 0, applied: changes.map((change) => change.id), errors, changes };
    }

    function set(id, value, meta) {
      return patch({ [id]: value }, meta);
    }

    function reset(id, meta = {}) {
      const def = registry.settingById.get(id);
      if (!def) return { ok: false, errors: [{ id, error: 'Unknown setting.' }] };
      return patch({ [id]: registry.clone(def.default) }, { ...meta, source: meta.source || 'reset' });
    }

    function resetCategory(categoryId, meta = {}) {
      const input = {};
      for (const def of registry.settingsFor(categoryId)) {
        if (def.readOnly) continue;
        input[def.id] = registry.clone(def.default);
      }
      return patch(input, { ...meta, source: meta.source || 'reset' });
    }

    function resetAll(meta = {}) {
      return patch(registry.defaults(), { ...meta, source: meta.source || 'reset' });
    }

    function undo(entry) {
      if (!entry) return { ok: false, error: 'Nothing to undo.' };
      const settingId = entry.settingId || entry.id;
      if (!settingId) return { ok: false, error: 'Nothing to undo.' };
      if (!registry.settingById.has(settingId)) return { ok: false, error: 'That setting no longer exists.' };
      const result = patch({ [settingId]: entry.oldValue }, { source: 'undo' });
      if (result.ok && history) history.markUndone(entry.id);
      return result;
    }

    function snapshot(label, meta) {
      if (!history) return null;
      return history.addSnapshot(label, exportValues({ includeSecrets: false }), meta);
    }

    function restoreSnapshot(id, meta = {}) {
      if (!history) return { ok: false, error: 'History is unavailable.' };
      const snapshot = history.getSnapshot(id);
      if (!snapshot) return { ok: false, error: 'That snapshot no longer exists.' };
      return patch(snapshot.values, { ...meta, source: meta.source || 'snapshot' });
    }

    // ------------------------------------------------------------- interface --

    function saveUi() {
      void persistence.write(uiKey, ui);
    }

    function setUi(patchUi = {}) {
      Object.assign(ui, patchUi);
      saveUi();
      emitBatch([], { source: 'ui' });
      return { ...ui };
    }

    function orderedCategories({ includeHidden = true } = {}) {
      const byId = new Map(registry.categories.map((category) => [category.id, category]));
      const order = ui.order.length ? ui.order : registry.categories.map((category) => category.id);
      const list = [];
      for (const id of order) {
        const category = byId.get(id);
        if (category) list.push(category);
        byId.delete(id);
      }
      for (const category of byId.values()) list.push(category);
      return list
        .filter((category) => includeHidden || !ui.hidden.includes(category.id))
        .map((category) => ({ ...category, hidden: ui.hidden.includes(category.id) }));
    }

    function togglePinned(id) {
      if (!registry.settingById.has(id)) return false;
      const index = ui.pinned.indexOf(id);
      if (index >= 0) ui.pinned.splice(index, 1);
      else ui.pinned.push(id);
      saveUi();
      emitBatch([], { source: 'ui' });
      return ui.pinned.includes(id);
    }

    function toggleHidden(categoryId) {
      if (!registry.categoryById.has(categoryId)) return false;
      const index = ui.hidden.indexOf(categoryId);
      if (index >= 0) ui.hidden.splice(index, 1);
      else ui.hidden.push(categoryId);
      saveUi();
      emitBatch([], { source: 'ui' });
      return ui.hidden.includes(categoryId);
    }

    function moveCategory(categoryId, beforeId) {
      if (!registry.categoryById.has(categoryId)) return false;
      const order = orderedCategories().map((category) => category.id).filter((id) => id !== categoryId);
      const at = beforeId ? order.indexOf(beforeId) : -1;
      if (at < 0) order.push(categoryId);
      else order.splice(at, 0, categoryId);
      ui.order = order;
      saveUi();
      emitBatch([], { source: 'ui' });
      return true;
    }

    function toggleCollapsed(categoryId) {
      const index = ui.collapsed.indexOf(categoryId);
      if (index >= 0) ui.collapsed.splice(index, 1);
      else ui.collapsed.push(categoryId);
      saveUi();
      return ui.collapsed.includes(categoryId);
    }

    function pushRecent(categoryId) {
      if (!registry.categoryById.has(categoryId)) return;
      ui.recent = [categoryId, ...ui.recent.filter((id) => id !== categoryId)].slice(0, 8);
      saveUi();
    }

    function pushSearch(text) {
      const clean = String(text || '').trim();
      if (!clean) return;
      ui.searchRecent = [clean, ...ui.searchRecent.filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, 12);
      saveUi();
    }

    function clearSearchHistory() {
      ui.searchRecent = [];
      saveUi();
      emitBatch([], { source: 'ui' });
    }

    function resetUi() {
      Object.assign(ui, defaultUi, { pinned: [], hidden: [], order: [], collapsed: [], recent: [], searchRecent: [] });
      saveUi();
      emitBatch([], { source: 'ui' });
    }

    function pinnedSettings() {
      return ui.pinned.map((id) => registry.settingById.get(id)).filter(Boolean);
    }

    function recentCategories() {
      return ui.recent.map((id) => registry.categoryById.get(id)).filter(Boolean);
    }

    // --------------------------------------------------------------- events ---

    function onChange(fn) {
      valueListeners.add(fn);
      return () => valueListeners.delete(fn);
    }

    function onBatch(fn) {
      batchListeners.add(fn);
      return () => batchListeners.delete(fn);
    }

    function on(id, fn) {
      if (!idListeners.has(id)) idListeners.set(id, new Set());
      idListeners.get(id).add(fn);
      return () => {
        const set = idListeners.get(id);
        if (set) set.delete(fn);
      };
    }

    function onStatus(fn) {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    }

    if (persistence.onChange) {
      persistence.onChange((status) => {
        for (const fn of statusListeners) {
          try {
            fn(status);
          } catch (_) {
            /* observers */
          }
        }
      });
    }

    // --------------------------------------------------------------- export ---

    function exportValues({ includeSecrets = false } = {}) {
      const out = {};
      for (const [id, value] of Object.entries(values)) {
        const def = registry.settingById.get(id);
        if (!includeSecrets && def && def.integration === 'secret') continue;
        if (history && history.isSecretId(id)) continue;
        out[id] = registry.clone(value);
      }
      return out;
    }

    /** Import a values object. Unknown ids and invalid values are reported, not
     *  silently dropped, so the preview can show exactly what will happen. */
    function importValues(input, meta = {}) {
      const accepted = {};
      const skipped = [];
      const errors = [];
      for (const [id, value] of Object.entries(input || {})) {
        const def = registry.settingById.get(id);
        if (!def) {
          skipped.push({ id, reason: 'This build has no such setting.' });
          continue;
        }
        if (def.readOnly) {
          skipped.push({ id, reason: 'Fixed in this build.' });
          continue;
        }
        const check = registry.validate(id, value);
        if (!check.ok) {
          errors.push({ id, error: check.error });
          continue;
        }
        accepted[id] = check.value;
      }
      const result = patch(accepted, { ...meta, source: meta.source || 'import' });
      return { ...result, skipped, errors: [...errors, ...(result.errors || [])] };
    }

    return {
      registry,
      persistence,
      history,
      loaded,
      values,
      ui,
      get,
      getAll,
      patch,
      set,
      reset,
      resetCategory,
      resetAll,
      undo,
      snapshot,
      restoreSnapshot,
      orderedCategories,
      setUi,
      togglePinned,
      toggleHidden,
      moveCategory,
      toggleCollapsed,
      pushRecent,
      pushSearch,
      clearSearchHistory,
      resetUi,
      pinnedSettings,
      recentCategories,
      onChange,
      onBatch,
      on,
      onStatus,
      exportValues,
      importValues,
      flush: () => persistence.flush(),
      status: () => persistence.status()
    };
  }

  NS.createStore = createStore;
  // index.js reads NS.store.createStore; keep both shapes so the settings
  // bootstrap gets a real store and the null deref in profiles.active() cannot
  // abort renderer boot.
  NS.store = { createStore };
  if (typeof module === 'object' && module.exports) module.exports = { createStore };
})(typeof window !== 'undefined' ? window : globalThis);
