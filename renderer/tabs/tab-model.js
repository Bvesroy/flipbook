/* ============================================================================
   Tab workspace model.

   Pure data. No DOM, no timers, no IPC: every operation is a function of the
   workspace it is handed. That is what makes tab order, group membership,
   colour assignment and session restore testable without a window, and it is
   what keeps the UI layer from inventing its own second source of truth.

   A tab's identity (`tab.id`) is deliberately separate from the document it
   shows (`tab.bookId`): the same PDF can be open in two tabs, each with its own
   page, zoom and scroll position.

   Rendering order is derived, not stored twice. `ws.tabs` is the flat visual
   order; `layout()` turns it into the sequence the tab strip paints, inserting
   a group chip before the first member of each group and hiding the members of
   a collapsed one. `normalize()` keeps that derivation sane after any edit.
   ========================================================================== */
(() => {
  const VERSION = 1;
  const MIN_ZOOM = 60;
  const MAX_ZOOM = 200;
  const MAX_RECENT = 12;
  const MAX_TITLE = 120;

  // A tab may carry one of the app's own glyphs. The vocabulary is closed on
  // purpose: a free-text icon name would render as a hole in the strip.
  const ICONS = Object.freeze(['books', 'bookmark', 'heart', 'sparkles', 'tag', 'flask', 'doc', 'folder', 'note', 'clock']);

  function normalizeIcon(icon) {
    if (icon == null || icon === '') return null;
    const value = String(icon).toLowerCase();
    return ICONS.includes(value) ? value : null;
  }

  const COLORS = Object.freeze([
    'red',
    'orange',
    'yellow',
    'green',
    'blue',
    'purple',
    'pink',
    'teal',
    'grey'
  ]);

  const NAMED_COLOR_HEX = Object.freeze({
    red: '#e05252',
    orange: '#e0813c',
    yellow: '#d8a72b',
    green: '#3f9e58',
    blue: '#3b7ddd',
    purple: '#8257d8',
    pink: '#d8508f',
    teal: '#2e9e9e',
    grey: '#8a8580'
  });

  // ------------------------------- identity -------------------------------

  let sequence = 0;

  function uid(prefix) {
    sequence = (sequence + 1) % 65536;
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now().toString(36)}${sequence.toString(36)}${rand}`;
  }

  function isoNow() {
    return new Date().toISOString();
  }

  function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function normalizeColor(color) {
    if (color == null || color === '') return null;
    if (typeof color !== 'string') return null;
    const value = color.trim().toLowerCase();
    if (COLORS.includes(value)) return value;
    if (/^#[0-9a-f]{6}$/.test(value)) return value;
    return null;
  }

  function colorHex(color) {
    if (!color) return null;
    if (NAMED_COLOR_HEX[color]) return NAMED_COLOR_HEX[color];
    return /^#[0-9a-f]{6}$/.test(color) ? color : null;
  }

  function normalizeTitle(title) {
    if (title == null) return null;
    const text = String(title).replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return text.slice(0, MAX_TITLE);
  }

  function cleanView(view) {
    const source = view && typeof view === 'object' ? view : {};
    const modes = ['book', 'single', 'double', 'scroll', 'grid'];
    const speeds = ['slow', 'normal', 'quick', 'instant'];
    return {
      page: Math.max(1, Math.round(clampNumber(source.page, 1, 100000, 1))),
      zoom: Math.round(clampNumber(source.zoom, MIN_ZOOM, MAX_ZOOM, 100)),
      scrollTop: Math.max(0, clampNumber(source.scrollTop, 0, 100000000, 0)),
      scrollLeft: Math.max(0, clampNumber(source.scrollLeft, 0, 100000000, 0)),
      // Reading presentation belongs to the tab, not the document: two tabs on
      // one journal can be in single and double mode at once.
      viewMode: modes.includes(source.viewMode) ? source.viewMode : 'book',
      flipSpeed: speeds.includes(source.flipSpeed) ? source.flipSpeed : 'normal'
    };
  }

  // -------------------------------- creating -------------------------------

  function createWorkspace() {
    return {
      version: VERSION,
      tabs: [],
      groups: [],
      activeTabId: null,
      recent: [],
      savedAt: null,
      closedCleanly: true
    };
  }

  /** One tab. `bookId: null` is a real state: a new tab that has no document
   *  yet, showing the start surface rather than pretending to read something. */
  function createTab(patch = {}) {
    const now = isoNow();
    return {
      id: patch.id || uid('tab'),
      bookId: patch.bookId == null ? null : String(patch.bookId),
      title: normalizeTitle(patch.title),
      color: normalizeColor(patch.color),
      icon: normalizeIcon(patch.icon),
      groupId: patch.groupId == null ? null : String(patch.groupId),
      pinned: Boolean(patch.pinned),
      view: cleanView(patch.view),
      status: patch.status || 'idle', // idle | loading | ready | error | missing
      error: patch.error || null,
      createdAt: patch.createdAt || now,
      lastActiveAt: patch.lastActiveAt || now
    };
  }

  function createGroup(patch = {}) {
    return {
      id: patch.id || uid('grp'),
      name: normalizeTitle(patch.name) || 'New Group',
      color: normalizeColor(patch.color) || 'blue',
      collapsed: Boolean(patch.collapsed),
      createdAt: patch.createdAt || isoNow()
    };
  }

  // ------------------------------- normalize -------------------------------

  function uniqueIds(items) {
    const seen = new Set();
    return items.filter((item) => {
      if (!item || !item.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }

  /**
   * Coerce anything read from disk into a workspace the rest of the app can
   * trust: known ids only, known colours only, one active tab, pinned tabs at
   * the front, every group's members contiguous, no orphan group references.
   * Corrupt input degrades to an empty workspace rather than throwing.
   */
  function normalize(input) {
    const source = input && typeof input === 'object' ? input : {};
    const ws = createWorkspace();

    ws.groups = uniqueIds((Array.isArray(source.groups) ? source.groups : [])
      .filter((g) => g && typeof g === 'object')
      .map((g) => createGroup(g)));

    const groupIds = new Set(ws.groups.map((g) => g.id));
    const seenTabs = new Set();
    ws.tabs = (Array.isArray(source.tabs) ? source.tabs : [])
      .filter((t) => t && typeof t === 'object')
      .map((t) => {
        const tab = createTab(t);
        if (tab.groupId && !groupIds.has(tab.groupId)) tab.groupId = null;
        if (seenTabs.has(tab.id)) tab.id = uid('tab');
        seenTabs.add(tab.id);
        return tab;
      });
    // A pinned tab has no group: the pinned block is its own shelf, and a tab
    // cannot be in two places in the strip.
    for (const tab of ws.tabs) if (tab.pinned) tab.groupId = null;

    ws.recent = (Array.isArray(source.recent) ? source.recent : [])
      .filter((entry) => entry && typeof entry === 'object')
      .slice(0, MAX_RECENT)
      .map((entry) => {
        const tab = createTab(entry.tab || entry);
        tab.id = uid('tab'); // a reopened tab always gets a fresh identity
        tab.pinned = Boolean((entry.tab || entry).pinned);
        return {
          tab,
          closedAt: entry.closedAt || isoNow(),
          index: Number.isFinite(entry.index) ? entry.index : 0
        };
      });

    ws.savedAt = source.savedAt || null;
    ws.closedCleanly = source.closedCleanly !== false;
    ws.version = VERSION;
    // Order first, then choose the active tab: with no stated active tab the
    // session opens on the tab that is actually first in the strip.
    normalizeOrder(ws);

    const requestedActive = source.activeTabId != null ? String(source.activeTabId) : null;
    ws.activeTabId = ws.tabs.some((t) => t.id === requestedActive)
      ? requestedActive
      : ws.tabs.length
        ? ws.tabs[0].id
        : null;
    return ws;
  }

  /**
   * Pinned tabs first, then each group's members contiguous at the position of
   * its first member. Stable: nothing moves unless the rules require it.
   */
  function normalizeOrder(ws) {
    const pinned = [];
    const rest = [];
    for (const tab of ws.tabs) (tab.pinned ? pinned : rest).push(tab);

    const byId = new Map(ws.tabs.map((t) => [t.id, t]));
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
    // Guard against a tab having been dropped by the loops above.
    for (const tab of rest) if (!placed.has(tab.id) && byId.has(tab.id)) ordered.push(tab);

    ws.tabs = [...pinned, ...ordered];
    return ws;
  }

  // -------------------------------- reading --------------------------------

  function tab(ws, id) {
    if (!ws || !Array.isArray(ws.tabs)) return null;
    return ws.tabs.find((t) => t.id === id) || null;
  }

  function group(ws, id) {
    if (!ws || !Array.isArray(ws.groups)) return null;
    return ws.groups.find((g) => g.id === id) || null;
  }

  function indexOf(ws, id) {
    return ws.tabs.findIndex((t) => t.id === id);
  }

  function activeTab(ws) {
    if (!ws) return null;
    return tab(ws, ws.activeTabId) || ws.tabs[0] || null;
  }

  /** Tabs in the order they are painted, including members of collapsed groups
   *  (they stay in the model, they are only not on screen). */
  function tabsInOrder(ws) {
    return ws.tabs.slice();
  }

  /** Tabs a keyboard user can actually reach right now. */
  function reachableTabs(ws) {
    const collapsed = new Set(ws.groups.filter((g) => g.collapsed).map((g) => g.id));
    return ws.tabs.filter((t) => !t.groupId || !collapsed.has(t.groupId));
  }

  function layout(ws) {
    const nodes = [];
    const started = new Set();
    const groups = new Map(ws.groups.map((g) => [g.id, g]));
    for (const t of ws.tabs) {
      if (t.groupId && groups.has(t.groupId)) {
        const g = groups.get(t.groupId);
        if (!started.has(g.id)) {
          started.add(g.id);
          const count = ws.tabs.filter((x) => x.groupId === g.id).length;
          nodes.push({ kind: 'group', group: g, count });
        }
        if (!g.collapsed) nodes.push({ kind: 'tab', tab: t, groupId: g.id, pinned: false });
        continue;
      }
      nodes.push({ kind: 'tab', tab: t, groupId: null, pinned: Boolean(t.pinned) });
    }
    return nodes;
  }

  function displayTitle(t, bookTitle) {
    if (t && t.title) return t.title;
    if (bookTitle) return String(bookTitle);
    if (t && t.bookId) return `Book ${t.bookId}`;
    return 'New Tab';
  }

  // --------------------------------- edits --------------------------------

  function addTab(ws, patch = {}, options = {}) {
    const next = createTab(patch);
    const index = Number.isInteger(options.index) ? Math.max(0, Math.min(ws.tabs.length, options.index)) : ws.tabs.length;
    if (next.pinned) {
      // Pinned tabs live in their own block at the front.
      ws.tabs.splice(index, 0, next);
    } else if (next.groupId && group(ws, next.groupId)) {
      // Land next to the group's existing members so the block stays whole.
      const anchor = ws.tabs.findLastIndex((t) => t.groupId === next.groupId && !t.pinned);
      ws.tabs.splice(anchor === -1 ? index : anchor + 1, 0, next);
    } else {
      ws.tabs.splice(index, 0, next);
    }
    if (!ws.activeTabId) ws.activeTabId = next.id;
    return next;
  }

  function removeTab(ws, id) {
    const index = indexOf(ws, id);
    if (index === -1) return null;
    const [removed] = ws.tabs.splice(index, 1);
    if (ws.activeTabId === id) {
      const next = ws.tabs[index] || ws.tabs[index - 1] || null;
      ws.activeTabId = next ? next.id : null;
    }
    return removed;
  }

  function setActive(ws, id) {
    const target = tab(ws, id);
    if (!target) return null;
    ws.activeTabId = target.id;
    target.lastActiveAt = isoNow();
    return target;
  }

  function rename(ws, id, title) {
    const target = tab(ws, id);
    if (!target) return null;
    target.title = normalizeTitle(title);
    return target;
  }

  function setColor(ws, ids, color) {
    const list = Array.isArray(ids) ? ids : [ids];
    const value = normalizeColor(color);
    const changed = [];
    for (const id of list) {
      const target = tab(ws, id);
      if (!target) continue;
      target.color = value;
      changed.push(target);
    }
    return changed;
  }

  function setIcon(ws, ids, icon) {
    const list = Array.isArray(ids) ? ids : [ids];
    const value = normalizeIcon(icon);
    for (const id of list) {
      const target = tab(ws, id);
      if (target) target.icon = value;
    }
    return list.map((id) => tab(ws, id)).filter(Boolean);
  }

  function setPinned(ws, id, pinned) {
    const target = tab(ws, id);
    if (!target) return null;
    target.pinned = Boolean(pinned);
    if (target.pinned) target.groupId = null;
    normalizeOrder(ws);
    return target;
  }

  function setView(ws, id, patch) {
    const target = tab(ws, id);
    if (!target) return null;
    target.view = cleanView({ ...target.view, ...(patch || {}) });
    return target;
  }

  function setStatus(ws, id, status, error) {
    const target = tab(ws, id);
    if (!target) return null;
    target.status = status || 'idle';
    target.error = error || null;
    return target;
  }

  function duplicate(ws, id) {
    const source = tab(ws, id);
    if (!source) return null;
    const index = indexOf(ws, id);
    const copy = addTab(
      ws,
      {
        bookId: source.bookId,
        title: source.title,
        color: source.color,
        groupId: source.groupId,
        pinned: false,
        view: { ...source.view },
        status: source.status
      },
      { index: index + 1 }
    );
    normalizeOrder(ws);
    return copy;
  }

  function moveTab(ws, id, toIndex) {
    const from = indexOf(ws, id);
    if (from === -1) return null;
    const target = Math.max(0, Math.min(ws.tabs.length - 1, Number(toIndex)));
    if (target === from) return ws.tabs[from];
    const [moved] = ws.tabs.splice(from, 1);
    ws.tabs.splice(target, 0, moved);
    normalizeOrder(ws);
    return moved;
  }

  function moveRelative(ws, id, delta) {
    const from = indexOf(ws, id);
    if (from === -1) return null;
    return moveTab(ws, id, from + delta);
  }

  function closeOthers(ws, id) {
    const keep = tab(ws, id);
    if (!keep) return [];
    const removed = ws.tabs.filter((t) => t.id !== id && !t.pinned);
    ws.tabs = ws.tabs.filter((t) => t.id === id || t.pinned);
    ws.activeTabId = keep.id;
    return removed;
  }

  function closeToRight(ws, id) {
    const from = indexOf(ws, id);
    if (from === -1) return [];
    const removed = [];
    ws.tabs = ws.tabs.filter((t, index) => {
      // Pinned tabs sit before everything else and are never swept up by a
      // "close to the right" that started in the unpinned strip.
      if (index <= from || t.pinned) return true;
      removed.push(t);
      return false;
    });
    if (removed.some((t) => t.id === ws.activeTabId)) ws.activeTabId = tab(ws, id) ? id : ws.activeTabId;
    return removed;
  }

  // --------------------------------- groups --------------------------------

  function createGroupIn(ws, patch = {}) {
    const g = createGroup(patch);
    ws.groups.push(g);
    return g;
  }

  function renameGroup(ws, id, name) {
    const g = group(ws, id);
    if (!g) return null;
    g.name = normalizeTitle(name) || g.name;
    return g;
  }

  function setGroupColor(ws, id, color) {
    const g = group(ws, id);
    if (!g) return null;
    const value = normalizeColor(color);
    if (value) g.color = value;
    return g;
  }

  function setGroupCollapsed(ws, id, collapsed) {
    const g = group(ws, id);
    if (!g) return null;
    g.collapsed = Boolean(collapsed);
    if (g.collapsed) {
      // The active tab must remain reachable after its group folds.
      const active = activeTab(ws);
      if (active && active.groupId === g.id) {
        const visible = reachableTabs(ws);
        ws.activeTabId = visible.length ? visible[0].id : null;
      }
    }
    return g;
  }

  function moveGroup(ws, id, toGroupIndex) {
    const from = ws.groups.findIndex((g) => g.id === id);
    if (from === -1) return null;
    const target = Math.max(0, Math.min(ws.groups.length - 1, Number(toGroupIndex)));
    const [moved] = ws.groups.splice(from, 1);
    ws.groups.splice(target, 0, moved);
    // Keep the strip's block order in step with the group order.
    const order = new Map(ws.groups.map((g, i) => [g.id, i]));
    ws.tabs = ws.tabs
      .map((t, i) => ({ t, i }))
      .sort((a, b) => (order.get(a.t.groupId) ?? 999) - (order.get(b.t.groupId) ?? 999) || a.i - b.i)
      .map((entry) => entry.t);
    normalizeOrder(ws);
    return moved;
  }

  /** Move tabs into a group (`groupId` null dissolves them back into the strip). */
  function assignGroup(ws, ids, groupId) {
    const g = groupId ? group(ws, groupId) : null;
    const list = Array.isArray(ids) ? ids : [ids];
    const moved = [];
    for (const id of list) {
      const target = tab(ws, id);
      if (!target) continue;
      target.groupId = g ? g.id : null;
      if (g) target.pinned = false;
      moved.push(target);
    }
    normalizeOrder(ws);
    return moved;
  }

  function deleteGroup(ws, id, { closeTabs = false } = {}) {
    const g = group(ws, id);
    if (!g) return { group: null, removed: [] };
    const removed = [];
    if (closeTabs) {
      ws.tabs = ws.tabs.filter((t) => {
        if (t.groupId !== g.id) return true;
        removed.push(t);
        return false;
      });
      if (removed.some((t) => t.id === ws.activeTabId)) {
        ws.activeTabId = ws.tabs.length ? ws.tabs[0].id : null;
      }
    } else {
      for (const t of ws.tabs) if (t.groupId === g.id) t.groupId = null;
    }
    ws.groups = ws.groups.filter((x) => x.id !== g.id);
    normalizeOrder(ws);
    return { group: g, removed };
  }

  // ------------------------------ recent tabs ------------------------------

  function pushRecent(ws, t, index = 0) {
    if (!ws || !t) return ws;
    const snapshot = createTab({ ...t, id: uid('tab') });
    ws.recent = [{ tab: snapshot, closedAt: isoNow(), index }, ...(ws.recent || [])].slice(0, MAX_RECENT);
    return ws;
  }

  function takeRecent(ws) {
    if (!ws.recent || !ws.recent.length) return null;
    const [entry] = ws.recent.splice(0, 1);
    return entry || null;
  }

  // ------------------------------- selecting -------------------------------

  /** Cycle among reachable tabs. `dir` is +1 forward, -1 back. */
  function cycle(ws, dir = 1) {
    const list = reachableTabs(ws);
    if (!list.length) return null;
    const at = list.findIndex((t) => t.id === ws.activeTabId);
    if (at === -1) return list[0];
    return list[(at + (dir > 0 ? 1 : -1) + list.length) % list.length] || list[0];
  }

  /** Cmd+1..9: the ninth slot is conventionally "last tab". */
  function bySlot(ws, slot) {
    const list = reachableTabs(ws);
    if (!list.length) return null;
    if (slot === 9) return list[list.length - 1];
    return list[slot - 1] || null;
  }

  // ------------------------------ persistence ------------------------------

  /** Stable fingerprint of everything that matters, so an identical workspace
   *  is not written to disk again. Timestamps are excluded on purpose. */
  function signature(ws) {
    return JSON.stringify({
      v: VERSION,
      active: ws.activeTabId,
      groups: ws.groups.map((g) => [g.id, g.name, g.color, g.collapsed]),
      tabs: ws.tabs.map((t) => [t.id, t.bookId, t.title, t.color, t.icon, t.groupId, t.pinned, t.view.page, t.view.zoom, t.view.scrollTop, t.view.scrollLeft]),
      recent: (ws.recent || []).map((r) => [r.tab.bookId, r.tab.title, r.tab.view.page])
    });
  }

  function toStorage(ws, { closedCleanly = true } = {}) {
    return {
      version: VERSION,
      savedAt: isoNow(),
      closedCleanly,
      activeTabId: ws.activeTabId,
      groups: ws.groups.map((g) => ({ ...g })),
      tabs: ws.tabs.map((t) => ({ ...t, view: { ...t.view } })),
      recent: (ws.recent || []).map((r) => ({ ...r, tab: { ...r.tab, view: { ...r.tab.view } } }))
    };
  }

  const API = {
    VERSION,
    COLORS,
    NAMED_COLOR_HEX,
    MAX_RECENT,
    ICONS,
    createWorkspace,
    createTab,
    createGroup,
    normalize,
    normalizeColor,
    normalizeTitle,
    colorHex,
    normalizeIcon,
    displayTitle,
    tab,
    group,
    indexOf,
    activeTab,
    tabsInOrder,
    reachableTabs,
    layout,
    addTab,
    removeTab,
    setActive,
    rename,
    setColor,
    setIcon,
    setPinned,
    setView,
    setStatus,
    duplicate,
    moveTab,
    moveRelative,
    closeOthers,
    closeToRight,
    createGroup: createGroupIn,
    renameGroup,
    setGroupColor,
    setGroupCollapsed,
    moveGroup,
    assignGroup,
    deleteGroup,
    pushRecent,
    takeRecent,
    cycle,
    bySlot,
    signature,
    toStorage
  };

  if (typeof window !== 'undefined') window.TabModel = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();