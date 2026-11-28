/* ============================================================================
   Library Explorer — the shell.

   One environment, three sections, six views. The shell owns the chrome, the
   state transitions and the data loading; a view owns a rectangle of the body
   and nothing else. That split is what makes "seamless switching" true: every
   view reads the same rows, so moving from Grid to Timeline is a change of
   rendering, not a change of what is being looked at.

   Data flow, exactly once per change:

     state  →  IPC (snapshot / folders / categories / timeline / facets)
            →  ctx  →  view.mount(body, ctx)

   A view never calls the bridge. If it needs something new it asks the shell
   through `ctx.api`, which is where the round trips and the invalidation live.
   ========================================================================== */
(() => {
  const Contract = window.ExplorerContract;
  const State = window.ExplorerState;

  const SEARCH_DEBOUNCE = 140;
  const SELECTION_ACTIONS = [
    { id: 'favorite', label: 'Favorite', icon: 'heart' },
    { id: 'addTag', label: 'Tag…', icon: 'tag' },
    { id: 'assignCategory', label: 'Categorize…', icon: 'tree' },
    { id: 'markRead', label: 'Mark Read', icon: 'check' },
    { id: 'archive', label: 'Archive', icon: 'archive' },
    { id: 'trash', label: 'Move to Trash', icon: 'trash', danger: true }
  ];

  let root = null;
  let body = null;
  let searchInput = null;
  let sortMenu = null;
  let filterPanel = null;
  let mounted = null;
  let adapter = null;
  let sections = new Map();
  let loadToken = 0;
  let searchTimer = null;
  let lastPayload = null;

  const bridge = () => window.flipbook && window.flipbook.explorer;

  // ------------------------------ state access ------------------------------

  function storeState() {
    const store = window.Store;
    if (!store || !store.state) return null;
    if (!store.state.explorer) store.state.explorer = State.create();
    return store.state.explorer;
  }

  function currentState() {
    return storeState() || State.create();
  }

  function commit(changes) {
    const store = window.Store;
    const next = changes && typeof changes === 'function'
      ? changes(currentState())
      : State.patch(currentState(), changes);
    if (store && store.state) store.state.explorer = next;
    return next;
  }

  function toast(message, opts) {
    if (window.FB && typeof window.FB.toast === 'function') window.FB.toast(message, opts);
  }

  // --------------------------------- chrome ---------------------------------

  function button(className, { label, icon, title, onClick, active = false, dataset = {} }) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = className + (active ? ' is-active' : '');
    if (title) el.title = title;
    for (const [key, value] of Object.entries(dataset)) el.dataset[key] = String(value);
    if (icon && window.Icons) el.appendChild(window.Icons.icon(icon, { size: 14 }));
    if (label) {
      const span = document.createElement('span');
      span.textContent = label;
      el.appendChild(span);
    }
    if (onClick) el.addEventListener('click', onClick);
    return el;
  }

  function buildChrome() {
    const el = document.createElement('div');
    el.className = 'explorer';

    // Section rail. Three sections, one environment: they are a navigation
    // within the Explorer, not three separate screens.
    const rail = document.createElement('nav');
    rail.className = 'explorer__sections';
    rail.setAttribute('role', 'tablist');
    rail.setAttribute('aria-label', 'Library Explorer sections');
    for (const section of Contract.SCOPES) {
      const tab = button('explorer__section-btn', {
        label: section.label,
        icon: section.icon,
        title: section.hint,
        dataset: { scope: section.id },
        onClick: () => open(section.id)
      });
      tab.setAttribute('role', 'tab');
      tab.dataset.explorerScope = section.id;
      rail.appendChild(tab);
    }
    el.appendChild(rail);

    const bar = document.createElement('div');
    bar.className = 'explorer__bar';

    const modes = document.createElement('div');
    modes.className = 'explorer__modes';
    modes.setAttribute('role', 'tablist');
    modes.setAttribute('aria-label', 'View mode');
    for (const mode of Contract.VIEW_MODES) {
      const tab = button('explorer__mode', {
        label: mode.label,
        icon: mode.icon,
        title: `${mode.label} (${mode.shortcut})`,
        dataset: { mode: mode.id },
        onClick: () => setMode(mode.id)
      });
      tab.setAttribute('role', 'tab');
      tab.dataset.explorerMode = mode.id;
      modes.appendChild(tab);
    }
    bar.appendChild(modes);

    const tools = document.createElement('div');
    tools.className = 'explorer__tools';

    const search = document.createElement('div');
    search.className = 'explorer__search';
    if (window.Icons) search.appendChild(window.Icons.icon('search', { size: 13 }));
    searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'explorer__search-input';
    searchInput.placeholder = 'Search this section';
    searchInput.setAttribute('aria-label', 'Search documents in this section');
    searchInput.spellcheck = false;
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const value = searchInput.value;
      searchTimer = setTimeout(() => {
        commit({ query: value, limit: 500 });
        load();
      }, SEARCH_DEBOUNCE);
    });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (searchInput.value) {
          searchInput.value = '';
          commit({ query: '' });
          load();
        } else {
          searchInput.blur();
        }
      }
    });
    search.appendChild(searchInput);
    tools.appendChild(search);

    tools.appendChild(button('explorer__tool', {
      icon: 'sort',
      label: 'Sort',
      title: 'Sort and order',
      onClick: (event) => toggleSortMenu(event.currentTarget)
    }));

    tools.appendChild(button('explorer__tool', {
      icon: 'filter',
      label: 'Filter',
      title: 'Filter documents',
      onClick: () => toggleFilterPanel()
    }));

    tools.appendChild(button('explorer__tool', {
      icon: 'refresh',
      title: 'Scan the library now',
      onClick: () => runIndex()
    }));

    bar.appendChild(tools);
    el.appendChild(bar);

    const filters = document.createElement('div');
    filters.className = 'explorer__filters';
    filters.hidden = true;
    el.appendChild(filters);

    body = document.createElement('div');
    body.className = 'explorer__body';
    body.id = 'explorerBody';
    body.tabIndex = -1;
    el.appendChild(body);

    const footer = document.createElement('footer');
    footer.className = 'explorer__footer';

    const count = document.createElement('span');
    count.className = 'explorer__count';
    count.id = 'explorerCount';
    footer.appendChild(count);

    const indexState = document.createElement('span');
    indexState.className = 'explorer__index';
    indexState.id = 'explorerIndexState';
    footer.appendChild(indexState);

    const selectionBar = document.createElement('div');
    selectionBar.className = 'explorer__selectionbar';
    selectionBar.id = 'explorerSelection';
    selectionBar.hidden = true;
    footer.appendChild(selectionBar);

    el.appendChild(footer);

    root = el;
    return el;
  }

  // ------------------------------ section tabs ------------------------------

  /**
   * Register a section implementation.
   *
   * The built-in views cover all three sections from the same `books` rows, so
   * nothing is missing without an adapter. An adapter is how a richer provider
   * surface (account connection, sync controls) replaces the built-in body for
   * its section while keeping the shell's chrome.
   */
  function registerSection(scope, implementation) {
    if (!['offline', 'cloud', 'all'].includes(scope)) return false;
    if (!implementation || typeof implementation.mount !== 'function') return false;
    sections.set(scope, implementation);
    if (root && currentState().scope === scope) {
      mountView(lastPayload);
      syncChrome();
    }
    return true;
  }

  function discoverSections() {
    const cloud = window.CloudExplorer;
    if (cloud && typeof cloud.mount === 'function') {
      registerSection('cloud', { mount: (host, ctx) => cloud.mount(host, ctx), destroy: () => cloud.destroy && cloud.destroy() });
    }
    const all = window.AllFilesView;
    if (all && typeof all.mount === 'function') {
      registerSection('all', { mount: (host, ctx) => all.mount(host, ctx), destroy: () => all.destroy && all.destroy() });
    }
  }

  // -------------------------------- navigation ------------------------------

  function open(scope = null, options = {}) {
    const nextScope = scope && ['offline', 'cloud', 'all'].includes(scope) ? scope : currentState().scope;
    const changes = { scope: nextScope, ...options };
    // A folder key means "this node of this scope's tree". Carrying it into a
    // section that does not contain the node would open a view of nothing.
    if (nextScope !== currentState().scope && !('folderKey' in options)) {
      changes.folderKey = null;
      changes.folderPath = null;
    }
    const next = commit(changes);
    if (!root) return;
    syncChrome();
    load();
    return next;
  }

  function setMode(mode) {
    if (!Contract.VIEW_MODES.some((entry) => entry.id === mode)) return;
    destroyView();
    commit({ mode });
    // Folders and categories keep their drill state; every other mode reads the
    // whole section, so the drill filter is cleared rather than silently
    // narrowing a view that has no breadcrumb to explain it.
    const state = currentState();
    if (mode !== 'folders' && (state.folderKey || state.folderPath)) {
      commit((next) => ({ ...next, folderKey: null, folderPath: null, filters: { ...next.filters } }));
    }
    syncChrome();
    load();
  }

  /**
   * Drill into a folder node.
   *
   * The view names a node by its `key` (`dir:/a/b` or `link:12`), which is the
   * one identifier that works for a directory and a Drive folder alike. A plain
   * path is still accepted because that is what older callers pass, and `null`
   * goes back to the root of the tree.
   */
  function enterFolder(target) {
    let key = null;
    if (typeof target === 'string' && target) {
      key = /^(dir:|link:)/.test(target) ? target : `dir:${target}`;
    }
    const folderPath = key && key.startsWith('dir:') ? key.slice(4) : null;
    commit((state) => ({ ...state, folderKey: key, folderPath, mode: 'folders', selection: [], anchorId: null }));
    syncChrome();
    load();
  }

  function openSmartCollection(id) {
    commit((state) => ({
      ...state,
      smartCollectionId: id == null ? null : Number(id),
      filters: {},
      selection: []
    }));
    syncChrome();
    load();
  }

  // -------------------------------- loading --------------------------------

  function paramsFor(state) {
    const filters = { ...state.filters };
    // A folder key is one idea with two ways of being stored: a directory is a
    // path prefix on `books.path`, a registered folder (Drive included) is a
    // row in `folders` and matches by membership.
    const key = state.folderKey || (state.folderPath ? `dir:${state.folderPath}` : null);
    if (state.mode === 'folders' && key) {
      if (key.startsWith('dir:')) filters.dirPath = key.slice(4);
      else if (key.startsWith('link:')) filters.folderId = Number(key.slice(5));
    }
    if (state.smartCollectionId != null) filters.smartCollectionId = state.smartCollectionId;
    return {
      scope: state.scope,
      filters,
      query: state.query,
      sort: state.sort,
      order: state.order,
      limit: state.limit,
      offset: 0
    };
  }

  async function load() {
    if (!root) return;
    const state = currentState();
    const api = bridge();
    if (!api) {
      renderUnavailable('The Explorer bridge is not available in this window.');
      return;
    }
    const token = ++loadToken;
    renderLoading();

    const params = paramsFor(state);
    try {
      const payload = { snapshot: null, facets: null, folders: null, categories: null, timeline: null, stats: null };
      // One request set per mode. Loading the timeline for a grid view would be
      // a month of aggregation nobody is looking at.
      if (state.mode === 'folders') {
        [payload.snapshot, payload.facets, payload.folders] = await Promise.all([
          api.snapshot(params),
          api.facets({ scope: params.scope, filters: params.filters, query: params.query }),
          api.folders({ scope: params.scope, filters: params.filters })
        ]);
      } else if (state.mode === 'categories') {
        [payload.snapshot, payload.facets, payload.categories] = await Promise.all([
          api.snapshot(params),
          api.facets({ scope: params.scope, filters: params.filters, query: params.query }),
          api.categories({ scope: params.scope, filters: params.filters })
        ]);
      } else if (state.mode === 'timeline') {
        [payload.timeline, payload.facets] = await Promise.all([
          api.timeline({ scope: params.scope, filters: params.filters, by: state.timelineBy || 'published' }),
          api.facets({ scope: params.scope, filters: params.filters, query: params.query })
        ]);
      } else if (state.mode === 'insights') {
        const requests = [
          api.snapshot(params),
          api.facets({ scope: params.scope, filters: params.filters, query: params.query })
        ];
        if (api.stats) requests.push(api.stats({ scope: params.scope }));
        const settled = await Promise.all(requests);
        payload.snapshot = settled[0] || null;
        payload.facets = settled[1] || null;
        payload.stats = api.stats ? (settled[2] || null) : null;
      } else {
        [payload.snapshot, payload.facets] = await Promise.all([
          api.snapshot(params),
          api.facets({ scope: params.scope, filters: params.filters, query: params.query })
        ]);
      }
      if (token !== loadToken) return;

      if (state.mode === 'timeline') {
        const timeline = payload.timeline || { buckets: [] };
        state.rows = timeline.buckets || [];
        state.total = timeline.buckets ? timeline.buckets.reduce((sum, bucket) => sum + bucket.count, 0) : 0;
      } else {
        const snapshot = payload.snapshot || { rows: [], total: 0 };
        const structure = state.mode === 'folders' ? payload.folders : payload.categories;
        if (state.mode === 'folders') payload.folders = structure;
        if (state.mode === 'categories') payload.categories = structure;
        state.rows = snapshot.rows || [];
        state.total = snapshot.total || 0;
      }

      state.facets = payload.facets || null;
      state.stats = payload.stats || null;
      state.reconciled = State.reconcile(state, state.rows);
      state.selection = state.reconciled.selection;
      state.focusId = state.reconciled.focusId;
      state.anchorId = state.reconciled.anchorId;
      lastPayload = payload;
      commit(state);
      renderFilters();
      mountView(payload);
      syncChrome();
    } catch (err) {
      if (token !== loadToken) return;
      renderUnavailable(err && err.message ? err.message : 'The library could not be read.');
    }
  }

  function renderLoading() {
    if (!body) return;
    const wrap = document.createElement('div');
    wrap.className = 'explorer__loading';
    for (let i = 0; i < 9; i += 1) {
      const item = document.createElement('div');
      item.className = 'explorer__skeleton';
      wrap.appendChild(item);
    }
    body.replaceChildren(wrap);
  }

  function renderUnavailable(message) {
    if (!body) return;
    body.replaceChildren(Contract.emptyState({
      icon: 'info',
      title: 'The library could not be shown',
      body: message,
      action: { label: 'Try again', onClick: () => load() }
    }));
  }

  // -------------------------------- views ---------------------------------

  function viewContext() {
    const state = currentState();
    const payload = lastPayload || {};
    const rows = state.rows || [];
    return {
      scope: state.scope,
      mode: state.mode,
      rows,
      total: state.total || 0,
      facets: state.facets || null,
      groups: payload.folders || payload.categories || null,
      timeline: payload.timeline || null,
      status: state.status || null,
      query: state.query,
      filters: { ...(state.filters || {}) },
      sort: state.sort,
      order: state.order,
      folderPath: state.folderPath || null,
      folderKey: state.folderKey || (state.folderPath ? `dir:${state.folderPath}` : null),
      smartCollectionId: state.smartCollectionId == null ? null : state.smartCollectionId,
      selection: new Set(state.selection || []),
      focusId: state.focusId || null,
      api: buildApi()
    };
  }

  function mountView(payload) {
    if (!body) return;
    destroyView();
    const state = currentState();
    const ctx = viewContext();

    const registered = sections.get(state.scope);
    if (registered && typeof registered.mount === 'function') {
      adapter = registered;
      body.replaceChildren();
      try {
        registered.mount(body, ctx);
      } catch (err) {
        renderUnavailable(err.message);
      }
      return;
    }

    const view = window.ExplorerViews && window.ExplorerViews[state.mode];
    if (!view || typeof view.mount !== 'function') {
      body.replaceChildren(Contract.emptyState({
        icon: 'info',
        title: 'This view is not available',
        body: `The ${state.mode} view did not load.`,
        action: { label: 'Back to Grid', onClick: () => setMode('grid') }
      }));
      return;
    }

    mounted = view;
    body.replaceChildren();
    try {
      view.mount(body, ctx);
    } catch (err) {
      renderUnavailable(err.message);
    }
  }

  function destroyView() {
    if (adapter && typeof adapter.destroy === 'function') {
      try { adapter.destroy(); } catch (_) {}
    }
    if (mounted && typeof mounted.destroy === 'function') {
      try { mounted.destroy(); } catch (_) {}
    }
    adapter = null;
    mounted = null;
  }

  // --------------------------------- chrome sync ----------------------------

  function syncChrome() {
    if (!root) return;
    const state = currentState();
    for (const tab of root.querySelectorAll('[data-explorer-scope]')) {
      const active = tab.dataset.explorerScope === state.scope;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    for (const tab of root.querySelectorAll('[data-explorer-mode]')) {
      const active = tab.dataset.explorerMode === state.mode;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    }
    if (searchInput && searchInput.value !== (state.query || '') && document.activeElement !== searchInput) {
      searchInput.value = state.query || '';
    }
    root.dataset.scope = state.scope;
    root.dataset.mode = state.mode;

    const count = root.querySelector('#explorerCount');
    if (count) {
      const total = Number(state.total) || 0;
      const shown = (state.rows || []).length;
      const smart = state.smartCollectionId != null ? state.smartName : null;
      const bits = [];
      if (smart) bits.push(smart);
      bits.push(`${total.toLocaleString()} ${total === 1 ? 'document' : 'documents'}`);
      if (state.mode !== 'timeline' && total > shown && shown > 0) bits.push(`showing ${shown}`);
      count.textContent = bits.join(' · ');
    }

    const indexState = root.querySelector('#explorerIndexState');
    if (indexState) {
      const status = state.status;
      if (!status) {
        indexState.textContent = '';
      } else {
        const counts = status.counts || {};
        const last = status.lastRun;
        const bits = [`${Number(counts.total || 0).toLocaleString()} indexed`];
        if (last && last.at) bits.push(`scanned ${Contract.relativeDay(last.at)}`);
        if (counts.missing) bits.push(`${counts.missing} unavailable`);
        indexState.textContent = bits.join(' · ');
      }
    }

    renderSelectionBar();
    renderFilters();
  }

  function renderSelectionBar() {
    const bar = root && root.querySelector('#explorerSelection');
    if (!bar) return;
    const state = currentState();
    const selection = state.selection || [];
    if (!selection.length) {
      bar.hidden = true;
      bar.replaceChildren();
      return;
    }
    bar.hidden = false;
    bar.replaceChildren();

    const label = document.createElement('span');
    label.className = 'explorer__selectionlabel';
    label.textContent = `${selection.length} selected`;
    bar.appendChild(label);

    for (const action of SELECTION_ACTIONS) {
      const el = button('explorer__selectionbtn' + (action.danger ? ' is-danger' : ''), {
        label: action.label,
        icon: action.icon,
        onClick: () => runSelectionAction(action.id)
      });
      bar.appendChild(el);
    }

    bar.appendChild(button('explorer__selectionbtn', {
      label: 'Clear',
      icon: 'xmark',
      onClick: () => {
        commit((stateNext) => State.clearSelection(stateNext));
        mountView(lastPayload);
        syncChrome();
      }
    }));
  }

  function renderFilters() {
    if (!root) return;
    const strip = root.querySelector('.explorer__filters');
    if (!strip) return;
    const state = currentState();
    const chips = State.describeFilters(state);
    const total = State.activeFilterCount(state);
    if (!chips.length) {
      strip.hidden = true;
      strip.replaceChildren();
      return;
    }
    strip.hidden = false;
    strip.replaceChildren();

    for (const chip of chips) {
      const el = Contract.chip(`${chip.label}: ${chip.value}`, { className: 'explorer-chip--filter' });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'explorer-chip__remove';
      remove.setAttribute('aria-label', `Remove ${chip.label} filter`);
      remove.appendChild(window.Icons.icon('xmark', { size: 9 }));
      remove.addEventListener('click', () => {
        commit((stateNext) => State.setFilter(stateNext, { [chip.key]: null }));
        load();
      });
      el.appendChild(remove);
      strip.appendChild(el);
    }

    if (total > 1) {
      strip.appendChild(button('explorer__filters-clear', {
        label: 'Clear all',
        onClick: () => {
          commit((stateNext) => State.clearFilters(stateNext));
          load();
        }
      }));
    }
  }

  function toggleSortMenu(anchor) {
    if (sortMenu) {
      sortMenu.remove();
      sortMenu = null;
      return;
    }
    const state = currentState();
    const menu = document.createElement('div');
    menu.className = 'explorer-menu explorer-menu--sort';
    menu.setAttribute('role', 'menu');

    const orderRow = document.createElement('div');
    orderRow.className = 'explorer-menu__row';
    orderRow.appendChild(button('explorer-menu__item', {
      label: state.order === 'asc' ? 'Ascending' : 'Descending',
      icon: state.order === 'asc' ? 'chevron-up' : 'chevron-down',
      onClick: () => {
        commit({ order: state.order === 'asc' ? 'desc' : 'asc' });
        closeSortMenu();
        load();
      }
    }));
    menu.appendChild(orderRow);

    for (const key of Contract.SORT_KEYS) {
      const item = button('explorer-menu__item' + (state.sort === key.id ? ' is-active' : ''), {
        label: key.label,
        icon: state.sort === key.id ? 'check' : null,
        onClick: () => {
          commit({ sort: key.id });
          closeSortMenu();
          load();
        }
      });
      menu.appendChild(item);
    }

    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.top = `${Math.round(rect.bottom + 6)}px`;
    menu.style.left = `${Math.round(Math.min(rect.left, window.innerWidth - 220))}px`;
    sortMenu = menu;

    setTimeout(() => {
      const close = (event) => {
        if (sortMenu && !sortMenu.contains(event.target)) closeSortMenu();
      };
      document.addEventListener('mousedown', close, { once: true });
    }, 0);
  }

  function closeSortMenu() {
    if (!sortMenu) return;
    sortMenu.remove();
    sortMenu = null;
  }

  function toggleFilterPanel() {
    if (filterPanel) {
      filterPanel.remove();
      filterPanel = null;
      return;
    }
    const state = currentState();
    const facets = state.facets;
    if (!facets) {
      toast('Filters are still loading.');
      return;
    }

    const panel = document.createElement('div');
    panel.className = 'explorer-filters';

    const section = (title, entries, key, render) => {
      if (!entries || !entries.length) return;
      const group = document.createElement('div');
      group.className = 'explorer-filters__group';
      const heading = document.createElement('div');
      heading.className = 'explorer-filters__title';
      heading.textContent = title;
      group.appendChild(heading);
      const list = document.createElement('div');
      list.className = 'explorer-filters__list';
      for (const entry of entries.slice(0, 14)) {
        const active = String(state.filters[key]) === String(entry.value);
        const el = button('explorer-filters__item' + (active ? ' is-active' : ''), {
          label: render ? render(entry) : `${entry.value} (${entry.count})`,
          onClick: () => {
            commit((stateNext) => State.setFilter(stateNext, { [key]: active ? null : entry.value }));
            panel.remove();
            filterPanel = null;
            load();
          }
        });
        list.appendChild(el);
      }
      group.appendChild(list);
      panel.appendChild(group);
    };

    section('Type', facets.docTypes, 'docType');
    section('Reading', (facets.readingStates || []).map((entry) => ({
      ...entry,
      value: entry.value
    })), 'readingState', (entry) => `${Contract.READING_LABELS[entry.value] || entry.value} (${entry.count})`);
    section('Source', (facets.syncStates || []).map((entry) => ({ ...entry, value: entry.value })), 'syncState',
      (entry) => `${Contract.SYNC_LABELS[entry.value] || entry.value} (${entry.count})`);
    section('Year', facets.years, 'year');
    section('Category', facets.categories, 'categoryId', (entry) => `${entry.name} (${entry.count})`);
    section('Tag', facets.tags, 'tag');
    section('Author', facets.authors, 'author');

    const footer = document.createElement('div');
    footer.className = 'explorer-filters__footer';
    footer.appendChild(button('btn btn--quiet btn--sm', {
      label: 'Clear all filters',
      onClick: () => {
        commit((stateNext) => State.clearFilters(stateNext));
        panel.remove();
        filterPanel = null;
        load();
      }
    }));
    panel.appendChild(footer);

    panel.addEventListener('click', (event) => {
      if (event.target === panel) {
        panel.remove();
        filterPanel = null;
      }
    });

    const anchor = root.querySelector('.explorer__tools');
    const rect = anchor.getBoundingClientRect();
    panel.style.top = `${Math.round(rect.bottom + 8)}px`;
    panel.style.right = `${Math.round(window.innerWidth - rect.right)}px`;
    document.body.appendChild(panel);
    filterPanel = panel;
  }

  // --------------------------------- actions --------------------------------

  async function runIndex(full = false) {
    const api = bridge();
    if (!api) return;
    toast('Scanning your library…');
    try {
      const report = await api.index(full ? { full: true } : {});
      if (report && report.ok) {
        toast(report.indexed + report.updated > 0
          ? `Indexed ${report.indexed + report.updated} document${report.indexed + report.updated === 1 ? '' : 's'}.`
          : 'Your library is up to date.');
      } else if (report && report.error) {
        toast(report.error, { kind: 'error' });
      }
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
    await refreshStatus();
    load();
  }

  async function refreshStatus() {
    const api = bridge();
    if (!api) return null;
    try {
      const status = await api.status();
      if (status && status.ok) {
        commit({ status });
        syncChrome();
        return status;
      }
    } catch (_) {
      /* the footer is not worth a dialog */
    }
    return null;
  }

  async function resolveSmartName() {
    const state = currentState();
    if (state.smartCollectionId == null) return;
    try {
      const collections = await bridge().collections.list();
      const match = (collections.collections || []).find((entry) => entry.id === Number(state.smartCollectionId));
      if (match) commit({ smartName: match.name });
    } catch (_) {}
  }

  function selectedIds() {
    return (currentState().selection || []).slice();
  }

  async function runSelectionAction(action) {
    const ids = selectedIds();
    if (!ids.length) return;
    const api = bridge();

    if (action === 'favorite') {
      const report = await api.batch({ ids, op: 'favorite' });
      if (report.ok) toast(`Favorited ${report.changed.length}.`);
    } else if (action === 'markRead') {
      const report = await api.batch({ ids, op: 'markRead' });
      if (report.ok) toast(`Marked ${report.changed.length} as read.`);
    } else if (action === 'archive') {
      const report = await api.batch({ ids, op: 'archive' });
      if (report.ok) toast(`Archived ${report.changed.length}.`);
    } else if (action === 'trash') {
      await trashSelection(ids);
      return;
    } else if (action === 'addTag') {
      const tag = await window.FB.prompt('Tag these documents', '', { confirm: 'Apply' });
      if (tag) {
        const report = await api.batch({ ids, op: 'addTag', value: tag });
        if (report.ok) toast(`Tagged ${report.changed.length}.`);
      }
      return;
    } else if (action === 'assignCategory') {
      const tree = await api.categories({ scope: currentState().scope, filters: {} });
      const flat = [];
      const walk = (nodes, depth) => {
        for (const node of nodes || []) {
          flat.push({ ...node, depth });
          walk(node.children, depth + 1);
        }
      };
      walk(tree.tree, 0);
      if (!flat.length) {
        toast('Create a category first.');
        return;
      }
      const name = await window.FB.prompt(
        `Categorize under which subject?\n${flat.map((node) => `${'  '.repeat(node.depth)}${node.name}`).join('\n')}`,
        '',
        { confirm: 'Apply' }
      );
      if (!name) return;
      const match = flat.find((node) => node.name.toLowerCase() === name.trim().toLowerCase());
      if (!match) {
        toast(`No category called “${name}”.`, { kind: 'error' });
        return;
      }
      const report = await api.batch({ ids, op: 'assignCategory', value: match.id });
      if (report.ok) toast(`Categorized ${report.changed.length}.`);
    }

    load();
    refreshStatus();
  }

  async function trashSelection(ids) {
    const api = bridge();
    const ok = await window.FB.confirm(
      'Move to Trash?',
      `${ids.length} document${ids.length === 1 ? '' : 's'} will move to the Trash. ` +
      'They stay recoverable from Recently Deleted, with their notes and reading position.'
    );
    if (!ok) return;
    const report = await api.trash({ ids });
    if (!report.ok) {
      toast(report.error || 'Nothing was moved.', { kind: 'error' });
      return;
    }
    const count = report.trashed.length;
    if (count) toast(`Moved ${count} to the Trash.`);
    if (report.refused && report.refused.length) {
      toast(report.refused[0].reason, { kind: 'error' });
    }
    commit((stateNext) => State.clearSelection(stateNext));
    load();
    refreshStatus();
  }

  /**
   * Everything a view may ask for. This object is the view's whole world: no
   * view imports the bridge, and no view has to know how a toast is made.
   */
  function buildApi() {
    const api = bridge();
    return {
      refresh: () => load(),
      refreshStatus,
      open: (doc) => {
        if (!doc) return;
        if (window.Library && typeof window.Library.openBook === 'function') {
          window.Library.openBook(doc);
        }
      },
      reveal: async (doc) => {
        if (!api || !doc) return;
        const result = await api.reveal(doc.id);
        if (!result.revealed) toast(result.reason || 'Could not reveal that file.');
      },
      select: (doc, event = {}) => {
        const state = currentState();
        const next = State.select(state, doc.id, {
          rows: state.rows || [],
          additive: Boolean(event.metaKey || event.ctrlKey || event.additive),
          range: Boolean(event.shiftKey)
        });
        commit(next);
        const view = mounted;
        if (view && typeof view.updateSelection === 'function') {
          view.updateSelection(next.selection);
        } else {
          mountView(lastPayload);
        }
        syncChrome();
      },
      selectAll: () => {
        const state = currentState();
        commit(State.selectAll(state, state.rows || []));
        mountView(lastPayload);
        syncChrome();
      },
      clearSelection: () => {
        commit((stateNext) => State.clearSelection(stateNext));
        mountView(lastPayload);
        syncChrome();
      },
      setScope: (scope) => open(scope),
      setMode,
      setSort: (sort, order = null) => {
        commit(order ? { sort, order } : { sort });
        load();
      },
      setQuery: (query) => {
        commit({ query });
        load();
      },
      setFilter: (patch) => {
        commit((stateNext) => State.setFilter(stateNext, patch));
        load();
      },
      toggleFilter: (key, value) => {
        commit((stateNext) => State.toggleFilter(stateNext, key, value));
        load();
      },
      clearFilters: () => {
        commit((stateNext) => State.clearFilters(stateNext));
        load();
      },
      enterFolder,
      upFolder: () => {
        const state = currentState();
        const key = state.folderKey || (state.folderPath ? `dir:${state.folderPath}` : null);
        if (!key) return;
        // A registered folder's parent is the tree's business, not a string's:
        // the view climbs it through the breadcrumb, which knows the ancestors.
        if (!key.startsWith('dir:')) return;
        const parts = key.slice(4).split('/');
        parts.pop();
        enterFolder(parts.join('/') || null);
      },
      openSmartCollection,
      setTimelineBy: (by) => {
        commit({ timelineBy: by });
        load();
      },
      move: async (ids, folderId) => {
        const report = await api.move({ ids, folderId });
        if (report.ok && report.moved.length) toast(`Moved ${report.moved.length} to the collection.`);
        if (report.refused && report.refused.length) toast(report.refused[0].reason, { kind: 'error' });
        load();
        return report;
      },
      moveToDirectory: async (ids, directory) => {
        const report = await api.moveToDirectory({ ids, directory });
        if (report && report.refused && report.refused.length) {
          toast(report.refused[0].reason, { kind: 'error' });
        }
        load();
        return report;
      },
      rename: async (doc) => {
        const name = await window.FB.prompt('Rename document', doc.title, { confirm: 'Rename' });
        if (!name || name === doc.title) return;
        const report = await api.rename({ id: doc.id, title: name });
        if (!report.ok) toast(report.error, { kind: 'error' });
        load();
      },
      renameFile: async (doc) => {
        const name = await window.FB.prompt('Rename file', doc.title, { confirm: 'Rename file' });
        if (!name) return;
        const report = await api.renameFile({ id: doc.id, name });
        if (!report.ok) toast(report.error, { kind: 'error' });
        load();
      },
      batch: async (op, ids, value) => {
        const report = await api.batch({ ids, op, value });
        if (report.ok && report.changed.length) toast(`${op} applied to ${report.changed.length}.`);
        load();
        return report;
      },
      trash: (ids) => trashSelection(ids),
      toast,
      runIndex,
      createCollection: async () => {
        const name = await window.FB.prompt('New smart collection', '', { confirm: 'Create' });
        if (!name) return;
        const report = await api.collections.create({
          name,
          rule: { match: 'all', conditions: [{ field: 'readingState', op: 'eq', value: 'unread' }] }
        });
        if (!report.ok) toast(report.error, { kind: 'error' });
        else toast('Collection created.');
      },
      duplicates: async () => {
        const report = await api.duplicates({});
        return report.duplicates || [];
      },
      trashList: async () => (await api.trash.list()).items || [],
      restore: async (trashId) => {
        const report = await api.restore({ trashId });
        if (!report.ok) toast(report.error, { kind: 'error' });
        else toast('Restored.');
        load();
        return report;
      },
      resetSelection: () => commit((stateNext) => State.clearSelection(stateNext))
    };
  }

  // ------------------------------- keyboard --------------------------------

  function onKeyDown(event) {
    if (!root || root.offsetParent === null) return;
    const target = event.target;
    const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      if (searchInput) searchInput.focus();
      return;
    }
    if (typing) return;

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      buildApi().selectAll();
      return;
    }
    if (event.key === 'Escape') {
      if (currentState().selection.length) {
        buildApi().clearSelection();
        event.preventDefault();
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Backspace') {
      if (currentState().selection.length) {
        event.preventDefault();
        trashSelection(selectedIds());
      }
      return;
    }
    if (event.key >= '1' && event.key <= '6') {
      const mode = Contract.VIEW_MODES[Number(event.key) - 1];
      if (mode) {
        setMode(mode.id);
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'Enter' && currentState().selection.length === 1) {
      const state = currentState();
      const doc = (state.rows || []).find((row) => Number(row.id) === Number(state.selection[0]));
      if (doc) {
        buildApi().open(doc);
        event.preventDefault();
      }
    }
  }

  // --------------------------------- paint ---------------------------------

  function paint(container) {
    if (!container) return;
    const host = container;
    if (!root) {
      const el = buildChrome();
      host.replaceChildren(el);
      document.addEventListener('keydown', onKeyDown);
      if (window.ExplorerInteractions && typeof window.ExplorerInteractions.mount === 'function') {
        window.ExplorerInteractions.mount(el, () => viewContext());
      }
      discoverSections();
      postPaint();
    } else if (!host.contains(root)) {
      host.replaceChildren(root);
      postPaint();
    }
    syncChrome();
  }

  function postPaint() {
    const state = currentState();
    if (state.status === undefined || state.status === null) {
      refreshStatus().then(() => {
        if (state.firstRun === undefined) commit({ firstRun: false });
        load();
      });
    } else {
      load();
    }
    resolveSmartName();
  }

  function destroy() {
    destroyView();
    if (sortMenu) { sortMenu.remove(); sortMenu = null; }
    if (filterPanel) { filterPanel.remove(); filterPanel = null; }
    document.removeEventListener('keydown', onKeyDown);
    clearTimeout(searchTimer);
    root = null;
    body = null;
    searchInput = null;
    lastPayload = null;
  }

  window.ExplorerShell = {
    paint,
    open,
    setMode,
    registerSection,
    reload: () => load(),
    status: refreshStatus,
    destroy,
    state: currentState,
    context: () => viewContext(),
    api: () => buildApi()
  };
})();
