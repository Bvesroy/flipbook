/* ============================================================================
   Library Explorer — view state.

   Pure functions over one plain object. The shell owns the object, the views
   read it, and nothing here touches the DOM or the bridge.

   Selection is stored as ids rather than elements on purpose: a re-render
   replaces every card, and a selection that lived on the elements would be lost
   every time the user typed a letter into the search field.
   ========================================================================== */
(() => {
  const STORAGE_KEY = 'flipbook.explorer';

  function readPersisted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  const persisted = readPersisted();

  /**
   * A folder drill-down is remembered as a node key, not a path: a registered
   * Drive folder has no path and a directory does, and both are nodes of the
   * same tree.
   */
  function readFolderKey(persisted) {
    const value = persisted && persisted.folderKey;
    return typeof value === 'string' && (value.startsWith('dir:') || value.startsWith('link:')) ? value : null;
  }

  /** The defaults for a fresh window, remembering only presentation choices. */
  function create(overrides = {}) {
    return {
      scope: ['offline', 'cloud', 'all'].includes(persisted.scope) ? persisted.scope : 'offline',
      mode: ['grid', 'list', 'folders', 'categories', 'graph', 'timeline'].includes(persisted.mode)
        ? persisted.mode
        : 'grid',
      sort: typeof persisted.sort === 'string' ? persisted.sort : 'added',
      order: persisted.order === 'asc' ? 'asc' : 'desc',
      query: '',
      filters: {},
      selection: [],
      anchorId: null,
      folderPath: null,
      folderKey: readFolderKey(persisted),
      smartCollectionId: null,
      limit: 500,
      ...overrides
    };
  }

  function persist(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        scope: state.scope,
        mode: state.mode,
        sort: state.sort,
        order: state.order,
        folderKey: readFolderKey(state)
      }));
    } catch (_) {
      /* a full quota costs the remembered view, not the current one */
    }
  }

  function patch(state, changes) {
    const next = { ...state, ...changes };
    if (changes && ('scope' in changes || 'mode' in changes || 'sort' in changes || 'order' in changes)) {
      persist(next);
    }
    return next;
  }

  /**
   * Select a document.
   *
   * `additive` toggles (Command/Control click), `range` selects from the anchor
   * to this row (Shift click), and a plain click replaces the selection. The
   * anchor only moves on a plain click, which is what makes a shift range behave
   * the way it does in Finder: it grows from where you last clicked.
   */
  function select(state, id, { rows = [], additive = false, range = false } = {}) {
    const numeric = Number(id);
    if (!Number.isFinite(numeric)) return state;
    const current = new Set(state.selection || []);

    if (range && state.anchorId != null && rows.length) {
      const order = rows.map((row) => Number(row.id));
      const from = order.indexOf(Number(state.anchorId));
      const to = order.indexOf(numeric);
      if (from !== -1 && to !== -1) {
        const [start, end] = from <= to ? [from, to] : [to, from];
        return { ...state, selection: order.slice(start, end + 1) };
      }
    }

    if (additive) {
      if (current.has(numeric)) current.delete(numeric);
      else current.add(numeric);
      return { ...state, selection: [...current], anchorId: numeric };
    }

    return { ...state, selection: [numeric], anchorId: numeric };
  }

  function clearSelection(state) {
    return { ...state, selection: [], anchorId: null };
  }

  function selectAll(state, rows = []) {
    return {
      ...state,
      selection: rows.map((row) => Number(row.id)).filter((id) => Number.isFinite(id)),
      anchorId: rows.length ? Number(rows[0].id) : state.anchorId
    };
  }

  function isSelected(state, id) {
    return (state.selection || []).includes(Number(id));
  }

  /** Drop ids that are no longer in the result set, so the bar cannot lie. */
  function reconcile(state, rows = []) {
    if (!state.selection || !state.selection.length) return state;
    const present = new Set(rows.map((row) => Number(row.id)));
    const kept = state.selection.filter((id) => present.has(Number(id)));
    if (kept.length === state.selection.length) return state;
    return { ...state, selection: kept };
  }

  function setFilter(state, patch) {
    const filters = { ...state.filters, ...patch };
    for (const [key, value] of Object.entries(filters)) {
      if (value == null || value === '' || value === 'all') delete filters[key];
    }
    return { ...state, filters, selection: [], anchorId: null, limit: 500 };
  }

  function toggleFilter(state, key, value) {
    const current = state.filters && state.filters[key];
    return setFilter(state, { [key]: current === value ? null : value });
  }

  function clearFilters(state) {
    return { ...state, filters: {}, smartCollectionId: null, selection: [], anchorId: null, limit: 500 };
  }

  function activeFilterCount(state) {
    const filters = (state && state.filters) || {};
    return Object.values(filters).filter((value) => value != null && value !== '').length
      + (state && state.smartCollectionId != null ? 1 : 0);
  }

  /** A short, human description of what is currently narrowing the view. */
  function describeFilters(state) {
    const filters = (state && state.filters) || {};
    const labels = {
      docType: 'Type',
      fileType: 'Format',
      readingState: 'Reading',
      syncState: 'Source',
      year: 'Year',
      tag: 'Tag',
      category: 'Category',
      author: 'Author',
      publisher: 'Publisher',
      favorite: 'Favorites',
      addedWithinDays: 'Added',
      dirPath: 'Folder'
    };
    return Object.entries(filters)
      .filter(([, value]) => value != null && value !== '')
      .map(([key, value]) => ({
        key,
        label: labels[key] || key,
        value: key === 'favorite' ? 'only' : key === 'addedWithinDays' ? `last ${value} days` : String(value)
      }));
  }

  window.ExplorerState = {
    create,
    patch,
    select,
    clearSelection,
    selectAll,
    isSelected,
    reconcile,
    setFilter,
    toggleFilter,
    clearFilters,
    activeFilterCount,
    describeFilters
  };
})();
