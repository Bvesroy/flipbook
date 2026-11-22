/* ============================================================================
   Spaces: the chrome around the reader.

   Three surfaces, deliberately kept in one place so they cannot disagree about
   what the active workspace is:

     - the workspace switcher in the tab bar and the Workspaces list in the
       sidebar (same data, two doors);
     - the right-hand research drawer, whose panels (AI, notes, relationships)
       are registered by other files and mounted here;
     - the overlays — cross-document search, workspace overview, collections,
       reading history and tab organization — each in its own module.

   Everything here talks to the tab engine through `window.TabManager` and to
   the main process through `window.flipbook`. It never touches SQLite directly
   and never builds a reading pane; that is the reader's job.

   The drawer remembers which panel was open per workspace, because a notes
   panel that closes itself when you glance at another space is not a workspace.
   ========================================================================== */
(() => {
  'use strict';

  const { $, toast: fbToast } = window.FB || {};
  const Space = window.SpaceModel;

  const state = {
    ready: false,
    drawer: null, // 'assistant' | 'notes' | 'related' | 'history'
    drawerBox: null,
    overlay: null,
    panels: new Map(), // name -> { mount, title, icon, order }
    refreshTimer: 0,
    visitsTimer: 0,
    lastVisit: null,
    sidebarHost: null,
    resizeDrag: null
  };

  // -------------------------------- helpers --------------------------------

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 14 });
    const span = document.createElement('span');
    span.dataset.icon = name || 'dot';
    return span;
  }

  function iconInto(el, name, size) {
    el.textContent = '';
    el.appendChild(icon(name, size));
    return el;
  }

  function toast(message, options) {
    if (fbToast) return fbToast(message, options);
    if (window.FB && window.FB.say) return window.FB.say(message);
    console.log(message);
  }

  function debounce(fn, ms) {
    let t = 0;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  function fmtWhen(value) {
    if (!value) return '';
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) return '';
    const delta = Date.now() - at.getTime();
    const minute = 60000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (delta < minute) return 'just now';
    if (delta < hour) return `${Math.round(delta / minute)}m ago`;
    if (delta < day) return `${Math.round(delta / hour)}h ago`;
    if (delta < 7 * day) return `${Math.round(delta / day)}d ago`;
    return at.toLocaleDateString();
  }

  function fmtPages(page, total) {
    if (!page) return '';
    return total ? `p. ${page} / ${total}` : `p. ${page}`;
  }

  function confirmDialog(message) {
    return Promise.resolve(window.confirm ? window.confirm(message) : true);
  }

  function thumb(book) {
    const src = book && (book.thumb_url || book.thumbUrl || book.cover_thumb);
    if (!src) return null;
    const img = document.createElement('img');
    img.className = 'sp-thumb';
    img.loading = 'lazy';
    img.alt = '';
    img.src = src;
    return img;
  }

  function colorHex(value) {
    return Space ? Space.colorFor(value) : '#5b8def';
  }

  // -------------------------------- context --------------------------------

  const ctx = {
    api: null,
    get tabManager() {
      return window.TabManager || null;
    },
    get space() {
      return window.TabManager && window.TabManager.spacesState
        ? Space.active(window.TabManager.spacesState)
        : null;
    },
    get spaceId() {
      return this.space ? this.space.id : null;
    },
    get workspace() {
      return window.TabManager ? window.TabManager.workspace : null;
    },
    get bookIds() {
      return window.TabManager ? Space.bookIds(window.TabManager.spacesState, this.spaceId) : [];
    },
    get activeBookId() {
      // A workspace has tabs and an activeTabId; it has no `bookId` of its own.
      // Reading the active tab is what every panel means by "the open document".
      const ws = window.TabManager && window.TabManager.workspace;
      if (!ws) return null;
      const tab = (ws.tabs || []).find((entry) => entry.id === ws.activeTabId);
      return tab && tab.bookId != null ? Number(tab.bookId) : null;
    },
    refresh: () => refreshChrome(),
    openBook: (bookId, options) => openBook(bookId, options),
    openTab: (tabId) => window.TabManager && window.TabManager.activateTab(tabId),
    toast,
    confirm: confirmDialog,
    icon,
    node,
    thumb,
    fmtWhen,
    fmtPages,
    colorHex,
    drawer: (kind) => openDrawer(kind),
    closeDrawer: () => closeDrawer(),
    overlay: (name, payload) => openOverlay(name, payload),
    closeOverlay: () => closeOverlay(),
    requestPanelRender: () => { if (state.drawerModule && state.drawerModule.refresh) state.drawerModule.refresh(); }
  };

  /** Open a document, in this space or another, at a page. */
  async function openBook(bookId, options = {}) {
    const tm = window.TabManager;
    if (!tm) return false;
    if (options.spaceId && options.spaceId !== ctx.spaceId) {
      await tm.openBookInSpace(bookId, options.spaceId, { force: options.force !== false });
    } else {
      await tm.openBook(bookId, { force: options.force !== false });
    }
    if (options.page) {
      const ws = tm.workspace;
      const tab = ws && ws.tabs.find((t) => String(t.bookId) === String(bookId));
      if (tab) {
        // The reader owns paging; ask it rather than bypassing it.
        if (window.Reader && window.Reader.goToPage) window.Reader.goToPage(options.page);
        else if (window.Reader && window.Reader.openPage) window.Reader.openPage(options.page);
      }
    }
    if (options.tabId) await tm.activateTab(options.tabId);
    return true;
  }

  // -------------------------------- registry --------------------------------

  /** Panels register themselves; the host only knows how to mount one. */
  function registerPanel(name, definition) {
    if (!name || !definition || typeof definition.mount !== 'function') {
      throw new Error('A panel needs a name and a mount(host, ctx) function');
    }
    state.panels.set(name, { name, title: definition.title || name, icon: definition.icon || 'dot', order: definition.order || 50, mount: definition.mount });
    if (state.drawer === name) mountDrawer(name, { force: true });
  }

  function registerOverlay(name, definition) {
    if (!name || !definition || typeof definition.mount !== 'function') {
      throw new Error('An overlay needs a name and a mount(host, ctx, payload) function');
    }
    overlays.set(name, definition);
  }

  const overlays = new Map();

  // ------------------------------- switcher --------------------------------

  let spaceBtn = null;
  let spaceMenu = null;

  function buildSwitcher() {
    const bar = $('readerTabBar');
    if (!bar || bar.querySelector('#spaceSwitcher')) return;
    const wrap = node('div', 'space-switch');
    wrap.id = 'spaceSwitcher';

    spaceBtn = node('button', 'space-switch__btn');
    spaceBtn.type = 'button';
    spaceBtn.id = 'spaceBtn';
    spaceBtn.title = 'Workspaces (⌘⌥1–9)';
    spaceBtn.setAttribute('aria-haspopup', 'menu');
    spaceBtn.setAttribute('aria-expanded', 'false');
    spaceBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSpaceMenu();
    });
    wrap.appendChild(spaceBtn);

    bar.insertBefore(wrap, bar.firstChild);
    document.addEventListener('mousedown', (e) => {
      if (!spaceMenu) return;
      if (spaceMenu.contains(e.target) || (spaceBtn && spaceBtn.contains(e.target))) return;
      closeSpaceMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSpaceMenu();
    });
  }

  function renderSwitcher() {
    if (!spaceBtn) return;
    const space = ctx.space;
    const spaces = (window.TabManager && window.TabManager.spaces()) || [];
    spaceBtn.textContent = '';
    const dot = node('span', 'space-switch__dot');
    dot.style.setProperty('--space-color', colorHex(space ? space.color : 'blue'));
    const name = node('span', 'space-switch__name', space ? space.name : 'Workspace');
    const count = node('span', 'space-switch__count', String(spaces.length));
    count.title = `${spaces.length} workspaces`;
    const chevron = node('span', 'space-switch__chevron');
    chevron.textContent = '⌄';
    spaceBtn.append(dot, name, count, chevron);
    spaceBtn.dataset.space = space ? space.id : '';
  }

  function toggleSpaceMenu() {
    if (spaceMenu) {
      closeSpaceMenu();
      return;
    }
    const spaces = (window.TabManager && window.TabManager.spaces()) || [];
    const menu = node('div', 'sp-menu space-menu');
    menu.setAttribute('role', 'menu');

    const head = node('div', 'sp-menu__head');
    head.append(node('span', 'sp-menu__title', 'Workspaces'));
    const newBtn = node('button', 'sp-menu__action');
    newBtn.type = 'button';
    newBtn.title = 'New workspace (⌘⇧N)';
    newBtn.append(icon('plus', 12), node('span', null, 'New'));
    newBtn.addEventListener('click', async () => {
      closeSpaceMenu();
      const created = window.TabManager.createSpace({ name: 'New Workspace' });
      if (created) {
        openDrawer(null);
        requestRender();
      }
    });
    head.append(newBtn);
    menu.append(head);

    for (let i = 0; i < spaces.length; i += 1) {
      const space = spaces[i];
      const row = node('button', 'sp-menu__row');
      row.type = 'button';
      row.dataset.space = space.id;
      if (space.active) row.classList.add('is-current');
      const dot = node('span', 'sp-menu__dot');
      dot.style.setProperty('--space-color', colorHex(space.color));
      const names = node('span', 'sp-menu__labels');
      names.append(node('span', 'sp-menu__name', space.name));
      names.append(node('span', 'sp-menu__meta', `${space.tabCount} document${space.tabCount === 1 ? '' : 's'}${space.groupCount ? ` · ${space.groupCount} group${space.groupCount === 1 ? '' : 's'}` : ''}`));
      const slot = node('span', 'sp-menu__slot', i < 9 ? `⌘⌥${i + 1}` : '');
      row.append(dot, names, slot);
      row.addEventListener('click', () => {
        closeSpaceMenu();
        window.TabManager.activateSpace(space.id).catch((err) => toast(err.message, { kind: 'error' }));
      });
      const edit = node('button', 'sp-menu__edit');
      edit.type = 'button';
      edit.title = `Edit ${space.name}`;
      edit.append(icon('pencil', 12));
      edit.addEventListener('click', (e) => {
        e.stopPropagation();
        closeSpaceMenu();
        openSpaceEditor(space);
      });
      const rowWrap = node('div', 'sp-menu__rowwrap');
      rowWrap.append(row, edit);
      menu.append(rowWrap);
    }

    const foot = node('div', 'sp-menu__foot');
    const overview = node('button', 'sp-menu__action');
    overview.type = 'button';
    overview.append(icon('grid', 12), node('span', null, 'Workspace overview'));
    overview.addEventListener('click', () => {
      closeSpaceMenu();
      openOverlay('overview');
    });
    const snapshot = node('button', 'sp-menu__action');
    snapshot.type = 'button';
    snapshot.append(icon('archive', 12), node('span', null, 'Snapshots…'));
    snapshot.addEventListener('click', () => {
      closeSpaceMenu();
      openOverlay('snapshots');
    });
    const saving = node('button', 'sp-menu__action');
    saving.type = 'button';
    saving.append(icon('download', 12), node('span', null, 'Save snapshot'));
    saving.addEventListener('click', async () => {
      closeSpaceMenu();
      if (window.Spaces.snapshots) await window.Spaces.snapshots.save();
    });
    foot.append(overview, snapshot, saving);
    menu.append(foot);

    document.body.appendChild(menu);
    const rect = spaceBtn.getBoundingClientRect();
    menu.style.top = `${Math.round(rect.bottom + 6)}px`;
    menu.style.left = `${Math.round(Math.max(8, rect.left))}px`;
    spaceMenu = menu;
    spaceBtn.setAttribute('aria-expanded', 'true');
  }

  function closeSpaceMenu() {
    if (!spaceMenu) return;
    spaceMenu.remove();
    spaceMenu = null;
    if (spaceBtn) spaceBtn.setAttribute('aria-expanded', 'false');
  }

  /** Rename, recolour, duplicate and delete a workspace in one small sheet. */
  function openSpaceEditor(space) {
    const body = node('div', 'sp-form');
    const nameRow = node('label', 'sp-field');
    nameRow.append(node('span', 'sp-field__label', 'Name'));
    const input = node('input', 'sp-input');
    input.type = 'text';
    input.value = space.name;
    input.maxLength = 80;
    nameRow.append(input);
    body.append(nameRow);

    const colorRow = node('div', 'sp-field');
    colorRow.append(node('span', 'sp-field__label', 'Colour'));
    const swatches = node('div', 'sp-swatches');
    let chosen = space.color;
    for (const color of Space.COLORS) {
      const swatch = node('button', 'sp-swatch');
      swatch.type = 'button';
      swatch.style.setProperty('--swatch', color.hex);
      swatch.title = color.id;
      swatch.setAttribute('aria-label', color.id);
      if (color.id === chosen) swatch.classList.add('is-selected');
      swatch.addEventListener('click', () => {
        chosen = color.id;
        swatches.querySelectorAll('.sp-swatch').forEach((s) => s.classList.toggle('is-selected', s === swatch));
      });
      swatches.append(swatch);
    }
    colorRow.append(swatches);
    body.append(colorRow);

    const actions = node('div', 'sp-sheet__actions');
    const dup = node('button', 'btn btn--quiet btn--sm', 'Duplicate');
    dup.type = 'button';
    dup.addEventListener('click', async () => {
      closeOverlay();
      const copy = await window.TabManager.duplicateSpace(space.id);
      if (copy) toast(`Duplicated as ${copy.name}`);
    });
    const del = node('button', 'btn btn--quiet btn--sm sp-danger', 'Delete');
    del.type = 'button';
    del.addEventListener('click', async () => {
      if (!(await confirmDialog(`Delete “${space.name}”? Its documents close; the workspace can be reopened from History.`))) return;
      closeOverlay();
      await window.TabManager.deleteSpace(space.id);
    });
    const save = node('button', 'btn btn--primary btn--sm', 'Save');
    save.type = 'button';
    save.addEventListener('click', () => {
      window.TabManager.renameSpace(space.id, input.value);
      window.TabManager.setSpaceColor(space.id, chosen);
      closeOverlay();
      refreshChrome();
    });
    actions.append(dup, del, node('span', 'sp-grow'), save);
    body.append(actions);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') save.click();
    });

    openOverlayShell({
      title: 'Workspace',
      icon: 'flask',
      width: 420,
      body,
      onOpen: () => {
        input.focus();
        input.select();
      }
    });
  }

  // -------------------------------- sidebar --------------------------------

  function buildSidebar() {
    const nav = $('sidebarNav');
    if (!nav || nav.querySelector('#spaceSidebar')) return;
    const section = node('div', 'navgroup space-nav');
    section.id = 'spaceSidebar';

    const head = node('div', 'navgroup__header');
    head.append(node('span', 'navgroup__title', 'Workspaces'));
    const add = node('button', 'space-nav__add');
    add.type = 'button';
    add.title = 'New workspace';
    add.append(icon('plus', 12));
    add.addEventListener('click', (e) => {
      e.stopPropagation();
      window.TabManager.createSpace({ name: 'New Workspace' });
    });
    head.append(add);
    section.append(head);

    const list = node('div', 'space-nav__list');
    list.id = 'spaceNavList';
    section.append(list);

    const collectionsHead = node('div', 'navgroup__header');
    collectionsHead.append(node('span', 'navgroup__title', 'Collections'));
    const collectionsList = node('div', 'space-nav__list');
    collectionsList.id = 'spaceCollectionList';
    section.append(collectionsHead, collectionsList);

    nav.insertBefore(section, nav.firstChild);
    state.sidebarHost = section;
  }

  function renderSidebar() {
    const list = $('spaceNavList');
    if (!list) return;
    const spaces = (window.TabManager && window.TabManager.spaces()) || [];
    list.textContent = '';
    if (!spaces.length) {
      list.append(node('div', 'space-nav__empty', 'Loading…'));
      return;
    }
    for (const space of spaces) {
      const row = node('button', 'space-nav__item');
      row.type = 'button';
      if (space.active) row.classList.add('is-active');
      const dot = node('span', 'space-nav__dot');
      dot.style.setProperty('--space-color', colorHex(space.color));
      row.append(dot, node('span', 'space-nav__name', space.name), node('span', 'space-nav__count', space.tabCount ? String(space.tabCount) : ''));
      row.title = `${space.name}${space.groupCount ? ` · ${space.groupCount} group${space.groupCount === 1 ? '' : 's'}` : ''}`;
      row.addEventListener('click', () => window.TabManager.activateSpace(space.id).catch((err) => toast(err.message, { kind: 'error' })));
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        openSpaceEditor(space);
      });
      list.append(row);
    }
    const add = node('button', 'space-nav__item space-nav__item--add');
    add.type = 'button';
    add.append(icon('plus', 12), node('span', 'space-nav__name', 'New workspace'));
    add.addEventListener('click', () => window.TabManager.createSpace({ name: 'New Workspace' }));
    list.append(add);
    void renderCollections();
  }

  async function renderCollections() {
    const list = $('spaceCollectionList');
    if (!list || !window.flipbook || !window.flipbook.collections) return;
    let collections = [];
    try {
      collections = await window.flipbook.collections.list({});
    } catch (_) {
      return;
    }
    list.textContent = '';
    for (const collection of collections.slice(0, 12)) {
      const row = node('button', 'space-nav__item space-nav__item--collection');
      row.type = 'button';
      const dot = node('span', 'navitem__count', String(collection.itemCount));
      row.append(node('span', 'space-nav__name', collection.name), dot);
      row.title = `${collection.itemCount} item${collection.itemCount === 1 ? '' : 's'}${collection.description ? ` — ${collection.description}` : ''}`;
      row.addEventListener('click', () => openOverlay('collections', { collectionId: collection.id }));
      list.append(row);
    }
    const add = node('button', 'space-nav__item space-nav__item--add');
    add.type = 'button';
    add.append(icon('plus', 12), node('span', 'space-nav__name', collections.length ? 'New collection' : 'Create a collection'));
    add.addEventListener('click', () => openOverlay('collections', { create: true }));
    list.append(add);
  }

  // --------------------------------- drawer --------------------------------

  function buildDrawer() {
    const reader = $('reader');
    if (!reader || $('spaceDrawer')) return;
    const drawer = node('aside', 'sp-drawer');
    drawer.id = 'spaceDrawer';
    drawer.hidden = true;
    drawer.setAttribute('aria-label', 'Research panel');

    const handle = node('div', 'sp-drawer__handle');
    handle.title = 'Drag to resize';
    handle.addEventListener('pointerdown', (e) => beginDrawerResize(e, drawer));

    const head = node('div', 'sp-drawer__head');
    const tabs = node('div', 'sp-drawer__tabs');
    tabs.id = 'spaceDrawerTabs';
    tabs.setAttribute('role', 'tablist');
    const close = node('button', 'iconbtn iconbtn--sm sp-drawer__close');
    close.type = 'button';
    close.title = 'Close panel (Esc)';
    close.append(icon('xmark', 12));
    close.addEventListener('click', () => closeDrawer());
    head.append(tabs, close);

    const body = node('div', 'sp-drawer__body');
    body.id = 'spaceDrawerBody';
    drawer.append(handle, head, body);
    reader.append(drawer);
    state.drawerBox = drawer;

    // The new research button lives in the reader toolbar next to the others.
    const tools = $('readerSplitBtn') && $('readerSplitBtn').parentElement;
    if (tools && !$('spacePanelBtn')) {
      const btn = node('button', 'iconbtn');
      btn.id = 'spacePanelBtn';
      btn.type = 'button';
      btn.title = 'Research panel (⌘⇧N)';
      btn.setAttribute('aria-label', 'Research panel');
      // A panel of research surfaces, not another notes button: the reader
      // already carries one of those, and two identical glyphs read as a bug.
      btn.append(icon('flask', 15));
      btn.addEventListener('click', () => openDrawer(state.drawer ? null : (window.TabManager.getPanel() || 'notes')));
      tools.insertBefore(btn, $('readerSplitBtn'));
    }
  }

  function drawerTabs() {
    const host = $('spaceDrawerTabs');
    if (!host) return;
    host.textContent = '';
    const order = [...state.panels.values()].sort((a, b) => a.order - b.order);
    for (const panel of order) {
      const tab = node('button', 'sp-drawer__tab');
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.dataset.panel = panel.name;
      tab.title = panel.title;
      if (state.drawer === panel.name) tab.classList.add('is-active');
      tab.append(icon(panel.icon, 13), node('span', null, panel.title));
      tab.addEventListener('click', () => openDrawer(panel.name));
      host.append(tab);
    }
  }

  function applyDrawerWidth() {
    const drawer = state.drawerBox;
    if (!drawer) return;
    const space = ctx.space;
    const width = Math.max(280, Math.min(720, Number(space && space.panels && space.panels.rightWidth) || 380));
    drawer.style.width = `${width}px`;
    const reader = $('reader');
    if (reader) reader.style.setProperty('--sp-drawer-w', `${width}px`);
    refitReader();
  }

  /**
   * Re-fit the pages after the stage changed width.
   *
   * The flipbook sizes itself from its container, so a drawer that appears
   * without a refit leaves the spread at the old width and the second page
   * slides under the panel. Two passes because page-flip settles on a frame of
   * its own after the first.
   */
  let refitTimer = null;
  function refitReader() {
    clearTimeout(refitTimer);
    refitTimer = setTimeout(() => {
      if (!window.Reader || typeof window.Reader.refit !== 'function') return;
      try {
        window.Reader.refit();
      } catch (_) {}
      setTimeout(() => {
        try {
          window.Reader.refit();
        } catch (_) {}
      }, 220);
    }, 60);
  }

  function beginDrawerResize(event, drawer) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = drawer.getBoundingClientRect().width;
    const move = (e) => {
      const next = Math.max(280, Math.min(720, startWidth - (e.clientX - startX)));
      drawer.style.width = `${next}px`;
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      const width = drawer.getBoundingClientRect().width;
      if (window.TabManager) window.TabManager.setPanel(state.drawer, { width });
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  }

  function mountDrawer(name, { force = false } = {}) {
    const body = $('spaceDrawerBody');
    if (!body) return;
    if (state.drawerModule && state.drawerModule.destroy && (force || state.drawer !== name)) {
      try {
        state.drawerModule.destroy();
      } catch (_) {}
      state.drawerModule = null;
    }
    body.textContent = '';
    if (!name) return;
    const panel = state.panels.get(name);
    if (!panel) {
      body.append(node('div', 'sp-empty', 'This panel is not loaded'));
      return;
    }
    const host = node('div', 'sp-panel');
    host.dataset.panel = name;
    body.append(host);
    try {
      state.drawerModule = panel.mount(host, ctx) || {};
    } catch (err) {
      console.error('Panel failed to mount', name, err);
      host.textContent = '';
      host.append(node('div', 'sp-empty', `Could not open this panel: ${err.message}`));
      state.drawerModule = null;
    }
  }

  function openDrawer(name) {
    buildDrawer();
    const drawer = state.drawerBox;
    if (!drawer) return;
    state.drawer = name || null;
    if (window.TabManager && window.TabManager.setPanel) window.TabManager.setPanel(state.drawer);
    const reader = $('reader');
    if (!name) {
      drawer.hidden = true;
      document.body.classList.remove('sp-drawer-open');
      if (reader) {
        reader.classList.remove('sp-drawer-open');
        reader.style.removeProperty('--sp-drawer-w');
      }
      drawerTabs();
      return;
    }
    drawer.hidden = false;
    document.body.classList.add('sp-drawer-open');
    if (reader) reader.classList.add('sp-drawer-open');
    applyDrawerWidth();
    drawerTabs();
    mountDrawer(name);
    const active = $('spaceDrawerTabs') && $('spaceDrawerTabs').querySelector('.is-active');
    if (active) active.focus({ preventScroll: true });
  }

  function closeDrawer() {
    openDrawer(null);
  }

  // -------------------------------- overlays -------------------------------

  function overlayRoot() {
    let root = $('spaceOverlay');
    if (root) return root;
    root = node('div', 'sp-overlay');
    root.id = 'spaceOverlay';
    root.hidden = true;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    const scrim = node('div', 'sp-overlay__scrim');
    scrim.addEventListener('click', () => closeOverlay());
    const sheet = node('div', 'sp-sheet');
    sheet.id = 'spaceSheet';
    root.append(scrim, sheet);
    document.body.append(root);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !root.hidden) {
        e.preventDefault();
        closeOverlay();
      }
    }, true);
    return root;
  }

  /** The generic sheet: title row, body, and a bounded height. */
  function openOverlayShell({ title, icon: name = 'grid', width = 720, body, onOpen, actions = null }) {
    const root = overlayRoot();
    const sheet = $('spaceSheet');
    sheet.textContent = '';
    sheet.style.width = `${Math.min(window.innerWidth - 48, width)}px`;
    sheet.dataset.overlay = title || '';

    const head = node('div', 'sp-sheet__head');
    const titleBox = node('div', 'sp-sheet__title');
    titleBox.append(icon(name, 15), node('span', null, title));
    const close = node('button', 'iconbtn iconbtn--sm');
    close.type = 'button';
    close.title = 'Close (Esc)';
    close.append(icon('xmark', 12));
    close.addEventListener('click', () => closeOverlay());
    head.append(titleBox, node('span', 'sp-grow'));
    if (actions) head.append(actions);
    head.append(close);
    sheet.append(head, body);
    root.hidden = false;
    document.body.classList.add('sp-overlay-open');
    if (onOpen) setTimeout(onOpen, 0);
    return { sheet, head, body };
  }

  function openOverlay(name, payload = {}) {
    closeSpaceMenu();
    const definition = overlays.get(name);
    if (!definition) {
      toast(`No ${name} view is loaded`, { kind: 'error' });
      return;
    }
    if (state.overlayModule && state.overlayModule.destroy) {
      try {
        state.overlayModule.destroy();
      } catch (_) {}
    }
    state.overlay = name;
    state.overlayModule = null;
    const body = node('div', 'sp-overlay__body');
    const shell = openOverlayShell({
      title: definition.title || name,
      icon: definition.icon || 'grid',
      width: definition.width || 760,
      body,
      actions: definition.actions ? definition.actions(ctx, payload) : null
    });
    try {
      state.overlayModule = definition.mount(body, ctx, payload, shell) || {};
    } catch (err) {
      console.error('Overlay failed to mount', name, err);
      body.textContent = '';
      body.append(node('div', 'sp-empty', `Could not open ${name}: ${err.message}`));
    }
  }

  function closeOverlay() {
    const root = $('spaceOverlay');
    if (state.overlayModule && state.overlayModule.destroy) {
      try {
        state.overlayModule.destroy();
      } catch (_) {}
    }
    state.overlayModule = null;
    state.overlay = null;
    if (root) root.hidden = true;
    document.body.classList.remove('sp-overlay-open');
  }

  // ------------------------------- rendering ------------------------------

  function refreshChrome() {
    buildSwitcher();
    buildDrawer();
    renderSwitcher();
    buildSidebar();
    renderSidebar();
    if (state.drawer) {
      drawerTabs();
      if (state.drawerModule && state.drawerModule.refresh) state.drawerModule.refresh();
    }
    if (state.overlay && state.overlayModule && state.overlayModule.refresh) state.overlayModule.refresh();
  }

  function requestRender() {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(refreshChrome, 40);
  }

  /** Called by TabManager whenever the active workspace changes. */
  function onSpaceChanged(space) {
    if (!space) return;
    state.drawer = space.panels && space.panels.right ? space.panels.right : null;
    if (space.panels && space.panels.right) {
      buildDrawer();
      if (state.drawerBox) {
        state.drawerBox.hidden = false;
        document.body.classList.add('sp-drawer-open');
        const reader = $('reader');
        if (reader) reader.classList.add('sp-drawer-open');
        applyDrawerWidth();
        drawerTabs();
        mountDrawer(state.drawer, { force: true });
      }
    } else if (state.drawerBox) {
      state.drawerBox.hidden = true;
      document.body.classList.remove('sp-drawer-open');
      const reader = $('reader');
      if (reader) {
        reader.classList.remove('sp-drawer-open');
        reader.style.removeProperty('--sp-drawer-w');
      }
    }
    requestRender();
  }

  // -------------------------------- commands ------------------------------

  const COMMANDS = {
    'space.new': () => {
      const created = window.TabManager.createSpace({ name: `Workspace ${(window.TabManager.spaces() || []).length + 1}` });
      if (created) requestRender();
    },
    'space.overview': () => openOverlay('overview'),
    'space.snapshot': () => (window.Spaces.snapshots ? window.Spaces.snapshots.save() : null),
    'space.snapshots': () => openOverlay('snapshots'),
    'space.rename': () => {
      const space = ctx.space;
      if (space) openSpaceEditor(space);
    },
    'space.duplicate': () => window.TabManager.duplicateSpace(ctx.spaceId).then((c) => c && toast(`Duplicated as ${c.name}`)),
    'space.delete': async () => {
      if (!ctx.space) return;
      if (!(await confirmDialog(`Delete “${ctx.space.name}”?`))) return;
      await window.TabManager.deleteSpace(ctx.spaceId);
    },
    'space.switch.next': () => {
      const spaces = window.TabManager.spaces() || [];
      const index = spaces.findIndex((s) => s.active);
      const next = spaces[(index + 1) % spaces.length];
      if (next) window.TabManager.activateSpace(next.id);
    },
    'space.switch.prev': () => {
      const spaces = window.TabManager.spaces() || [];
      const index = spaces.findIndex((s) => s.active);
      const prev = spaces[(index - 1 + spaces.length) % spaces.length];
      if (prev) window.TabManager.activateSpace(prev.id);
    },
    'search.cross': () => openOverlay('search'),
    'collections.open': () => openOverlay('collections'),
    'history.open': () => openOverlay('history'),
    'organize.open': () => openOverlay('organize'),
    'panel.assistant': () => openDrawer('assistant'),
    'panel.research': () => openDrawer('research'),
    'panel.notes': () => openDrawer('notes'),
    'panel.related': () => openDrawer('related'),
    'panel.toggle': () => openDrawer(state.drawer ? null : 'notes')
  };

  function runCommand(name) {
    const command = COMMANDS[name];
    if (!command) return false;
    command();
    return true;
  }

  // --------------------------------- keyboard ------------------------------

  function isTyping(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  document.addEventListener('keydown', (e) => {
    const meta = e.metaKey || e.ctrlKey;
    const key = String(e.key || '').toLowerCase();
    if (e.key === 'Escape' && state.drawer && !state.overlay) {
      closeDrawer();
      return;
    }
    if (!meta) return;
    if (e.metaKey && e.ctrlKey) return;

    // ⌘⌥1–9 switches workspace; ⌘1–9 stays with tabs.
    if (e.altKey && /^[1-9]$/.test(key)) {
      const spaces = window.TabManager ? window.TabManager.spaces() || [] : [];
      const target = spaces[Number(key) - 1];
      if (target) {
        e.preventDefault();
        window.TabManager.activateSpace(target.id);
      }
      return;
    }
    // ⌘⌥⇧O is the overview, because ⌘⇧O already imports a folder.
    if (e.altKey) {
      if (key === 'o') {
        e.preventDefault();
        runCommand('space.overview');
      }
      return;
    }
    if (!e.shiftKey && key === 'y') {
      e.preventDefault();
      runCommand('history.open');
      return;
    }
    if (!e.shiftKey) return;
    // Inside a field, a shifted letter belongs to the field. Search is the one
    // exception: it is a jump out of writing, and it keeps the draft.
    if (isTyping(e.target) && key !== 'f') return;

    if (key === 'f') {
      e.preventDefault();
      runCommand('search.cross');
      return;
    }
    if (key === 'k') {
      e.preventDefault();
      runCommand('collections.open');
      return;
    }
    if (key === 'e') {
      e.preventDefault();
      runCommand('organize.open');
      return;
    }
    if (key === 'n') {
      e.preventDefault();
      runCommand('panel.notes');
      return;
    }
    if (key === 'a') {
      e.preventDefault();
      runCommand('panel.assistant');
      return;
    }
    if (key === 'd') {
      e.preventDefault();
      runCommand('panel.research');
      return;
    }
    if (key === 'r') {
      e.preventDefault();
      runCommand('panel.related');
      return;
    }
    if (key === 'g') {
      e.preventDefault();
      runCommand('space.new');
    }
  }, true); // capture: a panel that stops propagation must not swallow the app's shortcuts

  // ------------------------------ reading history --------------------------

  /** Sample the reader a few times a minute and record real page visits. */
  async function trackReading() {
    const reader = window.Reader;
    if (!reader || !reader.isOpen || !reader.isOpen() || !window.flipbook || !window.flipbook.history) return;
    const tab = window.TabManager && window.TabManager.workspace
      ? window.TabManager.workspace.tabs.find((t) => t.id === window.TabManager.workspace.activeTabId)
      : null;
    if (!tab || tab.bookId == null) return;
    const view = (tab.view && tab.view.page) || 1;
    const key = `${tab.bookId}:${view}`;
    if (state.lastVisit === key) return;
    state.lastVisit = key;
    try {
      await window.flipbook.history.recordVisit({ bookId: Number(tab.bookId), page: view, workspaceId: ctx.spaceId });
    } catch (_) {
      /* history is a convenience */
    }
  }

  // ---------------------------------- boot --------------------------------

  function boot() {
    if (state.ready) return;
    state.ready = true;
    buildSwitcher();
    buildDrawer();
    buildSidebar();
    requestRender();
    // The tab engine restores its session asynchronously; a second pass after
    // that settles is what fills the switcher with real workspaces.
    setTimeout(refreshChrome, 600);
    setInterval(() => trackReading(), 5000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshChrome();
    });
    window.addEventListener('focus', () => requestRender());
  }

  window.Spaces = {
    ctx,
    registerPanel,
    registerOverlay,
    refresh: refreshChrome,
    requestRender,
    onSpaceChanged,
    open: openDrawer,
    close: closeDrawer,
    get activePanel() {
      return state.drawer;
    },
    overlay: openOverlay,
    closeOverlay,
    toast,
    confirm: confirmDialog,
    node,
    icon,
    fmtWhen,
    commands: COMMANDS,
    run: runCommand,
    editor: openSpaceEditor,
    // Introspection for tests and diagnostics.
    _state: state,
    _overlays: overlays,
    _panels: state.panels
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
