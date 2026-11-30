/* ============================================================================
   Application state and routing.
   One store, one source of truth, explicit subscriptions. Views read from here
   and re-render; nothing pokes at another view's DOM.
   ========================================================================== */
(() => {
  const listeners = new Set();

  const state = {
    view: 'home', // home | all | reading | favorites | collection | folder | category | tag | research
    collectionId: null,
    allBooksCollectionId: null,
    categoryId: null,
    categoryPath: [],
    tagName: null,
    folderId: null,          // root folder entry being browsed
    folderStack: [],         // trail of resolved folder listings, newest last
    folderListing: null,     // the listing currently displayed
    // Research is one section with its own sub-navigation. Keeping it in the
    // store (rather than inside the view module) means back/forward, a reload
    // of the window and the sidebar highlight all agree on where the reader is.
    researchView: 'discover', // discover | search | categories | latest | popular | saved | history | downloads | paper
    researchId: null,         // arXiv id when a paper's detail page is open
    researchCategory: null,   // archive/category the reader is browsing
    discoveryView: 'discover', // discover | explore | queue | topics | recent
    discoveryId: null,        // canonical key when a discovery detail is open
    // Learn is one section with four surfaces. The surface and its id live in
    // the store so back/forward, a restored session and the sidebar highlight
    // all agree on which course or folder the reader is standing in.
    learnSurface: 'home',     // home | folder | course | category
    learnFolderId: null,
    learnCourseId: null,
    learnCategoryId: null,
    academyCourseId: null,
    academyLessonId: null,
    shelf: localStorage.getItem('flipbook.shelf') || 'all',
    authorName: null,
    layout: localStorage.getItem('flipbook.layout') || 'grid',
    // Which reading list the home page is showing. It survives a relaunch for
    // the same reason the layout does: it is a standing preference about how
    // the library opens, not a transient click.
    shelf: localStorage.getItem('flipbook.shelf') || 'all',
    sort: localStorage.getItem('flipbook.sort') || 'created_at',
    sortOrder: localStorage.getItem('flipbook.sortOrder') || 'desc',
    filter: localStorage.getItem('flipbook.filter') || 'all',
    searchFilters: {}, // { category, subcategory, tag, fileType, storage, readingStatus, recentlyOpened, subject }
    searchResultsMeta: null, // { tookMs, total, filters, query }
    query: '',
    books: [],
    home: null,
    collections: [],
    categoryTree: [],
    tags: [],
    expandedCategories: (() => {
      try {
        const raw = localStorage.getItem('flipbook.expandedCategories');
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    })(),
    // bookId -> { state, canRemove, canDelete, ... } from the main process.
    // The one place the UI learns whether a book's file is here, in the cloud,
    // cached offline, or gone missing.
    fileStates: {},
    folders: [],             // registered folder entries shown in the sidebar
    selectionId: null,
    inspectorOpen: false,
    sidebarVisible: localStorage.getItem('flipbook.sidebar') !== 'hidden'
  };

  function emit() {
    for (const fn of listeners) fn(state);
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function set(patch) {
    Object.assign(state, patch);
    emit();
  }

  // ------------------------------- persistence ----------------------------

  function persist(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (err) {
      /* storage full or unavailable: the setting is still applied in memory */
    }
  }

  function setShelf(shelf) {
    persist('flipbook.shelf', shelf);
    set({ shelf });
  }

  function setLayout(layout) {
    persist('flipbook.layout', layout);
    set({ layout });
  }

  function setSort(sort, order = null) {
    persist('flipbook.sort', sort);
    const patch = { sort };
    if (order != null) {
      persist('flipbook.sortOrder', order);
      patch.sortOrder = order;
    }
    set(patch);
  }

  function setSortOrder(sortOrder) {
    persist('flipbook.sortOrder', sortOrder);
    set({ sortOrder });
  }

  function toggleSortOrder() {
    const next = state.sortOrder === 'asc' ? 'desc' : 'asc';
    setSortOrder(next);
  }

  function setFilter(filter) {
    persist('flipbook.filter', filter);
    set({ filter });
  }

  function setAllBooksCollection(collectionId) {
    set({ allBooksCollectionId: collectionId == null ? null : collectionId });
  }

  /** Which reading list the home page shows. The view repaints itself. */
  function setShelf(shelf) {
    persist('flipbook.shelf', shelf);
    set({ shelf });
  }

  function setSearchFilters(patch) {
    const updated = Object.assign({}, state.searchFilters, patch);
    for (const k of Object.keys(updated)) {
      if (updated[k] === null || updated[k] === undefined || updated[k] === '' || updated[k] === 'all') {
        delete updated[k];
      }
    }
    set({ searchFilters: updated });
  }

  function clearSearchFilters() {
    set({ searchFilters: {} });
  }

  function toggleSidebar(force) {
    const next = force === undefined ? !state.sidebarVisible : force;
    persist('flipbook.sidebar', next ? 'shown' : 'hidden');
    set({ sidebarVisible: next });
  }

  // -------------------------------- selection -----------------------------

  function select(id, openInspector = true) {
    set({ selectionId: id, inspectorOpen: openInspector && id != null });
  }

  function closeInspector() {
    set({ inspectorOpen: false });
  }

  function selectedBook() {
    if (state.selectionId == null) return null;
    const home = state.home || { inProgress: [], recent: [], added: [], favorites: [] };
    return (
      state.books.find((b) => b.id === state.selectionId) ||
      [...(home.inProgress || []), ...(home.recent || []), ...(home.added || []), ...(home.favorites || [])].find(
        (b) => b.id === state.selectionId
      ) ||
      null
    );
  }

  // ------------------------------ file states -----------------------------

  /** Remember what each visible book's bytes are, so views can render badges. */
  function setFileStates(patch) {
    set({ fileStates: { ...state.fileStates, ...patch } });
  }

  function fileStateOf(bookOrId) {
    const id = typeof bookOrId === 'object' && bookOrId ? bookOrId.id : bookOrId;
    return state.fileStates[id] || null;
  }

  // -------------------------------- navigation ----------------------------

  // Browser-style history so back and forward behave the way they do in
  // Finder: entering a subfolder pushes, going back pops to the exact listing
  // you came from rather than recomputing it.
  const backStack = [];
  const forwardStack = [];

  /** Snapshot the parts of state a back/forward jump must restore. */
  function snapshot() {
    return {
      view: state.view,
      collectionId: state.collectionId,
      allBooksCollectionId: state.allBooksCollectionId,
      categoryId: state.categoryId,
      categoryPath: state.categoryPath.slice(),
      tagName: state.tagName,
      folderId: state.folderId,
      folderStack: state.folderStack.slice(),
      folderListing: state.folderListing,
      researchView: state.researchView,
      researchId: state.researchId,
      researchCategory: state.researchCategory,
      discoveryView: state.discoveryView,
      discoveryId: state.discoveryId,
      learnSurface: state.learnSurface,
      learnFolderId: state.learnFolderId,
      learnCourseId: state.learnCourseId,
      learnCategoryId: state.learnCategoryId,
      academyCourseId: state.academyCourseId,
      academyLessonId: state.academyLessonId,
      authorName: state.authorName,
      query: state.query,
      searchFilters: Object.assign({}, state.searchFilters)
    };
  }

  function normalizeView(view) {
    return view === 'academy' ? 'corsoe' : view;
  }

  function restore(snap) {
    const next = snap && snap.view === 'academy' ? { ...snap, view: 'corsoe' } : snap;
    set({ ...next, selectionId: null, inspectorOpen: false });
  }

  function navigate(view, opts = {}) {
    const snap = snapshot();
    // Any deliberate navigation invalidates the forward trail.
    backStack.push(snap);
    if (backStack.length > 60) backStack.shift();
    forwardStack.length = 0;

    set({
      view: normalizeView(view),
      collectionId: opts.collectionId ?? null,
      allBooksCollectionId: opts.allBooksCollectionId ?? null,
      categoryId: opts.categoryId ?? null,
      categoryPath: opts.categoryPath ?? [],
      tagName: opts.tagName ?? null,
      folderId: opts.folderId ?? null,
      folderStack: opts.folderStack ?? [],
      folderListing: opts.folderListing ?? null,
      researchView: opts.researchView ?? 'discover',
      researchId: opts.researchId ?? null,
      researchCategory: opts.researchCategory ?? null,
      discoveryView: opts.discoveryView ?? 'discover',
      discoveryId: opts.discoveryId ?? null,
      learnSurface: opts.learnSurface ?? 'home',
      learnFolderId: opts.learnFolderId ?? null,
      learnCourseId: opts.learnCourseId ?? null,
      learnCategoryId: opts.learnCategoryId ?? null,
      academyCourseId: opts.academyCourseId ?? null,
      academyLessonId: opts.academyLessonId ?? null,
      authorName: opts.authorName ?? null,
      query: opts.query ?? '',
      selectionId: null,
      inspectorOpen: false
    });
  }

  /** Push a folder listing onto the current browsing session. */
  function enterFolder(listing, { reset = false } = {}) {
    const snap = snapshot();
    backStack.push(snap);
    if (backStack.length > 60) backStack.shift();
    forwardStack.length = 0;
    const sameRoot = !reset && state.view === 'folder' && state.folderId != null && state.folderId === (listing.folderId ?? state.folderId);
    const newStack = sameRoot ? [...state.folderStack, listing] : [listing];
    set({
      view: 'folder',
      folderId: listing.folderId ?? state.folderId,
      folderStack: newStack,
      folderListing: listing,
      selectionId: null,
      inspectorOpen: false
    });
  }

  /**
   * Jump to a depth in the folder trail (a breadcrumb click).
   * Depth 0 is the root entry, so `goToTrailDepth(0)` shows the root listing.
   */
  function goToTrailDepth(depth) {
    const stack = state.folderStack.slice(0, depth + 1);
    if (!stack.length) return false;
    const snap = snapshot();
    backStack.push(snap);
    forwardStack.length = 0;
    set({
      view: 'folder',
      folderStack: stack,
      folderListing: stack[stack.length - 1],
      selectionId: null,
      inspectorOpen: false
    });
    return true;
  }

  function canGoBack() {
    return backStack.length > 0;
  }

  function canGoForward() {
    return forwardStack.length > 0;
  }

  function goBack() {
    if (!backStack.length) return false;
    forwardStack.push(snapshot());
    restore(backStack.pop());
    return true;
  }

  function goForward() {
    if (!forwardStack.length) return false;
    backStack.push(snapshot());
    restore(forwardStack.pop());
    return true;
  }

  // -------------------------------- filtering -----------------------------

  /** Client-side filter over an already-loaded list. Kept pure so views and the
   *  export path can share it. */
  function applyFilter(books) {
    if (state.filter === 'all') return books;
    if (state.filter === 'favorites') return books.filter((b) => b.is_favorite);
    if (state.filter === 'unread') return books.filter((b) => !b.last_opened_at);
    if (state.filter === 'inprogress') return books.filter((b) => b.last_opened_at && !isFinished(b));
    if (state.filter === 'finished') return books.filter(isFinished);
    return books;
  }

  function isFinished(book) {
    if (!book.page_count || !book.last_page) return false;
    return book.last_page >= book.page_count;
  }

  function toggleCategoryExpanded(catId) {
    const next = !isCategoryExpanded(catId);
    setCategoryExpanded(catId, next);
  }

  function setCategoryExpanded(catId, expanded) {
    const map = { ...state.expandedCategories, [String(catId)]: Boolean(expanded) };
    try {
      localStorage.setItem('flipbook.expandedCategories', JSON.stringify(map));
    } catch (_) {}
    set({ expandedCategories: map });
  }

  function isCategoryExpanded(catId) {
    return Boolean(state.expandedCategories[String(catId)]);
  }

  window.Store = {
    state,
    subscribe,
    set,
    emit,
    setLayout,
    setShelf,
    setSort,
    setSortOrder,
    toggleSortOrder,
    setFilter,
    setAllBooksCollection,
    setShelf,
    toggleSidebar,
    select,
    closeInspector,
    selectedBook,
    setFileStates,
    fileStateOf,
    navigate,
    /** Move within the Research section, keeping one history entry per move. */
    openResearch(view, opts = {}) {
      navigate('research', {
        researchView: view,
        researchId: opts.id ?? null,
        researchCategory: opts.category ?? null
      });
    },
    /** Move within the Research Discovery section (own surfaces, own state). */
    openDiscovery(view, opts = {}) {
      navigate('discovery', {
        discoveryView: view || 'discover',
        discoveryId: opts.id ?? null
      });
    },
    /** Navigate to Corsoe (aliased as Academy), optionally opening a specific course/lesson. */
    openAcademy(courseId = null, lessonId = null) {
      const isCorsoeWin = new URLSearchParams(window.location.search).get('window') === 'corsoe';
      if (!isCorsoeWin && window.flipbook && typeof window.flipbook.openCorsoeWindow === 'function') {
        window.flipbook.openCorsoeWindow({ courseId: courseId ?? null, lessonId: lessonId ?? null });
        return;
      }
      navigate('corsoe', {
        academyCourseId: courseId ?? null,
        academyLessonId: lessonId ?? null
      });
    },
    openCorsoe(courseId = null, lessonId = null) {
      const isCorsoeWin = new URLSearchParams(window.location.search).get('window') === 'corsoe';
      if (!isCorsoeWin && window.flipbook && typeof window.flipbook.openCorsoeWindow === 'function') {
        window.flipbook.openCorsoeWindow({ courseId: courseId ?? null, lessonId: lessonId ?? null });
        return;
      }
      navigate('corsoe', {
        academyCourseId: courseId ?? null,
        academyLessonId: lessonId ?? null
      });
    },
    enterFolder,
    goToTrailDepth,
    goBack,
    goForward,
    canGoBack,
    canGoForward,
    applyFilter,
    setSearchFilters,
    clearSearchFilters,
    isFinished,
    toggleCategoryExpanded,
    setCategoryExpanded,
    isCategoryExpanded
  };
})();
