/* ============================================================================
   Application state and routing.
   One store, one source of truth, explicit subscriptions. Views read from here
   and re-render; nothing pokes at another view's DOM.
   ========================================================================== */
(() => {
  const listeners = new Set();

  const state = {
    view: 'home', // home | all | reading | favorites | collection | folder
    collectionId: null,
    folderId: null,          // root folder entry being browsed
    folderStack: [],         // trail of resolved folder listings, newest last
    folderListing: null,     // the listing currently displayed
    authorName: null,
    layout: localStorage.getItem('flipbook.layout') || 'grid',
    sort: localStorage.getItem('flipbook.sort') || 'created_at',
    filter: localStorage.getItem('flipbook.filter') || 'all',
    query: '',
    books: [],
    home: null,
    collections: [],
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

  function setLayout(layout) {
    persist('flipbook.layout', layout);
    set({ layout });
  }

  function setSort(sort) {
    persist('flipbook.sort', sort);
    set({ sort });
  }

  function setFilter(filter) {
    persist('flipbook.filter', filter);
    set({ filter });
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
      folderId: state.folderId,
      folderStack: state.folderStack.slice(),
      folderListing: state.folderListing,
      authorName: state.authorName,
      query: state.query
    };
  }

  function restore(snap) {
    set({ ...snap, selectionId: null, inspectorOpen: false });
  }

  function navigate(view, opts = {}) {
    const snap = snapshot();
    // Any deliberate navigation invalidates the forward trail.
    backStack.push(snap);
    if (backStack.length > 60) backStack.shift();
    forwardStack.length = 0;

    set({
      view,
      collectionId: opts.collectionId ?? null,
      folderId: opts.folderId ?? null,
      folderStack: opts.folderStack ?? [],
      folderListing: opts.folderListing ?? null,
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

  window.Store = {
    state,
    subscribe,
    set,
    emit,
    setLayout,
    setSort,
    setFilter,
    toggleSidebar,
    select,
    closeInspector,
    selectedBook,
    setFileStates,
    fileStateOf,
    navigate,
    enterFolder,
    goToTrailDepth,
    goBack,
    goForward,
    canGoBack,
    canGoForward,
    applyFilter,
    isFinished
  };
})();
