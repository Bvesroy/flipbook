/* ============================================================================
   Batch 5 / Feature 41 — Unlimited multi-PDF tab workspace (renderer UI).

   Additive only. This module never touches renderer/tabs/*, never mutates
   window.TabManager and never calls window.flipbook directly. It keeps its own
   projection of the workspace, reads TabManager when it is present, and writes
   only through the batch5 bridge. Every backend call may reject; the UI then
   keeps working against an honest in-memory copy and says so in its footer.

   All DOM lives under [data-b5="workspace-tabs"]. All CSS classes are
   b5-wt- prefixed. The strip is windowed: only the visible rows (plus a small
   overscan) exist in the DOM, so an arbitrary number of tabs costs the same.
   ========================================================================== */
(() => {
  'use strict';

  const win = typeof window !== 'undefined' ? window : globalThis;
  const FEATURE = 'workspace-tabs';
  const OP_PREFIX = 'batch5:' + FEATURE + ':';
  const ROW_FALLBACK = 36;
  const OVERSCAN = 4;
  const MAX_RECENT = 24;
  const SAVE_DEBOUNCE = 300;
  const HEX_RE = /^#[0-9a-fA-F]{6}$/;

  // Presentation data, not CSS decoration: these are the same named colours
  // the existing tab model uses, so the advanced strip agrees with the app.
  const COLOR_PALETTE = Object.freeze([
    { name: 'Red', hex: '#e05252' },
    { name: 'Orange', hex: '#e0813c' },
    { name: 'Yellow', hex: '#d8a72b' },
    { name: 'Green', hex: '#3f9e58' },
    { name: 'Blue', hex: '#3b7ddd' },
    { name: 'Purple', hex: '#8257d8' },
    { name: 'Pink', hex: '#d8508f' },
    { name: 'Teal', hex: '#2e9e9e' },
    { name: 'Grey', hex: '#8a8580' }
  ]);

  const GROUP_PRESETS = Object.freeze([
    { id: 'grp-astrophysics', name: 'Astrophysics', color: '#8257d8' },
    { id: 'grp-rocket-propulsion', name: 'Rocket Propulsion', color: '#e0813c' },
    { id: 'grp-mathematics', name: 'Mathematics', color: '#3b7ddd' },
    { id: 'grp-robotics', name: 'Robotics', color: '#2e9e9e' },
    { id: 'grp-research-papers', name: 'Research Papers', color: '#3f9e58' }
  ]);

  const STATUSES = ['idle', 'loading', 'ready', 'error', 'missing'];

  // -------------------------------- helpers --------------------------------

  let seq = 0;
  function uid(prefix) {
    seq = (seq + 1) % 100000;
    return `${prefix || 'b5'}_${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }

  function el(tag, className, text) {
    const node = win.document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function safeCall(fn) {
    try {
      return fn();
    } catch (_) {
      return undefined;
    }
  }

  function asPromise(value) {
    return value && typeof value.then === 'function' ? value : Promise.resolve(value);
  }

  function shortName(value) {
    const raw = String(value == null ? '' : value);
    if (!raw) return 'Untitled document';
    const parts = raw.split(/[\\/]/);
    const base = (parts[parts.length - 1] || raw).replace(/\.[a-z0-9]{2,5}$/i, '');
    return base || raw;
  }

  function colorHex(value) {
    if (value == null) return null;
    const text = String(value).trim().toLowerCase();
    if (HEX_RE.test(text)) return text;
    const named = COLOR_PALETTE.find((c) => c.name.toLowerCase() === text);
    return named ? named.hex : null;
  }

  // ----------------------------- pure model --------------------------------

  function normalizeTab(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    if (src.id == null || src.id === '') return null;
    const title = String(src.title == null ? '' : src.title).replace(/\s+/g, ' ').trim();
    const bookId = src.bookId == null ? null : String(src.bookId);
    const pageNumber = Number(src.page != null ? src.page : src.view && src.view.page);
    return {
      id: String(src.id),
      bookId,
      title: title || shortName(bookId),
      color: colorHex(src.color),
      groupId: src.groupId == null ? null : String(src.groupId),
      pinned: Boolean(src.pinned),
      dirty: Boolean(src.dirty),
      status: STATUSES.indexOf(src.status) >= 0 ? src.status : 'idle',
      page: Number.isFinite(pageNumber) && pageNumber > 0 ? Math.round(pageNumber) : 1,
      createdAt: src.createdAt || null,
      lastActiveAt: src.lastActiveAt || null
    };
  }

  function normalizeGroup(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    if (src.id == null || src.id === '') return null;
    const name = String(src.name == null ? '' : src.name).replace(/\s+/g, ' ').trim();
    return {
      id: String(src.id),
      name: name || 'New Group',
      color: colorHex(src.color) || '#3b7ddd',
      collapsed: Boolean(src.collapsed)
    };
  }

  function normalizeRecent(raw) {
    const src = raw && typeof raw === 'object' ? raw : null;
    if (!src) return null;
    const bookId = src.bookId == null ? null : String(src.bookId);
    const title = String(src.title == null ? '' : src.title).trim();
    if (!bookId && !title) return null;
    const pageNumber = Number(src.page);
    return {
      id: src.id == null ? uid('rec') : String(src.id),
      bookId,
      title: title || shortName(bookId),
      color: colorHex(src.color),
      page: Number.isFinite(pageNumber) && pageNumber > 0 ? Math.round(pageNumber) : 1,
      closedAt: src.closedAt || null
    };
  }

  function normalizeState(input) {
    let src = input;
    if (Array.isArray(src)) src = { tabs: src };
    if (!src || typeof src !== 'object') src = {};
    if (src.workspace && typeof src.workspace === 'object') {
      const inner = src.workspace;
      src = Object.assign({}, src, {
        tabs: inner.tabs || src.tabs,
        groups: inner.groups || src.groups,
        recent: inner.recent || src.recent,
        activeTabId: inner.activeTabId || src.activeTabId
      });
    }
    const tabs = (Array.isArray(src.tabs) ? src.tabs : []).map(normalizeTab).filter(Boolean);
    let groups = (Array.isArray(src.groups) ? src.groups : []).map(normalizeGroup).filter(Boolean);
    if (!groups.length && src.seeded !== true) {
      groups = GROUP_PRESETS.map((g) => normalizeGroup(Object.assign({}, g)));
    }
    const recent = (Array.isArray(src.recent) ? src.recent : []).map(normalizeRecent).filter(Boolean).slice(0, MAX_RECENT);
    const ids = new Set(tabs.map((t) => t.id));
    const activeTabId = ids.has(src.activeTabId) ? String(src.activeTabId) : (tabs.length ? tabs[0].id : null);
    return {
      version: 1,
      tabs,
      groups,
      recent,
      activeTabId,
      seeded: true,
      savedAt: src.savedAt || null
    };
  }

  function findTab(state, id) {
    if (!state || id == null) return null;
    return state.tabs.find((t) => t.id === String(id)) || null;
  }

  function findGroup(state, id) {
    if (!state || id == null) return null;
    return (state.groups || []).find((g) => g.id === String(id)) || null;
  }

  /** Collapsed groups suspend their rows entirely. Pinned tabs lead. */
  function visibleTabs(state) {
    if (!state) return [];
    const collapsed = new Set((state.groups || []).filter((g) => g.collapsed).map((g) => g.id));
    const list = state.tabs.filter((t) => !t.groupId || !collapsed.has(t.groupId));
    return list.filter((t) => t.pinned).concat(list.filter((t) => !t.pinned));
  }

  function lastPinnedIndex(tabs) {
    let last = -1;
    for (let i = 0; i < tabs.length; i += 1) if (tabs[i].pinned) last = i;
    return last;
  }

  /** HTML5 drop maps back onto the authoritative flat order. */
  function moveTab(state, id, targetId, after) {
    if (!state) return false;
    const from = state.tabs.findIndex((t) => t.id === String(id));
    if (from < 0) return false;
    const moved = state.tabs.splice(from, 1)[0];
    const at = targetId == null ? -1 : state.tabs.findIndex((t) => t.id === String(targetId));
    let insert = at < 0 ? state.tabs.length : at + (after ? 1 : 0);
    const lastPinned = lastPinnedIndex(state.tabs);
    if (!moved.pinned && lastPinned >= 0) insert = Math.max(insert, lastPinned + 1);
    if (moved.pinned) {
      const firstUnpinned = state.tabs.findIndex((t) => !t.pinned);
      if (firstUnpinned >= 0 && insert > firstUnpinned) insert = firstUnpinned;
    }
    state.tabs.splice(insert, 0, moved);
    return true;
  }

  function recordRecent(state, tabs) {
    if (!state) return;
    const seen = new Set();
    const next = [];
    for (const tab of tabs) {
      const key = tab.bookId != null ? 'b:' + tab.bookId : 't:' + tab.id;
      if (seen.has(key)) continue;
      seen.add(key);
      next.push({
        id: uid('rec'),
        bookId: tab.bookId,
        title: tab.title,
        color: tab.color,
        page: tab.page,
        closedAt: new Date().toISOString()
      });
    }
    for (const entry of state.recent || []) {
      const key = entry.bookId != null ? 'b:' + entry.bookId : 't:' + entry.id;
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(entry);
    }
    state.recent = next.slice(0, MAX_RECENT);
  }

  function closeTabs(state, ids) {
    if (!state || !Array.isArray(ids) || !ids.length) return [];
    const doomed = new Set(ids.map(String));
    const removed = state.tabs.filter((t) => doomed.has(t.id));
    if (!removed.length) return [];
    recordRecent(state, removed);
    state.tabs = state.tabs.filter((t) => !doomed.has(t.id));
    if (doomed.has(state.activeTabId)) {
      const list = visibleTabs(state);
      state.activeTabId = list.length ? list[0].id : (state.tabs.length ? state.tabs[0].id : null);
    }
    return removed;
  }

  const model = Object.freeze({
    FEATURE,
    OP_PREFIX,
    COLOR_PALETTE,
    GROUP_PRESETS,
    uid,
    shortName,
    colorHex,
    normalizeTab,
    normalizeGroup,
    normalizeRecent,
    normalizeState,
    findTab,
    findGroup,
    visibleTabs,
    moveTab,
    recordRecent,
    closeTabs
  });

  // ------------------------------- UI class --------------------------------

  class WorkspaceTabsUI {
    constructor(ctx) {
      this.ctx = ctx || {};
      this.root = null;
      this.refs = {};
      this.state = normalizeState(null);
      this.selection = new Set();
      this.renamingId = null;
      this.groupRenamingId = null;
      this.renameFocusId = null;
      this.dragId = null;
      this.colorTargets = null;
      this.contextMenu = null;
      this.quickOpen = false;
      this.quickQuery = '';
      this.quickIndex = 0;
      this.confirm = null;
      this.confirmNote = '';
      this.focusId = null;
      this.range = { start: 0, end: 0 };
      this.status = 'loading';
      this.backend = { list: false, save: false, openAt: false, annotations: false };
      this.mounted = false;
      this.destroyed = false;
      this.listeners = [];
      this.unsubs = [];
      this.timers = new Set();
      this.raf = 0;
      this.ro = null;
      this.saveTimer = 0;
      this.reloadTimer = 0;
    }

    // ------------------------------ lifecycle ------------------------------

    init() {
      if (this.mounted || this.destroyed) return this.mounted;
      const doc = win.document;
      if (!doc || !doc.body) return false;
      const host = this.ctx.host && typeof this.ctx.host.appendChild === 'function' ? this.ctx.host : doc.body;

      const root = el('section', 'b5-wt');
      root.setAttribute('data-b5', FEATURE);
      root.setAttribute('role', 'region');
      root.setAttribute('aria-label', 'Advanced tab workspace');

      const bar = el('header', 'b5-wt__bar');
      const brand = el('div', 'b5-wt__brand');
      brand.appendChild(el('span', 'b5-wt__mark', '▤'));
      brand.appendChild(el('span', 'b5-wt__brandtext', 'Workspace'));
      const count = el('span', 'b5-wt__count', '0 tabs');
      count.setAttribute('data-role', 'count');
      brand.appendChild(count);
      bar.appendChild(brand);

      const actions = el('div', 'b5-wt__actions');
      actions.setAttribute('role', 'toolbar');
      actions.setAttribute('aria-label', 'Workspace actions');
      actions.appendChild(this.actionButton('new', '+', 'New tab', 'New tab'));
      actions.appendChild(this.actionButton('quick', 'Recent', 'Recent documents (Ctrl/⌘ K)', 'Recent documents'));
      actions.appendChild(this.actionButton('close-all', 'Close all', 'Close all tabs', 'Close all tabs', true));
      bar.appendChild(actions);
      root.appendChild(bar);

      const groups = el('div', 'b5-wt__groups');
      groups.setAttribute('data-role', 'groups');
      groups.setAttribute('role', 'toolbar');
      groups.setAttribute('aria-label', 'Tab groups');
      root.appendChild(groups);

      const strip = el('div', 'b5-wt__strip');
      strip.setAttribute('data-role', 'strip');
      strip.setAttribute('role', 'tablist');
      strip.setAttribute('aria-label', 'Open tabs');
      strip.setAttribute('aria-orientation', 'vertical');
      const viewport = el('div', 'b5-wt__viewport');
      viewport.setAttribute('data-role', 'viewport');
      viewport.setAttribute('tabindex', '0');
      viewport.setAttribute('aria-label', 'Scrollable tab list');
      const top = el('div', 'b5-wt__spacer');
      top.setAttribute('data-role', 'top');
      top.setAttribute('aria-hidden', 'true');
      const items = el('div', 'b5-wt__items');
      items.setAttribute('data-role', 'items');
      const bottom = el('div', 'b5-wt__spacer');
      bottom.setAttribute('data-role', 'bottom');
      bottom.setAttribute('aria-hidden', 'true');
      viewport.append(top, items, bottom);
      strip.appendChild(viewport);
      root.appendChild(strip);

      const foot = el('footer', 'b5-wt__foot');
      const status = el('span', 'b5-wt__status', 'Loading…');
      status.setAttribute('data-role', 'status');
      const hints = el('span', 'b5-wt__hints', '↑↓ move · ⏎ open · F2 rename · ⌫ close');
      foot.append(status, hints);
      root.appendChild(foot);

      root.appendChild(this.buildQuick());
      const menu = el('div', 'b5-wt__menu');
      menu.setAttribute('data-role', 'menu');
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', 'Tab actions');
      menu.hidden = true;
      root.appendChild(menu);
      root.appendChild(this.buildConfirm());

      host.appendChild(root);
      this.root = root;
      this.refs = { count, groups, strip, viewport, top, items, bottom, status, menu };
      this.mounted = true;
      this.bind();
      this.subscribe();
      this.load().catch(() => {});
      return true;
    }

    actionButton(act, label, title, ariaLabel, danger) {
      const button = el('button', 'b5-wt__btn' + (danger ? ' b5-wt__btn--danger' : ''), label);
      button.type = 'button';
      button.setAttribute('data-act', act);
      button.title = title;
      button.setAttribute('aria-label', ariaLabel);
      return button;
    }

    buildQuick() {
      const panel = el('div', 'b5-wt__quick');
      panel.setAttribute('data-role', 'quick');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Recent documents');
      panel.hidden = true;
      const head = el('div', 'b5-wt__quickhead');
      head.appendChild(el('span', null, 'Recent documents'));
      const close = this.actionButton('quick-close', '×', 'Close quick switcher', 'Close quick switcher');
      head.appendChild(close);
      panel.appendChild(head);
      const input = el('input', 'b5-wt__quickinput');
      input.type = 'search';
      input.placeholder = 'Filter by title or document…';
      input.setAttribute('aria-label', 'Filter recent documents');
      input.setAttribute('data-role', 'quick-input');
      panel.appendChild(input);
      const list = el('div', 'b5-wt__quicklist');
      list.setAttribute('data-role', 'quick-list');
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', 'Recent documents');
      panel.appendChild(list);
      panel.appendChild(el('div', 'b5-wt__quickfoot', '↑↓ select · ⏎ open · Esc close'));
      this.refs.quick = panel;
      this.refs.quickInput = input;
      this.refs.quickList = list;
      return panel;
    }

    buildConfirm() {
      const panel = el('div', 'b5-wt__confirm');
      panel.setAttribute('data-role', 'confirm');
      panel.setAttribute('role', 'alertdialog');
      panel.setAttribute('aria-modal', 'true');
      panel.setAttribute('aria-label', 'Unsaved annotations');
      panel.hidden = true;
      const card = el('div', 'b5-wt__confirmcard');
      card.appendChild(el('h3', 'b5-wt__confirmtitle', 'Unsaved annotations'));
      const body = el('p', 'b5-wt__confirmbody');
      body.setAttribute('data-role', 'confirm-body');
      card.appendChild(body);
      const names = el('ul', 'b5-wt__confirmnames');
      names.setAttribute('data-role', 'confirm-names');
      card.appendChild(names);
      const actions = el('div', 'b5-wt__confirmactions');
      const save = this.actionButton('save-close', 'Save & close', 'Save annotations, then close', 'Save annotations and close');
      save.classList.add('b5-wt__btn--primary');
      actions.appendChild(save);
      actions.appendChild(this.actionButton('discard-close', 'Discard', 'Close without saving annotations', 'Discard unsaved annotations', true));
      actions.appendChild(this.actionButton('cancel-close', 'Cancel', 'Keep these tabs open', 'Cancel'));
      card.appendChild(actions);
      const note = el('p', 'b5-wt__confirnnote');
      note.setAttribute('data-role', 'confirm-note');
      card.appendChild(note);
      panel.appendChild(card);
      this.refs.confirm = panel;
      this.refs.confirmBody = body;
      this.refs.confirmNames = names;
      this.refs.confirmNote = note;
      this.refs.confirmSave = save;
      return panel;
    }

    on(target, type, handler, options) {
      target.addEventListener(type, handler, options);
      this.listeners.push([target, type, handler, options]);
    }

    bind() {
      const root = this.root;
      this.on(root, 'click', (e) => this.onClick(e));
      this.on(root, 'dblclick', (e) => this.onDoubleClick(e));
      this.on(root, 'contextmenu', (e) => this.onContextMenu(e));
      this.on(root, 'keydown', (e) => this.onKeyDown(e));
      this.on(root, 'input', (e) => this.onInput(e));
      this.on(root, 'focusin', (e) => {
        const row = e.target.closest ? e.target.closest('.b5-wt__row') : null;
        if (row) this.focusId = row.getAttribute('data-id');
      });
      this.on(root, 'focusout', (e) => {
        if (e.target && e.target.classList && e.target.classList.contains('b5-wt__rename')) this.commitRename(e.target, true);
      });
      this.on(root, 'scroll', () => this.scheduleStrip(), true);
      this.on(root, 'dragstart', (e) => this.onDragStart(e));
      this.on(root, 'dragover', (e) => this.onDragOver(e));
      this.on(root, 'dragleave', (e) => this.onDragLeave(e));
      this.on(root, 'drop', (e) => this.onDrop(e));
      this.on(root, 'dragend', () => this.onDragEnd());
      // One document listener, explicitly removed in destroy(), closes the
      // floating menu when the click lands outside our own root.
      this.on(win.document, 'pointerdown', (e) => {
        if (this.contextMenu && !this.contextMenu.contains(e.target)) this.hideMenu();
      });
    }

    subscribe() {
      const bridge = this.ctx.bridge || win.batch5;
      if (bridge && typeof bridge.onEvent === 'function') {
        const off = safeCall(() => bridge.onEvent((event) => this.onBridgeEvent(event)));
        if (typeof off === 'function') this.unsubs.push(off);
      }
      if (typeof this.ctx.on === 'function') {
        const off = safeCall(() => this.ctx.on((event) => this.onBridgeEvent(event)));
        if (typeof off === 'function') this.unsubs.push(off);
      }
    }

    destroy() {
      if (!this.mounted || this.destroyed) return;
      this.destroyed = true;
      this.unsubs.forEach((off) => safeCall(off));
      this.unsubs.length = 0;
      this.listeners.forEach(([target, type, handler, options]) => safeCall(() => target.removeEventListener(type, handler, options)));
      this.listeners.length = 0;
      this.timers.forEach((timer) => {
        clearTimeout(timer);
        clearInterval(timer);
      });
      this.timers.clear();
      clearTimeout(this.saveTimer);
      clearTimeout(this.reloadTimer);
      if (this.raf && typeof win.cancelAnimationFrame === 'function') safeCall(() => win.cancelAnimationFrame(this.raf));
      if (this.ro && typeof this.ro.disconnect === 'function') safeCall(() => this.ro.disconnect());
      if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);
      this.root = null;
      this.refs = {};
      this.mounted = false;
    }

    // -------------------------------- bridge -------------------------------

    async call(op, payload) {
      const bridge = this.ctx.bridge || win.batch5;
      if (!bridge || typeof bridge.call !== 'function') throw new Error('batch5 bridge unavailable');
      const result = await asPromise(bridge.call(OP_PREFIX + op, payload || {}));
      if (result && result.ok === false) throw new Error(result.error || 'batch5 op rejected');
      return result;
    }

    onBridgeEvent(event) {
      const type = String((event && (event.type || event.op || event.channel)) || '');
      if (type.indexOf(FEATURE) === -1) return;
      clearTimeout(this.reloadTimer);
      this.reloadTimer = setTimeout(() => {
        this.reloadTimer = 0;
        this.load().catch(() => {});
      }, 120);
      this.timers.add(this.reloadTimer);
    }

    readManager() {
      const manager = win.TabManager || win.__tabManagerApi;
      if (!manager || typeof manager !== 'object') return null;
      try {
        const ws = manager.workspace; // read-only getter; never call a mutator
        if (!ws || !Array.isArray(ws.tabs)) return null;
        const copy = JSON.parse(JSON.stringify(ws));
        const tabs = copy.tabs.map((tab) => normalizeTab(Object.assign({}, tab, { dirty: tab.dirty === true }))).filter(Boolean);
        const groups = (copy.groups || []).map(normalizeGroup).filter(Boolean);
        const recent = (copy.recent || []).map(normalizeRecent).filter(Boolean);
        return normalizeState({
          tabs,
          groups,
          recent,
          activeTabId: copy.activeTabId || null,
          seeded: Boolean(groups.length)
        });
      } catch (_) {
        return null;
      }
    }

    async load() {
      if (!this.mounted) return;
      this.status = 'loading';
      this.renderFooter();
      let remote = null;
      try {
        remote = await this.call('list', {});
        this.backend.list = true;
      } catch (_) {
        this.backend.list = false;
      }
      const fromBridge = normalizeState(remote && Object.keys(remote).length ? remote : null);
      const fromManager = this.readManager();
      if (fromBridge.tabs.length || (remote && remote.groups && remote.groups.length)) {
        this.state = fromBridge;
      } else if (fromManager && fromManager.tabs.length) {
        this.state = fromManager;
      } else {
        this.state = fromBridge;
      }
      this.status = this.backend.list ? 'synced' : (fromManager && fromManager.tabs.length ? 'mirror' : 'local');
      this.render();
    }

    snapshot() {
      return JSON.parse(JSON.stringify(this.state));
    }

    async persist() {
      if (!this.mounted) return false;
      try {
        const result = await this.call('save', this.snapshot());
        if (result && result.ok === false) throw new Error('rejected');
        this.backend.save = true;
        this.status = 'synced';
      } catch (_) {
        this.backend.save = false;
        this.status = 'local';
      }
      this.renderFooter();
      return this.backend.save;
    }

    schedulePersist() {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => {
        this.saveTimer = 0;
        this.persist().catch(() => {});
      }, SAVE_DEBOUNCE);
      this.timers.add(this.saveTimer);
    }

    async saveAnnotations(ids) {
      for (const id of ids) {
        const tab = findTab(this.state, id);
        try {
          await this.call('saveAnnotations', { tabId: id, bookId: tab ? tab.bookId : null });
        } catch (_) {
          return false;
        }
      }
      this.backend.annotations = true;
      return true;
    }

    async openDocument(bookId, page) {
      try {
        await this.call('openAt', { bookId, page: page || 1, quote: null, pane: 0 });
        this.backend.openAt = true;
        return true;
      } catch (_) {
        this.backend.openAt = false;
        return false;
      }
    }

    // -------------------------------- render -------------------------------

    render() {
      if (!this.mounted || !this.root) return;
      this.renderCount();
      this.renderChips();
      this.renderStrip();
      this.renderFooter();
      if (this.quickOpen) this.renderQuickList();
      if (this.confirm) this.renderConfirm();
    }

    renderCount() {
      const n = this.state.tabs.length;
      const dirty = this.state.tabs.filter((t) => t.dirty).length;
      this.refs.count.textContent = `${n} tab${n === 1 ? '' : 's'}${dirty ? ' · ' + dirty + ' unsaved' : ''}`;
    }

    renderFooter() {
      if (!this.refs.status) return;
      const words = {
        loading: 'Loading workspace…',
        synced: 'Synced to workspace store',
        mirror: 'Mirroring open tabs · read-only',
        local: 'Local only · bridge unavailable'
      };
      this.refs.status.textContent = words[this.status] || words.local;
      this.refs.status.classList.toggle('is-warning', this.status === 'local' || this.status === 'mirror');
    }

    renderChips() {
      const frag = win.document.createDocumentFragment();
      const all = el('button', 'b5-wt__chip b5-wt__chip--all');
      all.type = 'button';
      all.setAttribute('data-act', 'expand-all');
      all.setAttribute('aria-label', 'Expand all groups');
      all.appendChild(el('span', 'b5-wt__chipname', 'All'));
      all.appendChild(el('span', 'b5-wt__chipcount', String(this.state.tabs.length)));
      frag.appendChild(all);

      for (const group of this.state.groups) {
        const count = this.state.tabs.filter((t) => t.groupId === group.id).length;
        const chip = el('button', 'b5-wt__chip' + (group.collapsed ? ' is-collapsed' : ''));
        chip.type = 'button';
        chip.setAttribute('data-group', group.id);
        chip.setAttribute('aria-pressed', String(!group.collapsed));
        chip.setAttribute('aria-expanded', String(!group.collapsed));
        chip.setAttribute('aria-label', `${group.name}, ${count} tabs, ${group.collapsed ? 'collapsed' : 'expanded'}`);
        chip.title = `${group.name} — ${count} tab${count === 1 ? '' : 's'}`;
        chip.style.setProperty('--b5-wt-group', group.color);

        if (this.groupRenamingId === group.id) {
          const input = el('input', 'b5-wt__chiprename');
          input.type = 'text';
          input.value = group.name;
          input.setAttribute('aria-label', 'Rename group');
          input.setAttribute('data-group', group.id);
          input.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              this.commitGroupRename(input, true);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              this.groupRenamingId = null;
              this.renderChips();
            }
          });
          input.addEventListener('blur', () => this.commitGroupRename(input, true));
          input.addEventListener('click', (e) => e.stopPropagation());
          chip.appendChild(input);
          this.renameFocusId = 'group:' + group.id;
        } else {
          chip.appendChild(el('span', 'b5-wt__chipdot'));
          chip.appendChild(el('span', 'b5-wt__chipname', group.name));
          chip.appendChild(el('span', 'b5-wt__chipcount', String(count)));
          chip.appendChild(el('span', 'b5-wt__chiparrow', group.collapsed ? '›' : '⌄'));
        }
        frag.appendChild(chip);
      }

      const add = el('button', 'b5-wt__chip b5-wt__chip--add');
      add.type = 'button';
      add.setAttribute('data-act', 'add-group');
      add.setAttribute('aria-label', 'Add a group');
      add.title = 'Add a group';
      add.textContent = '+';
      frag.appendChild(add);

      this.refs.groups.replaceChildren(frag);
      if (this.renameFocusId && this.renameFocusId.indexOf('group:') === 0) {
        const input = this.refs.groups.querySelector('.b5-wt__chiprename');
        this.renameFocusId = null;
        if (input) {
          input.focus({ preventScroll: true });
          input.select();
        }
      }
    }

    rowHeight() {
      let height = ROW_FALLBACK;
      try {
        const raw = win.getComputedStyle(this.root).getPropertyValue('--b5-wt-row');
        const parsed = parseFloat(raw);
        if (Number.isFinite(parsed) && parsed > 8) height = parsed;
      } catch (_) {
        /* DOM stubs and early boot keep the fallback */
      }
      return height;
    }

    scheduleStrip() {
      if (this.raf) return;
      const run = () => {
        this.raf = 0;
        this.renderStrip();
      };
      if (typeof win.requestAnimationFrame === 'function') this.raf = win.requestAnimationFrame(run);
      else this.raf = setTimeout(run, 16);
    }

    renderStrip() {
      if (!this.mounted || !this.refs.items) return;
      const list = visibleTabs(this.state);
      const rowH = this.rowHeight();
      const viewport = this.refs.viewport;
      const scrollTop = Math.max(0, Number(viewport.scrollTop) || 0);
      const viewH = Math.max(ROW_FALLBACK, Number(viewport.clientHeight) || 240);
      const start = Math.max(0, Math.floor(scrollTop / rowH) - OVERSCAN);
      const end = Math.min(list.length, Math.ceil((scrollTop + viewH) / rowH) + OVERSCAN);

      this.refs.top.style.height = (start * rowH) + 'px';
      this.refs.bottom.style.height = ((list.length - end) * rowH) + 'px';

      const hadFocus = this.root.contains(win.document.activeElement);
      const frag = win.document.createDocumentFragment();
      for (let i = start; i < end; i += 1) frag.appendChild(this.renderRow(list[i], i, list.length));
      this.refs.items.replaceChildren(frag);
      this.range = { start, end };

      if (hadFocus && this.focusId) {
        const focused = this.refs.items.querySelector(`[data-id="${CSSescape(this.focusId)}"]`);
        if (focused && typeof focused.focus === 'function') focused.focus({ preventScroll: true });
      }
      if (this.renameFocusId && this.renameFocusId.indexOf('tab:') === 0) {
        const id = this.renameFocusId.slice(4);
        const input = this.refs.items.querySelector('.b5-wt__rename');
        this.renameFocusId = null;
        if (input && findTab(this.state, id)) {
          input.focus({ preventScroll: true });
          input.select();
        }
      }
      if (!list.length) {
        const empty = el('div', 'b5-wt__empty', 'No tabs visible. Open a document to begin.');
        empty.setAttribute('role', 'presentation');
        this.refs.items.appendChild(empty);
      }
    }

    renderRow(tab, index, total) {
      const row = el('div', 'b5-wt__row');
      row.setAttribute('data-id', tab.id);
      row.setAttribute('role', 'tab');
      row.setAttribute('aria-selected', String(tab.id === this.state.activeTabId));
      const roving = this.focusId || this.state.activeTabId;
      row.setAttribute('tabindex', tab.id === roving ? '0' : '-1');
      row.setAttribute('aria-label',
        `Tab ${index + 1} of ${total}: ${tab.title}` +
        (tab.pinned ? ', pinned' : '') +
        (tab.dirty ? ', unsaved annotations' : ''));
      row.draggable = true;
      if (tab.id === this.state.activeTabId) row.classList.add('is-active');
      if (tab.pinned) row.classList.add('is-pinned');
      if (tab.dirty) row.classList.add('is-dirty');
      if (this.selection.has(tab.id)) row.classList.add('is-selected');
      if (this.dragId === tab.id) row.classList.add('is-dragging');
      if (tab.color) row.style.setProperty('--b5-wt-accent', tab.color);
      const group = findGroup(this.state, tab.groupId);
      if (group) row.style.setProperty('--b5-wt-group', group.color);

      const grip = el('span', 'b5-wt__grip', '⠿');
      grip.setAttribute('aria-hidden', 'true');
      row.appendChild(grip);

      if (this.renamingId === tab.id) {
        const input = el('input', 'b5-wt__rename');
        input.type = 'text';
        input.value = tab.title;
        input.setAttribute('aria-label', 'Rename tab');
        input.setAttribute('data-rename', tab.id);
        input.spellcheck = false;
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            this.commitRename(input, true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            this.renamingId = null;
            this.renderStrip();
          }
        });
        input.addEventListener('click', (e) => e.stopPropagation());
        row.appendChild(input);
        this.renameFocusId = 'tab:' + tab.id;
      } else {
        const label = el('span', 'b5-wt__label', tab.title);
        label.title = tab.title;
        row.appendChild(label);
      }

      if (tab.dirty) {
        const dot = el('span', 'b5-wt__dirty');
        dot.title = 'Unsaved annotations';
        dot.setAttribute('aria-hidden', 'true');
        row.appendChild(dot);
      }
      if (group) {
        const badge = el('span', 'b5-wt__groupbadge', group.name);
        badge.title = group.name;
        row.appendChild(badge);
      }

      const pin = this.actionButton('pin', tab.pinned ? '◆' : '◇', tab.pinned ? 'Unpin tab' : 'Pin tab', tab.pinned ? 'Unpin tab' : 'Pin tab');
      pin.classList.add('b5-wt__icon');
      pin.setAttribute('aria-pressed', String(tab.pinned));
      row.appendChild(pin);
      const color = this.actionButton('color', '◐', 'Change colour', 'Change colour for ' + tab.title);
      color.classList.add('b5-wt__icon');
      row.appendChild(color);
      const close = this.actionButton('close', '×', 'Close tab', 'Close ' + tab.title, true);
      close.classList.add('b5-wt__icon');
      row.appendChild(close);
      return row;
    }

    // ------------------------------- actions -------------------------------

    commitRename(input, commit) {
      const id = input && input.getAttribute('data-rename');
      if (!id || this.renamingId !== id) return;
      const value = String(input.value || '').replace(/\s+/g, ' ').trim();
      this.renamingId = null;
      if (commit && value) {
        const tab = findTab(this.state, id);
        if (tab) {
          tab.title = value.slice(0, 120);
          this.focusId = id;
          this.schedulePersist();
        }
      }
      this.render();
    }

    commitGroupRename(input, commit) {
      const id = input && input.getAttribute('data-group');
      if (!id || this.groupRenamingId !== id) return;
      const value = String(input.value || '').replace(/\s+/g, ' ').trim();
      this.groupRenamingId = null;
      const group = findGroup(this.state, id);
      if (commit && value && group) {
        group.name = value.slice(0, 80);
        this.schedulePersist();
      }
      this.render();
    }

    async activate(id) {
      const tab = findTab(this.state, id);
      if (!tab) return;
      this.state.activeTabId = tab.id;
      tab.lastActiveAt = new Date().toISOString();
      this.focusId = tab.id;
      this.render();
      if (tab.bookId != null) await this.openDocument(tab.bookId, tab.page);
      this.renderFooter();
      this.schedulePersist();
    }

    togglePin(id) {
      const tab = findTab(this.state, id);
      if (!tab) return;
      tab.pinned = !tab.pinned;
      this.render();
      this.schedulePersist();
    }

    toggleCollapsed(groupId) {
      const group = findGroup(this.state, groupId);
      if (!group) return;
      group.collapsed = !group.collapsed;
      if (group.collapsed && this.focusId) {
        const focused = findTab(this.state, this.focusId);
        if (focused && focused.groupId === group.id) this.focusId = this.state.activeTabId;
      }
      this.render();
      this.schedulePersist();
    }

    applyColor(hex, targets) {
      const value = colorHex(hex);
      const ids = targets && targets.length ? targets : (this.selection.size ? [...this.selection] : []);
      if (!value || !ids.length) {
        this.colorTargets = null;
        this.hideMenu();
        this.renderStrip();
        return;
      }
      ids.forEach((id) => {
        const tab = findTab(this.state, id);
        if (tab) tab.color = value;
      });
      this.selection.clear();
      this.colorTargets = null;
      this.hideMenu();
      this.render();
      this.schedulePersist();
    }

    moveFocus(delta) {
      const list = visibleTabs(this.state);
      if (!list.length) return;
      const at = list.findIndex((t) => t.id === this.focusId);
      const next = list[Math.min(list.length - 1, Math.max(0, (at < 0 ? 0 : at) + delta))];
      if (!next) return;
      this.focusId = next.id;
      const rowH = this.rowHeight();
      const index = list.indexOf(next);
      const viewport = this.refs.viewport;
      const top = index * rowH;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      else if (top + rowH > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = top + rowH - viewport.clientHeight;
      this.renderStrip();
      const row = this.refs.items.querySelector(`[data-id="${CSSescape(next.id)}"]`);
      if (row && typeof row.focus === 'function') row.focus({ preventScroll: true });
    }

    // ------------------------------- dialogs -------------------------------

    openQuick() {
      this.quickOpen = true;
      this.quickQuery = '';
      this.quickIndex = 0;
      this.refs.quickInput.value = '';
      this.refs.quick.hidden = false;
      this.renderQuickList();
      this.refs.quickInput.focus({ preventScroll: true });
    }

    closeQuick() {
      this.quickOpen = false;
      this.refs.quick.hidden = true;
      const row = this.refs.items.querySelector('.b5-wt__row');
      if (row && typeof row.focus === 'function') row.focus({ preventScroll: true });
    }

    quickEntries() {
      const seen = new Set();
      const out = [];
      for (const entry of this.state.recent || []) {
        const key = entry.bookId != null ? 'b:' + entry.bookId : 't:' + entry.id;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ title: entry.title, bookId: entry.bookId, color: entry.color, page: entry.page, source: 'recent' });
      }
      for (const tab of this.state.tabs) {
        const key = tab.bookId != null ? 'b:' + tab.bookId : 't:' + tab.id;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ title: tab.title, bookId: tab.bookId, color: tab.color, page: tab.page, source: 'open', tabId: tab.id });
      }
      const query = this.quickQuery.trim().toLowerCase();
      if (!query) return out;
      return out.filter((entry) =>
        String(entry.title || '').toLowerCase().includes(query) ||
        String(entry.bookId || '').toLowerCase().includes(query));
    }

    renderQuickList() {
      if (!this.quickOpen) return;
      const entries = this.quickEntries();
      if (this.quickIndex >= entries.length) this.quickIndex = 0;
      const frag = win.document.createDocumentFragment();
      if (!entries.length) frag.appendChild(el('div', 'b5-wt__quickempty', 'No matching documents.'));
      entries.forEach((entry, index) => {
        const item = el('button', 'b5-wt__quickitem' + (index === this.quickIndex ? ' is-current' : ''));
        item.type = 'button';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(index === this.quickIndex));
        item.setAttribute('data-quick', String(index));
        if (entry.color) item.style.setProperty('--b5-wt-accent', entry.color);
        item.appendChild(el('span', 'b5-wt__quicktitle', entry.title));
        item.appendChild(el('span', 'b5-wt__quicksource', entry.source === 'open' ? 'open' : 'recent'));
        frag.appendChild(item);
      });
      this.refs.quickList.replaceChildren(frag);
    }

    async activateQuick(index) {
      const entry = this.quickEntries()[index];
      if (!entry) return;
      this.closeQuick();
      const existing = this.state.tabs.find((tab) =>
        entry.tabId ? tab.id === entry.tabId : (entry.bookId != null && tab.bookId === entry.bookId));
      if (existing) {
        await this.activate(existing.id);
        return;
      }
      const ok = await this.openDocument(entry.bookId, entry.page);
      if (!ok && entry.bookId != null) {
        // Honest in-memory fallback: the document is listed, not parsed here.
        const tab = normalizeTab({
          id: uid('tab'),
          bookId: entry.bookId,
          title: entry.title,
          color: entry.color,
          page: entry.page
        });
        this.state.tabs.push(tab);
        this.state.activeTabId = tab.id;
        this.status = 'local';
      }
      this.render();
      this.schedulePersist();
    }

    requestClose(ids, scope) {
      if (!ids || !ids.length) return;
      const dirtyIds = ids.filter((id) => {
        const tab = findTab(this.state, id);
        return tab && tab.dirty;
      });
      if (!dirtyIds.length) {
        this.closeNow(ids);
        return;
      }
      this.confirm = { ids: ids.slice(), dirtyIds, scope: scope || 'these tabs' };
      this.confirmNote = '';
      this.refs.confirm.hidden = false;
      this.renderConfirm();
      this.refs.confirmSave.focus({ preventScroll: true });
    }

    renderConfirm() {
      if (!this.confirm) return;
      const { ids, dirtyIds, scope } = this.confirm;
      this.refs.confirmBody.textContent =
        `${dirtyIds.length} of ${ids.length} tab${ids.length === 1 ? '' : 's'} in ${scope} have unsaved annotations. ` +
        'Saving writes through the workspace service; closing without saving discards those changes.';
      const frag = win.document.createDocumentFragment();
      dirtyIds.forEach((id) => {
        const tab = findTab(this.state, id);
        const item = el('li', 'b5-wt__confirmitem', tab ? tab.title : String(id));
        frag.appendChild(item);
      });
      this.refs.confirmNames.replaceChildren(frag);
      this.refs.confirmNote.textContent = this.confirmNote;
      this.refs.confirmNote.hidden = !this.confirmNote;
      this.refs.confirmSave.disabled = this.backend.annotations === false && Boolean(this.confirmNote);
      this.refs.confirmSave.title = this.refs.confirmSave.disabled
        ? 'No save bridge is available in this session'
        : 'Save annotations, then close';
    }

    cancelClose() {
      this.confirm = null;
      this.confirmNote = '';
      this.refs.confirm.hidden = true;
    }

    closeNow(ids) {
      closeTabs(this.state, ids);
      this.selection.clear();
      this.focusId = this.state.activeTabId;
      this.cancelClose();
      this.render();
      this.schedulePersist();
    }

    async saveAndClose() {
      if (!this.confirm) return;
      const { ids, dirtyIds } = this.confirm;
      this.refs.confirmSave.disabled = true;
      this.refs.confirmNote.textContent = 'Saving annotations…';
      this.refs.confirmNote.hidden = false;
      const ok = await this.saveAnnotations(dirtyIds);
      if (!ok) {
        this.confirmNote = 'Annotations could not be saved here: no save bridge responded. Nothing was closed.';
        this.renderConfirm();
        return;
      }
      dirtyIds.forEach((id) => {
        const tab = findTab(this.state, id);
        if (tab) tab.dirty = false;
      });
      this.closeNow(ids);
    }

    showMenu(items, x, y) {
      const menu = this.refs.menu;
      const frag = win.document.createDocumentFragment();
      items.forEach((item) => {
        if (!item) return;
        if (item.separator) {
          frag.appendChild(el('div', 'b5-wt__menusep'));
          return;
        }
        const button = el('button', 'b5-wt__menuitem' + (item.danger ? ' is-danger' : ''), item.label);
        button.type = 'button';
        button.setAttribute('role', 'menuitem');
        button.setAttribute('data-menu', String(item.key || ''));
        if (item.disabled) {
          button.disabled = true;
          button.title = item.reason || 'Unavailable';
        }
        button.addEventListener('click', () => {
          this.hideMenu();
          safeCall(item.run);
        });
        frag.appendChild(button);
      });
      menu.replaceChildren(frag);
      menu.hidden = false;
      this.contextMenu = menu;
      let left = x;
      let top = y;
      try {
        const box = this.root.getBoundingClientRect();
        left = Math.max(4, Math.min(x - box.left, box.width - 208));
        top = Math.max(4, Math.min(y - box.top, Math.max(120, box.height - 220)));
      } catch (_) {
        /* keep viewport coordinates when geometry is unavailable */
      }
      menu.style.left = Math.round(left) + 'px';
      menu.style.top = Math.round(top) + 'px';
      const first = menu.querySelector('button:not(:disabled)');
      if (first && typeof first.focus === 'function') first.focus({ preventScroll: true });
    }

    hideMenu() {
      if (!this.refs.menu) return;
      this.refs.menu.hidden = true;
      this.contextMenu = null;
    }

    tabMenu(id, x, y) {
      const tab = findTab(this.state, id);
      if (!tab) return;
      const items = [
        { key: 'rename', label: 'Rename tab…', run: () => this.beginRename(id) },
        { key: 'color', label: 'Change colour…', run: () => this.openColor(id, null) },
        { key: 'pin', label: tab.pinned ? 'Unpin tab' : 'Pin tab', run: () => this.togglePin(id) },
        { separator: true },
        ...this.state.groups.map((group) => ({
          key: 'group:' + group.id,
          label: tab.groupId === group.id ? '✓ ' + group.name : group.name,
          run: () => {
            tab.groupId = group.id;
            this.render();
            this.schedulePersist();
          }
        })),
        { separator: true },
        { key: 'close', label: 'Close tab', danger: true, run: () => this.requestClose([id], 'this tab') }
      ];
      this.showMenu(items, x, y);
    }

    groupMenu(groupId, x, y) {
      const group = findGroup(this.state, groupId);
      if (!group) return;
      this.showMenu([
        { key: 'rename', label: 'Rename group…', run: () => { this.groupRenamingId = groupId; this.renderChips(); } },
        { key: 'collapse', label: group.collapsed ? 'Expand group' : 'Collapse group', run: () => this.toggleCollapsed(groupId) },
        { separator: true },
        {
          key: 'close-group',
          label: 'Close group',
          danger: true,
          run: () => this.requestClose(this.state.tabs.filter((t) => t.groupId === groupId).map((t) => t.id), 'this group')
        }
      ], x, y);
    }

    openColor(id, anchor) {
      this.colorTargets = id ? [id] : (this.selection.size ? [...this.selection] : []);
      if (!this.colorTargets.length) return;
      const menu = this.refs.menu;
      const frag = win.document.createDocumentFragment();
      const head = el('div', 'b5-wt__menuhead', 'Tab colour');
      frag.appendChild(head);
      const grid = el('div', 'b5-wt__swatches');
      COLOR_PALETTE.forEach((color) => {
        const swatch = el('button', 'b5-wt__swatch');
        swatch.type = 'button';
        swatch.title = color.name;
        swatch.setAttribute('aria-label', color.name);
        swatch.setAttribute('data-color', color.hex);
        swatch.style.setProperty('--b5-wt-accent', color.hex);
        grid.appendChild(swatch);
      });
      frag.appendChild(grid);
      const custom = el('label', 'b5-wt__customcolor');
      custom.appendChild(el('span', null, 'Custom'));
      const input = el('input');
      input.type = 'color';
      input.value = '#3b7ddd';
      input.setAttribute('data-color', 'custom');
      custom.appendChild(input);
      frag.appendChild(custom);
      const clear = el('button', 'b5-wt__menuitem', 'No colour');
      clear.type = 'button';
      clear.setAttribute('data-color', 'clear');
      frag.appendChild(clear);
      menu.replaceChildren(frag);
      menu.hidden = false;
      this.contextMenu = menu;
      const box = (anchor && anchor.getBoundingClientRect) ? anchor.getBoundingClientRect() : this.root.getBoundingClientRect();
      const rootBox = this.root.getBoundingClientRect();
      menu.style.left = Math.round(Math.max(4, Math.min(box.left - rootBox.left, rootBox.width - 208))) + 'px';
      menu.style.top = Math.round(Math.max(4, Math.min(box.bottom - rootBox.top, Math.max(120, rootBox.height - 230)))) + 'px';
    }

    // -------------------------------- events -------------------------------

    onClick(e) {
      const target = e.target;
      const button = target.closest && target.closest('[data-act]');
      if (button && this.root.contains(button)) {
        e.stopPropagation();
        const act = button.getAttribute('data-act');
        const row = button.closest ? button.closest('.b5-wt__row') : null;
        const id = row ? row.getAttribute('data-id') : null;
        if (act === 'new') this.newTab();
        else if (act === 'quick') this.openQuick();
        else if (act === 'quick-close') this.closeQuick();
        else if (act === 'close-all') this.requestClose(this.state.tabs.map((t) => t.id), 'all tabs');
        else if (act === 'expand-all') {
          this.state.groups.forEach((g) => { g.collapsed = false; });
          this.render();
          this.schedulePersist();
        } else if (act === 'add-group') this.addGroup();
        else if (act === 'pin' && id) this.togglePin(id);
        else if (act === 'color' && id) this.openColor(id, button);
        else if (act === 'close' && id) this.requestClose([id], 'this tab');
        else if (act === 'save-close') this.saveAndClose().catch(() => {});
        else if (act === 'discard-close') this.closeNow(this.confirm ? this.confirm.ids : []);
        else if (act === 'cancel-close') this.cancelClose();
        return;
      }
      const swatch = target.closest && target.closest('[data-color]');
      if (swatch && this.contextMenu === this.refs.menu) {
        e.stopPropagation();
        const value = swatch.getAttribute('data-color');
        if (value === 'clear') this.applyColor(null, this.colorTargets);
        else if (value === 'custom') this.applyColor(swatch.value, this.colorTargets);
        else this.applyColor(value, this.colorTargets);
        return;
      }
      const quick = target.closest && target.closest('[data-quick]');
      if (quick) {
        e.stopPropagation();
        this.activateQuick(Number(quick.getAttribute('data-quick'))).catch(() => {});
        return;
      }
      const chip = target.closest && target.closest('.b5-wt__chip[data-group]');
      if (chip) {
        e.stopPropagation();
        this.toggleCollapsed(chip.getAttribute('data-group'));
        return;
      }
      const row = target.closest && target.closest('.b5-wt__row');
      if (row) {
        e.stopPropagation();
        const id = row.getAttribute('data-id');
        if (e.metaKey || e.ctrlKey) {
          if (this.selection.has(id)) this.selection.delete(id);
          else this.selection.add(id);
          this.focusId = id;
          this.render();
        } else {
          this.selection.clear();
          this.focusId = id;
          this.activate(id).catch(() => {});
        }
      }
    }

    onDoubleClick(e) {
      const row = e.target.closest && e.target.closest('.b5-wt__row');
      if (row) {
        e.preventDefault();
        e.stopPropagation();
        this.beginRename(row.getAttribute('data-id'));
        return;
      }
      const chip = e.target.closest && e.target.closest('.b5-wt__chip[data-group]');
      if (chip) {
        e.preventDefault();
        e.stopPropagation();
        this.groupRenamingId = chip.getAttribute('data-group');
        this.renderChips();
      }
    }

    beginRename(id) {
      if (!findTab(this.state, id)) return;
      this.renamingId = id;
      this.focusId = id;
      this.render();
    }

    onContextMenu(e) {
      const row = e.target.closest && e.target.closest('.b5-wt__row');
      if (row) {
        e.preventDefault();
        e.stopPropagation();
        this.tabMenu(row.getAttribute('data-id'), e.clientX, e.clientY);
        return;
      }
      const chip = e.target.closest && e.target.closest('.b5-wt__chip[data-group]');
      if (chip) {
        e.preventDefault();
        e.stopPropagation();
        this.groupMenu(chip.getAttribute('data-group'), e.clientX, e.clientY);
      }
    }

    onInput(e) {
      if (e.target && e.target.classList && e.target.classList.contains('b5-wt__quickinput')) {
        this.quickQuery = String(e.target.value || '');
        this.quickIndex = 0;
        this.renderQuickList();
      }
    }

    onKeyDown(e) {
      const target = e.target;
      if (target && target.classList && (target.classList.contains('b5-wt__rename') || target.classList.contains('b5-wt__chiprename'))) return;

      if (this.quickOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.closeQuick();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          const count = this.quickEntries().length;
          if (count) this.quickIndex = (this.quickIndex + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
          this.renderQuickList();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          this.activateQuick(this.quickIndex).catch(() => {});
        }
        return;
      }

      if (this.confirm) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.cancelClose();
        }
        return;
      }

      const meta = e.metaKey || e.ctrlKey;
      const key = String(e.key || '');
      if (meta && key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        this.openQuick();
        return;
      }
      if (meta && e.shiftKey && key.toLowerCase() === 'w') {
        e.preventDefault();
        e.stopPropagation();
        this.requestClose(this.state.tabs.map((t) => t.id), 'all tabs');
        return;
      }
      if (meta && e.shiftKey && key.toLowerCase() === 'p') {
        const row = target.closest && target.closest('.b5-wt__row');
        if (row) {
          e.preventDefault();
          e.stopPropagation();
          this.togglePin(row.getAttribute('data-id'));
        }
        return;
      }
      if (e.key === 'Escape' && this.contextMenu) {
        e.preventDefault();
        e.stopPropagation();
        this.hideMenu();
        return;
      }

      const row = target.closest && target.closest('.b5-wt__row');
      if (!row) return;
      const id = row.getAttribute('data-id');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        this.moveFocus(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        this.moveFocus(-1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        this.focusId = null;
        this.moveFocus(1);
      } else if (e.key === 'End') {
        const list = visibleTabs(this.state);
        e.preventDefault();
        e.stopPropagation();
        if (list.length) {
          this.focusId = list[list.length - 1].id;
          this.refs.viewport.scrollTop = list.length * this.rowHeight();
          this.renderStrip();
          const node = this.refs.items.querySelector(`[data-id="${CSSescape(this.focusId)}"]`);
          if (node && typeof node.focus === 'function') node.focus({ preventScroll: true });
        }
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        this.activate(id).catch(() => {});
      } else if (e.key === 'F2') {
        e.preventDefault();
        e.stopPropagation();
        this.beginRename(id);
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        e.stopPropagation();
        this.requestClose([id], 'this tab');
      }
    }

    addGroup() {
      const input = win.document.createElement('input');
      input.type = 'text';
      input.className = 'b5-wt__chiprename b5-wt__chiprename--new';
      input.placeholder = 'Group name';
      input.setAttribute('aria-label', 'New group name');
      this.refs.groups.appendChild(input);
      input.focus({ preventScroll: true });
      let done = false;
      const finish = (commit) => {
        if (done) return;
        done = true;
        const name = String(input.value || '').replace(/\s+/g, ' ').trim();
        input.remove();
        if (commit && name) {
          this.state.groups.push({
            id: uid('grp'),
            name: name.slice(0, 80),
            color: COLOR_PALETTE[this.state.groups.length % COLOR_PALETTE.length].hex,
            collapsed: false
          });
          this.render();
          this.schedulePersist();
        }
      };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
      input.addEventListener('click', (e) => e.stopPropagation());
    }

    newTab() {
      const tab = normalizeTab({ id: uid('tab'), bookId: null, title: 'New Tab' });
      this.state.tabs.push(tab);
      this.state.activeTabId = tab.id;
      this.focusId = tab.id;
      this.render();
      this.schedulePersist();
    }

    // ------------------------------- dragging ------------------------------

    onDragStart(e) {
      const row = e.target.closest && e.target.closest('.b5-wt__row');
      if (!row) return;
      this.dragId = row.getAttribute('data-id');
      row.classList.add('is-dragging');
      try {
        if (e.dataTransfer) {
          e.dataTransfer.setData('text/plain', this.dragId);
          e.dataTransfer.effectAllowed = 'move';
        }
      } catch (_) {
        /* some stubs disallow dataTransfer writes */
      }
    }

    clearDropMarkers() {
      if (!this.refs.items) return;
      this.refs.items.querySelectorAll('.is-drop-before, .is-drop-after').forEach((node) => {
        node.classList.remove('is-drop-before', 'is-drop-after');
      });
    }

    onDragOver(e) {
      if (!this.dragId) return;
      const row = e.target.closest && e.target.closest('.b5-wt__row');
      if (!row || row.getAttribute('data-id') === this.dragId) return;
      e.preventDefault();
      this.clearDropMarkers();
      const rect = row.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      row.classList.add(after ? 'is-drop-after' : 'is-drop-before');
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    }

    onDragLeave(e) {
      const row = e.target.closest && e.target.closest('.b5-wt__row');
      if (row) row.classList.remove('is-drop-before', 'is-drop-after');
    }

    onDrop(e) {
      if (!this.dragId) return;
      const row = e.target.closest && e.target.closest('.b5-wt__row');
      if (!row) return;
      e.preventDefault();
      e.stopPropagation();
      const targetId = row.getAttribute('data-id');
      const rect = row.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      const moved = moveTab(this.state, this.dragId, targetId, after);
      this.onDragEnd();
      if (moved) {
        this.render();
        this.schedulePersist();
      }
    }

    onDragEnd() {
      this.dragId = null;
      this.clearDropMarkers();
      if (this.refs.items) {
        this.refs.items.querySelectorAll('.is-dragging').forEach((node) => node.classList.remove('is-dragging'));
      }
    }
  }

  // querySelector needs a CSS-escaped value for unusual but legal ids.
  function CSSescape(value) {
    return String(value).replace(/["\\]/g, '\\$&');
  }

  // -------------------------------- public API -----------------------------

  let instance = null;
  const api = {
    name: FEATURE,
    model,
    init(ctx) {
      if (instance && instance.mounted) instance.destroy();
      instance = new WorkspaceTabsUI(ctx || {});
      return instance.init();
    },
    destroy() {
      if (instance) instance.destroy();
      instance = null;
    },
    /** Current projection. Safe to call after init; null before it. */
    snapshot() {
      return instance && instance.mounted ? instance.snapshot() : null;
    },
    /** Flush any pending write through the bridge. Returns false when local-only. */
    flush() {
      if (!instance || !instance.mounted) return Promise.resolve(false);
      clearTimeout(instance.saveTimer);
      instance.saveTimer = 0;
      return instance.persist();
    },
    get backend() {
      return instance ? Object.assign({}, instance.backend) : null;
    }
  };

  win.Batch5 = win.Batch5 || {};
  win.Batch5['workspace-tabs'] = api;
  // Node can require this file for pure-model tests; no DOM work happens at
  // require time, so `node --check` and `require()` are both safe.
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
