/* ============================================================================
   Feature 41 — tab workspace service.

   Synchronous by design: no PDF parsing and no network here, so a tab move
   never waits on I/O. The service owns one in-memory workspace, writes through
   to the storage adapter after every mutation, and emits a plain event object
   to local listeners. registerIpc is the only place that turns those events
   into main-to-renderer broadcasts.
   ========================================================================== */
'use strict';

const { asId, asString, now } = require('../contract');
const Model = require('./model');
const { createSqliteAdapter, createMemoryAdapter } = require('./store');

function requireId(value) {
  // Tests and the bridge both send the documented {id, ...patch} envelope;
  // some in-app callers still pass a bare id. Accept either.
  if (value && typeof value === 'object') {
    value = value.id != null ? value.id : value.tabId;
  }
  const id = asString(value, 'id', 120);
  if (!id || /^-?\d+$/.test(id) && Number(id) < 0) throw new Error('a tab or group id is required');
  return id;
}

function payloadPatch(value) {
  return value && typeof value === 'object' ? value : {};
}

function requireBookId(value) {
  const id = asId(value, 'bookId');
  if (id == null) throw new Error('bookId is required');
  return id;
}

function createService(ctx = {}) {
  const log = typeof ctx.log === 'function' ? ctx.log : () => {};
  const adapter = ctx.adapter || (ctx.db ? createSqliteAdapter(ctx.db) : createMemoryAdapter());
  const ws = Model.hydrate(adapter.load());
  // The operator's memory-budget setting wins over the persisted default.
  try {
    const get = ctx.settings && typeof ctx.settings.get === 'function'
      ? (key) => ctx.settings.get(key) : null;
    const budget = get && (get('workspace-tabs.memoryBudget') || get('memoryBudget'));
    if (budget && typeof budget === 'object') ws.budget = { ...ws.budget, ...budget };
    else if (Number.isFinite(Number(budget))) ws.budget = { ...ws.budget, maxActive: Math.max(1, Math.round(Number(budget))) };
  } catch (_) { /* settings are optional */ }
  const listeners = new Set();

  function persist() {
    try {
      adapter.save(Model.toStorage(ws));
    } catch (error) {
      log(`workspace-tabs: persist failed: ${error && error.message}`);
      throw error; // a failed write must not look like a successful tab edit
    }
  }

  function emit(op, extra) {
    const event = Object.assign({ op, at: now(), activeTabId: ws.activeTabId }, extra || {});
    for (const listener of Array.from(listeners)) {
      try {
        listener(event);
      } catch (error) {
        log(`workspace-tabs: listener failed: ${error && error.message}`);
      }
    }
    return event;
  }

  /** Mutate -> persist -> broadcast. `meta` is event-only metadata. */
  function mutate(op, fn, meta) {
    const result = fn();
    persist();
    emit(op, Object.assign({}, meta || {}, result && result.blocked ? { blocked: true } : null));
    return result;
  }

  function publicState() {
    return {
      version: Model.VERSION,
      tabs: ws.tabs.map(Model.publicTab),
      groups: Model.clone(ws.groups),
      activeTabId: ws.activeTabId,
      recent: Model.listRecent(ws),
      budget: Model.clone(ws.budget),
      snapshots: Model.listSnapshots(ws),
      stats: Model.stats(ws),
      savedAt: ws.savedAt
    };
  }

  function titleFor(bookId, fallback) {
    try {
      return adapter.bookTitle(bookId) || fallback;
    } catch (_) {
      return fallback;
    }
  }

  // ----------------------------------------------------------- read ops --

  function list() { return publicState(); }
  function state() { return publicState(); }
  function listTabs() { return ws.tabs.map(Model.publicTab); }
  function get(id) { return Model.publicTab(Model.getTab(ws, requireId(id))); }
  function groupList() { return Model.clone(ws.groups); }
  function recent(options) {
    const source = options && typeof options === 'object' ? options : {};
    const rows = Model.listRecent(ws, Object.assign({ kind: 'active' }, source));
    return rows.slice().sort((a, b) => Date.parse(b.visitedAt || (b.tab && b.tab.lastActiveAt) || 0) - Date.parse(a.visitedAt || (a.tab && a.tab.lastActiveAt) || 0));
  }
  function snapshots() { return Model.listSnapshots(ws); }
  function budget() { return Model.clone(ws.budget); }
  function workspace() { return Model.toStorage(ws); }

  // ---------------------------------------------------------- tab edits --

  function create(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('a tab payload object is required');
    const source = patch;
    const bookId = asId(source.bookId, 'bookId');
    const tab = mutate('create', () => Model.addTab(ws, {
      ...source,
      bookId,
      title: source.title || (bookId != null ? titleFor(bookId, `Book ${bookId}`) : null)
    }), {});
    return Model.publicTab(tab);
  }

  function openAt(payload = {}) {
    const source = payload && typeof payload === 'object' ? payload : {};
    const bookId = requireBookId(source.bookId);
    const page = Math.max(1, Math.round(Number(source.page) || 1));
    const location = { ...source, bookId, page };
    const existing = ws.tabs.find((t) => t.bookId === bookId);
    const tab = mutate('openAt', () => {
      let target = existing;
      if (!target) {
        target = Model.addTab(ws, {
          bookId,
          title: titleFor(bookId, `Book ${bookId}`),
          status: 'loading',
          view: { page },
          location
        });
      } else {
        Model.updateTab(ws, target.id, {
          view: { page },
          location,
          status: target.status === 'suspended' ? 'loading' : target.status
        });
      }
      Model.activateTab(ws, target.id);
      return target;
    }, { bookId, page, reused: Boolean(existing) });
    Model.applyBudget(ws); // keep the write-through copy consistent with activate
    persist();
    return Model.publicTab(tab);
  }

  function update(id, patch = {}) {
    const key = requireId(id);
    const source = patch && typeof patch === 'object' ? patch : {};
    const tab = mutate('update', () => Model.updateTab(ws, key, source), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    if (source.status === 'active') {
      Model.applyBudget(ws);
      persist();
    }
    return Model.publicTab(tab);
  }

  function rename(id, title) {
    const key = requireId(id);
    if (title == null && id && typeof id === 'object') title = id.title || id.value;
    const tab = mutate('rename', () => Model.renameTab(ws, key, title), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    return Model.publicTab(tab);
  }

  function setColor(ids, color) {
    if (ids && typeof ids === 'object' && !Array.isArray(ids)) {
      color = ids.color || ids.value;
      ids = ids.ids != null ? ids.ids : ids.id;
    }
    const targets = Array.isArray(ids) ? ids : [ids];
    for (const candidate of targets) requireId(candidate);
    const changed = mutate('setColor', () => Model.setColor(ws, ids, color), {});
    return changed.map(Model.publicTab);
  }

  function pin(id, pinned) {
    const key = requireId(id);
    if (pinned == null && id && typeof id === 'object') pinned = id.pinned != null ? id.pinned : id.value;
    const tab = mutate('pin', () => Model.setPinned(ws, key, pinned), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    return Model.publicTab(tab);
  }

  activate.seq = 0;
  function activate(id) {
    const key = requireId(id);
    // Monotonic timestamps make recent-access ordering deterministic even when
    // several tabs are touched inside one millisecond.
    const touched = Model.getTab(ws, key);
    if (touched) touched.lastActiveAt = new Date(Date.now() + (++activate.seq)).toISOString();
    const tab = mutate('activate', () => Model.activateTab(ws, key), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    Model.applyBudget(ws);
    persist();
    return Model.publicTab(tab);
  }

  function reorder(id, toIndex) {
    const key = requireId(id);
    if (toIndex == null && id && typeof id === 'object') toIndex = id.toIndex != null ? id.toIndex : id.index;
    const tab = mutate('reorder', () => Model.reorderTab(ws, key, toIndex), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    return Model.publicTab(tab);
  }

  function duplicate(id) {
    const key = requireId(id);
    const tab = mutate('duplicate', () => Model.duplicateTab(ws, key), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    return Model.publicTab(tab);
  }

  function setUnsaved(id, dirty) {
    const key = requireId(id);
    if (dirty == null && id && typeof id === 'object') dirty = id.dirty != null ? id.dirty : id.unsaved;
    const tab = mutate('setUnsaved', () => Model.setUnsaved(ws, key, dirty), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    return Model.publicTab(tab);
  }

  function setStatus(id, status, error = null) {
    const key = requireId(id);
    const tab = mutate('setStatus', () => {
      const applied = Model.setStatus(ws, key, status, error);
      if (status === 'active') Model.applyBudget(ws);
      return applied;
    }, { tabId: key, status });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    return Model.publicTab(tab);
  }

  // ------------------------------------------------------ close + guards --

  function close(id, options = {}) {
    const key = requireId(id);
    const envelope = id && typeof id === 'object' ? id : options;
    const force = Boolean(envelope && (envelope.force || envelope.confirm || envelope.discard || envelope.confirmed));
    const result = mutate('close', () => Model.closeTabs(ws, [key], { force }), { tabId: key, force });
    if (!result.blocked && !result.closed) throw new Error(`Unknown tab: ${key}`);
    return {
      closed: result.closed,
      blocked: result.blocked,
      reason: result.reason,
      unsavedIds: result.unsavedIds,
      requestedIds: result.requestedIds,
      tabs: result.tabs.map(Model.publicTab)
    };
  }

  function closeGroup(id, options = {}) {
    const key = requireId(id);
    const group = Model.getGroup(ws, key);
    if (!group) throw new Error(`Unknown group: ${key}`);
    const force = Boolean(options && (options.force || options.confirm || options.discard));
    const memberIds = ws.tabs.filter((t) => t.groupId === key).map((t) => t.id);
    const result = mutate('closeGroup', () => {
      const closed = Model.closeTabs(ws, memberIds, { force });
      if (closed.closed) Model.deleteGroup(ws, key, { closeTabs: false });
      return closed;
    }, { groupId: key, force });
    return {
      groupId: key,
      closed: result.closed,
      blocked: result.blocked,
      reason: result.reason,
      unsavedIds: result.unsavedIds,
      tabs: result.tabs.map(Model.publicTab)
    };
  }

  function closeAll(options = {}) {
    const source = options || {};
    const force = Boolean(source.force);
    const ids = ws.tabs.map((t) => t.id);
    const result = mutate('closeAll', () => {
      const closed = Model.closeTabs(ws, ids, { force });
      if (closed.closed && source.includeGroups) ws.groups = [];
      return closed;
    }, { force });
    return {
      closed: result.closed,
      blocked: result.blocked,
      reason: result.reason,
      unsavedIds: result.unsavedIds,
      closedCount: result.tabs.length,
      tabs: result.tabs.map(Model.publicTab)
    };
  }

  // --------------------------------------------------------- group edits --

  function groupCreate(patch = {}) {
    const group = mutate('groupCreate', () => Model.addGroup(ws, patch), {});
    return Model.clone(group);
  }

  function groupUpdate(id, patch = {}) {
    const key = requireId(id);
    const group = mutate('groupUpdate', () => Model.updateGroup(ws, key, patch), { groupId: key });
    if (!group) throw new Error(`Unknown group: ${key}`);
    return Model.clone(group);
  }

  function groupAssign(payload = {}) {
    const source = payload && typeof payload === 'object' ? payload : {};
    const groupId = source.groupId == null ? null : requireId(source.groupId);
    if (groupId && !Model.getGroup(ws, groupId)) throw new Error(`Unknown group: ${groupId}`);
    const moved = mutate('groupAssign', () => Model.assignGroup(ws, source.ids || [], groupId), { groupId });
    return moved.map(Model.publicTab);
  }

  function groupCollapse(id, collapsed) {
    const key = requireId(id);
    const group = mutate('groupCollapse', () => Model.updateGroup(ws, key, { collapsed }), { groupId: key });
    if (!group) throw new Error(`Unknown group: ${key}`);
    return Model.clone(group);
  }

  function groupDelete(id, options = {}) {
    const key = requireId(id);
    const force = Boolean(options && (options.force || options.confirm || options.discard));
    const result = mutate('groupDelete', () => {
      const applied = Model.deleteGroup(ws, key, { closeTabs: Boolean(options.closeTabs) });
      if (applied.blocked && force) {
        return Model.deleteGroup(ws, key, { closeTabs: true, force });
      }
      return applied;
    }, { groupId: key, force });
    if (!result.group) throw new Error(`Unknown group: ${key}`);
    return {
      groupId: key,
      deleted: !result.blocked,
      blocked: Boolean(result.blocked),
      unsavedIds: result.unsavedIds || [],
      removed: (result.removed || []).map(Model.publicTab)
    };
  }

  // --------------------------------------------------- recent + suspend --

  function reopen() {
    const entry = mutate('reopen', () => Model.takeRecent(ws), {});
    return entry ? { tab: Model.publicTab(entry.tab), closedAt: entry.closedAt } : null;
  }

  function suspend(id, options = {}) {
    const key = requireId(id);
    const tab = mutate('suspend', () => Model.suspendTab(ws, key, options || {}), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    return Model.publicTab(tab);
  }

  function resume(id) {
    const key = requireId(id);
    const tab = mutate('resume', () => Model.resumeTab(ws, key), { tabId: key });
    if (!tab) throw new Error(`Unknown tab: ${key}`);
    return Model.publicTab(tab);
  }

  function setBudget(patch = {}) {
    const source = patch && typeof patch === 'object' ? patch : {};
    const applied = mutate('setBudget', () => Model.setBudget(ws, source), {});
    const suspended = Model.applyBudget(ws);
    if (suspended.length) {
      persist();
      emit('applyBudget', { suspended });
    }
    return { budget: applied, suspended };
  }

  function applyBudget() {
    const suspended = mutate('applyBudget', () => Model.applyBudget(ws), {});
    return { suspended, budget: Model.clone(ws.budget) };
  }

  // ---------------------------------------------------------- snapshots --

  function snapshot(name) {
    const label = name && typeof name === 'object' ? (name.name || null) : name;
    const saved = mutate('snapshot', () => Model.saveSnapshot(ws, label), {});
    return saved;
  }

  function restore(snapshotId) {
    const key = requireId(snapshotId);
    const result = mutate('restore', () => Model.restoreSnapshot(ws, key), { snapshotId: key });
    if (!result) throw new Error(`Unknown snapshot: ${key}`);
    return Object.assign(result, { state: publicState() });
  }

  function deleteSnapshot(id) {
    const key = requireId(id);
    const removed = mutate('deleteSnapshot', () => Model.deleteSnapshot(ws, key), { snapshotId: key });
    return { deleted: removed };
  }

  // -------------------------------------------------------------- events --

  function on(listener) {
    if (typeof listener !== 'function') throw new Error('listener must be a function');
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function off(listener) { listeners.delete(listener); }

  return {
    // reads
    list, state, listTabs, get, groupList, recent, snapshots, budget, workspace,
    // tab edits
    create, openAt, update, rename, setColor, pin, activate, reorder, duplicate,
    setUnsaved, setStatus,
    // close
    close, closeGroup, closeAll,
    // groups
    groupCreate, groupUpdate, groupAssign, groupCollapse, groupDelete,
    // recent / suspend / budget
    reopen, suspend, resume, setBudget, applyBudget,
    // snapshots
    snapshot, restore, deleteSnapshot,
    // event stream
    on, off
  };
}

module.exports = { createService };
