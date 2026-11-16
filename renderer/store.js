/* ============================================================================
   Application state and routing.
   One store, one source of truth, explicit subscriptions. Views read from here
   and re-render; nothing pokes at another view's DOM.
   ========================================================================== */
(() => {
  const listeners = new Set();

  const state = {
    view: 'home', // home | all | reading | favorites | collection | author
    collectionId: null,
    authorName: null,
    layout: localStorage.getItem('flipbook.layout') || 'grid',
    sort: localStorage.getItem('flipbook.sort') || 'created_at',
    filter: localStorage.getItem('flipbook.filter') || 'all',
    query: '',
    books: [],
    home: null,
    collections: [],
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
    return (
      state.books.find((b) => b.id === state.selectionId) ||
      (state.home ? [...state.home.inProgress, ...state.home.recent, ...state.home.added].find((b) => b.id === state.selectionId) : null) ||
      null
    );
  }

  // -------------------------------- navigation ----------------------------

  function navigate(view, opts = {}) {
    set({
      view,
      collectionId: opts.collectionId ?? null,
      authorName: opts.authorName ?? null,
      query: '',
      selectionId: null,
      inspectorOpen: false
    });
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
    navigate,
    applyFilter,
    isFinished
  };
})();
