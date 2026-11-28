/* ============================================================================
   Space model — many workspaces, one window.

   Pure data, no DOM, no IPC. `TabModel` owns the tabs and groups of *one*
   workspace; `SplitModel` owns the panel geometry of *one* workspace; this file
   owns the set of workspaces, which one is active, and every operation that
   crosses a workspace boundary (move a tab, duplicate a space, reopen a closed
   one).

   Why a third model instead of putting workspaces inside TabModel: a workspace
   is not a list of tabs, it is a session. It has its own layout, its own reading
   positions and its own colour, and it must survive being switched away from
   without touching the one being switched to. Keeping each workspace as a small
   value — `{ tabState, layout, paneStates, panels }` — makes switching a pointer
   change, which is exactly the guarantee the reader asked for ("switching should
   not unnecessarily reload documents").

   `normalize()` is backwards compatible with the Phase-1/2 session format
   (`{open, layout, tabs:[{id,bookId,title}], paneStates}`): a session from the
   previous build is lifted into a single workspace named "Research" instead of
   being discarded.
   ========================================================================== */
(function (root, factory) {
  const TabModel = (typeof require === 'function' ? require('../tabs/tab-model') : root.TabModel);
  const SplitModel = (typeof require === 'function' ? require('../split-model') : root.SplitModel);
  const api = factory(TabModel, SplitModel);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SpaceModel = api;
})(typeof window !== 'undefined' ? window : null, (TabModel, SplitModel) => {
  'use strict';

  const VERSION = 2;
  const MAX_WORKSPACES = 24;

  // Arc-style space colours: distinguishable at 10px, and pleasant next to the
  // app's paper/graphite palette in both appearances.
  const COLORS = Object.freeze([
    { id: 'blue', hex: '#5b8def' },
    { id: 'violet', hex: '#8f6bd6' },
    { id: 'teal', hex: '#2f9e8f' },
    { id: 'amber', hex: '#d08a3e' },
    { id: 'rose', hex: '#c2546e' },
    { id: 'moss', hex: '#5a8f4e' },
    { id: 'slate', hex: '#6b7280' }
  ]);

  const ICONS = Object.freeze(['atom', 'sparkles', 'line.3.horizontal', 'globe', 'book', 'bolt', 'flask']);

  let seq = 0;
  const uid = (prefix) => `${prefix}_${Date.now().toString(36)}${(seq = (seq + 1) % 4096).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const iso = () => new Date().toISOString();

  function colorFor(id) {
    const found = COLORS.find((c) => c.id === id || c.hex === id);
    return found ? found.hex : COLORS[0].hex;
  }

  function normalizeColor(value) {
    if (!value) return 'blue';
    const found = COLORS.find((c) => c.id === value || c.hex === value);
    return found ? found.id : 'blue';
  }

  function nameOf(value, fallback = 'Workspace') {
    const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return (text || fallback).slice(0, 80);
  }

  function emptyLayout() {
    return SplitModel.validateLayout(SplitModel.createLayout({ count: 1 })) ||
      { panes: [{ tabId: null }], sizes: [1], orientation: 'vertical', sync: 'independent', active: 0, maximized: null };
  }

  function createWorkspace(patch = {}) {
    return {
      id: patch.id || uid('space'),
      name: nameOf(patch.name, 'Workspace'),
      color: normalizeColor(patch.color),
      icon: patch.icon && ICONS.includes(patch.icon) ? patch.icon : 'atom',
      tabState: TabModel.normalize(patch.tabState || patch.tabs),
      layout: SplitModel.validateLayout(patch.layout) || emptyLayout(),
      paneStates: patch.paneStates && typeof patch.paneStates === 'object' ? { ...patch.paneStates } : {},
      paneTabs: Array.isArray(patch.paneTabs) ? [patch.paneTabs[0] || null, patch.paneTabs[1] || null] : [null, null],
      focusedPane: patch.focusedPane === 1 ? 1 : 0,
      panels: {
        right: patch.panels && patch.panels.right ? patch.panels.right : null,
        rightWidth: Number(patch.panels && patch.panels.rightWidth) || 360,
        left: patch.panels && patch.panels.left ? patch.panels.left : null
      },
      createdAt: patch.createdAt || iso(),
      updatedAt: patch.updatedAt || iso()
    };
  }

  function createState(patch = {}) {
    const ws = patch.workspace ? createWorkspace(patch.workspace) : createWorkspace({ name: 'Research' });
    return {
      version: VERSION,
      workspaces: [ws],
      activeId: ws.id,
      open: Boolean(patch.open),
      recentIds: [],
      savedAt: null
    };
  }

  // ------------------------------- normalize -------------------------------

  /**
   * Accept anything from disk and return a state the app can trust: known
   * colours only, one active workspace, layouts validated, tabs validated by
   * TabModel, panel references dropped if the panel no longer exists.
   */
  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return createState();

    // Phase-1/2 session: a single workspace with a tab array.
    if (!Array.isArray(raw.workspaces) && (Array.isArray(raw.tabs) || raw.layout)) {
      const legacyTabs = (Array.isArray(raw.tabs) ? raw.tabs : []).filter((t) => t && typeof t === 'object');
      const tabState = TabModel.normalize({
        tabs: legacyTabs.map((t) => ({
          id: t.id,
          bookId: t.bookId,
          title: t.title,
          view: (raw.paneStates && raw.paneStates[t.id]) || undefined
        })),
        activeTabId: (legacyTabs[0] && legacyTabs[0].id) || null
      });
      const ws = createWorkspace({
        id: 'space_legacy',
        name: 'Research',
        color: 'blue',
        tabState,
        layout: raw.layout ? remapLayout(raw.layout, tabState) : emptyLayout(),
        paneStates: raw.paneStates || {}
      });
      return {
        version: VERSION,
        workspaces: [ws],
        activeId: ws.id,
        open: Boolean(raw.open),
        recentIds: [],
        savedAt: raw.savedAt || null,
        migratedFrom: 1
      };
    }

    const list = (Array.isArray(raw.workspaces) ? raw.workspaces : [])
      .filter((w) => w && typeof w === 'object')
      .slice(0, MAX_WORKSPACES)
      .map((w) => {
        const ws = createWorkspace(w);
        if (w.id) ws.id = String(w.id);
        ws.tabState = TabModel.normalize(w.tabState || w.tabs);
        ws.layout = remapLayout(w.layout, ws.tabState);
        ws.paneStates = validPaneStates(w.paneStates, ws.tabState);
        return ws;
      });

    if (!list.length) list.push(createWorkspace({ name: 'Research' }));

    const activeId = list.some((w) => w.id === raw.activeId) ? String(raw.activeId) : list[0].id;
    const recent = (Array.isArray(raw.recentIds) ? raw.recentIds : [])
      .map(String)
      .filter((id) => list.some((w) => w.id === id))
      .slice(0, MAX_WORKSPACES);

    return {
      version: VERSION,
      workspaces: list,
      activeId,
      open: Boolean(raw.open),
      recentIds: recent,
      savedAt: raw.savedAt || null
    };
  }

  /** Layouts reference tab ids; a layout whose tab no longer exists is emptied. */
  function remapLayout(layout, tabState) {
    const known = new Set((tabState.tabs || []).map((t) => t.id));
    const validated = SplitModel.validateLayout(layout);
    if (!validated) return emptyLayout();
    return {
      ...validated,
      panes: validated.panes.map((p) => (p.tabId && !known.has(p.tabId) ? { tabId: null } : p)),
      active: Math.max(0, Math.min(validated.panes.length - 1, validated.active || 0))
    };
  }

  function validPaneStates(paneStates, tabState) {
    const out = {};
    if (!paneStates || typeof paneStates !== 'object') return out;
    const known = new Set((tabState.tabs || []).map((t) => t.id));
    for (const [key, value] of Object.entries(paneStates)) {
      if (!known.has(key) || !value || typeof value !== 'object') continue;
      out[key] = {
        page: Number(value.page) || 1,
        zoom: Number(value.zoom) || 100,
        scroll: Number(value.scroll) || 0,
        query: typeof value.query === 'string' ? value.query : ''
      };
    }
    return out;
  }

  function serialize(state, { closedCleanly = false } = {}) {
    const source = state || createState();
    return {
      version: VERSION,
      closedCleanly: Boolean(closedCleanly),
      open: Boolean(source.open),
      activeId: source.activeId,
      recentIds: (source.recentIds || []).slice(0, MAX_WORKSPACES),
      savedAt: iso(),
      workspaces: (source.workspaces || []).map((ws) => ({
        id: ws.id,
        name: ws.name,
        color: ws.color,
        icon: ws.icon,
        createdAt: ws.createdAt,
        updatedAt: ws.updatedAt,
        tabState: TabModel.toStorage(ws.tabState, { closedCleanly: Boolean(source.open) }),
        layout: ws.layout,
        paneStates: ws.paneStates,
        paneTabs: ws.paneTabs,
        focusedPane: ws.focusedPane,
        panels: ws.panels
      }))
    };
  }

  // -------------------------------- lookups --------------------------------

  function active(state) {
    if (!state || !Array.isArray(state.workspaces)) return null;
    return state.workspaces.find((w) => w.id === state.activeId) || state.workspaces[0] || null;
  }

  function workspaceById(state, id) {
    return (state.workspaces || []).find((w) => w.id === String(id)) || null;
  }

  function indexOfWorkspace(state, id) {
    return (state.workspaces || []).findIndex((w) => w.id === String(id));
  }

  function tab(state, wsId, tabId) {
    const ws = workspaceById(state, wsId);
    return ws ? TabModel.tab(ws.tabState, tabId) : null;
  }

  function tabWorkspace(state, tabId) {
    for (const ws of state.workspaces || []) {
      if (TabModel.tab(ws.tabState, tabId)) return ws;
    }
    return null;
  }

  /** Tabs visible in a panel right now, in panel order. */
  function paneTabIds(state, wsId) {
    const ws = workspaceById(state, wsId);
    if (!ws) return [];
    return ws.layout.panes.map((p) => p.tabId).filter(Boolean);
  }

  /** Every distinct book open in a workspace, which is the AI/search scope. */
  function bookIds(state, wsId) {
    const ws = workspaceById(state, wsId);
    if (!ws) return [];
    return [...new Set(ws.tabState.tabs.map((t) => t.bookId).filter((id) => id != null).map(Number))];
  }

  /** Book ids in one tab group. */
  function groupBookIds(state, wsId, groupId) {
    const ws = workspaceById(state, wsId);
    if (!ws) return [];
    return [...new Set(ws.tabState.tabs
      .filter((t) => groupId === null ? !t.groupId : t.groupId === groupId)
      .map((t) => t.bookId)
      .filter((id) => id != null)
      .map(Number))];
  }

  function tabForBook(state, wsId, bookId) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    return ws.tabState.tabs.find((t) => Number(t.bookId) === Number(bookId)) || null;
  }

  // ------------------------------ workspace ops ----------------------------

  function setActive(state, id) {
    if (!workspaceById(state, id)) return null;
    state.activeId = String(id);
    state.recentIds = [String(id), ...(state.recentIds || []).filter((x) => x !== String(id))].slice(0, MAX_WORKSPACES);
    const ws = workspaceById(state, id);
    ws.updatedAt = iso();
    return ws;
  }

  function addWorkspace(state, patch = {}) {
    if (state.workspaces.length >= MAX_WORKSPACES) return null;
    const used = new Set(state.workspaces.map((w) => w.color));
    const free = COLORS.find((c) => !used.has(c.id));
    const ws = createWorkspace({ ...patch, color: (patch && patch.color) || (free && free.id) || 'blue' });
    state.workspaces.push(ws);
    return ws;
  }

  function renameWorkspace(state, id, name) {
    const ws = workspaceById(state, id);
    if (!ws) return null;
    ws.name = nameOf(name, ws.name);
    ws.updatedAt = iso();
    return ws;
  }

  function setWorkspaceColor(state, id, color) {
    const ws = workspaceById(state, id);
    if (!ws) return null;
    ws.color = normalizeColor(color);
    ws.updatedAt = iso();
    return ws;
  }

  function setWorkspaceIcon(state, id, icon) {
    const ws = workspaceById(state, id);
    if (!ws || !ICONS.includes(icon)) return null;
    ws.icon = icon;
    ws.updatedAt = iso();
    return ws;
  }

  /** Duplicate everything except identity: tabs, groups, layout, panels. */
  function duplicateWorkspace(state, id, { name = null, activate = false } = {}) {
    const ws = workspaceById(state, id);
    if (!ws || state.workspaces.length >= MAX_WORKSPACES) return null;
    const tabState = TabModel.normalize(JSON.parse(JSON.stringify(ws.tabState)));
    const idMap = new Map();
    tabState.tabs = tabState.tabs.map((t) => {
      const next = { ...t, id: uid('tab') };
      idMap.set(t.id, next.id);
      return next;
    });
    const groupMap = new Map();
    tabState.groups = tabState.groups.map((g) => {
      const next = { ...g, id: uid('grp') };
      groupMap.set(g.id, next.id);
      return next;
    });
    for (const t of tabState.tabs) {
      if (t.groupId && groupMap.has(t.groupId)) t.groupId = groupMap.get(t.groupId);
      else if (t.groupId) t.groupId = null;
    }
    tabState.activeTabId = idMap.get(ws.tabState.activeTabId) || (tabState.tabs[0] && tabState.tabs[0].id) || null;

    const paneStates = {};
    for (const [tabId, value] of Object.entries(ws.paneStates || {})) {
      if (idMap.has(tabId)) paneStates[idMap.get(tabId)] = { ...value };
    }
    const layout = {
      ...JSON.parse(JSON.stringify(ws.layout)),
      panes: ws.layout.panes.map((p) => ({ tabId: p.tabId ? (idMap.get(p.tabId) || null) : null }))
    };
    // Pane occupancy follows the copied tabs, not the original ids.
    const paneTabs = [null, null];
    for (let i = 0; i < 2; i += 1) {
      const original = ws.paneTabs && ws.paneTabs[i];
      paneTabs[i] = original && idMap.has(original) ? idMap.get(original) : null;
    }

    const copy = addWorkspace(state, {
      name: name || `${ws.name} Copy`,
      color: ws.color,
      icon: ws.icon,
      tabState,
      layout,
      paneStates,
      paneTabs,
      focusedPane: ws.focusedPane || 0,
      panels: JSON.parse(JSON.stringify(ws.panels || {}))
    });
    if (copy && activate) setActive(state, copy.id);
    return copy;
  }

  /** Deleting the last workspace is refused: there must be somewhere to put a tab. */
  function deleteWorkspace(state, id) {
    if (state.workspaces.length <= 1) return { ok: false, reason: 'last-workspace' };
    const index = indexOfWorkspace(state, id);
    if (index < 0) return { ok: false, reason: 'missing' };
    const [removed] = state.workspaces.splice(index, 1);
    if (state.activeId === removed.id) {
      const next = state.workspaces[Math.min(index, state.workspaces.length - 1)];
      state.activeId = next.id;
    }
    state.recentIds = (state.recentIds || []).filter((x) => x !== removed.id);
    return { ok: true, removed };
  }

  function restoreWorkspace(state, workspace, { activate = true } = {}) {
    if (!workspace || state.workspaces.length >= MAX_WORKSPACES) return null;
    const ws = createWorkspace(workspace);
    ws.id = uid('space');
    for (const tab of ws.tabState.tabs) tab.id = uid('tab');
    ws.tabState.activeTabId = ws.tabState.tabs[0] ? ws.tabState.tabs[0].id : null;
    ws.layout = emptyLayout();
    state.workspaces.push(ws);
    if (activate) setActive(state, ws.id);
    return ws;
  }

  function moveWorkspace(state, id, toIndex) {
    const index = indexOfWorkspace(state, id);
    if (index < 0) return false;
    const [ws] = state.workspaces.splice(index, 1);
    const target = Math.max(0, Math.min(state.workspaces.length, Number(toIndex)));
    state.workspaces.splice(target, 0, ws);
    return true;
  }

  // ---------------------------------- tabs ---------------------------------

  /**
   * Open a book as a tab.
   *
   * One tab per book per workspace: asking for a document that is already open
   * focuses it instead of loading a second pdf.js document, which is what keeps
   * memory proportional to the number of documents rather than the number of
   * clicks. `forceNew` exists for the deliberate case (the same paper compared
   * side by side at two places).
   */
  function openTab(state, wsId, {
    bookId = null, title = null, page = 1, groupId = null, pinned = false, forceNew = false, activate = true, paneIndex = null
  } = {}) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    let tab = null;
    if (!forceNew && bookId != null) {
      tab = ws.tabState.tabs.find((t) => Number(t.bookId) === Number(bookId)) || null;
    }
    if (tab) {
      if (title && tab.title !== title) tab.title = title;
      if (page && tab.view.page !== Number(page)) tab.view.page = Number(page);
    } else {
      tab = TabModel.addTab(ws.tabState, {
        bookId: bookId == null ? null : String(bookId),
        title,
        groupId,
        pinned,
        view: { page: Number(page) || 1 },
        status: 'idle'
      });
    }
    if (activate) TabModel.setActive(ws.tabState, tab.id);

    // Show the document. An explicit pane wins; otherwise the first empty pane,
    // otherwise the focused pane, which is what a reader expects from clicking a
    // tab: the strip changes what the page in front of you is showing.
    if (!ws.layout.panes.some((p) => p.tabId === tab.id)) {
      let target = Number.isInteger(paneIndex) && ws.layout.panes[paneIndex] ? paneIndex : -1;
      if (target < 0) {
        const empty = SplitModel.emptyPaneIndex(ws.layout);
        target = empty >= 0 ? empty : ws.layout.active;
      }
      ws.layout = SplitModel.assignDocument(ws.layout, clampPane(ws.layout, target), tab.id);
    }
    ws.updatedAt = iso();
    return tab;
  }

  function clampPane(layout, index) {
    return Math.max(0, Math.min(layout.panes.length - 1, Number(index) || 0));
  }

  function closeTab(state, wsId, tabId, { keepPaneState = false } = {}) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    const removed = TabModel.removeTab(ws.tabState, tabId);
    if (!removed) return null;
    ws.layout = SplitModel.removeDocument(ws.layout, tabId);
    if (!keepPaneState) delete ws.paneStates[tabId];
    ws.updatedAt = iso();
    return removed;
  }

  function moveTabInWorkspace(state, wsId, tabId, toIndex) {
    const ws = workspaceById(state, wsId);
    if (!ws) return false;
    return TabModel.moveTab(ws.tabState, tabId, toIndex);
  }

  /**
   * Move a tab to another workspace, keeping its reading position.
   * The tab id changes because it now belongs to a different session; the
   * caller gets the new tab back so it can focus it.
   */
  function moveTabToWorkspace(state, tabId, targetWsId, { index = null, groupId = null } = {}) {
    const source = tabWorkspace(state, tabId);
    const target = workspaceById(state, targetWsId);
    if (!source || !target || source.id === target.id) return null;
    const tab = TabModel.tab(source.tabState, tabId);
    if (!tab) return null;
    if (tab.bookId != null) {
      const existing = target.tabState.tabs.find((t) => Number(t.bookId) === Number(tab.bookId));
      if (existing) {
        // The document is already open there: focus it instead of duplicating.
        closeTab(state, source.id, tabId);
        TabModel.setActive(target.tabState, existing.id);
        return existing;
      }
    }
    const moved = TabModel.addTab(target.tabState, {
      bookId: tab.bookId,
      title: tab.title,
      color: tab.color,
      groupId: groupId || null,
      pinned: tab.pinned,
      view: { ...tab.view }
    }, Number.isInteger(index) ? { index } : {});
    const paneState = source.paneStates[tabId];
    if (paneState) target.paneStates[moved.id] = { ...paneState };
    TabModel.setActive(target.tabState, moved.id);
    closeTab(state, source.id, tabId);
    target.layout = SplitModel.assignDocument(target.layout, SplitModel.emptyPaneIndex(target.layout) >= 0
      ? SplitModel.emptyPaneIndex(target.layout)
      : target.layout.active, moved.id);
    return moved;
  }

  function duplicateTab(state, wsId, tabId) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    const tab = TabModel.tab(ws.tabState, tabId);
    if (!tab) return null;
    const copy = openTab(state, wsId, {
      bookId: tab.bookId,
      title: tab.title ? `${tab.title} (copy)` : null,
      page: tab.view.page,
      groupId: tab.groupId,
      forceNew: true
    });
    if (copy) ws.paneStates[copy.id] = ws.paneStates[tabId] ? { ...ws.paneStates[tabId] } : undefined;
    return copy;
  }

  function setTabView(state, tabId, view) {
    const ws = tabWorkspace(state, tabId);
    if (!ws) return false;
    const tab = TabModel.tab(ws.tabState, tabId);
    if (!tab) return false;
    tab.view = {
      ...tab.view,
      page: Math.max(1, Number(view.page) || tab.view.page),
      zoom: Number(view.zoom) || tab.view.zoom,
      scrollTop: view.scroll != null ? Number(view.scroll) : tab.view.scrollTop
    };
    return true;
  }

  // --------------------------------- groups --------------------------------

  function addGroup(state, wsId, patch = {}) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    return TabModel.createGroup(ws.tabState, patch);
  }

  function assignGroup(state, wsId, tabId, groupId) {
    const ws = workspaceById(state, wsId);
    if (!ws) return false;
    // TabModel takes a list so a multi-select in the strip can share the call.
    return TabModel.assignGroup(ws.tabState, [tabId], groupId).length > 0;
  }

  function renameGroup(state, wsId, groupId, name) {
    const ws = workspaceById(state, wsId);
    return ws ? TabModel.renameGroup(ws.tabState, groupId, name) : null;
  }

  function setGroupColor(state, wsId, groupId, color) {
    const ws = workspaceById(state, wsId);
    return ws ? TabModel.setGroupColor(ws.tabState, groupId, color) : null;
  }

  function toggleGroup(state, wsId, groupId) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    const current = TabModel.group(ws.tabState, groupId);
    if (!current) return null;
    return TabModel.setGroupCollapsed(ws.tabState, groupId, !current.collapsed);
  }

  function removeGroup(state, wsId, groupId, opts = {}) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    const result = TabModel.deleteGroup(ws.tabState, groupId, opts);
    for (const tab of result.removed) {
      ws.layout = SplitModel.removeDocument(ws.layout, tab.id);
      delete ws.paneStates[tab.id];
    }
    return result;
  }

  function moveGroup(state, wsId, groupId, toIndex) {
    const ws = workspaceById(state, wsId);
    return ws ? TabModel.moveGroup(ws.tabState, groupId, toIndex) : null;
  }

  // --------------------------------- layout --------------------------------

  function setLayout(state, wsId, layout) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    ws.layout = SplitModel.validateLayout(layout) || ws.layout;
    ws.updatedAt = iso();
    return ws.layout;
  }

  /**
   * Split the focused pane and put `tabId` in the new one.
   *
   * A tab already on screen is not split against itself: two panes on one tab
   * would either duplicate the pdf.js document or draw the same page twice, so
   * the call is a no-op that the caller can treat as "already there".
   */
  function splitWith(state, wsId, tabId, orientation = 'vertical') {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    const target = TabModel.tab(ws.tabState, tabId);
    if (!target) return null;
    if (SplitModel.paneOfTab(ws.layout, tabId) >= 0) return ws.layout;
    ws.layout = SplitModel.splitWithTab(ws.layout, tabId, orientation === 'horizontal' ? 'bottom' : 'right');
    ws.layout = SplitModel.validateLayout(ws.layout) || ws.layout;
    ws.updatedAt = iso();
    return ws.layout;
  }

  /** One pane <-> two panes. Expanding leaves the new pane empty on purpose:
   *  the reader chooses its document by clicking a tab, so nothing is loaded
   *  that was not asked for. */
  function toggleSplit(state, wsId, { orientation = 'vertical' } = {}) {
    const ws = workspaceById(state, wsId);
    if (!ws) return null;
    if (ws.layout.panes.length > 1) {
      const keep = ws.layout.panes[ws.layout.active];
      const tabId = keep ? keep.tabId : null;
      ws.layout = SplitModel.validateLayout({
        ...ws.layout,
        panes: [{ tabId }],
        sizes: [1],
        active: 0,
        maximized: null,
        savedSizes: null
      }) || emptyLayout();
    } else if (ws.layout.panes.length < 4) {
      ws.layout = SplitModel.validateLayout({
        ...ws.layout,
        panes: [{ tabId: ws.layout.panes[0].tabId }, { tabId: null }],
        sizes: [0.5, 0.5],
        orientation: orientation === 'horizontal' ? 'horizontal' : 'vertical',
        active: 1,
        maximized: null,
        savedSizes: null
      }) || ws.layout;
    }
    ws.updatedAt = iso();
    return ws.layout;
  }

  // --------------------------- unloading policy ----------------------------

  /**
   * Tabs whose pane may be torn down to reclaim memory.
   *
   * Never a tab that a panel is showing, never the active tab, never the last
   * `keep` most recently used. The caller destroys the pane but keeps the tab,
   * its page and its scroll — that is the difference between unloading and
   * closing, and it is why reopening an unloaded tab is a render, not a reload
   * of the reader's place.
   */
  function unloadCandidates(state, wsId, { keep = 4 } = {}) {
    const ws = workspaceById(state, wsId);
    if (!ws) return [];
    const shown = new Set(ws.layout.panes.map((p) => p.tabId).filter(Boolean));
    const ordered = [...ws.tabState.tabs].sort((a, b) => String(b.lastActiveAt).localeCompare(String(a.lastActiveAt)));
    const protectedIds = new Set(ordered.slice(0, Math.max(1, keep)).map((t) => t.id));
    if (ws.tabState.activeTabId) protectedIds.add(ws.tabState.activeTabId);
    return ordered.filter((t) => !shown.has(t.id) && !protectedIds.has(t.id) && t.status === 'ready');
  }

  // ------------------------------- overview --------------------------------

  /** Rows for the workspace overview, across every workspace. */
  function overviewRows(state) {
    const rows = [];
    for (const ws of state.workspaces || []) {
      for (const tab of ws.tabState.tabs) {
        if (tab.bookId == null) continue;
        const view = tab.view || { page: 1 };
        const book = tab.book || null;
        rows.push({
          workspaceId: ws.id,
          workspaceName: ws.name,
          workspaceColor: ws.color,
          tabId: tab.id,
          bookId: Number(tab.bookId),
          title: tab.title || (book && book.title) || 'Untitled',
          groupId: tab.groupId,
          groupName: (tab.groupId && (ws.tabState.groups.find((g) => g.id === tab.groupId) || {}).name) || null,
          page: view.page || 1,
          pinned: Boolean(tab.pinned),
          lastActiveAt: tab.lastActiveAt,
          shown: ws.layout.panes.some((p) => p.tabId === tab.id)
        });
      }
    }
    return rows;
  }

  /** Duplicate documents in one workspace: same book, more than one tab. */
  function duplicates(state, wsId) {
    const ws = workspaceById(state, wsId);
    if (!ws) return [];
    const byBook = new Map();
    for (const tab of ws.tabState.tabs) {
      if (tab.bookId == null) continue;
      if (!byBook.has(tab.bookId)) byBook.set(tab.bookId, []);
      byBook.get(tab.bookId).push(tab);
    }
    return [...byBook.entries()].filter(([, tabs]) => tabs.length > 1)
      .map(([bookId, tabs]) => ({ bookId: Number(bookId), tabIds: tabs.map((t) => t.id), title: tabs[0].title }));
  }

  return {
    VERSION,
    MAX_WORKSPACES,
    COLORS,
    ICONS,
    uid,
    colorFor,
    normalizeColor,
    createState,
    createWorkspace,
    normalize,
    serialize,
    active,
    workspaceById,
    indexOfWorkspace,
    tab,
    tabWorkspace,
    paneTabIds,
    bookIds,
    groupBookIds,
    tabForBook,
    setActive,
    addWorkspace,
    renameWorkspace,
    setWorkspaceColor,
    setWorkspaceIcon,
    duplicateWorkspace,
    deleteWorkspace,
    restoreWorkspace,
    moveWorkspace,
    openTab,
    closeTab,
    moveTabInWorkspace,
    moveTabToWorkspace,
    duplicateTab,
    setTabView,
    addGroup,
    assignGroup,
    renameGroup,
    setGroupColor,
    toggleGroup,
    removeGroup,
    moveGroup,
    setLayout,
    splitWith,
    toggleSplit,
    unloadCandidates,
    overviewRows,
    duplicates,
    emptyLayout
  };
});
