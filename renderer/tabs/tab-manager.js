/* ============================================================================
   TabManager: the one thing that knows which documents are open.

   It owns the workspace model (renderer/tabs/tab-model.js), the parsed-document
   references (DocumentRegistry), the strip (TabBar) and the reader's panes
   (viewer.js). Everything else — the library, the menus, the keyboard — talks
   to tabs through this object, so there is exactly one place where "which tab
   is active" and "what is on screen" have to agree.

   Durability: every edit marks the workspace dirty; a debounced write follows
   ~600 ms later, and a synchronous write happens when the window is going away.
   Closing the window on purpose records `closedCleanly: true`; a crash leaves
   `false` behind, which is how the next launch knows to say the workspace was
   recovered.
   ========================================================================== */
(() => {
  const Model = window.TabModel;
  const Space = window.SpaceModel;
  const SAVE_DEBOUNCE = 600;
  // How many *other* spaces keep their parsed documents in memory. A switch
  // back is instant inside this window and a real load outside it; holding
  // every space's documents forever would negate the point of the memory work.
  const SPACE_KEEP_ALIVE = 2;

  let ws = null;            // the active space's TabModel workspace
  let spaces = null;        // SpaceModel state: every space and its panels
  let bar = null;
  let ready = false;
  let initPromise = null;
  let saveTimer = null;
  let lastSignature = null;
  let menuTimer = null;
  let restoring = false;
  let persistSession = true;
  let sessionLoadFailed = false;

  // A shortcut can arrive twice: once through the application menu accelerator
  // and once through the renderer's own key handler. The same command must not
  // run twice in one keystroke.
  const lastRun = new Map();

  function once(key, fn, windowMs = 140) {
    const now = Date.now();
    if (now - (lastRun.get(key) || 0) < windowMs) return undefined;
    lastRun.set(key, now);
    return fn();
  }

  // tabId -> Promise<{book, pdf, via}>: exactly one acquired document per tab.
  const tabDocs = new Map();
  // tabId -> { bookTitle, cloud } for strip labels and status dots.
  const tabMeta = new Map();
  // The tab shown in each pane. panes[0] is the primary, panes[1] the split.
  const paneTabs = [null, null];
  let focusedPane = 0;

  // -------------------------------- helpers -------------------------------

  function $(id) {
    return document.getElementById(id);
  }

  function toast(message, options) {
    if (window.FB && window.FB.toast) window.FB.toast(message, options);
  }

  function saveSignature() {
    if (!spaces) return Model.signature(ws);
    return `${spaces.activeId}|${spaces.workspaces.map((space) => `${space.id}:${Model.signature(space.id === spaces.activeId ? ws : space.tabState)}`).join('|')}`;
  }

  function activeSpace() {
    return spaces ? Space.active(spaces) : null;
  }

  function spaceById(id) {
    return spaces ? Space.workspaceById(spaces, id) : null;
  }

  /** Fold the live panes back into the active space before anything reads it. */
  function captureSpace() {
    if (!spaces || !ws) return null;
    captureAllPanes();
    const space = activeSpace();
    if (!space) return null;
    space.tabState = ws;
    space.paneTabs = [paneTabs[0], paneTabs[1]];
    space.focusedPane = focusedPane;
    // `paneTabs` is the live occupancy; the space's layout is the record of it.
    // Keeping them in step here means the overview ("is this document on
    // screen?") and a restored session agree without a second source of truth.
    if (space.layout && Array.isArray(space.layout.panes)) {
      space.layout.panes.forEach((pane, i) => {
        pane.tabId = paneTabs[i] || null;
      });
    }
    space.updatedAt = new Date().toISOString();
    return space;
  }

  function sessionPayload({ closedCleanly = false } = {}) {
    captureSpace();
    if (!spaces) {
      return { ...Model.toStorage(ws, { closedCleanly }), open: Boolean(window.Reader && window.Reader.isOpen()) };
    }
    spaces.open = Boolean(window.Reader && window.Reader.isOpen());
    return Space.serialize(spaces, { closedCleanly });
  }

  function render() {
    if (!bar || !ws) return;
    bar.render(ws);
    scheduleMenuSync();
  }

  function scheduleMenuSync() {
    clearTimeout(menuTimer);
    menuTimer = setTimeout(syncMenu, 120);
  }

  function syncMenu() {
    if (!window.flipbook || !window.flipbook.syncTabs) return;
    if (!ws) return;
    const list = Model.reachableTabs(ws).map((tab) => ({
      id: tab.id,
      label: Model.displayTitle(tab, tabMeta.get(tab.id)?.bookTitle),
      active: tab.id === ws.activeTabId,
      pinned: tab.pinned
    }));
    try {
      window.flipbook.syncTabs(list);
    } catch (_) {
      /* the menu is a convenience; never let it break a tab operation */
    }
  }

  /**
   * Save soon. Every path that changes the workspace goes through here, which
   * is why an idle app does no disk work at all.
   */
  function scheduleSave({ immediate = false } = {}) {
    if (!persistSession) return;
    const signature = saveSignature();
    if (signature === lastSignature && !immediate) return;
    sessionLoadFailed = false;
    clearTimeout(saveTimer);
    const write = () => {
      saveTimer = null;
      const current = saveSignature();
      if (current === lastSignature) return;
      lastSignature = current;
      const payload = sessionPayload({ closedCleanly: false });
      window.flipbook.session.save(payload).catch(() => {
        // A failed write must not be remembered as a success, or the next edit
        // would be skipped as a duplicate.
        lastSignature = null;
      });
    };
    if (immediate) write();
    else saveTimer = setTimeout(write, SAVE_DEBOUNCE);
  }

  /** Synchronous save used when the window is closing. */
  function flushSave({ closedCleanly = true } = {}) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!ws || !persistSession || sessionLoadFailed) return false;
    const payload = sessionPayload({ closedCleanly });
    lastSignature = saveSignature();
    try {
      const result = window.flipbook.session.saveSync(payload);
      return Boolean(result && result.ok);
    } catch (_) {
      return false;
    }
  }

  // ------------------------------ documents -------------------------------

  async function ensureDocument(tab) {
    if (!tab || tab.bookId == null) return null;
    const cached = tabDocs.get(tab.id);
    if (cached) return cached;

    const promise = (async () => {
      Model.setStatus(ws, tab.id, 'loading');
      render();
      try {
        const handle = await window.DocumentRegistry.acquire(tab.bookId);
        tabMeta.set(tab.id, { bookTitle: handle.book.title || null, cloud: handle.via === 'stream' });
        Model.setStatus(ws, tab.id, 'ready');
        render();
        return handle;
      } catch (err) {
        tabMeta.set(tab.id, { bookTitle: null, cloud: false });
        Model.setStatus(ws, tab.id, 'error', err.message || 'Could not open this document');
        render();
        throw err;
      }
    })();

    // A failed parse is not remembered: the next attempt starts from scratch.
    promise.catch(() => tabDocs.delete(tab.id));
    tabDocs.set(tab.id, promise);
    return promise;
  }

  function releaseTabDocument(tabId, bookId) {
    const pending = tabDocs.get(tabId);
    tabDocs.delete(tabId);
    tabMeta.delete(tabId);
    if (pending && bookId != null) {
      Promise.resolve(pending)
        .catch(() => null)
        .then(() => window.DocumentRegistry.release(bookId));
    }
  }

  /** Parse every open document in the background so a tab switch is instant
   *  and the strip's loading indicators mean something. */
  function warmOpenTabs() {
    if (!ws) return;
    const tabs = ws.tabs.slice();
    for (const tab of tabs) {
      if (tab.bookId == null || tabDocs.has(tab.id)) continue;
      ensureDocument(tab).catch(() => {
        /* the strip already shows the failure */
      });
    }
  }

  // -------------------------------- mounting ------------------------------

  function capturePane(index) {
    const tabId = paneTabs[index];
    if (!tabId) return;
    const state = window.Reader.capturePaneState(index);
    if (!state) return;
    Model.setView(ws, tabId, state);
  }

  function captureAllPanes() {
    capturePane(0);
    capturePane(1);
  }

  async function mountInto(paneIndex, tab) {
    paneTabs[paneIndex] = tab ? tab.id : null;
    if (!tab) {
      if (paneIndex === 1) window.Reader.setSplitVisible(false);
      return true;
    }
    if (tab.bookId == null) {
      if (paneIndex === 1) {
        window.Reader.setSplitVisible(false);
        paneTabs[1] = null;
        return true;
      }
      return window.Reader.mountTab(tab, { pane: 0, quiet: true });
    }
    let handle = null;
    try {
      handle = await ensureDocument(tab);
    } catch (_) {
      return false;
    }
    if (paneIndex === 1) window.Reader.setSplitVisible(true);
    const ok = await window.Reader.mountTab(tab, { pane: paneIndex, quiet: !restoring, handle });
    if (!ok && paneIndex === 1) {
      window.Reader.setSplitVisible(false);
      paneTabs[1] = null;
    }
    return ok;
  }

  async function activateTab(id, options = {}) {
    if (!ws) return false;
    const tab = Model.tab(ws, id);
    if (!tab) return false;

    // A tab that is already in the split pane only needs the focus to move.
    if (bar && window.Reader.isOpen() && paneTabs[1] === tab.id && window.Reader.isSplit()) {
      window.Reader.focusPane(1);
      focusedPane = 1;
      Model.setActive(ws, tab.id);
      render();
      scheduleSave();
      return true;
    }

    if (Model.indexOf(ws, tab.id) !== -1 && ws.activeTabId !== tab.id) {
      captureAllPanes();
    }
    Model.setActive(ws, tab.id);
    focusedPane = 0;
    if (window.Reader.isOpen()) window.Reader.focusPane(0);
    render();

    const ok = await mountInto(0, tab);
    const container = $('reader');
    if (container) container.hidden = false;
    render();
    scheduleSave();
    if (tab.status === 'error' && tab.error) toast(tab.error, { kind: 'error' });
    if (options.focus !== false) focusReader();
    return ok;
  }

  function focusReader() {
    const target = $('readerStage');
    if (target) target.focus({ preventScroll: true });
  }

  function activate(id, options = {}) {
    return activateTab(id, options);
  }

  // -------------------------------- opening -------------------------------

  const VIEW_LIKE = ['book', 'single', 'double', 'scroll', 'grid'];
  const SPEED_LIKE = ['slow', 'normal', 'quick', 'instant'];

  /**
   * Open a journal. A journal *is* a document here: it gets a book id with a
   * `journal:` prefix, a tab, a cached handle and a page-flip surface exactly
   * like a PDF. The prefix is what the registry uses to pick its source, and it
   * is why mixed PDF and journal tabs need no special case in the strip.
   */
  async function openJournal(journalId, options = {}) {
    if (!ready) await init();
    if (!ws || journalId == null) return false;
    const raw = String(journalId);
    const bookId = raw.startsWith('journal:') ? raw : `journal:${raw}`;
    const existing = ws.tabs.find((t) => t.bookId != null && String(t.bookId) === bookId);
    if (existing && !options.force) return activateTab(existing.id);

    // A journal remembers where it was left, in the document rather than in the
    // tab, so reopening it after closing the tab returns to that page. An
    // explicit view from the caller always wins.
    let view = options.view || null;
    if (!view) {
      // Where a journal was left, and how, comes from the document itself, which
      // is the only place a closed tab cannot lose. A notebook reopens in the
      // mode and at the speed it was last read in.
      view = { page: 1, zoom: 100 };
      try {
        const doc = await window.flipbook.journal.get(bookId.slice('journal:'.length));
        if (doc && doc.lastPage > 1) view.page = doc.lastPage;
        if (doc && VIEW_LIKE.includes(doc.viewMode)) view.viewMode = doc.viewMode;
        if (doc && SPEED_LIKE.includes(doc.flipSpeed)) view.flipSpeed = doc.flipSpeed;
      } catch (_) {
        /* an unreadable document opens at the first page */
      }
    }

    const tab = Model.addTab(ws, {
      bookId,
      // A journal's identity in the strip: a note glyph and a paper-derived
      // colour, both overridable like any other tab's.
      icon: options.icon || 'note',
      color: options.color || options.tabColor || 'blue',
      title: options.title || null,
      view: view || undefined
    });
    render();
    ensureDocument(tab).catch(() => {});
    return activateTab(tab.id, options);
  }

  /** Presentation is a tab property, so re-opening a journal restores the mode
   *  and speed it was read in. */
  function setViewMode(tabId, mode) {
    if (!ws || !tabId) return false;
    Model.setView(ws, tabId, { viewMode: mode });
    scheduleSave();
    return true;
  }

  function setFlipSpeed(tabId, speed) {
    if (!ws || !tabId) return false;
    Model.setView(ws, tabId, { flipSpeed: speed });
    scheduleSave();
    return true;
  }

  /** Drop a document's cached parse and re-open the tabs showing it. Used after
   *  a journal page is written, so the page on screen is the page on disk. */
  async function reloadDocument(bookId) {
    if (!ws || bookId == null) return false;
    const key = String(bookId);
    window.DocumentRegistry.forget(key);
    const affected = ws.tabs.filter((t) => String(t.bookId) === key);
    for (const tab of affected) {
      releaseTabDocument(tab.id, tab.bookId);
      tabMeta.delete(tab.id);
      ensureDocument(tab).catch(() => {});
    }
    const active = Model.tab(ws, ws.activeTabId);
    if (active && String(active.bookId) === key) {
      const pane = paneTabs[0] === active.id ? 0 : paneTabs[1] === active.id ? 1 : 0;
      await mountInto(pane, active);
    }
    return true;
  }

  async function openBook(bookId, options = {}) {
    if (!ready) await init();
    if (!ws || bookId == null) return false;
    const key = String(bookId);
    const existing = ws.tabs.find((t) => t.bookId != null && String(t.bookId) === key);
    if (existing && !options.force) {
      return activateTab(existing.id);
    }
    const tab = Model.addTab(ws, { bookId: key, view: { page: 1, zoom: 100 } });
    render();
    ensureDocument(tab).catch(() => {});
    return activateTab(tab.id, options);
  }

  function newTab(options = {}) {
    if (!ws) return false;
    return once('new-tab', () => {
      const tab = Model.addTab(ws, { bookId: null });
      render();
      Model.setActive(ws, tab.id);
      activateTab(tab.id, { focus: options.focus !== false }).catch(() => {});
      return tab;
    });
  }

  // -------------------------------- closing -------------------------------

  async function closeTab(id, options = {}) {
    if (!ws) return false;
    const tab = Model.tab(ws, id);
    if (!tab) return false;
    const wasActive = ws.activeTabId === id;
    const index = Model.indexOf(ws, id);
    const inSplit = paneTabs[1] === id;
    const inPrimary = paneTabs[0] === id;

    if (inPrimary) capturePane(0);
    if (inSplit) capturePane(1);

    // A closed tab is a save point. A journal keeps its position inside its own
    // document, and the pane only reports that position while it is mounted, so
    // the last reading is written here rather than lost with the tab.
    if (tab.bookId != null && String(tab.bookId).startsWith('journal:') && tab.view && tab.view.page > 1) {
      try {
        await window.flipbook.journal.recentPage(String(tab.bookId).slice('journal:'.length), tab.view.page);
      } catch (_) {
        /* the document is still readable from its last saved page */
      }
    }

    Model.pushRecent(ws, tab, index);
    Model.removeTab(ws, id);
    releaseTabDocument(id, tab.bookId);

    if (inSplit) {
      paneTabs[1] = null;
      window.Reader.setSplitVisible(false);
    }
    if (inPrimary) {
      paneTabs[0] = null;
      window.Reader.unmountPane(0);
    }

    if (!ws.tabs.length) {
      render();
      window.Reader.hide();
      flushSave({ closedCleanly: true });
      return true;
    }

    if (wasActive && !options.silent) {
      const nextTab = Model.activeTab(ws);
      if (nextTab) await activateTab(nextTab.id, { focus: false });
    } else {
      render();
      scheduleSave();
    }
    return true;
  }

  function closeActive() {
    return once('close', () => {
      if (!ws || !ws.activeTabId) {
        // Nothing to close: the tab shortcut then means the window, which is
        // what every Mac app does with Command-W.
        if (window.Reader.isOpen()) window.Reader.hide();
        else window.flipbook.windowControl('close').catch(() => {});
        return false;
      }
      return closeTab(ws.activeTabId);
    });
  }

  async function closeAllTabs() {
    if (!ws) return;
    captureAllPanes();
    const tabs = ws.tabs.slice();
    for (const tab of tabs) {
      releaseTabDocument(tab.id, tab.bookId);
      Model.pushRecent(ws, tab, 0);
    }
    ws.tabs = [];
    ws.activeTabId = null;
    paneTabs[0] = null;
    paneTabs[1] = null;
    window.Reader.hide();
    render();
    flushSave({ closedCleanly: true });
  }

  async function closeOtherTabs(id) {
    const keep = Model.tab(ws, id);
    if (!keep) return;
    captureAllPanes();
    const removed = Model.closeOthers(ws, id);
    for (const tab of removed) {
      if (paneTabs[0] === tab.id) {
        paneTabs[0] = null;
        window.Reader.unmountPane(0);
      }
      if (paneTabs[1] === tab.id) {
        paneTabs[1] = null;
        window.Reader.setSplitVisible(false);
      }
      releaseTabDocument(tab.id, tab.bookId);
      Model.pushRecent(ws, tab, 0);
    }
    paneTabs[0] = id;
    render();
    await activateTab(id, { focus: false });
    scheduleSave();
  }

  async function closeTabsToRight(id) {
    const removed = Model.closeToRight(ws, id);
    for (const tab of removed) {
      if (paneTabs[0] === tab.id) {
        paneTabs[0] = null;
        window.Reader.unmountPane(0);
      }
      if (paneTabs[1] === tab.id) {
        paneTabs[1] = null;
        window.Reader.setSplitVisible(false);
      }
      releaseTabDocument(tab.id, tab.bookId);
      Model.pushRecent(ws, tab, 0);
    }
    render();
    if (!Model.tab(ws, ws.activeTabId)) await activateTab(id, { focus: false });
    else scheduleSave();
  }

  async function closeGroup(groupId) {
    const group = Model.group(ws, groupId);
    if (!group) return;
    captureAllPanes();
    const result = Model.deleteGroup(ws, groupId, { closeTabs: true });
    for (const tab of result.removed) {
      if (paneTabs[0] === tab.id) {
        paneTabs[0] = null;
        window.Reader.unmountPane(0);
      }
      if (paneTabs[1] === tab.id) {
        paneTabs[1] = null;
        window.Reader.setSplitVisible(false);
      }
      releaseTabDocument(tab.id, tab.bookId);
      Model.pushRecent(ws, tab, 0);
    }
    if (!ws.tabs.length) {
      render();
      window.Reader.hide();
      flushSave({ closedCleanly: true });
      return;
    }
    if (!Model.tab(ws, ws.activeTabId)) await activateTab(ws.tabs[0].id, { focus: false });
    else {
      render();
      scheduleSave();
    }
  }

  // -------------------------------- reopening -----------------------------

  async function reopenClosed() {
    return once('reopen', () => reopenClosedNow());
  }

  async function reopenClosedNow() {
    const entry = Model.takeRecent(ws);
    if (!entry) {
      toast('No recently closed tabs');
      return false;
    }
    const source = entry.tab;
    const tab = Model.addTab(
      ws,
      {
        bookId: source.bookId,
        title: source.title,
        color: source.color,
        pinned: source.pinned,
        view: { ...source.view },
        status: 'idle'
      },
      { index: Math.min(Math.max(0, Number(entry.index) || 0), ws.tabs.length) }
    );
    render();
    return activateTab(tab.id);
  }

  // -------------------------------- tab edits -----------------------------

  function renameTab(id, title) {
    Model.rename(ws, id, title);
    render();
    if (window.Reader.isOpen()) window.Reader.refreshPanel();
    scheduleSave();
  }

  function resetTabName(id) {
    Model.rename(ws, id, null);
    render();
    scheduleSave();
  }

  function setColor(ids, color) {
    Model.setColor(ws, ids, color);
    render();
    scheduleSave();
  }

  function setIcon(ids, icon) {
    Model.setIcon(ws, ids, icon);
    render();
    scheduleSave();
  }

  function setPinned(id, pinned) {
    Model.setPinned(ws, id, pinned);
    render();
    scheduleSave();
  }

  async function duplicateTab(id) {
    const copy = Model.duplicate(ws, id);
    if (!copy) return;
    render();
    ensureDocument(copy).catch(() => {});
    await activateTab(copy.id, { focus: false });
    scheduleSave();
  }

  function reorderTab(id, index) {
    Model.moveTab(ws, id, index);
    render();
    scheduleSave();
  }

  function assignGroup(ids, groupId) {
    Model.assignGroup(ws, ids, groupId);
    render();
    scheduleSave();
  }

  function createGroupWithTabs(ids) {
    return new Promise((resolve) => {
      if (window.FB && window.FB.prompt) {
        window.FB
          .prompt('New Group', '', { confirm: 'Create Group', placeholder: 'Group name' })
          .then((name) => {
            if (!name || !name.trim()) return resolve(null);
            const group = Model.createGroup(ws, { name: name.trim(), color: 'blue' });
            Model.assignGroup(ws, ids, group.id);
            render();
            scheduleSave();
            resolve(group);
          })
          .catch(() => resolve(null));
      } else {
        const group = Model.createGroup(ws, { name: 'New Group', color: 'blue' });
        Model.assignGroup(ws, ids, group.id);
        render();
        scheduleSave();
        resolve(group);
      }
    });
  }

  function renameGroup(id, name) {
    Model.renameGroup(ws, id, name);
    render();
    scheduleSave();
  }

  function setGroupColor(id, color) {
    Model.setGroupColor(ws, id, color);
    render();
    scheduleSave();
  }

  async function toggleGroup(id) {
    const group = Model.group(ws, id);
    if (!group) return;
    const willCollapse = !group.collapsed;
    Model.setGroupCollapsed(ws, id, willCollapse);
    render();
    // A folded group must not leave a document on screen with no tab to match.
    const shown = paneTabs[0] ? Model.tab(ws, paneTabs[0]) : null;
    const shownGroup = shown && shown.groupId ? Model.group(ws, shown.groupId) : null;
    if (willCollapse && shownGroup && shownGroup.collapsed) {
      const next = Model.activeTab(ws);
      if (next && next.id !== shown.id) await activateTab(next.id, { focus: false });
    }
    scheduleSave();
  }

  function ungroup(id) {
    Model.deleteGroup(ws, id, { closeTabs: false });
    render();
    scheduleSave();
  }

  function reorderGroup(id, index) {
    Model.moveGroup(ws, id, index);
    render();
    scheduleSave();
  }

  function moveGroupBy(id, delta) {
    const at = ws.groups.findIndex((g) => g.id === id);
    if (at === -1) return;
    reorderGroup(id, at + delta);
  }

  // -------------------------------- switching -----------------------------

  async function cycle(dir) {
    return once(`cycle:${dir > 0 ? 1 : -1}`, async () => {
      const next = Model.cycle(ws, dir);
      if (!next) return;
      await activateTab(next.id);
    });
  }

  async function selectSlot(slot) {
    return once(`slot:${slot}`, async () => {
      const next = Model.bySlot(ws, slot);
      if (!next) return;
      await activateTab(next.id);
    });
  }

  async function selectRelative(delta) {
    const list = Model.reachableTabs(ws);
    const at = list.findIndex((t) => t.id === ws.activeTabId);
    if (at === -1) return;
    const next = list[(at + delta + list.length) % list.length];
    if (next) await activateTab(next.id);
  }

  // -------------------------------- split view ----------------------------

  async function splitView(id) {
    const tab = Model.tab(ws, id) || Model.activeTab(ws);
    if (!tab || tab.bookId == null) {
      toast('Split View needs a document in the tab', { kind: 'error' });
      return false;
    }
    if (window.Reader.isSplit() && paneTabs[1] === tab.id) {
      closeSplit();
      return false;
    }
    if (!window.Reader.isOpen()) await activateTab(ws.activeTabId, { focus: false });
    capturePane(1);
    paneTabs[1] = tab.id;
    const ok = await mountInto(1, tab);
    if (ok) scheduleSave();
    return ok;
  }

  /** The menu's Split View: pair the active tab with the next open one, and
   *  close the split when it is already open. */
  async function splitWithNext() {
    if (window.Reader.isSplit()) {
      closeSplit();
      return false;
    }
    const list = Model.reachableTabs(ws);
    if (list.length < 2) {
      toast('Split View needs a second tab');
      return false;
    }
    const at = list.findIndex((t) => t.id === ws.activeTabId);
    const next = list[(at + 1 + list.length) % list.length];
    return splitView(next.id);
  }

  function closeSplit() {
    capturePane(1);
    paneTabs[1] = null;
    window.Reader.setSplitVisible(false);
    if (focusedPane === 1) {
      focusedPane = 0;
      window.Reader.focusPane(0);
    }
    scheduleSave();
  }

  // -------------------------------- spaces --------------------------------

  /**
   * Switch to another workspace.
   *
   * The live tab state of the current space is captured first, so nothing is
   * lost, and the target space's panes are mounted from its saved tabs. A space
   * visited recently keeps its parsed documents, which makes the switch a
   * re-mount rather than a re-parse; older spaces are evicted below.
   */
  async function activateSpace(id, { reload = false } = {}) {
    if (!spaces) return false;
    const target = spaceById(id);
    if (!target) return false;
    if (target.id === spaces.activeId && !reload) return true;

    captureSpace();
    spaces.activeId = target.id;
    spaces.recentIds = [target.id, ...(spaces.recentIds || []).filter((x) => x !== target.id)]
      .slice(0, Space.MAX_WORKSPACES);
    target.updatedAt = new Date().toISOString();

    ws = target.tabState;
    paneTabs[0] = target.paneTabs && target.paneTabs[0] ? target.paneTabs[0] : null;
    paneTabs[1] = target.paneTabs && target.paneTabs[1] ? target.paneTabs[1] : null;
    focusedPane = target.focusedPane === 1 ? 1 : 0;

    if (window.Reader) window.Reader.hide();
    if (bar) bar.render(ws);
    render();

    const primary = paneTabs[0] ? Model.tab(ws, paneTabs[0]) : null;
    const secondary = paneTabs[1] ? Model.tab(ws, paneTabs[1]) : null;
    if (!primary || !secondary) { paneTabs[1] = null; }
    if (primary) {
      await mountInto(0, primary);
      const container = $('reader');
      if (container) container.hidden = false;
    }
    if (paneTabs[1] && secondary) await mountInto(1, secondary);
    else if (window.Reader) window.Reader.setSplitVisible(false);

    warmOpenTabs();
    evictSpaceDocuments();
    scheduleSave({ immediate: true });
    if (window.Spaces && window.Spaces.onSpaceChanged) window.Spaces.onSpaceChanged(target);
    return true;
  }

  /** Release documents belonging to spaces outside the keep-alive window. */
  function evictSpaceDocuments() {
    if (!spaces) return;
    const keep = new Set([spaces.activeId]);
    for (const id of spaces.recentIds || []) {
      if (keep.size > SPACE_KEEP_ALIVE) break;
      if (spaceById(id)) keep.add(id);
    }
    for (const space of spaces.workspaces) {
      if (keep.has(space.id)) continue;
      const tabs = space.id === spaces.activeId ? ws.tabs : space.tabState.tabs;
      for (const tab of tabs) {
        if (tab.bookId == null || !tabDocs.has(tab.id)) continue;
        releaseTabDocument(tab.id, tab.bookId);
      }
    }
  }

  function createSpace(patch = {}) {
    if (!spaces) return null;
    const space = Space.addWorkspace(spaces, patch);
    if (!space) {
      toast(`At most ${Space.MAX_WORKSPACES} workspaces`);
      return null;
    }
    activateSpace(space.id).catch(() => {});
    return space;
  }

  function renameSpace(id, name) {
    if (!spaces) return null;
    const space = Space.renameWorkspace(spaces, id, name);
    if (space) {
      if (bar) bar.render(ws);
      scheduleSave();
    }
    return space;
  }

  function setSpaceColor(id, color) {
    if (!spaces) return null;
    const space = Space.setWorkspaceColor(spaces, id, color);
    if (space) scheduleSave();
    return space;
  }

  async function duplicateSpace(id) {
    if (!spaces) return null;
    captureSpace();
    const copy = Space.duplicateWorkspace(spaces, id || spaces.activeId);
    if (!copy) {
      toast('Could not duplicate this workspace');
      return null;
    }
    await activateSpace(copy.id);
    return copy;
  }

  async function deleteSpace(id) {
    if (!spaces) return null;
    const space = spaceById(id);
    if (!space) return null;
    if (spaces.workspaces.length <= 1) {
      toast('A window needs at least one workspace');
      return null;
    }
    if (id === spaces.activeId) captureSpace();
    const wasActive = id === spaces.activeId;
    const doomed = (space.id === spaces.activeId ? ws.tabs : space.tabState.tabs).slice();
    for (const tab of doomed) releaseTabDocument(tab.id, tab.bookId);
    const result = Space.deleteWorkspace(spaces, id);
    if (!result.ok) return null;
    // A closed workspace is recoverable: it is recorded with its tabs so the
    // history panel can offer "reopen".
    try {
      window.flipbook.history.recordEvent('workspace-closed', {
        id: space.id,
        name: space.name,
        color: space.color,
        tabCount: doomed.length,
        workspace: JSON.parse(JSON.stringify(Model.toStorage(space.tabState, { closedCleanly: true })))
      });
    } catch (_) {
      /* the undo trail is a courtesy */
    }
    if (wasActive) await activateSpace(spaces.activeId, { reload: true });
    else {
      if (bar) bar.render(ws);
      scheduleSave({ immediate: true });
    }
    return result.removed;
  }

  /** Reopen a workspace recorded by deleteSpace (payload carries its tabs). */
  async function restoreSpace(payload) {
    if (!spaces || !payload || !payload.workspace) return null;
    const space = Space.restoreWorkspace(spaces, {
      name: payload.name || 'Restored Workspace',
      color: payload.color || 'blue',
      tabState: payload.workspace
    });
    if (!space) return null;
    await activateSpace(space.id);
    return space;
  }

  /**
   * Replace the whole set of workspaces from a saved state (a snapshot, or a
   * payload the user restored from the history panel).
   *
   * Documents belonging to the replacing set are released first: their tabs are
   * about to stop existing, and keeping parsed pages for tabs nobody can reach
   * is how a memory budget quietly becomes a leak.
   */
  async function restoreSpaces(state) {
    if (!state) return false;
    const next = Space.normalize(state);
    if (!next.workspaces.length) return false;
    captureAllPanes();
    if (spaces) {
      for (const space of spaces.workspaces) {
        for (const tab of space.tabState.tabs) releaseTabDocument(tab.id, tab.bookId);
      }
    }
    spaces = next;
    const space = Space.active(spaces);
    ws = space.tabState;
    paneTabs[0] = space.paneTabs && space.paneTabs[0] ? space.paneTabs[0] : null;
    paneTabs[1] = space.paneTabs && space.paneTabs[1] ? space.paneTabs[1] : null;
    focusedPane = space.focusedPane === 1 ? 1 : 0;
    if (paneTabs[0] && !Model.tab(ws, paneTabs[0])) paneTabs[0] = null;
    if (paneTabs[1] && !Model.tab(ws, paneTabs[1])) paneTabs[1] = null;
    if (bar) bar.render(ws);
    render();
    const primary = paneTabs[0] ? Model.tab(ws, paneTabs[0]) : Model.activeTab(ws);
    if (primary) await activateTab(primary.id, { focus: false });
    if (paneTabs[1]) {
      const second = Model.tab(ws, paneTabs[1]);
      if (second) await mountInto(1, second);
    }
    scheduleSave({ immediate: true });
    if (window.Spaces && window.Spaces.onSpaceChanged) window.Spaces.onSpaceChanged(space);
    return true;
  }

  function moveSpace(id, toIndex) {
    if (!spaces) return false;
    const ok = Space.moveWorkspace(spaces, id, toIndex);
    if (ok) scheduleSave();
    return ok;
  }

  /** Move a tab into another workspace and focus it there. */
  async function moveTabToSpace(tabId, targetSpaceId) {
    if (!spaces) return null;
    const source = Space.tabWorkspace(spaces, tabId);
    const target = spaceById(targetSpaceId);
    if (!source || !target || source.id === target.id) return null;
    if (source.id === spaces.activeId) captureSpace();
    const old = Model.tab(source.tabState, tabId);
    const moved = Space.moveTabToWorkspace(spaces, tabId, target.id);
    if (!moved) return null;
    if (old) releaseTabDocument(tabId, old.bookId);
    if (source.id === spaces.activeId) {
      // The pane that held it is now empty.
      const pane = paneTabs.indexOf(tabId);
      if (pane >= 0) {
        paneTabs[pane] = null;
        if (pane === 1 && window.Reader) window.Reader.setSplitVisible(false);
        if (pane === 0 && window.Reader) window.Reader.unmountPane(0);
      }
      render();
      const next = Model.activeTab(ws);
      if (next) await activateTab(next.id, { focus: false });
    }
    if (target.id === spaces.activeId) {
      render();
      await activateTab(moved.id, { focus: false });
    }
    scheduleSave({ immediate: true });
    return moved;
  }

  async function openBookInSpace(bookId, spaceId, options = {}) {
    if (spaceId && spaceId !== spaces.activeId) await activateSpace(spaceId);
    return openBook(bookId, options);
  }

  function addBooksToSpace(bookIds, spaceId, books = []) {
    if (!spaces) return { added: 0, missing: true };
    const target = spaceById(spaceId);
    if (!target) return { added: 0, missing: true };
    if (target.id === spaces.activeId) captureSpace();
    const tabState = target.id === spaces.activeId ? ws : target.tabState;
    const existing = new Set(tabState.tabs.filter((tab) => tab.bookId != null).map((tab) => String(tab.bookId)));
    const titles = new Map((Array.isArray(books) ? books : []).map((book) => [String(book.id), book.title || '']));
    let added = 0;
    for (const rawId of Array.isArray(bookIds) ? bookIds : []) {
      if (rawId == null || existing.has(String(rawId))) continue;
      Model.addTab(tabState, { bookId: String(rawId), title: titles.get(String(rawId)) || '' });
      existing.add(String(rawId));
      added++;
    }
    if (added) {
      target.updatedAt = new Date().toISOString();
      if (target.id === spaces.activeId) {
        render();
        if (window.Spaces && window.Spaces.refresh) window.Spaces.refresh();
      }
      scheduleSave({ immediate: true });
    }
    return { added, duplicate: Math.max(0, (Array.isArray(bookIds) ? bookIds.length : 0) - added) };
  }

  function spacesList() {
    if (!spaces) return [];
    captureSpace();
    return spaces.workspaces.map((space) => ({
      id: space.id,
      name: space.name,
      color: space.color,
      icon: space.icon,
      active: space.id === spaces.activeId,
      tabCount: space.tabState.tabs.filter((t) => t.bookId != null).length,
      groupCount: space.tabState.groups.length,
      panels: space.panels,
      updatedAt: space.updatedAt
    }));
  }

  /**
   * The right-hand panel a space currently has open. Panels are remembered per
   * workspace, so returning to a space returns to the notes you were writing.
   */
  function getPanel(spaceId = null) {
    const space = spaceId ? spaceById(spaceId) : activeSpace();
    return space && space.panels ? space.panels.right || null : null;
  }

  function setPanel(kind, options = {}) {
    if (!spaces) return null;
    const space = activeSpace();
    if (!space) return null;
    space.panels = space.panels || { right: null, rightWidth: 360 };
    space.panels.right = kind || null;
    if (typeof options.width === 'number') space.panels.rightWidth = options.width;
    space.updatedAt = new Date().toISOString();
    scheduleSave();
    return space.panels;
  }

  function spaceOverview() {
    if (!spaces) return [];
    captureSpace();
    return Space.overviewRows(spaces);
  }

  function unloadedTabs() {
    // Tabs whose pane was torn down to reclaim memory but which are still open.
    if (!ws) return [];
    return ws.tabs.filter((tab) => tab.status === 'ready' && !tabDocs.has(tab.id));
  }

  function onPaneFocused(index) {
    focusedPane = index;
    const tabId = paneTabs[index];
    if (!tabId) return;
    if (ws.activeTabId !== tabId) {
      capturePane(index === 0 ? 1 : 0);
      Model.setActive(ws, tabId);
      render();
      scheduleSave();
    }
  }

  function onPaneState(index, state) {
    const tabId = paneTabs[index];
    if (!tabId || !state) return;
    Model.setView(ws, tabId, state);
    scheduleSave();
  }

  // ------------------------------- workspace ------------------------------

  function saveWorkspace() {
    if (!persistSession) return Promise.resolve(null);
    scheduleSave({ immediate: true });
    return window.flipbook.session
      .snapshot(Model.toStorage(ws, { closedCleanly: true }), 'manual')
      .then((result) => {
        toast('Workspace saved');
        return result;
      })
      .catch((err) => {
        toast('Could not save the workspace: ' + err.message, { kind: 'error' });
        return null;
      });
  }

  function restoreSession() {
    return (async () => {
      if (!persistSession) return false;
      const saved = await window.flipbook.session.load();
      const hasTabs = saved && (Array.isArray(saved.tabs) || Array.isArray(saved.spaces));
      if (!hasTabs) {
        toast('There is no saved session to restore');
        return false;
      }
      await disposeOpenTabs();
      spaces = Space.normalize(saved);
      const space = Space.active(spaces);
      ws = space.tabState;
      paneTabs[0] = space.paneTabs && space.paneTabs[0] ? space.paneTabs[0] : null;
      paneTabs[1] = space.paneTabs && space.paneTabs[1] ? space.paneTabs[1] : null;
      focusedPane = space.focusedPane === 1 ? 1 : 0;
      render();
      warmOpenTabs();
      const active = Model.activeTab(ws);
      if (active) await activateTab(active.id, { focus: false });
      if (paneTabs[1]) {
        const second = Model.tab(ws, paneTabs[1]);
        if (second) await mountInto(1, second);
      }
      scheduleSave();
      if (window.Spaces && window.Spaces.onSpaceChanged) window.Spaces.onSpaceChanged(space);
      toast('Session restored');
      return true;
    })();
  }

  async function disposeOpenTabs() {
    captureAllPanes();
    const every = [];
    if (spaces) {
      for (const space of spaces.workspaces) every.push(...(space.id === spaces.activeId ? ws.tabs.slice() : space.tabState.tabs));
    } else if (ws) {
      every.push(...ws.tabs);
    }
    for (const tab of every) releaseTabDocument(tab.id, tab.bookId);
    paneTabs[0] = null;
    paneTabs[1] = null;
    window.Reader.hide();
  }

  function goToLibrary() {
    captureAllPanes();
    scheduleSave({ immediate: true });
    window.Reader.hide();
    render();
  }

  // ------------------------------ annotations -----------------------------

  /** A tab that has just changed annotations shows a dot until the write has
   *  landed, so "did that save?" never has to be guessed. */
  function markUnsaved(bookId, dirty = true) {
    if (!ws || bookId == null) return;
    const key = String(bookId);
    for (const tab of ws.tabs) {
      if (tab.bookId == null || String(tab.bookId) !== key) continue;
      tab.dirty = Boolean(dirty);
    }
    render();
  }

  // -------------------------------- chrome --------------------------------

  function tabInfo(id) {
    const meta = tabMeta.get(String(id)) || {};
    const tab = ws ? Model.tab(ws, id) : null;
    return { bookTitle: meta.bookTitle || null, cloud: Boolean(meta.cloud), bookId: tab ? tab.bookId : null };
  }

  function titleForPane(index) {
    const tabId = paneTabs[index];
    const tab = tabId ? Model.tab(ws, tabId) : null;
    if (!tab) return 'New Tab';
    return Model.displayTitle(tab, tabInfo(tab.id).bookTitle);
  }

  function titleForActive() {
    return titleForPane(focusedPane);
  }

  // --------------------------------- boot ---------------------------------

  async function init({ restoreSession: shouldRestore = true, persistSession: shouldPersist = true, mountRestored = true } = {}) {
    if (initPromise) return initPromise;
    if (ready) return true;
    persistSession = shouldPersist;
    sessionLoadFailed = false;
    initPromise = (async () => {
      const root = $('readerTabBar');
      if (!root) return false;
      spaces = Space.createState({ open: false, workspace: { name: 'Research' } });
      ws = Space.active(spaces).tabState;
      bar = new window.TabBar(root, window.__tabManagerApi);
      ready = true;

      let saved = null;
      if (shouldRestore && persistSession) {
        try {
          saved = await window.flipbook.session.load();
          if (saved && saved.loadFailed) {
            sessionLoadFailed = true;
            saved = null;
          }
        } catch (_) {
          sessionLoadFailed = true;
          saved = null;
        }
      }

      let restored = null;
      if (saved) {
        try {
          // Normalizing lifts a Phase-1/2 session (a bare tab array) into one space.
          restored = Space.normalize(saved);
        } catch (_) {
          sessionLoadFailed = true;
        }
      }

      if (restored) {
        spaces = restored;
        const space = Space.active(spaces);
        ws = space.tabState;
        paneTabs[0] = space.paneTabs && space.paneTabs[0] ? space.paneTabs[0] : null;
        paneTabs[1] = space.paneTabs && space.paneTabs[1] ? space.paneTabs[1] : null;
        focusedPane = space.focusedPane === 1 ? 1 : 0;
        if (paneTabs[1] && !Model.tab(ws, paneTabs[1])) paneTabs[1] = null;
        if (paneTabs[0] && !Model.tab(ws, paneTabs[0])) paneTabs[0] = null;
        bar.render(ws);
        lastSignature = saveSignature();
        syncMenu();
        if (ws.tabs.length && mountRestored) {
          warmOpenTabs();
          const active = Model.activeTab(ws);
          restoring = true;
          const ok = active ? await activateTab(active.id, { focus: false }) : false;
          if (ok && paneTabs[1]) {
            const second = Model.tab(ws, paneTabs[1]);
            if (second) await mountInto(1, second);
          }
          restoring = false;
          if (!ok && ws.tabs.length) {
            // The remembered document is gone. Keep the strip, drop the tab that
            // cannot be shown, and say so once instead of failing silently.
            await closeTab(active ? active.id : ws.tabs[0].id, { silent: true });
          }
          if (saved.closedCleanly === false) {
            toast('Restored your workspace after an unexpected quit');
          }
        }
        if (window.Spaces && window.Spaces.onSpaceChanged) window.Spaces.onSpaceChanged(space);
      } else {
        bar.render(ws);
        if (sessionLoadFailed) {
          toast('The saved workspace could not be restored. It was left untouched until you open a tab.', { kind: 'error' });
        }
      }

      window.addEventListener('pagehide', () => flushSave({ closedCleanly: true }));
      window.addEventListener('beforeunload', () => flushSave({ closedCleanly: true }));
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushSave({ closedCleanly: false });
      });
      return true;
    })();
    return initPromise;
  }

  // ------------------------------- shortcuts ------------------------------

  // The application menu already owns Command-T/W/1…9, Command-Shift-T and the
  // Command-Option arrow pair. Handling them here as well keeps the shortcuts
  // working when the reader is reached without a menu (tests, deep links), and
  // `once()` collapses the duplicate delivery.
  document.addEventListener(
    'keydown',
    (e) => {
      const meta = e.metaKey || e.ctrlKey;
      if (!meta) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      const key = String(e.key || '').toLowerCase();

      if (key === 't' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        newTab();
        return;
      }
      if (key === 't' && e.shiftKey) {
        e.preventDefault();
        reopenClosed();
        return;
      }
      if (key === 'w' && !e.shiftKey) {
        e.preventDefault();
        closeActive();
        return;
      }
      if (/^[1-9]$/.test(key) && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        selectSlot(Number(key));
        return;
      }
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        cycle(e.key === 'ArrowRight' ? 1 : -1);
      }
    },
    true
  );

  // The API the bar (and everything else) calls.
  const api = {
    init,
    get workspace() {
      return ws;
    },
    get activeTabId() {
      return ws ? ws.activeTabId : null;
    },
    get dirtySignature() {
      return saveSignature();
    },
    openBook,
    openJournal,
    setViewMode,
    setFlipSpeed,
    reloadDocument,
    newTab,
    activateTab,
    activate,
    closeTab,
    closeActive,
    closeAllTabs,
    closeOtherTabs,
    closeTabsToRight,
    closeGroup,
    reopenClosed,
    renameTab,
    resetTabName,
    setColor,
    setIcon,
    setPinned,
    duplicateTab,
    reorderTab,
    assignGroup,
    createGroupWithTabs,
    renameGroup,
    setGroupColor,
    toggleGroup,
    ungroup,
    reorderGroup,
    moveGroupBy,
    cycle,
    selectSlot,
    selectRelative,
    splitView,
    splitWithNext,
    closeSplit,
    saveWorkspace,
    restoreSession,
    // Workspaces (spaces). The live tab engine is unchanged; this is the layer
    // above it that owns the set of sessions in the window.
    spaces: spacesList,
    get spacesState() {
      return spaces;
    },
    activateSpace,
    createSpace,
    renameSpace,
    setSpaceColor,
    duplicateSpace,
    deleteSpace,
    restoreSpace,
    restoreSpaces,
    sessionPayload,
    moveSpace,
    moveTabToSpace,
    openBookInSpace,
    addBooksToSpace,
    spaceOverview,
    getPanel,
    setPanel,
    captureSpace,
    goToLibrary,
    markUnsaved,
    tabInfo,
    titleForPane,
    titleForActive,
    onPaneFocused,
    onPaneState,
    flushSave,
    scheduleSave,
    render,
    // Introspection used by the test harness and the diagnostics panel.
    stats: () => ({
      tabs: ws ? ws.tabs.length : 0,
      groups: ws ? ws.groups.length : 0,
      active: ws ? ws.activeTabId : null,
      panes: [paneTabs[0], paneTabs[1]],
      documents: window.DocumentRegistry ? window.DocumentRegistry.stats() : null
    })
  };

  window.__tabManagerApi = api;
  window.TabManager = api;
})();