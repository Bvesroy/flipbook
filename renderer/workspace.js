/* ============================================================================
   Split-view workspace.

   One application window, one document set, up to four panes. The workspace is
   a shell over `renderer/pane.js`: each *document* owns exactly one pane engine
   for its whole life, and panels are slots that pane is mounted into. That is
   what makes every state rule in the specification fall out mechanically:

     - moving a tab between panels moves the pane node, so page, zoom, scroll and
       search cannot reset — there is nothing to reset;
     - a document can never be rendered twice, because there is one pane per tab;
     - closing a panel hides the slot but keeps the tab and its pane alive, so
       "exit split view without losing either document's state" is a layout
       change, not a teardown.

   Layout rules live in `renderer/split-model.js`; comparison lives in
   `renderer/compare-core.js`. This file only owns the DOM and the wiring.
   ========================================================================== */
(() => {
  'use strict';

  const Model = window.SplitModel;
  const Core = window.CompareCore;
  const { $, toast } = window.FB || {};
  const STORAGE_KEY = 'flipbook.workspace.v1';
  const REFS_KEY = 'flipbook.workspace.refs.v1';
  const SAVE_DEBOUNCE_MS = 350;
  const MAX_TABS = 12;

  if (!Model || !Core) {
    // A missing model means the script order is wrong; say so instead of
    // failing silently on the first click.
    console.error('Workspace: split model or compare core did not load');
    return;
  }

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function icon(host, name, size) {
    if (window.Icons) return window.Icons.icon(name, { size: size || 14 });
    const s = document.createElement('span');
    s.dataset.icon = name;
    return s;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function debounce(fn, ms) {
    let t = 0;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  // --------------------------------- state ----------------------------------

  const S = {
    open: false,
    tabs: [], // [{id, bookId, title}]
    layout: Model.createLayout({ count: 2 }),
    paneStates: Object.create(null), // tabId -> {page, zoom, scroll, query}
    mounted: new Map(), // tabId -> pane instance
    slots: [], // index -> slot element
    drivers: new Set(),
    suppress: Object.create(null),
    selection: Object.create(null), // tabId -> {text,page}
    drawer: null, // 'compare' | 'notes' | null
    compareReport: null,
    compareCursor: 0,
    busy: false,
    restoring: new Set(),
    lastActiveBookId: null
  };

  // ---------------------------------- DOM -----------------------------------

  const root = node('div', 'workspace');
  root.id = 'workspace';
  root.hidden = true;
  root.setAttribute('role', 'application');
  root.setAttribute('aria-label', 'Split view workspace');

  const bar = node('div', 'ws__bar');
  bar.dataset.drag = '';

  const tabsEl = node('div', 'ws__tabs');
  tabsEl.setAttribute('role', 'tablist');
  tabsEl.setAttribute('aria-label', 'Open documents');

  const addTabBtn = node('button', 'iconbtn iconbtn--sm ws__addtab');
  addTabBtn.type = 'button';
  addTabBtn.title = 'Open another document';
  addTabBtn.setAttribute('aria-label', 'Open another document');
  addTabBtn.innerHTML = '<span data-icon="plus"></span>';
  addTabBtn.addEventListener('click', () => openPicker());

  const tools = node('div', 'ws__tools');

  const splitBtn = node('button', 'btn btn--quiet btn--sm ws__tool');
  splitBtn.type = 'button';
  splitBtn.title = 'Toggle split view (⌘⇧\\)';
  splitBtn.innerHTML = '<span class="ws__glyph">▥</span><span class="ws__tool-label">Split</span>';
  splitBtn.addEventListener('click', () => toggleSplit());

  const orientSeg = node('div', 'segmented segmented--sm');
  orientSeg.id = 'wsOrientation';
  orientSeg.setAttribute('role', 'group');
  orientSeg.setAttribute('aria-label', 'Split direction');
  const orientV = node('button', 'segmented__btn is-active');
  orientV.type = 'button';
  orientV.title = 'Side by side (vertical split)';
  orientV.setAttribute('aria-label', 'Side by side');
  orientV.dataset.orientation = 'vertical';
  orientV.innerHTML = '<span class="ws__glyph">▥</span>';
  const orientH = node('button', 'segmented__btn');
  orientH.type = 'button';
  orientH.title = 'Stacked (horizontal split)';
  orientH.setAttribute('aria-label', 'Stacked');
  orientH.dataset.orientation = 'horizontal';
  orientH.innerHTML = '<span class="ws__glyph">▤</span>';
  orientSeg.append(orientV, orientH);
  orientV.addEventListener('click', () => setOrientation('vertical'));
  orientH.addEventListener('click', () => setOrientation('horizontal'));

  const presetSelect = node('select', 'ws__select');
  presetSelect.id = 'wsPreset';
  presetSelect.setAttribute('aria-label', 'Split proportions');
  for (const [key, preset] of Object.entries(Model.PRESETS)) {
    const opt = node('option', null, preset.label);
    opt.value = key;
    presetSelect.appendChild(opt);
  }
  const customOpt = node('option', null, 'Custom');
  customOpt.value = 'custom';
  presetSelect.appendChild(customOpt);
  presetSelect.addEventListener('change', () => {
    if (presetSelect.value === 'custom') return;
    setLayout(Model.setPreset(S.layout, presetSelect.value));
    save();
  });

  const swapBtn = node('button', 'iconbtn iconbtn--sm ws__tool');
  swapBtn.type = 'button';
  swapBtn.title = 'Swap panels (⌘⇧X)';
  swapBtn.setAttribute('aria-label', 'Swap panels');
  swapBtn.innerHTML = '<span class="ws__glyph">⇄</span>';
  swapBtn.addEventListener('click', () => swapPanels());

  const syncWrap = node('label', 'ws__sync');
  syncWrap.title = 'Scroll synchronization between panels';
  const syncIcon = node('span', 'ws__sync-icon');
  syncIcon.appendChild(icon(syncIcon, 'link', 13));
  const syncSelect = node('select', 'ws__select ws__select--sync');
  syncSelect.id = 'wsSync';
  syncSelect.setAttribute('aria-label', 'Scroll synchronization');
  for (const mode of Model.SYNC_MODES) {
    const opt = node('option', null, Model.SYNC_LABELS[mode]);
    opt.value = mode;
    syncSelect.appendChild(opt);
  }
  syncSelect.addEventListener('change', () => {
    setLayout(Model.setSyncMode(S.layout, syncSelect.value));
    if (syncSelect.value === 'manual') pinManualProgress();
    toast(Model.SYNC_LABELS[syncSelect.value]);
    save();
  });
  syncWrap.append(syncIcon, syncSelect);

  const compareBtn = node('button', 'btn btn--quiet btn--sm ws__tool');
  compareBtn.type = 'button';
  compareBtn.title = 'Compare the two documents';
  compareBtn.innerHTML = '<span class="ws__glyph">⇋</span><span class="ws__tool-label">Compare</span>';
  compareBtn.addEventListener('click', () => toggleDrawer('compare'));

  const notesBtn = node('button', 'btn btn--quiet btn--sm ws__tool');
  notesBtn.type = 'button';
  notesBtn.title = 'Research notes and references';
  notesBtn.innerHTML = '<span class="ws__glyph">✎</span><span class="ws__tool-label">Notes</span>';
  notesBtn.addEventListener('click', () => toggleDrawer('notes'));

  const closeBtn = node('button', 'iconbtn iconbtn--sm ws__tool');
  closeBtn.type = 'button';
  closeBtn.title = 'Close split view (Esc)';
  closeBtn.setAttribute('aria-label', 'Close split view');
  closeBtn.innerHTML = '<span data-icon="xmark"></span>';
  closeBtn.addEventListener('click', () => close());

  tools.append(splitBtn, orientSeg, presetSelect, swapBtn, syncWrap, compareBtn, notesBtn, closeBtn);
  bar.append(tabsEl, addTabBtn, tools);

  const body = node('div', 'ws__body');
  const grid = node('div', 'ws__grid');
  grid.id = 'wsGrid';
  const side = node('aside', 'ws__side');
  side.hidden = true;
  body.append(grid, side);

  // Drag zones: four edges plus the panel bodies themselves.
  const zones = node('div', 'ws__zones');
  zones.hidden = true;
  for (const edge of ['left', 'right', 'top', 'bottom']) {
    const z = node('div', `ws__zone ws__zone--${edge}`);
    z.dataset.edge = edge;
    const label = node('span', 'ws__zone-label', `Open on the ${edge}`);
    z.appendChild(label);
    zones.appendChild(z);
  }

  root.append(bar, body, zones);
  document.body.appendChild(root);

  // ------------------------------- persistence -----------------------------

  const save = debounce(() => {
    try {
      const payload = Model.serialize({
        open: S.open,
        layout: S.layout,
        tabs: S.tabs,
        paneStates: collectPaneStates()
      });
      if (payload) localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {
      /* storage full or disabled: the session still works */
    }
  }, SAVE_DEBOUNCE_MS);

  function collectPaneStates() {
    const out = {};
    for (const tab of S.tabs) {
      const pane = S.mounted.get(tab.id);
      if (pane && pane.status === 'ready') {
        const st = pane.getState();
        out[tab.id] = { page: st.page, zoom: st.zoom, scroll: st.progress, query: st.query };
      } else if (S.paneStates[tab.id]) {
        out[tab.id] = S.paneStates[tab.id];
      }
    }
    return out;
  }

  function readSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return Model.deserialize(JSON.parse(raw));
    } catch (_) {
      return null;
    }
  }

  function writeOpenFlag(open) {
    const saved = readSaved();
    if (!saved) return;
    saved.open = !!open;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...saved, version: Model.VERSION }));
    } catch (_) {
      /* nothing to do */
    }
  }

  // --------------------------------- tabs -----------------------------------

  function addTab(bookId, title) {
    const id = String(bookId);
    const existing = S.tabs.find((t) => t.id === id);
    if (existing) {
      if (title) existing.title = title;
      return existing;
    }
    const tab = { id, bookId, title: title || 'Untitled' };
    S.tabs.push(tab);
    if (!title) {
      // No title was supplied (the reader only knows the id); look it up once so
      // a tab never sits there labelled "Untitled" when the book has a name.
      void loadBooks().then((books) => {
        const book = (books || []).find((b) => String(b.id) === id);
        if (!book || !book.title || tab.title !== 'Untitled') return;
        tab.title = book.title;
        renderTabs();
        const index = Model.paneOfTab(S.layout, id);
        const slot = index >= 0 ? S.slots[index] : null;
        if (slot) slot.setAttribute('aria-label', `Panel ${index + 1}: ${book.title}`);
      });
    }
    if (S.tabs.length > MAX_TABS) {
      // The oldest tab that is not currently shown is the one that goes.
      const shown = new Set(S.layout.panes.map((p) => p.tabId));
      const stale = S.tabs.find((t) => t !== tab && !shown.has(t.id));
      if (stale) closeTab(stale.id, { keepPane: false });
    }
    renderTabs();
    save();
    return tab;
  }

  function tabOf(bookId) {
    return S.tabs.find((t) => t.id === String(bookId)) || null;
  }

  function closeTab(tabId, opts = {}) {
    const idx = S.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    S.tabs.splice(idx, 1);
    S.layout = Model.removeDocument(S.layout, tabId);
    const pane = S.mounted.get(tabId);
    S.mounted.delete(tabId);
    delete S.paneStates[tabId];
    delete S.selection[tabId];
    if (pane) {
      if (opts.keepPane) pane.setActive(false);
      else pane.destroy();
    }
    renderTabs();
    renderGrid();
    if (!S.tabs.length) {
      close();
      return;
    }
    save();
  }

  function renderTabs() {
    tabsEl.replaceChildren();
    if (!S.tabs.length) {
      const hint = node('span', 'ws__tabs-hint', 'No documents open');
      tabsEl.appendChild(hint);
      return;
    }
    for (const tab of S.tabs) {
      const paneIndex = Model.paneOfTab(S.layout, tab.id);
      const btn = node('button', 'ws__tab');
      btn.type = 'button';
      btn.draggable = true;
      btn.dataset.tab = tab.id;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(paneIndex >= 0));
      btn.title = `${tab.title}${paneIndex >= 0 ? ' — shown in a panel' : ' — not shown'}`;
      if (paneIndex >= 0) btn.classList.add('is-shown');
      if (paneIndex === S.layout.active) btn.classList.add('is-active');

      const dot = node('span', 'ws__tab-dot');
      const label = node('span', 'ws__tab-label', tab.title);
      const close = node('button', 'ws__tab-close');
      close.type = 'button';
      close.title = 'Close document';
      close.setAttribute('aria-label', `Close ${tab.title}`);
      close.innerHTML = '<span data-icon="xmark"></span>';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        closeTab(tab.id);
      });

      btn.append(dot, label, close);
      btn.addEventListener('click', () => activateTab(tab.id));
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        showTabMenu(tab, e.clientX, e.clientY);
      });
      btn.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', tab.id);
        e.dataTransfer.effectAllowed = 'copyMove';
        root.classList.add('is-dragging-tab');
        zones.hidden = false;
        renderDropTargets();
      });
      btn.addEventListener('dragend', () => {
        root.classList.remove('is-dragging-tab');
        zones.hidden = true;
        hideDropHints();
      });
      tabsEl.appendChild(btn);
    }
  }

  /** Clicking a tab shows it: focused panel if free, else the first empty one. */
  function activateTab(tabId) {
    const shown = Model.paneOfTab(S.layout, tabId);
    if (shown >= 0) {
      focusPane(shown);
      return;
    }
    const empty = Model.emptyPaneIndex(S.layout);
    const target = empty >= 0 ? empty : S.layout.active;
    setLayout(Model.assignDocument(S.layout, target, tabId));
    focusPane(target);
    save();
  }

  // -------------------------------- layout ---------------------------------

  function setLayout(next) {
    const normalized = Model.validateLayout(next) || S.layout;
    const topologyChanged = !sameTopology(S.layout, normalized);
    S.layout = normalized;
    syncControls();
    renderTabs();
    if (topologyChanged) renderGrid();
    else {
      applyGridSizes();
      markActive();
    }
    save();
  }

  function sameTopology(a, b) {
    if (!a || !b) return false;
    if (a.panes.length !== b.panes.length) return false;
    if (a.orientation !== b.orientation) return false;
    if (a.maximized !== b.maximized) return false;
    return a.panes.every((p, i) => p.tabId === b.panes[i].tabId);
  }

  function syncControls() {
    orientV.classList.toggle('is-active', S.layout.orientation === 'vertical');
    orientH.classList.toggle('is-active', S.layout.orientation === 'horizontal');
    syncSelect.value = S.layout.sync;
    const two = S.layout.panes.length === 2;
    const sizes = S.layout.sizes;
    let presetKey = 'custom';
    if (two) {
      for (const [key, preset] of Object.entries(Model.PRESETS)) {
        if (Math.abs(sizes[0] - preset.sizes[0]) < 0.005) {
          presetKey = key;
          break;
        }
      }
    }
    presetSelect.value = presetKey;
    // A single panel has nothing to sync or swap; a dark control that does
    // nothing is worse than a disabled one.
    syncSelect.disabled = S.layout.panes.length < 2;
    swapBtn.disabled = S.layout.panes.length < 2;
    splitBtn.classList.toggle('is-active', S.layout.panes.length > 1);
  }

  function renderGrid() {
    grid.replaceChildren();
    S.slots = [];
    grid.dataset.orientation = S.layout.orientation;
    grid.classList.toggle('is-maximized', S.layout.maximized != null);
    grid.dataset.maximized = S.layout.maximized == null ? '' : String(S.layout.maximized);

    const count = S.layout.panes.length;
    for (let i = 0; i < count; i++) {
      const slot = node('div', 'ws__slot');
      slot.dataset.index = String(i);
      slot.setAttribute('role', 'group');
      const pane = S.layout.panes[i].tabId;
      const label = pane ? S.tabs.find((t) => t.id === pane) : null;
      slot.setAttribute('aria-label', `Panel ${i + 1}${label ? ': ' + label.title : ' — empty'}`);
      grid.appendChild(slot);
      S.slots.push(slot);
      if (i < count - 1) {
        const handle = node('div', 'ws__splitter');
        handle.dataset.index = String(i);
        handle.setAttribute('role', 'separator');
        handle.setAttribute('aria-orientation', S.layout.orientation === 'vertical' ? 'vertical' : 'horizontal');
        handle.tabIndex = 0;
        handle.title = 'Drag to resize';
        attachSplitter(handle, i);
        grid.appendChild(handle);
      }
    }

    for (let i = 0; i < count; i++) {
      const tabId = S.layout.panes[i].tabId;
      const slot = S.slots[i];
      if (!tabId) {
        slot.appendChild(emptySlot(i));
        continue;
      }
      const pane = ensurePane(tabId);
      slot.appendChild(pane.el);
      if (S.layout.maximized != null && S.layout.maximized !== i) slot.style.display = 'none';
    }

    applyGridSizes();
    markActive();
  }

  function emptySlot(index) {
    const wrap = node('div', 'ws__emptyslot');
    const title = node('div', 'ws__emptyslot-title', 'Choose a document for this panel');
    const desc = node('div', 'ws__emptyslot-desc', 'Drop a tab here, or pick a book.');
    const pick = node('button', 'btn btn--primary btn--sm', 'Choose a document…');
    pick.type = 'button';
    pick.addEventListener('click', () => openPicker(index));
    wrap.append(title, desc, pick);
    wrap.addEventListener('dragover', (e) => {
      e.preventDefault();
      wrap.classList.add('is-drop');
    });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('is-drop'));
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      wrap.classList.remove('is-drop');
      const tabId = e.dataTransfer.getData('text/plain');
      if (tabId) {
        setLayout(Model.assignDocument(S.layout, index, tabId));
        focusPane(index);
        save();
      }
    });
    return wrap;
  }

  function applyGridSizes() {
    const sizes = S.layout.sizes;
    const n = S.layout.panes.length;
    const gap = '7px';
    if (S.layout.maximized != null) {
      grid.style.gridTemplateColumns = '1fr';
      grid.style.gridTemplateRows = '1fr';
      return;
    }
    if (S.layout.orientation === 'vertical') {
      const cols = [];
      for (let i = 0; i < n; i++) {
        cols.push(`minmax(0, ${sizes[i]}fr)`);
        if (i < n - 1) cols.push(gap);
      }
      grid.style.gridTemplateColumns = cols.join(' ');
      grid.style.gridTemplateRows = 'minmax(0, 1fr)';
    } else {
      const rows = [];
      for (let i = 0; i < n; i++) {
        rows.push(`minmax(0, ${sizes[i]}fr)`);
        if (i < n - 1) rows.push(gap);
      }
      grid.style.gridTemplateRows = rows.join(' ');
      grid.style.gridTemplateColumns = 'minmax(0, 1fr)';
    }
  }

  // ------------------------------- splitters -------------------------------

  function attachSplitter(handle, index) {
    let dragging = false;
    let start = 0;
    let base = null;
    let rect = null;

    const onMove = (e) => {
      if (!dragging) return;
      const point = S.layout.orientation === 'vertical' ? e.clientX : e.clientY;
      const span = S.layout.orientation === 'vertical' ? rect.width : rect.height;
      if (!span) return;
      const delta = (point - start) / span;
      const next = Model.resize(base, index, delta);
      S.layout = { ...S.layout, sizes: next, maximized: null, savedSizes: null };
      applyGridSizes();
      syncControls();
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      grid.classList.remove('is-dragging');
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      save();
    };

    handle.addEventListener('pointerdown', (e) => {
      if (S.layout.maximized != null) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      start = S.layout.orientation === 'vertical' ? e.clientX : e.clientY;
      base = S.layout.sizes.slice();
      rect = grid.getBoundingClientRect();
      grid.classList.add('is-dragging');
      // Synthetic events (tests) have no real pointer to capture.
      try {
        handle.setPointerCapture?.(e.pointerId);
      } catch (_) {
        /* nothing to capture */
      }
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });

    // Keyboard resizing keeps the divider reachable without a pointer.
    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.05 : 0.02;
      if ((S.layout.orientation === 'vertical' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) ||
          (S.layout.orientation === 'horizontal' && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))) {
        e.preventDefault();
        const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        setLayout({ ...S.layout, sizes: Model.resize(S.layout.sizes, index, dir * step) });
      } else if (e.key === 'Home') {
        e.preventDefault();
        setLayout({ ...S.layout, sizes: Model.setPreset(S.layout, 'equal').sizes });
      }
    });
  }

  // -------------------------------- panes ----------------------------------

  function ensurePane(tabId) {
    let pane = S.mounted.get(tabId);
    if (pane) return pane;

    const tab = S.tabs.find((t) => t.id === tabId);
    const host = node('div', 'ws__panehost');
    pane = window.Pane.create({ id: `pane--${tabId}`, host });
    S.mounted.set(tabId, pane);

    pane.on('state', (st) => {
      S.paneStates[tabId] = { page: st.page, zoom: st.zoom, scroll: st.progress, query: st.query };
      if (st.status === 'ready') save();
    });
    pane.on('progress', (p) => onPaneProgress(tabId, p));
    pane.on('active', (info) => onPaneActive(tabId, info));
    pane.on('selection', (info) => onPaneSelection(tabId, info));
    pane.on('loaded', (st) => {
      S.restoring.delete(tabId);
      if (st.title) {
        const t = S.tabs.find((x) => x.id === tabId);
        if (t && t.title !== st.title) {
          t.title = st.title;
          renderTabs();
          // The slot label is a reading aid, not a rebuild: update it in place so
          // the pane keeps its scroll position.
          const index = Model.paneOfTab(S.layout, tabId);
          const slot = index >= 0 ? S.slots[index] : null;
          if (slot) slot.setAttribute('aria-label', `Panel ${index + 1}: ${t.title}`);
        }
      }
      if (S.layout.sync === 'manual') {
        pane.setProgress(S.layout.manualProgress, { silent: true });
      }
      save();
    });
    pane.on('error', (info) => {
      toast(`Could not open that document: ${info.error}`, { kind: 'error' });
      // A tab brought back from a previous session may point at a book that has
      // since gone (a dead share link, a removed file). Leave the tab, free the
      // panel, and say why — better than a panel stuck on an error at launch.
      if (S.restoring.has(tabId)) {
        S.restoring.delete(tabId);
        const index = Model.paneOfTab(S.layout, tabId);
        if (index >= 0) {
          setLayout(Model.assignDocument(S.layout, index, null));
          say('That document is no longer available — the panel is free');
        }
      }
    });

    const saved = S.paneStates[tabId];
    if (saved) pane.restore(saved);
    if (tab) void pane.load(tab.bookId);
    return pane;
  }

  function paneAt(index) {
    const tabId = S.layout.panes[index] && S.layout.panes[index].tabId;
    return tabId ? S.mounted.get(tabId) || null : null;
  }

  function focusedPane() {
    return paneAt(S.layout.active) || paneAt(0) || paneAt(1);
  }

  function focusPane(index) {
    if (index < 0 || index >= S.layout.panes.length) return;
    S.layout = { ...S.layout, active: index };
    markActive();
    syncControls();
    const pane = paneAt(index);
    if (pane) pane.focus();
    save();
  }

  function markActive() {
    for (let i = 0; i < S.layout.panes.length; i++) {
      const pane = paneAt(i);
      if (pane) pane.setActive(i === S.layout.active);
      if (S.slots[i]) S.slots[i].classList.toggle('is-active', i === S.layout.active);
    }
  }

  function onPaneActive(tabId, info) {
    const index = Model.paneOfTab(S.layout, tabId);
    if (index < 0) return;
    if (info && info.requestPicker) {
      openPicker(index);
      return;
    }
    if (index !== S.layout.active) {
      S.layout = { ...S.layout, active: index };
      markActive();
      save();
    }
    if (info && info.action === 'maximize') toggleMaximize(index);
    if (info && info.action === 'close') closePanel(index);
  }

  function onPaneSelection(tabId, info) {
    if (!info || !info.selection) {
      delete S.selection[tabId];
      return;
    }
    S.selection[tabId] = info.selection;
    if (info.action === 'save') addPassage(info.selection);
    if (info.action === 'compare') {
      S.drawer = 'compare';
      renderSide();
      requestAnimationFrame(() => {
        const el = side.querySelector('[data-compare="selections"]');
        if (el) el.scrollIntoView({ block: 'nearest' });
      });
    }
  }

  // ----------------------------- synchronization ---------------------------

  const say = (msg, opts) => {
    if (typeof toast === 'function') toast(msg, opts);
  };

  /**
   * Follow the driver once, then stay quiet while the follower's own scroll
   * events settle. Without this the two panels would chase each other's
   * rounding for the rest of the session.
   */
  function onPaneProgress(driverTabId, p) {
    if (!S.open) return;
    if (S.suppress[driverTabId]) return;
    if (S.layout.sync === 'independent') return;
    if (S.layout.panes.length < 2) return;

    for (let i = 0; i < S.layout.panes.length; i++) {
      const tabId = S.layout.panes[i].tabId;
      if (!tabId || tabId === driverTabId) continue;
      const follower = S.mounted.get(tabId);
      if (!follower || follower.status !== 'ready') continue;

      const target = Model.syncTarget(
        S.layout.sync,
        { page: p.page, total: p.total, progress: p.progress },
        follower.total,
        S.layout.manualProgress
      );
      if (!target) continue;

      S.suppress[tabId] = true;
      if (target.kind === 'page') {
        if (follower.page !== target.value) follower.goToPage(target.value, { silent: true });
      } else {
        follower.setProgress(target.value, { silent: true });
      }
      setTimeout(() => {
        delete S.suppress[tabId];
      }, 180);
    }
  }

  /** Manual mode: capture the focused panel's position as the pin. */
  function pinManualProgress() {
    const pane = focusedPane();
    if (!pane) return;
    const progress = clamp(pane.getState().progress || 0, 0, 1);
    S.layout = { ...S.layout, sync: 'manual', manualProgress: progress };
    syncSelect.value = 'manual';
    save();
    say(`Pinned at ${Math.round(progress * 100)}% — ⌘⇧P re-pins`);
  }

  function applyManualProgress() {
    for (let i = 0; i < S.layout.panes.length; i++) {
      const pane = paneAt(i);
      if (!pane || pane.status !== 'ready') continue;
      pane.setProgress(S.layout.manualProgress, { silent: true });
    }
  }

  // ------------------------------- panel ops -------------------------------

  function toggleSplit() {
    if (S.layout.panes.length > 1) {
      // Collapse to the focused panel. Every document stays open as a tab with
      // its pane alive, so nothing is lost.
      const keep = S.layout.active;
      const tabId = S.layout.panes[keep] ? S.layout.panes[keep].tabId : null;
      setLayout(Model.createLayout({ count: 1, tabIds: [tabId], sizes: [1], active: 0, sync: S.layout.sync }));
      if (tabId) focusPane(0);
      save();
      return;
    }
    const shown = S.layout.panes[0].tabId;
    const candidate = S.tabs.find((t) => t.id !== shown);
    if (candidate) {
      setLayout(Model.splitWithTab(S.layout, candidate.id, S.layout.orientation === 'vertical' ? 'right' : 'bottom'));
      focusPane(1);
      return;
    }
    const grown = Model.validateLayout({
      ...S.layout,
      panes: [...S.layout.panes, { tabId: null }],
      sizes: [0.5, 0.5]
    });
    setLayout(grown);
    openPicker(1);
  }

  function swapPanels() {
    if (S.layout.panes.length < 2) return;
    setLayout(Model.swapPanes(S.layout));
  }

  function toggleMaximize(index) {
    setLayout(Model.toggleMaximize(S.layout, index));
  }

  function closePanel(index) {
    if (S.layout.panes.length <= 1) {
      close();
      return;
    }
    const tabId = S.layout.panes[index] ? S.layout.panes[index].tabId : null;
    setLayout(Model.closePane(S.layout, index));
    if (tabId) {
      const pane = S.mounted.get(tabId);
      if (pane) pane.setActive(false);
    }
    save();
  }

  function setOrientation(orientation) {
    if (S.layout.orientation === orientation) return;
    setLayout(Model.setOrientation(S.layout, orientation));
  }

  // -------------------------------- picker ---------------------------------

  let picker = null;
  let bookCache = null;

  async function loadBooks() {
    if (bookCache) return bookCache;
    try {
      bookCache = (await window.flipbook.listBooks({ limit: 500 })) || [];
    } catch (_) {
      bookCache = [];
    }
    return bookCache;
  }

  async function openPicker(targetIndex) {
    closePicker();
    const empty = Model.emptyPaneIndex(S.layout);
    const index = Number.isInteger(targetIndex) ? targetIndex : empty >= 0 ? empty : S.layout.active;

    picker = node('div', 'ws__picker');
    picker.setAttribute('role', 'dialog');
    picker.setAttribute('aria-modal', 'true');
    picker.setAttribute('aria-label', 'Choose a document');
    const panel = node('div', 'ws__picker-panel');
    const head = node('div', 'ws__picker-head');
    const title = node('div', 'ws__picker-title', `Choose a document for panel ${index + 1}`);
    const closeX = node('button', 'iconbtn iconbtn--xs');
    closeX.type = 'button';
    closeX.setAttribute('aria-label', 'Close');
    closeX.innerHTML = '<span data-icon="xmark"></span>';
    closeX.addEventListener('click', closePicker);
    head.append(title, closeX);

    const search = node('input', 'ws__picker-search');
    search.type = 'search';
    search.placeholder = 'Filter by title or author';
    search.setAttribute('aria-label', 'Filter books');

    const list = node('div', 'ws__picker-list');
    panel.append(head, search, list);
    picker.appendChild(panel);
    root.appendChild(picker);

    const books = await loadBooks();
    const renderList = () => {
      list.replaceChildren();
      const q = search.value.trim().toLowerCase();
      const rows = books.filter((b) => {
        if (!q) return true;
        return `${b.title || ''} ${b.author || ''}`.toLowerCase().includes(q);
      });
      if (!rows.length) {
        list.appendChild(node('div', 'ws__picker-empty', books.length ? 'Nothing matches that filter.' : 'Your library is empty.'));
        return;
      }
      for (const book of rows.slice(0, 200)) {
        const row = node('button', 'ws__picker-row');
        row.type = 'button';
        row.append(
          node('span', 'ws__picker-rowtitle', book.title || 'Untitled'),
          node(
            'span',
            'ws__picker-rowmeta',
            [book.author, book.page_count ? `${book.page_count} pages` : '', book.format || 'pdf'].filter(Boolean).join(' · ')
          )
        );
        row.addEventListener('click', () => {
          closePicker();
          const tab = addTab(book.id, book.title || 'Untitled');
          setLayout(Model.assignDocument(S.layout, index, tab.id));
          focusPane(index);
        });
        list.appendChild(row);
      }
    };
    search.addEventListener('input', renderList);
    renderList();
    search.focus();

    picker.addEventListener('mousedown', (e) => {
      if (e.target === picker) closePicker();
    });
    picker.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closePicker();
      }
    });
  }

  function closePicker() {
    if (!picker) return;
    picker.remove();
    picker = null;
  }

  // ------------------------------- tab menu --------------------------------

  let tabMenu = null;

  function closeTabMenu() {
    if (!tabMenu) return;
    tabMenu.remove();
    tabMenu = null;
  }

  function showTabMenu(tab, x, y) {
    closeTabMenu();
    tabMenu = node('div', 'ws__menu');
    tabMenu.setAttribute('role', 'menu');

    const shownIndex = Model.paneOfTab(S.layout, tab.id);
    const item = (label, fn, disabled) => {
      const b = node('button', 'ws__menu-item');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.disabled = !!disabled;
      b.textContent = label;
      b.addEventListener('click', () => {
        closeTabMenu();
        fn();
      });
      tabMenu.appendChild(b);
    };

    item('Open in Split View', () => {
      const empty = Model.emptyPaneIndex(S.layout);
      if (S.layout.panes.length < 2) {
        const shown = S.layout.panes[0].tabId;
        if (!shown) setLayout(Model.assignDocument(S.layout, 0, tab.id));
        else setLayout(Model.splitWithTab(S.layout, tab.id, S.layout.orientation === 'vertical' ? 'right' : 'bottom'));
        focusPane(Model.paneOfTab(S.layout, tab.id));
      } else if (empty >= 0) {
        setLayout(Model.assignDocument(S.layout, empty, tab.id));
        focusPane(empty);
      } else {
        setLayout(Model.assignDocument(S.layout, S.layout.active, tab.id));
      }
    }, shownIndex >= 0);

    item('Open in the other panel', () => {
      const other = S.layout.active === 0 ? 1 : 0;
      setLayout(Model.assignDocument(S.layout, other, tab.id));
      focusPane(other);
    }, S.layout.panes.length < 2);

    item(S.layout.orientation === 'vertical' ? 'Put on the left' : 'Put on top', () => {
      setLayout(Model.assignDocument(S.layout, 0, tab.id));
      focusPane(0);
    });

    item(S.layout.orientation === 'vertical' ? 'Put on the right' : 'Put on the bottom', () => {
      const last = S.layout.panes.length - 1;
      setLayout(Model.assignDocument(S.layout, last, tab.id));
      focusPane(last);
    });

    item(shownIndex >= 0 ? 'Hide from panels' : 'Show in the active panel', () => {
      if (shownIndex >= 0) setLayout(Model.assignDocument(S.layout, shownIndex, null));
      else setLayout(Model.assignDocument(S.layout, S.layout.active, tab.id));
    });

    item('Close document', () => closeTab(tab.id));

    document.body.appendChild(tabMenu);
    const rect = tabMenu.getBoundingClientRect();
    tabMenu.style.left = `${clamp(x, 8, window.innerWidth - rect.width - 8)}px`;
    tabMenu.style.top = `${clamp(y, 40, window.innerHeight - rect.height - 8)}px`;
    requestAnimationFrame(() => tabMenu && tabMenu.classList.add('is-on'));
  }

  // ------------------------------ drag targets -----------------------------

  function renderDropTargets() {
    for (const slot of S.slots) slot.classList.add('is-dropscope');
  }

  function hideDropHints() {
    for (const slot of S.slots) slot.classList.remove('is-dropscope', 'is-drop');
    for (const z of zones.children) z.classList.remove('is-hot');
  }

  for (const z of zones.children) {
    z.addEventListener('dragover', (e) => {
      e.preventDefault();
      z.classList.add('is-hot');
    });
    z.addEventListener('dragleave', () => z.classList.remove('is-hot'));
    z.addEventListener('drop', (e) => {
      e.preventDefault();
      hideDropHints();
      zones.hidden = true;
      const tabId = e.dataTransfer.getData('text/plain');
      if (!tabId) return;
      setLayout(Model.splitWithTab(S.layout, tabId, z.dataset.edge));
      const index = Model.paneOfTab(S.layout, tabId);
      if (index >= 0) focusPane(index);
    });
  }

  grid.addEventListener('dragover', (e) => {
    const slot = e.target.closest ? e.target.closest('.ws__slot') : null;
    if (!slot) return;
    e.preventDefault();
    for (const s of S.slots) s.classList.toggle('is-drop', s === slot);
  });
  grid.addEventListener('dragleave', (e) => {
    if (e.target === grid) for (const s of S.slots) s.classList.remove('is-drop');
  });
  grid.addEventListener('drop', (e) => {
    const slot = e.target.closest ? e.target.closest('.ws__slot') : null;
    if (!slot) return;
    e.preventDefault();
    hideDropHints();
    zones.hidden = true;
    const tabId = e.dataTransfer.getData('text/plain');
    const index = Number(slot.dataset.index);
    if (!tabId || !Number.isInteger(index)) return;
    setLayout(Model.assignDocument(S.layout, index, tabId));
    focusPane(index);
  });

  // ------------------------------- drawer UI -------------------------------

  function toggleDrawer(which) {
    S.drawer = S.drawer === which ? null : which;
    renderSide();
  }

  function sideSection(title, opts = {}) {
    const sec = node('section', 'ws__side-sec');
    if (opts.key) sec.dataset.compare = opts.key;
    const head = node('div', 'ws__side-head');
    head.appendChild(node('h3', 'ws__side-title', title));
    sec.appendChild(head);
    return sec;
  }

  function shownPanes() {
    const out = [];
    for (let i = 0; i < S.layout.panes.length; i++) {
      const pane = paneAt(i);
      if (pane && pane.bookId) out.push({ index: i, pane });
    }
    return out;
  }

  function setSideVisible(on) {
    side.hidden = !on;
    root.classList.toggle('has-side', on);
    compareBtn.classList.toggle('is-active', S.drawer === 'compare');
    notesBtn.classList.toggle('is-active', S.drawer === 'notes');
  }

  function renderSide() {
    if (!S.drawer) {
      setSideVisible(false);
      return;
    }
    setSideVisible(true);
    side.replaceChildren();

    const head = node('div', 'ws__side-top');
    head.appendChild(node('div', 'ws__side-heading', S.drawer === 'compare' ? 'Compare documents' : 'Research notes'));
    const closeX = node('button', 'iconbtn iconbtn--xs');
    closeX.type = 'button';
    closeX.setAttribute('aria-label', 'Close panel');
    closeX.innerHTML = '<span data-icon="xmark"></span>';
    closeX.addEventListener('click', () => {
      S.drawer = null;
      renderSide();
    });
    head.appendChild(closeX);
    side.appendChild(head);

    if (S.drawer === 'compare') renderCompare();
    else renderNotes();
  }

  /** Read both documents' text once and keep the report until asked again. */
  async function buildCompare(kind) {
    const shown = shownPanes();
    if (shown.length < 2) {
      say('Open a document in each panel first');
      return;
    }
    if (S.busy) return;
    S.busy = true;
    const status = side.querySelector('.ws__side-status');
    if (status) status.textContent = 'Reading text from both documents…';
    try {
      const [a, b] = shown.slice(0, 2);
      const [textsA, textsB] = await Promise.all([a.pane.texts(), b.pane.texts()]);
      S.compareReport = Core.compareDocuments(
        { book: a.pane.book || { title: a.pane.title, pageCount: a.pane.total }, pages: textsA },
        { book: b.pane.book || { title: b.pane.title, pageCount: b.pane.total }, pages: textsB },
        { phrases: kind !== 'changes', changes: kind !== 'phrases' }
      );
      S.compareReport.forKind = kind;
      S.comparePanes = [a, b];
    } finally {
      S.busy = false;
      renderSide();
    }
  }

  function renderCompare() {
    side.appendChild(node('div', 'ws__side-status', S.busy ? 'Working…' : ''));
    const shown = shownPanes();

    if (shown.length < 2) {
      const empty = node('div', 'ws__side-empty');
      empty.append(
        node('div', 'ws__side-empty-title', 'Comparison needs two documents'),
        node(
          'div',
          'ws__side-empty-desc',
          'Open a document in each panel, then compare metadata, search both at once, or find shared passages.'
        )
      );
      const b = node('button', 'btn btn--sm', 'Open the other panel…');
      b.type = 'button';
      b.addEventListener('click', () => openPicker(S.layout.active === 0 ? 1 : 0));
      empty.appendChild(b);
      side.appendChild(empty);
      return;
    }

    const [a, b] = shown.slice(0, 2);

    // ---- metadata ----
    const meta = sideSection('Metadata', { key: 'meta' });
    meta.appendChild(node('div', 'ws__metacols', ''));
    const cols = meta.querySelector('.ws__metacols');
    cols.append(node('span', null, a.pane.title), node('span', null, b.pane.title));
    const rows = node('div', 'ws__metarows');
    const bookA = a.pane.book || { title: a.pane.title, pageCount: a.pane.total };
    const bookB = b.pane.book || { title: b.pane.title, pageCount: b.pane.total };
    for (const row of Core.metadataRows(Core.describeMetadata(bookA), Core.describeMetadata(bookB))) {
      const line = node('div', `ws__metarow ws__metarow--${row.status}`);
      line.append(
        node('span', 'ws__metakey', row.label),
        node('span', 'ws__metaval', row.left),
        node('span', 'ws__metaval', row.right)
      );
      rows.appendChild(line);
    }
    meta.appendChild(rows);
    side.appendChild(meta);

    // ---- page counts and position ----
    const pages = sideSection('Length & position');
    const pl = a.pane.total || 0;
    const pr = b.pane.total || 0;
    pages.appendChild(node('div', 'ws__kv', `${a.pane.title}: ${pl} page${pl === 1 ? '' : 's'}`));
    pages.appendChild(node('div', 'ws__kv', `${b.pane.title}: ${pr} page${pr === 1 ? '' : 's'}`));
    pages.appendChild(
      node(
        'div',
        'ws__note',
        pl === pr
          ? 'Same length, so page numbers line up one to one.'
          : 'Different lengths — synchronized mode matches page numbers, proportional mode matches document progress.'
      )
    );
    const progressRow = node('div', 'ws__progressrow');
    for (const p of [a, b]) {
      const st = p.pane.getState();
      const bar = node('div', 'ws__progress');
      const fill = node('span', 'ws__progress-fill');
      fill.style.width = `${Math.round((st.progress || 0) * 100)}%`;
      bar.appendChild(fill);
      progressRow.append(node('span', 'ws__progress-label', `${p.pane.title} · p. ${st.page}`), bar);
    }
    pages.appendChild(progressRow);
    side.appendChild(pages);

    // ---- selected text ----
    const selSec = sideSection('Selected text', { key: 'selections' });
    const selA = S.selection[a.pane.bookId];
    const selB = S.selection[b.pane.bookId];
    if (!selA && !selB) {
      selSec.appendChild(
        node('div', 'ws__note', 'Select a passage in either panel and choose Compare on the floating bar to keep it here.')
      );
    } else {
      const fields = node('div', 'ws__selfields');
      for (const [pane, sel] of [[a.pane, selA], [b.pane, selB]]) {
        const field = node('div', 'ws__selfield');
        const head = node('div', 'ws__selfield-head');
        head.append(node('span', 'ws__selfield-title', pane.title), node('span', 'ws__selfield-page', sel ? `p. ${sel.page}` : 'no selection'));
        field.append(head, node('blockquote', 'ws__selquote', sel ? sel.text : '—'));
        if (sel) {
          const actions = node('div', 'ws__selactions');
          const cp = node('button', 'btn btn--quiet btn--xs', 'Copy with citation');
          cp.type = 'button';
          cp.addEventListener('click', () => {
            copyWithCitation(sel, pane);
          });
          const saveNote = node('button', 'btn btn--quiet btn--xs', 'Save as note');
          saveNote.type = 'button';
          saveNote.addEventListener('click', () => addPassage({ ...sel, bookId: pane.bookId, title: pane.title }));
          actions.append(cp, saveNote);
          field.appendChild(actions);
        }
        fields.appendChild(field);
      }
      selSec.appendChild(fields);

      if (selA && selB) {
        const cmp = Core.compareSelections(selA.text, selB.text);
        const summary = node('div', 'ws__selcmp');
        summary.appendChild(
          node(
            'div',
            'ws__kv',
            `Overlap ${Math.round(cmp.similarity * 100)}% of content words · ${cmp.leftWords} vs ${cmp.rightWords} words`
          )
        );
        if (cmp.identical) summary.appendChild(node('div', 'ws__kv', 'The two passages are identical.'));
        if (cmp.shared.length) {
          const chips = node('div', 'ws__chips');
          for (const w of cmp.shared) chips.appendChild(node('span', 'ws__chip', w));
          summary.appendChild(chips);
        }
        selSec.appendChild(summary);
      }
    }
    side.appendChild(selSec);

    // ---- actions ----
    const actionsSec = sideSection('Compare');
    const row = node('div', 'ws__actions');
    const btn = (label, kind) => {
      const x = node('button', 'btn btn--quiet btn--sm');
      x.type = 'button';
      x.textContent = label;
      x.classList.toggle('is-active', !!(S.compareReport && S.compareReport.forKind === kind));
      x.addEventListener('click', () => void buildCompare(kind));
      return x;
    };
    row.append(btn('Metadata & coverage', 'meta'), btn('Shared phrases', 'phrases'), btn('Changed paragraphs', 'changes'));
    actionsSec.appendChild(row);

    const searchRow = node('div', 'ws__searchboth');
    const bothInput = node('input', 'ws__searchboth-input');
    bothInput.type = 'search';
    bothInput.placeholder = 'Search both documents';
    bothInput.setAttribute('aria-label', 'Search both documents');
    const bothBtn = node('button', 'btn btn--primary btn--xs');
    bothBtn.type = 'button';
    bothBtn.textContent = 'Search';
    bothBtn.addEventListener('click', () => void runBothSearch(bothInput.value));
    bothInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void runBothSearch(bothInput.value);
    });
    searchRow.append(bothInput, bothBtn);
    actionsSec.appendChild(searchRow);

    const report = S.compareReport;
    if (report) {
      const caveats = node('div', 'ws__caveats');
      for (const c of report.caveats || []) {
        const text = Core.CAVEAT_TEXT[c];
        if (text) caveats.appendChild(node('p', 'ws__caveat', text));
      }
      if (caveats.childNodes.length) actionsSec.appendChild(caveats);
    }

    if (report && S.compareReport.forKind !== 'changes') {
      const ph = sideSection('Phrases found in both', { key: 'phrases' });
      if ((report.phrases || []).length) {
        for (const p of report.phrases) {
          const rowEl = node('button', 'ws__result');
          rowEl.type = 'button';
          rowEl.append(
            node('span', 'ws__result-quote', `“${p.text}”`),
            node(
              'span',
              'ws__result-meta',
              `${p.words} words · ${a.pane.title} p. ${p.aPage} ↔ ${b.pane.title} p. ${p.bPage}`
            )
          );
          rowEl.addEventListener('click', () => {
            void a.pane.reveal(p.aPage, p.text);
            void b.pane.reveal(p.bPage, p.text);
          });
          ph.appendChild(rowEl);
        }
      } else {
        ph.appendChild(node('div', 'ws__note', 'No phrase of five words or more appears in both documents.'));
      }
      side.appendChild(ph);
    }

    if (report && S.compareReport.forKind === 'changes' && report.changes) {
      const ch = sideSection('Paragraphs found on one side only', { key: 'changes' });
      const list = node('div', 'ws__changelist');
      let count = 0;
      for (const [which, items] of [['left', report.changes.onlyLeft], ['right', report.changes.onlyRight]]) {
        for (const p of items || []) {
          count++;
          const pane = which === 'left' ? a.pane : b.pane;
          const rowEl = node('button', 'ws__result');
          rowEl.type = 'button';
          rowEl.append(
            node('span', 'ws__result-quote', p.text.slice(0, 260)),
            node('span', 'ws__result-meta', `Only in ${pane.title} · p. ${p.page}`)
          );
          rowEl.addEventListener('click', () => void pane.reveal(p.page));
          list.appendChild(rowEl);
        }
      }
      if (!count) list.appendChild(node('div', 'ws__note', 'No paragraph was found on only one side.'));
      ch.appendChild(list);
      side.appendChild(ch);
    }

    if (S.bothResults) {
      const sec = sideSection(`Both documents · “${S.bothResults.query}”`);
      if (!S.bothResults.results.length) {
        sec.appendChild(node('div', 'ws__note', 'Neither document contains that phrase.'));
      }
      for (const r of S.bothResults.results.slice(0, 80)) {
        const rowEl = node('button', 'ws__result');
        rowEl.type = 'button';
        rowEl.append(
          node('span', 'ws__result-quote', r.snippet),
          node('span', 'ws__result-meta', `${r.docTitle} · p. ${r.page} · ${r.count} hit${r.count === 1 ? '' : 's'}`)
        );
        const hit = S.bothResults.panes.find((p) => p.pane.bookId === r.docId);
        rowEl.addEventListener('click', () => hit && void hit.pane.reveal(r.page, S.bothResults.query));
        sec.appendChild(rowEl);
      }
      side.appendChild(sec);
    }

    side.appendChild(actionsSec);
  }

  async function runBothSearch(query) {
    const q = String(query || '').trim();
    if (!q) return;
    const shown = shownPanes();
    if (shown.length < 2) return;
    S.busy = true;
    const status = side.querySelector('.ws__side-status');
    if (status) status.textContent = 'Searching both documents…';
    try {
      const docs = await Promise.all(
        shown.slice(0, 2).map(async (p) => ({ id: p.pane.bookId, title: p.pane.title, pages: await p.pane.texts() }))
      );
      S.bothResults = { query: q, results: Core.crossSearch(docs, q), panes: shown.slice(0, 2) };
    } finally {
      S.busy = false;
      renderSide();
    }
  }

  // -------------------------------- notes ----------------------------------

  function readRefs() {
    try {
      const raw = localStorage.getItem(REFS_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.slice(0, 200) : [];
    } catch (_) {
      return [];
    }
  }

  function writeRefs(list) {
    try {
      localStorage.setItem(REFS_KEY, JSON.stringify((list || []).slice(0, 200)));
    } catch (_) {
      /* references are a convenience; notes in SQLite are canonical */
    }
  }

  function copyWithCitation(sel, pane) {
    const cite = `“${sel.text}” — ${pane.title}, p. ${sel.page}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(cite).catch(() => {});
    }
    say('Copied with citation');
  }

  /** Save a passage to the document's own notes, keeping the citation. */
  async function addPassage(sel) {
    if (!sel || !sel.bookId) return;
    const page = Math.max(1, Math.round(Number(sel.page) || 1));
    const title = sel.title || (S.tabs.find((t) => t.id === String(sel.bookId)) || {}).title || 'Document';
    const body = `“${String(sel.text).trim()}”\n— ${title}, p. ${page}`;
    try {
      await window.flipbook.addNote(sel.bookId, page, body);
      say('Passage saved to notes');
      S.drawer = 'notes';
      renderSide();
    } catch (err) {
      say('Could not save that passage: ' + (err.message || err), { kind: 'error' });
    }
  }

  async function renderNotes() {
    side.appendChild(node('div', 'ws__side-status', ''));
    const shown = shownPanes();
    const notesBody = node('div', 'ws__notes');

    const composer = node('div', 'ws__composer');
    const ta = node('textarea', 'ws__composer-input');
    ta.rows = 3;
    ta.placeholder = 'Paste or drop a passage, or write a note…';
    const target = focusedPane();
    const targetLabel = target && target.bookId ? `${target.title} · p. ${target.page}` : 'No document in the active panel';
    const actions = node('div', 'ws__composer-actions');
    actions.appendChild(node('span', 'ws__composer-target', targetLabel));
    const saveBtn = node('button', 'btn btn--primary btn--xs');
    saveBtn.type = 'button';
    saveBtn.textContent = 'Save note';
    saveBtn.disabled = !target || !target.bookId;
    saveBtn.addEventListener('click', async () => {
      if (!target || !target.bookId || !ta.value.trim()) return;
      try {
        await window.flipbook.addNote(target.bookId, target.page || 1, ta.value.trim());
        ta.value = '';
        say('Note saved');
        renderSide();
      } catch (err) {
        say('Could not save the note: ' + (err.message || err), { kind: 'error' });
      }
    });
    actions.appendChild(saveBtn);
    composer.append(ta, actions);

    // Text can be dragged from either panel straight into the composer.
    composer.addEventListener('dragover', (e) => {
      e.preventDefault();
      composer.classList.add('is-drop');
    });
    composer.addEventListener('dragleave', () => composer.classList.remove('is-drop'));
    composer.addEventListener('drop', (e) => {
      e.preventDefault();
      composer.classList.remove('is-drop');
      const text = e.dataTransfer.getData('text/plain');
      if (text) ta.value = ta.value ? `${ta.value}\n${text}` : text;
      ta.focus();
    });
    notesBody.appendChild(composer);

    // ---- cross-document references ----
    const refSec = sideSection('References');
    const refs = readRefs();
    if (shown.length >= 2) {
      const linkBtn = node('button', 'btn btn--quiet btn--xs', 'Link both documents at their current pages');
      linkBtn.type = 'button';
      linkBtn.addEventListener('click', () => {
        const [a, b] = shown.slice(0, 2);
        const list = readRefs();
        list.unshift({
          id: `ref-${Date.now().toString(36)}`,
          a: { bookId: a.pane.bookId, title: a.pane.title, page: a.pane.page },
          b: { bookId: b.pane.bookId, title: b.pane.title, page: b.pane.page },
          createdAt: new Date().toISOString()
        });
        writeRefs(list);
        say('Reference created');
        renderSide();
      });
      refSec.appendChild(linkBtn);
    }
    for (const ref of refs) {
      const rowEl = node('div', 'ws__ref');
      const text = node(
        'span',
        'ws__ref-text',
        `${ref.a.title} p. ${ref.a.page}  ↔  ${ref.b.title} p. ${ref.b.page}`
      );
      const go = node('button', 'btn btn--quiet btn--xs');
      go.type = 'button';
      go.textContent = 'Open';
      go.addEventListener('click', () => {
        jumpToRef(ref.a);
        jumpToRef(ref.b);
      });
      const del = node('button', 'iconbtn iconbtn--xs');
      del.type = 'button';
      del.title = 'Remove reference';
      del.innerHTML = '<span data-icon="trash"></span>';
      del.addEventListener('click', () => {
        writeRefs(readRefs().filter((r) => r.id !== ref.id));
        renderSide();
      });
      rowEl.append(text, go, del);
      refSec.appendChild(rowEl);
    }
    if (!refs.length) refSec.appendChild(node('div', 'ws__note', 'No references yet.'));
    notesBody.appendChild(refSec);

    // ---- notes for the open documents ----
    const notesSec = sideSection('Notes in these documents');
    for (const p of shown) {
      let notes = [];
      try {
        notes = (await window.flipbook.listNotes(p.pane.bookId)) || [];
      } catch (_) {
        notes = [];
      }
      const group = node('div', 'ws__notegroup');
      group.appendChild(node('div', 'ws__notegroup-title', p.pane.title));
      if (!notes.length) group.appendChild(node('div', 'ws__note', 'No notes yet.'));
      for (const note of notes.slice(0, 60)) {
        const item = node('button', 'ws__note-item');
        item.type = 'button';
        item.append(
          node('span', 'ws__note-page', note.page ? `p. ${note.page}` : 'general'),
          node('span', 'ws__note-text', note.content)
        );
        item.addEventListener('click', () => {
          if (note.page) void p.pane.reveal(note.page);
        });
        group.appendChild(item);
      }
      notesSec.appendChild(group);
    }
    notesBody.appendChild(notesSec);
    side.appendChild(notesBody);
  }

  function jumpToRef(target) {
    if (!target || !target.bookId) return;
    const index = Model.paneOfTab(S.layout, String(target.bookId));
    if (index < 0) return;
    const pane = paneAt(index);
    if (pane && target.page) void pane.reveal(target.page);
    focusPane(index);
  }

  // -------------------------------- keyboard -------------------------------

  function onKeyDown(e) {
    if (!S.open) return;
    const meta = e.metaKey || e.ctrlKey;

    if (e.key === 'Escape') {
      // The workspace owns Escape while it is open: the reader behind it must
      // not also close on the same keystroke.
      e.stopPropagation();
      if (picker) {
        e.preventDefault();
        closePicker();
        return;
      }
      if (tabMenu) {
        e.preventDefault();
        closeTabMenu();
        return;
      }
      if (S.drawer) {
        e.preventDefault();
        S.drawer = null;
        renderSide();
        return;
      }
      const pane = focusedPane();
      if (pane && pane.el && pane.el.querySelector('.pane__searchbar:not([hidden])')) {
        e.preventDefault();
        pane.closeSearch();
        return;
      }
      if (S.layout.maximized != null) {
        e.preventDefault();
        setLayout(Model.restoreMaximize(S.layout));
        return;
      }
      e.preventDefault();
      close();
      return;
    }

    if (!meta) {
      // Single-key shortcuts stay out of text fields.
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) return;
      if (e.key === '?' || e.key === '/') return;
      return;
    }

    const key = e.key.toLowerCase();

    // ⌘⇧\ toggles split view.
    if (e.shiftKey && (e.key === '\\' || key === '|')) {
      e.preventDefault();
      e.stopPropagation();
      toggleSplit();
      return;
    }
    if (e.shiftKey && (key === 'x')) {
      e.preventDefault();
      e.stopPropagation();
      swapPanels();
      return;
    }
    if (e.shiftKey && key === 'm') {
      e.preventDefault();
      e.stopPropagation();
      toggleMaximize(S.layout.active);
      return;
    }
    if (e.shiftKey && key === 'p') {
      e.preventDefault();
      e.stopPropagation();
      if (S.layout.sync === 'manual') applyManualProgress();
      else pinManualProgress();
      return;
    }
    if (e.shiftKey && (key === 'arrowright' || key === 'arrowleft')) {
      e.preventDefault();
      e.stopPropagation();
      const dir = key === 'arrowright' ? 1 : -1;
      const next = (S.layout.active + dir + S.layout.panes.length) % S.layout.panes.length;
      focusPane(next);
      return;
    }
    if (e.shiftKey && /^[1-5]$/.test(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      const keyName = ['equal', '60-40', '40-60', '70-30', '30-70'][Number(e.key) - 1];
      setLayout(Model.setPreset(S.layout, keyName));
      return;
    }
    if (key === 'f' && !e.shiftKey && !e.altKey) {
      const pane = focusedPane();
      if (pane) {
        e.preventDefault();
        e.stopPropagation();
        pane.openSearch();
      }
      return;
    }
    if (key === 'w' && e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }

  document.addEventListener('keydown', onKeyDown, true);

  document.addEventListener('mousedown', (e) => {
    if (tabMenu && !tabMenu.contains(e.target)) closeTabMenu();
  });

  // ----------------------------- open / close ------------------------------

  function open(opts = {}) {
    if (opts.bookId != null) {
      const tab = addTab(opts.bookId, opts.title);
      if (S.layout.panes.every((p) => !p.tabId) && S.layout.panes.length) {
        S.layout = Model.assignDocument(S.layout, 0, tab.id);
      } else if (Model.paneOfTab(S.layout, tab.id) < 0) {
        S.layout = Model.assignDocument(S.layout, S.layout.active, tab.id);
      }
    }

    if (!S.layout.panes.length) S.layout = Model.createLayout({ count: opts.panes || 2 });

    root.hidden = false;
    document.body.classList.add('ws-open');
    S.open = true;
    S.lastActiveBookId = (focusedPane() && focusedPane().bookId) || S.lastActiveBookId;

    renderTabs();
    renderGrid();
    syncControls();
    renderSide();
    markActive();

    // Panes are mounted by renderGrid; focus after the browser has laid out.
    requestAnimationFrame(() => {
      const pane = focusedPane();
      if (pane) pane.focus();
    });
    save();
    writeOpenFlag(true);
  }

  function openWith(bookId, title) {
    open({ bookId, title });
    return window.Workspace;
  }

  function openSplit(leftBookId, rightBookId, rightTitle) {
    open({ bookId: leftBookId });
    // Built locally, then handed to setLayout: assigning S.layout first would
    // make the topology comparison see no change and skip the re-render.
    let layout = Model.createLayout({ count: 2, sizes: [0.5, 0.5] });
    layout = Model.assignDocument(layout, 0, String(leftBookId));
    if (rightBookId != null) {
      const tab = addTab(rightBookId, rightTitle);
      layout = Model.assignDocument(layout, 1, tab.id);
    }
    setLayout(layout);
    renderSide();
    save();
    return window.Workspace;
  }

  function close() {
    if (!S.open) return;
    closePicker();
    closeTabMenu();
    // Capture every position before the surfaces go away so reopening is exact.
    for (const tab of S.tabs) {
      const pane = S.mounted.get(tab.id);
      if (pane && pane.status === 'ready') {
        const st = pane.getState();
        S.paneStates[tab.id] = { page: st.page, zoom: st.zoom, scroll: st.progress, query: st.query };
      }
    }
    S.open = false;
    S.drawer = null;
    root.hidden = true;
    document.body.classList.remove('ws-open');
    save();
    writeOpenFlag(false);
  }

  function destroyAll() {
    for (const pane of S.mounted.values()) pane.destroy();
    S.mounted.clear();
    S.tabs = [];
    S.layout = Model.createLayout({ count: 2 });
    S.paneStates = Object.create(null);
    save();
  }

  /** Restore an exact layout saved by a previous session. */
  async function restoreSaved() {
    const saved = readSaved();
    if (!saved || !saved.open || !saved.tabs.length) return false;

    let books = [];
    try {
      books = (await window.flipbook.listBooks({ limit: 500 })) || [];
    } catch (_) {
      return false;
    }
    const known = new Map(books.map((b) => [String(b.id), b]));
    const tabs = saved.tabs.filter((t) => known.has(t.id));
    if (!tabs.length) return false;

    S.tabs = tabs.map((t) => ({ id: t.id, bookId: known.get(t.id).id, title: t.title || known.get(t.id).title || 'Untitled' }));
    S.layout = saved.layout;
    S.paneStates = saved.paneStates;
    S.layout = Model.validateLayout(S.layout);
    if (!S.layout) return false;

    root.hidden = false;
    document.body.classList.add('ws-open');
    S.open = true;
    S.restoring = new Set(tabs.map((t) => t.id));
    renderTabs();
    renderGrid();
    syncControls();
    markActive();
    save();
    return true;
  }

  // Save "the workspace was open" when the window goes away, so the next launch
  // can restore the exact arrangement rather than guessing.
  window.addEventListener('beforeunload', () => {
    if (S.open) writeOpenFlag(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && S.open) writeOpenFlag(true);
  });

  // -------------------------------- public ---------------------------------

  window.Workspace = {
    open,
    openWith,
    openSplit,
    close,
    toggleSplit,
    addDocument: (bookId, title) => {
      open({ bookId, title });
    },
    showCompare: () => {
      S.drawer = 'compare';
      renderSide();
    },
    showNotes: () => {
      S.drawer = 'notes';
      renderSide();
    },
    isOpen: () => S.open,
    state: () => ({
      open: S.open,
      layout: JSON.parse(JSON.stringify(S.layout)),
      tabs: S.tabs.map((t) => ({ id: t.id, title: t.title })),
      panes: S.layout.panes.map((p, i) => ({ index: i, tabId: p.tabId, state: paneAt(i) ? paneAt(i).getState() : null }))
    }),
    /** Test/support hook: run the comparison and return the honest report. */
    compare: async () => {
      await buildCompare('meta');
      return S.compareReport;
    },
    _model: Model,
    _core: Core,
    _destroy: destroyAll
  };

  // Boot restore. A launch that was left in the library stays in the library:
  // only a session that ended inside the workspace brings it back.
  /**
   * The reader's split button is the front door. It is bound here to keep the
   * reader unaware of the workspace's internals, and it is idempotent so a
   * re-bind after a reload cannot double-fire.
   */
  function bindReaderEntry() {
    const btn = document.getElementById('readerSplitBtn');
    if (!btn || btn.dataset.wsBound === '1') return;
    btn.dataset.wsBound = '1';
    btn.addEventListener('click', () => {
      const reader = window.Reader;
      const bookId = reader && reader.bookId;
      if (bookId == null) {
        say('Open a document first');
        return;
      }
      openWith(bookId, (reader.book && reader.book.title) || '');
    });
  }

  function boot() {
    bindReaderEntry();
    if (window.location && /(?:\?|&)noworkspace/.test(window.location.search)) return;
    if (window.__workspaceNoRestore) return;
    setTimeout(() => {
      restoreSaved().catch(() => {});
    }, 450);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
