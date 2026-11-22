/* ============================================================================
   Settings history and snapshots.

   Every write that changes a value can leave a record: which setting, the old
   and new value, when, and what caused it (a person, a profile, an import, a
   reset). Credentials are never recorded, even if a future definition tries.
   ========================================================================== */
(function (root) {
  'use strict';

  const NS = (root.FlipbookSettings = root.FlipbookSettings || {});
  const MAX_ENTRIES = 600;
  const MAX_SNAPSHOTS = 20;

  function isSecretId(id) {
    return /(^|\.)(apiKey|key|token|password|secret|credential|passphrase)(\.|$)/i.test(String(id || ''));
  }

  function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      return null;
    }
  }

  function createHistory({ persistence, registry, key = 'flipbook.settings.history.v1', snapshotKey = 'flipbook.settings.snapshots.v1', now = Date.now } = {}) {
    const doc = persistence.read(key, null);
    let entries = doc && Array.isArray(doc.entries) ? doc.entries : [];
    let snapshots = (persistence.read(snapshotKey, null) || {}).snapshots || [];
    const listeners = new Set();

    function emit() {
      for (const fn of listeners) {
        try {
          fn();
        } catch (_) {
          /* listeners are observers */
        }
      }
    }

    function persist() {
      void persistence.write(key, { version: 1, entries });
      void persistence.write(snapshotKey, { version: 1, snapshots });
      emit();
    }

    function sanitize(entry) {
      if (!entry) return null;
      const settingId = entry.settingId || entry.id;
      if (!settingId) return null;
      if (isSecretId(settingId)) return null;
      const def = registry && registry.settingById.get(settingId);
      if (def && def.integration === 'secret') return null;
      return {
        id: entry.historyId || `h_${now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        settingId,
        category: entry.category || (def && def.category) || 'general',
        title: entry.title || (def && def.title) || settingId,
        oldValue: clone(entry.oldValue),
        newValue: clone(entry.newValue),
        at: entry.at || now(),
        source: entry.source || 'manual',
        profileId: entry.profileId || null,
        profileName: entry.profileName || null,
        undone: Boolean(entry.undone)
      };
    }

    /** Record a batch of changes in one timestamped group. */
    function record(changes, meta = {}) {
      const clean = (changes || []).map(sanitize).filter(Boolean);
      if (!clean.length) return [];
      const at = meta.at || now();
      const group = meta.group || `g_${at.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const stamped = clean.map((entry) => ({ ...entry, group, at, source: meta.source || entry.source || 'manual', profileId: meta.profileId || entry.profileId || null, profileName: meta.profileName || entry.profileName || null }));
      entries = [...stamped, ...entries].slice(0, MAX_ENTRIES);
      persist();
      return stamped;
    }

    function all() {
      return entries.slice();
    }

    function query({ text = '', category = '', settingId = '', source = '', since = 0, until = 0, includeUndone = true } = {}) {
      const needle = String(text || '').trim().toLowerCase();
      return entries.filter((entry) => {
        if (!includeUndone && entry.undone) return false;
        if (category && entry.category !== category) return false;
        if (settingId && entry.settingId !== settingId) return false;
        if (source && entry.source !== source) return false;
        if (since && entry.at < since) return false;
        if (until && entry.at > until) return false;
        if (!needle) return true;
        return `${entry.title} ${entry.settingId} ${entry.category} ${entry.profileName || ''}`
          .toLowerCase()
          .includes(needle);
      });
    }

    function get(id) {
      return entries.find((entry) => entry.id === id) || null;
    }

    function markUndone(id) {
      const entry = entries.find((item) => item.id === id);
      if (!entry) return null;
      entry.undone = true;
      persist();
      return entry;
    }

    function clear() {
      entries = [];
      persist();
    }

    /** Import a validated batch from another Mac. Unknown settings and secret
     *  ids are dropped; nothing from the file is trusted as-is. */
    function importEntries(input) {
      const valid = [];
      for (const raw of Array.isArray(input) ? input : []) {
        if (!raw || !registry.settingById.has(raw.settingId)) continue;
        if (isSecretId(raw.settingId)) continue;
        const def = registry.settingById.get(raw.settingId);
        if (def && def.integration === 'secret') continue;
        const oldCheck = registry.validate(raw.settingId, raw.oldValue);
        const newCheck = registry.validate(raw.settingId, raw.newValue);
        if (!oldCheck.ok || !newCheck.ok) continue;
        valid.push({
          id: `hi_${now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
          settingId: raw.settingId,
          category: def.category,
          title: def.title,
          oldValue: oldCheck.value,
          newValue: newCheck.value,
          at: Number(raw.at) || now(),
          source: 'import',
          profileId: null,
          profileName: null,
          undone: false
        });
      }
      if (!valid.length) return { ok: false, ids: [], count: 0, error: 'No usable history entries were found.' };
      entries = [...valid, ...entries].slice(0, MAX_ENTRIES);
      persist();
      return { ok: true, ids: valid.map((entry) => entry.id), count: valid.length };
    }

    function remove(ids) {
      const wanted = new Set(ids || []);
      if (!wanted.size) return 0;
      const before = entries.length;
      entries = entries.filter((entry) => !wanted.has(entry.id));
      if (entries.length !== before) persist();
      return before - entries.length;
    }

    function addSnapshot(label, values, meta = {}) {
      const clean = {};
      for (const [id, value] of Object.entries(values || {})) {
        if (isSecretId(id)) continue;
        const def = registry && registry.settingById.get(id);
        if (def && def.integration === 'secret') continue;
        clean[id] = clone(value);
      }
      const snapshot = {
        id: `s_${now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        label: label || 'Snapshot',
        at: now(),
        values: clean,
        source: meta.source || 'manual'
      };
      snapshots = [snapshot, ...snapshots].slice(0, MAX_SNAPSHOTS);
      persist();
      return snapshot;
    }

    function listSnapshots() {
      return snapshots.map(({ id, label, at, source }) => ({ id, label, at, source }));
    }

    function getSnapshot(id) {
      return snapshots.find((snapshot) => snapshot.id === id) || null;
    }

    function removeSnapshot(id) {
      snapshots = snapshots.filter((snapshot) => snapshot.id !== id);
      persist();
    }

    function onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }

    return {
      record,
      all,
      query,
      get,
      markUndone,
      remove,
      clear,
      addSnapshot,
      listSnapshots,
      getSnapshot,
      removeSnapshot,
      onChange,
      isSecretId,
      MAX_ENTRIES
    };
  }

  NS.history = { createHistory, isSecretId };
  if (typeof module === 'object' && module.exports) module.exports = NS.history;
})(typeof window !== 'undefined' ? window : globalThis);
