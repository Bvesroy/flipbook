/* ============================================================================
   Feature 41 — unlimited tab workspace: pure model.

   No DOM, no timers, no Electron, no I/O. Every function is a deterministic
   transformation of the workspace object it is handed, which is what makes
   ordering, grouping, close guards and LRU suspension testable without a
   window. The renderer's renderer/tabs/tab-model.js stays authoritative for the
   live strip; this module is the durable, main-process mirror used by the
   batch5 bridge and by other features via documented ops.

   Shared scalars come from main/batch5/contract.js — never duplicated here.
   ========================================================================== */
'use strict';

const { asId, asString, asJson, clamp, uid, now, parsePageRef } = require('../contract');

const VERSION = 1;
const STATUSES = Object.freeze(['active', 'suspended', 'loading']);
const COLORS = Object.freeze(['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'teal', 'grey']);
const ICONS = Object.freeze(['books', 'bookmark', 'heart', 'sparkles', 'tag', 'flask', 'doc', 'folder', 'note', 'clock']);
const DEFAULT_BUDGET = Object.freeze({ enabled: true, maxActive: 8, keepPinned: true, maxTabs: 0 });
const MAX_RECENT = 12;
const MAX_SNAPSHOTS = 20;
const MAX_TITLE = 200;

const clone = (value) => (value == null ? value : JSON.parse(JSON.stringify(value)));

// ------------------------------------------------------------------ scalars --

function normalizeColor(color) {
  if (color == null || color === '') return null;
  if (typeof color !== 'string') return null;
  const value = color.trim().toLowerCase();
  if (value === 'none' || value === 'default') return null;
  if (COLORS.includes(value)) return value;
  if (/^#[0-9a-f]{6}$/.test(value)) return value;
  if (/^#[0-9a-f]{3}$/.test(value)) {
    return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
  }
  return null; // invalid input becomes "no colour", never a CSS injection vector
}

function normalizeStatus(status) {
  const value = String(status || '').toLowerCase();
  return STATUSES.includes(value) ? value : 'loading';
}

/** A page ref is descriptive: keep the caller's number verbatim (no rounding
 *  or clamping) so `openAt` can round-trip the exact page it was given. */
function normalizePage(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 1;
}

/** Strictly increasing ISO timestamps: several synchronous activations can
 *  land in the same millisecond, which would make "recent" ordering ambiguous. */
let lastStampMs = 0;
function stamp() {
  const t = Date.now();
  lastStampMs = t > lastStampMs ? t : lastStampMs + 1;
  return new Date(lastStampMs).toISOString();
}

function normalizeTitle(value) {
  const text = asString(value, 'title', MAX_TITLE);
  return text || null;
}

function normalizeIcon(value) {
  const text = asString(value, 'icon', 40);
  if (!text) return null;
  return ICONS.includes(text.toLowerCase()) ? text.toLowerCase() : null;
}

function normalizeView(view) {
  const source = view && typeof view === 'object' ? view : {};
  const modes = ['book', 'single', 'double', 'scroll', 'grid'];
  const speeds = ['slow', 'normal', 'quick', 'instant'];
  const mode = asString(source.viewMode, 'viewMode', 20);
  const speed = asString(source.flipSpeed, 'flipSpeed', 20);
  return {
    page: Math.max(1, Math.round(clamp(source.page, 1, 1000000, 1))),
    zoom: Math.round(clamp(source.zoom, 60, 200, 100)),
    scrollTop: Math.max(0, clamp(source.scrollTop, 0, 1e9, 0)),
    scrollLeft: Math.max(0, clamp(source.scrollLeft, 0, 1e9, 0)),
    viewMode: mode && modes.includes(mode) ? mode : 'book',
    flipSpeed: speed && speeds.includes(speed) ? speed : 'normal'
  };
}

function normalizeLocation(location) {
  // parsePageRef enforces normalized 0..1 coordinates on the ORIGINAL page.
  const ref = parsePageRef(location || {});
  const pane = clamp(location && location.pane, 0, 15, 0);
  return {
    bookId: ref.bookId,
    page: ref.page,
    chapter: ref.chapter,
    section: ref.section,
    quote: ref.quote,
    rect: ref.rect,
    note: ref.note,
    pane: Math.trunc(pane)
  };
}

// --------------------------------------------------------------- identities --

function createWorkspace() {
  return {
    version: VERSION,
    tabs: [],
    groups: [],
    activeTabId: null,
    recent: [],
    snapshots: [],
    budget: { ...DEFAULT_BUDGET },
    savedAt: null
  };
}

function createTab(patch = {}) {
  const at = now();
  const source = patch && typeof patch === 'object' ? patch : {};
  const bookId = asId(source.bookId, 'bookId');
  return {
    id: asString(source.id, 'id', 120) || uid('tab'),
    bookId,
    title: normalizeTitle(source.title),
    color: normalizeColor(source.color),
    icon: normalizeIcon(source.icon),
    groupId: asString(source.groupId, 'groupId', 120) || null,
    pinned: Boolean(source.pinned),
    unsaved: Boolean(source.unsaved),
    // A newly created tab has no document yet: it is loading until the renderer
    // signals that the PDF has been acquired (update status -> 'active').
    status: normalizeStatus(source.status == null ? 'loading' : source.status),
    error: asString(source.error, 'error', 2000),
    view: normalizeView(source.view),
    location: normalizeLocation(source.location || source),
    createdAt: source.createdAt || at,
    updatedAt: source.updatedAt || at,
    lastActiveAt: source.lastActiveAt || at,
    suspendedAt: source.suspendedAt || null,
    loadCount: Math.max(0, Math.round(clamp(source.loadCount, 0, 1e9, 0)))
  };
}

function createGroup(patch = {}) {
  const source = patch && typeof patch === 'object' ? patch : {};
  const at = now();
  return {
    id: asString(source.id, 'id', 120) || uid('grp'),
    name: normalizeTitle(source.name) || 'New Group',
    color: normalizeColor(source.color) || 'blue',
    collapsed: Boolean(source.collapsed),
    position: Math.max(0, Math.round(clamp(source.position, 0, 1e9, 0))),
    createdAt: source.createdAt || at,
    updatedAt: source.updatedAt || at
  };
}

// ----------------------------------------------------------------- hydrate --

/** Coerce anything read from storage into a trustworthy workspace. Corrupt
 *  rows are dropped, ids deduplicated and orphan group references cleared. */
function hydrate(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const ws = createWorkspace();

  const groups = asJson(source.groups, []);
  const seenGroups = new Set();
  ws.groups = (Array.isArray(groups) ? groups : [])
    .filter((g) => g && typeof g === 'object')
    .map((g) => createGroup(g))
    .filter((g) => {
      if (seenGroups.has(g.id)) return false;
      seenGroups.add(g.id);
      return true;
    })
    .sort((a, b) => a.position - b.position || String(a.id).localeCompare(String(b.id)));

  const tabs = asJson(source.tabs, []);
  const seenTabs = new Set();
  ws.tabs = (Array.isArray(tabs) ? tabs : [])
    .filter((t) => t && typeof t === 'object')
    .map((t) => createTab(t))
    .map((t) => {
      if (t.groupId && !seenGroups.has(t.groupId)) t.groupId = null;
      if (t.pinned) t.groupId = null; // pinned shelf and groups are disjoint
      if (seenTabs.has(t.id)) t.id = uid('tab');
      seenTabs.add(t.id);
      return t;
    });
  normalizeOrder(ws);

  const recent = asJson(source.recent, []);
  ws.recent = (Array.isArray(recent) ? recent : [])
    .filter((e) => e && typeof e === 'object')
    .slice(0, MAX_RECENT)
    .map((e) => ({
      tab: createTab({ ...(e.tab || e), id: uid('tab') }),
      closedAt: e.closedAt || now(),
      index: Math.max(0, Math.round(clamp(e.index, 0, 1e9, 0)))
    }));

  const snapshots = asJson(source.snapshots, []);
  ws.snapshots = (Array.isArray(snapshots) ? snapshots : [])
    .filter((s) => s && typeof s === 'object' && s.state && typeof s.state === 'object')
    .slice(0, MAX_SNAPSHOTS)
    .map((s) => ({
      id: asString(s.id, 'id', 120) || uid('snap'),
      name: normalizeTitle(s.name) || 'Snapshot',
      createdAt: s.createdAt || now(),
      state: s.state
    }));

  ws.budget = { ...DEFAULT_BUDGET, ...(asJson(source.budget, {}) || {}) };
  ws.budget.maxActive = Math.max(1, Math.round(clamp(ws.budget.maxActive, 1, 256, DEFAULT_BUDGET.maxActive)));
  ws.budget.maxTabs = Math.max(0, Math.round(clamp(ws.budget.maxTabs, 0, 1e7, 0)));
  ws.budget.enabled = Boolean(ws.budget.enabled);
  ws.budget.keepPinned = Boolean(ws.budget.keepPinned);

  const requested = asString(source.activeTabId, 'activeTabId', 120);
  ws.activeTabId = ws.tabs.some((t) => t.id === requested) ? requested : (ws.tabs[0] ? ws.tabs[0].id : null);
  ws.savedAt = source.savedAt || null;
  return ws;
}

/** Pinned first; group members contiguous at the position of their first member. */
function normalizeOrder(ws) {
  const pinned = [];
  const rest = [];
  for (const tab of ws.tabs) (tab.pinned ? pinned : rest).push(tab);
  const placed = new Set();
  const ordered = [];
  for (const tab of rest) {
    if (placed.has(tab.id)) continue;
    if (tab.groupId) {
      for (const member of rest) {
        if (member.groupId === tab.groupId && !placed.has(member.id)) {
          placed.add(member.id);
          ordered.push(member);
        }
      }
    } else {
      placed.add(tab.id);
      ordered.push(tab);
    }
  }
  for (const tab of rest) if (!placed.has(tab.id)) ordered.push(tab);
  ws.tabs = [...pinned, ...ordered];
  return ws;
}

// ------------------------------------------------------------------- reads --

function getTab(ws, id) {
  if (!ws || !Array.isArray(ws.tabs)) return null;
  const key = asString(id, 'id', 120);
  return key ? (ws.tabs.find((t) => t.id === key) || null) : null;
}

function getGroup(ws, id) {
  if (!ws || !Array.isArray(ws.groups)) return null;
  const key = asString(id, 'id', 120);
  return key ? (ws.groups.find((g) => g.id === key) || null) : null;
}

function indexOfTab(ws, id) {
  return ws.tabs.findIndex((t) => t.id === id);
}

function publicTab(tab) {
  if (!tab) return null;
  const out = clone(tab);
  // The tab strip and the contract tests read page/zoom off the tab itself.
  // Keep them derived from the single view object so there is no second truth.
  out.page = out.view && out.view.page != null ? out.view.page : (out.location && out.location.page) || 1;
  out.zoom = out.view && out.view.zoom != null ? out.view.zoom : 100;
  out.loaded = out.status === 'active';
  return out;
}

function stats(ws) {
  const out = { total: ws.tabs.length, active: 0, suspended: 0, loading: 0, unsaved: 0, pinned: 0, groups: ws.groups.length };
  for (const t of ws.tabs) {
    out[t.status] = (out[t.status] || 0) + 1;
    if (t.unsaved) out.unsaved++;
    if (t.pinned) out.pinned++;
  }
  return out;
}

// --------------------------------------------------------------- tab edits --

function addTab(ws, patch = {}, options = {}) {
  const tab = createTab(patch);
  if (ws.tabs.some((t) => t.id === tab.id)) tab.id = uid('tab');
  if (!tab.groupId || !getGroup(ws, tab.groupId)) tab.groupId = null;
  if (tab.pinned) tab.groupId = null;

  const requested = Number(options.index);
  const index = Number.isInteger(requested) ? Math.max(0, Math.min(ws.tabs.length, requested)) : ws.tabs.length;
  if (tab.groupId) {
    const anchor = ws.tabs.findLastIndex((t) => t.groupId === tab.groupId && !t.pinned);
    ws.tabs.splice(anchor === -1 ? index : anchor + 1, 0, tab);
  } else {
    ws.tabs.splice(index, 0, tab);
  }
  if (!ws.activeTabId) ws.activeTabId = tab.id;
  normalizeOrder(ws);
  return tab;
}

function updateTab(ws, id, patch = {}) {
  const tab = getTab(ws, id);
  if (!tab) return null;
  const source = patch && typeof patch === 'object' ? patch : {};
  const guarded = (field, fallback) => (Object.prototype.hasOwnProperty.call(source, field) ? source[field] : fallback);

  const bookId = Object.prototype.hasOwnProperty.call(source, 'bookId') ? asId(source.bookId, 'bookId') : tab.bookId;
  const title = Object.prototype.hasOwnProperty.call(source, 'title') ? normalizeTitle(source.title) : tab.title;
  const color = Object.prototype.hasOwnProperty.call(source, 'color') ? normalizeColor(source.color) : tab.color;
  const icon = Object.prototype.hasOwnProperty.call(source, 'icon') ? normalizeIcon(source.icon) : tab.icon;
  const groupId = Object.prototype.hasOwnProperty.call(source, 'groupId')
    ? (asString(source.groupId, 'groupId', 120) || null) : tab.groupId;
  const pinned = Boolean(guarded('pinned', tab.pinned));
  const unsaved = Boolean(guarded('unsaved', tab.unsaved));
  const status = Object.prototype.hasOwnProperty.call(source, 'status') ? normalizeStatus(source.status) : tab.status;
  const error = Object.prototype.hasOwnProperty.call(source, 'error') ? asString(source.error, 'error', 2000) : tab.error;

  tab.bookId = bookId;
  tab.title = title;
  tab.color = color;
  tab.icon = icon;
  tab.groupId = pinned ? null : (groupId && getGroup(ws, groupId) ? groupId : null);
  tab.pinned = pinned;
  tab.unsaved = unsaved;
  if (status !== tab.status) {
    if (status === 'suspended') tab.suspendedAt = now();
    else if (status === 'active') { tab.suspendedAt = null; tab.loadCount++; }
    tab.status = status;
  }
  tab.error = error;
  if (source.view != null) tab.view = normalizeView({ ...tab.view, ...(source.view || {}) });
  if (source.location != null) tab.location = normalizeLocation({ ...tab.location, ...(source.location || {}) });
  tab.updatedAt = now();
  normalizeOrder(ws);
  return tab;
}

function removeTab(ws, id) {
  const index = indexOfTab(ws, id);
  if (index === -1) return null;
  const [removed] = ws.tabs.splice(index, 1);
  if (ws.activeTabId === removed.id) {
    const next = ws.tabs[index] || ws.tabs[index - 1] || null;
    ws.activeTabId = next ? next.id : null;
  }
  return removed;
}

function renameTab(ws, id, title) {
  return updateTab(ws, id, { title });
}

function setColor(ws, ids, color) {
  const list = Array.isArray(ids) ? ids : [ids];
  const changed = [];
  for (const id of list) {
    const tab = updateTab(ws, id, { color });
    if (tab) changed.push(tab);
  }
  return changed;
}

function setPinned(ws, id, pinned) {
  const tab = getTab(ws, id);
  if (!tab) return null;
  return updateTab(ws, id, { pinned, groupId: pinned ? null : tab.groupId });
}

function setUnsaved(ws, id, dirty) {
  return updateTab(ws, id, { unsaved: Boolean(dirty) });
}

function setStatus(ws, id, status, error = null) {
  return updateTab(ws, id, { status, error });
}

function activateTab(ws, id) {
  const tab = getTab(ws, id);
  if (!tab) return null;
  ws.activeTabId = tab.id;
  tab.lastActiveAt = now();
  tab.updatedAt = tab.lastActiveAt;
  // A suspended tab must reload its document lazily on the next focus.
  if (tab.status === 'suspended') {
    tab.status = 'loading';
    tab.suspendedAt = null;
  }
  applyBudget(ws);
  return tab;
}

function reorderTab(ws, id, toIndex) {
  const from = indexOfTab(ws, id);
  if (from === -1) return null;
  let target = Math.round(clamp(toIndex, 0, Math.max(0, ws.tabs.length - 1), from));
  const [moved] = ws.tabs.splice(from, 1);
  if (target > from) target--;
  ws.tabs.splice(Math.max(0, Math.min(ws.tabs.length, target)), 0, moved);
  normalizeOrder(ws);
  return moved;
}

function duplicateTab(ws, id) {
  const source = getTab(ws, id);
  if (!source) return null;
  const at = indexOfTab(ws, id);
  return addTab(ws, {
    bookId: source.bookId,
    title: source.title ? `${source.title} copy` : null,
    color: source.color,
    icon: source.icon,
    groupId: source.groupId,
    pinned: false,
    unsaved: false,
    status: 'loading',
    view: clone(source.view),
    location: clone(source.location)
  }, { index: at + 1 });
}

// -------------------------------------------------------------- group edits --

function addGroup(ws, patch = {}) {
  const group = createGroup(patch);
  while (ws.groups.some((g) => g.id === group.id)) group.id = uid('grp');
  ws.groups.push(group);
  ws.groups.sort((a, b) => a.position - b.position || String(a.id).localeCompare(String(b.id)));
  return group;
}

function updateGroup(ws, id, patch = {}) {
  const group = getGroup(ws, id);
  if (!group) return null;
  const source = patch && typeof patch === 'object' ? patch : {};
  if (Object.prototype.hasOwnProperty.call(source, 'name')) group.name = normalizeTitle(source.name) || group.name;
  if (Object.prototype.hasOwnProperty.call(source, 'color')) group.color = normalizeColor(source.color) || group.color;
  if (Object.prototype.hasOwnProperty.call(source, 'collapsed')) group.collapsed = Boolean(source.collapsed);
  if (Object.prototype.hasOwnProperty.call(source, 'position')) {
    group.position = Math.max(0, Math.round(clamp(source.position, 0, 1e9, group.position)));
  }
  group.updatedAt = now();
  ws.groups.sort((a, b) => a.position - b.position || String(a.id).localeCompare(String(b.id)));
  if (group.collapsed) {
    const active = getTab(ws, ws.activeTabId);
    if (active && active.groupId === group.id) {
      const visible = ws.tabs.find((t) => !t.groupId || !getGroup(ws, t.groupId).collapsed);
      ws.activeTabId = visible ? visible.id : null;
    }
  }
  return group;
}

function assignGroup(ws, ids, groupId) {
  const target = groupId ? getGroup(ws, groupId) : null;
  const list = Array.isArray(ids) ? ids : [ids];
  const moved = [];
  for (const id of list) {
    const tab = updateTab(ws, id, { groupId: target ? target.id : null, pinned: false });
    if (tab) moved.push(tab);
  }
  normalizeOrder(ws);
  return moved;
}

function deleteGroup(ws, id, { closeTabs = false } = {}) {
  const group = getGroup(ws, id);
  if (!group) return { group: null, removed: [] };
  const members = ws.tabs.filter((t) => t.groupId === group.id);
  const unsavedIds = members.filter((t) => t.unsaved).map((t) => t.id);
  if (closeTabs && unsavedIds.length) {
    return { group, removed: [], blocked: true, unsavedIds };
  }
  const removed = [];
  if (closeTabs) {
    for (const tab of members) {
      pushRecent(ws, tab);
      removed.push(tab);
    }
    ws.tabs = ws.tabs.filter((t) => t.groupId !== group.id);
    if (!getTab(ws, ws.activeTabId)) ws.activeTabId = ws.tabs[0] ? ws.tabs[0].id : null;
  } else {
    for (const tab of members) tab.groupId = null;
  }
  ws.groups = ws.groups.filter((g) => g.id !== group.id);
  normalizeOrder(ws);
  return { group, removed, blocked: false, unsavedIds: [] };
}

// ------------------------------------------------------------------- recent --

function pushRecent(ws, tab) {
  if (!ws || !tab) return ws;
  const snapshot = createTab({ ...clone(tab), id: uid('tab') });
  ws.recent = [{ tab: snapshot, closedAt: now(), index: ws.tabs.indexOf(tab) }, ...(ws.recent || [])].slice(0, MAX_RECENT);
  return ws;
}

function listRecent(ws, { limit = MAX_RECENT, kind = 'closed' } = {}) {
  const cap = Math.max(1, Math.min(Math.round(clamp(limit, 1, MAX_RECENT, MAX_RECENT)), MAX_RECENT));
  if (String(kind) === 'active') {
    return ws.tabs.slice()
      .sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))
      .slice(0, cap)
      .map((t) => ({ tab: publicTab(t), visitedAt: t.lastActiveAt }));
  }
  return (ws.recent || []).slice(0, cap).map((e) => ({ tab: publicTab(e.tab), closedAt: e.closedAt, index: e.index }));
}

function takeRecent(ws) {
  if (!ws.recent || !ws.recent.length) return null;
  const [entry] = ws.recent.splice(0, 1);
  const tab = addTab(ws, { ...clone(entry.tab), id: entry.tab.id, pinned: false });
  return { tab, closedAt: entry.closedAt };
}

// ------------------------------------------------------ close with a guard --

function closeTabs(ws, ids, { force = false } = {}) {
  const targets = (Array.isArray(ids) ? ids : [ids])
    .map((id) => getTab(ws, id))
    .filter(Boolean);
  const idsOut = targets.map((t) => t.id);
  const unsavedIds = targets.filter((t) => t.unsaved).map((t) => t.id);
  if (unsavedIds.length && !force) {
    return { closed: false, blocked: true, reason: 'unsaved-changes', requestedIds: idsOut, unsavedIds, tabs: [] };
  }
  const closed = [];
  for (const tab of targets) {
    pushRecent(ws, tab);
    const removed = removeTab(ws, tab.id);
    if (removed) closed.push(removed);
  }
  return { closed: true, blocked: false, reason: null, requestedIds: idsOut, unsavedIds, tabs: closed };
}

// -------------------------------------------------------- resource budget --

/**
 * Suspend least-recently-used loaded tabs beyond `budget.maxActive`. The focused
 * tab is never suspended, and pinned tabs are exempt while `keepPinned` holds.
 * Returns the ids actually suspended so the caller can tell the renderer which
 * documents to release.
 */
function applyBudget(ws) {
  if (!ws.budget || !ws.budget.enabled) return [];
  const loaded = ws.tabs.filter((t) => t.status === 'active' || t.status === 'loading');
  const excess = loaded.length - ws.budget.maxActive;
  if (excess <= 0) return [];
  const candidates = loaded
    .filter((t) => t.id !== ws.activeTabId && !(ws.budget.keepPinned && t.pinned))
    .sort((a, b) => Date.parse(a.lastActiveAt) - Date.parse(b.lastActiveAt));
  const suspended = [];
  for (const tab of candidates) {
    if (suspended.length >= excess) break;
    tab.status = 'suspended';
    tab.suspendedAt = now();
    tab.updatedAt = tab.suspendedAt;
    suspended.push(tab.id);
  }
  return suspended;
}

function setBudget(ws, patch = {}) {
  const source = patch && typeof patch === 'object' ? patch : {};
  if (Object.prototype.hasOwnProperty.call(source, 'enabled')) ws.budget.enabled = Boolean(source.enabled);
  if (Object.prototype.hasOwnProperty.call(source, 'keepPinned')) ws.budget.keepPinned = Boolean(source.keepPinned);
  if (Object.prototype.hasOwnProperty.call(source, 'maxActive')) {
    ws.budget.maxActive = Math.max(1, Math.round(clamp(source.maxActive, 1, 256, DEFAULT_BUDGET.maxActive)));
  }
  if (Object.prototype.hasOwnProperty.call(source, 'maxTabs')) {
    ws.budget.maxTabs = Math.max(0, Math.round(clamp(source.maxTabs, 0, 1e7, 0)));
  }
  return clone(ws.budget);
}

function suspendTab(ws, id, { force = false } = {}) {
  const tab = getTab(ws, id);
  if (!tab) return null;
  if (tab.id === ws.activeTabId && !force) return tab; // never blank the focused tab silently
  if (tab.status === 'suspended') return tab;
  tab.status = 'suspended';
  tab.suspendedAt = now();
  tab.updatedAt = tab.suspendedAt;
  if (force && tab.id === ws.activeTabId) {
    const next = ws.tabs.find((t) => t.id !== tab.id && t.status !== 'suspended') || null;
    ws.activeTabId = next ? next.id : null;
  }
  return tab;
}

function resumeTab(ws, id) {
  const tab = getTab(ws, id);
  if (!tab) return null;
  if (tab.status !== 'loading') {
    tab.status = 'loading';
    tab.suspendedAt = null;
    tab.updatedAt = now();
  }
  return tab;
}

// -------------------------------------------------------------- snapshots --

function saveSnapshot(ws, name) {
  const snapshot = {
    id: uid('snap'),
    name: normalizeTitle(name) || `Snapshot ${new Date().toLocaleString()}`,
    createdAt: now(),
    state: {
      tabs: clone(ws.tabs),
      groups: clone(ws.groups),
      activeTabId: ws.activeTabId,
      recent: clone(ws.recent),
      budget: clone(ws.budget)
    }
  };
  ws.snapshots = [snapshot, ...(ws.snapshots || [])].slice(0, MAX_SNAPSHOTS);
  return publicSnapshot(snapshot);
}

function publicSnapshot(snapshot) {
  if (!snapshot) return null;
  return {
    id: snapshot.id,
    name: snapshot.name,
    createdAt: snapshot.createdAt,
    tabCount: Array.isArray(snapshot.state && snapshot.state.tabs) ? snapshot.state.tabs.length : 0
  };
}

function listSnapshots(ws) {
  return (ws.snapshots || []).map(publicSnapshot);
}

function restoreSnapshot(ws, id) {
  const key = asString(id, 'id', 120);
  const snapshot = (ws.snapshots || []).find((s) => s.id === key);
  if (!snapshot) return null;
  const restored = hydrate(snapshot.state);
  ws.tabs = restored.tabs;
  ws.groups = restored.groups;
  ws.recent = restored.recent;
  ws.budget = restored.budget;
  ws.activeTabId = restored.activeTabId;
  ws.savedAt = now();
  return { id: snapshot.id, tabs: ws.tabs.length, groups: ws.groups.length, activeTabId: ws.activeTabId };
}

function deleteSnapshot(ws, id) {
  const key = asString(id, 'id', 120);
  const before = ws.snapshots.length;
  ws.snapshots = ws.snapshots.filter((s) => s.id !== key);
  return ws.snapshots.length !== before;
}

// ------------------------------------------------------------- serialization --

function toStorage(ws) {
  return {
    version: VERSION,
    tabs: clone(ws.tabs),
    groups: clone(ws.groups),
    activeTabId: ws.activeTabId,
    recent: clone(ws.recent),
    snapshots: clone(ws.snapshots),
    budget: clone(ws.budget),
    savedAt: now()
  };
}

module.exports = {
  VERSION, STATUSES, COLORS, ICONS, DEFAULT_BUDGET, MAX_RECENT, MAX_SNAPSHOTS,
  clone, normalizeColor, normalizeStatus, normalizeTitle, normalizeIcon, normalizeView, normalizeLocation,
  createWorkspace, createTab, createGroup, hydrate, normalizeOrder,
  getTab, getGroup, indexOfTab, publicTab, stats,
  addTab, updateTab, removeTab, renameTab, setColor, setPinned, setUnsaved, setStatus,
  activateTab, reorderTab, duplicateTab,
  addGroup, updateGroup, assignGroup, deleteGroup,
  pushRecent, listRecent, takeRecent, closeTabs,
  applyBudget, setBudget, suspendTab, resumeTab,
  saveSnapshot, publicSnapshot, listSnapshots, restoreSnapshot, deleteSnapshot,
  toStorage
};
