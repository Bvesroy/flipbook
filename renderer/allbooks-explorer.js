/* Additive Visual Knowledge Explorer for All Books.
   Mounted on demand; it never replaces or mutates the existing library view. */
(() => {
  if (window.AllBooksExplorer) return;

  const MODES = [
    ['hierarchy', 'Hierarchy'],
    ['graph', 'Graph'],
    ['grid', 'Visual Grid'],
    ['discovery', 'Discovery']
  ];
  const PAGE = 200;

  const state = {
    root: null, body: null, mode: 'hierarchy', query: '', visible: PAGE,
    expanded: new Set(), selected: new Set(), dismissed: new Set(),
    books: [], tree: [], graph: null, timer: null, mounted: false
  };

  const bridge = () => window.flipbook || {};
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  };
  const clear = (node) => { while (node.firstChild) node.removeChild(node.firstChild); };

  function safe(fn, fallback) {
    return async (...args) => {
      try { return await fn(...args); } catch (_) { return fallback; }
    };
  }

  const loadBooks = safe(() => bridge().libraryAll({ sort: 'title' }), []);
  const loadTree = safe(() => bridge().categories && bridge().categories.tree({ includeCounts: true }), []);
  const loadCategoryBooks = safe((id) => bridge().categories && bridge().categories.books(id, {}), []);
  const loadPath = safe((id) => bridge().categories && bridge().categories.path(id), []);
  const loadDuplicates = safe(() => bridge().explorer && bridge().explorer.duplicates({}), []);
  const loadRecommendations = safe(() => bridge().intelligence && bridge().intelligence.recommendations({}), []);

  function toast(msg) {
    if (window.FB && typeof window.FB.toast === 'function') window.FB.toast(msg);
  }

  function openBook(book) {
    if (!book) return;
    const id = book.id;
    if (window.TabManager && typeof window.TabManager.openBook === 'function') {
      window.TabManager.openBook(id);
    } else if (window.Library && typeof window.Library.openBook === 'function') {
      window.Library.openBook(book);
    }
  }

  function delegation(root, type, selector, handler) {
    root.addEventListener(type, (e) => {
      const match = e.target.closest(selector);
      if (match && root.contains(match)) handler(e, match);
    });
  }

  // ------------------------------- header --------------------------------

  function buildHeader(root) {
    const bar = el('div', 'abx-header');
    const title = el('div', 'abx-title', 'Visual Knowledge Explorer');
    bar.appendChild(title);

    const modes = el('div', 'abx-modes');
    for (const [id, label] of MODES) {
      const b = el('button', 'abx-mode' + (id === state.mode ? ' is-active' : ''), label);
      b.dataset.mode = id;
      b.type = 'button';
      modes.appendChild(b);
    }
    bar.appendChild(modes);

    const search = el('input', 'abx-search');
    search.type = 'search';
    search.placeholder = 'Search titles, authors, folders…';
    search.setAttribute('aria-label', 'Search the library');
    search.value = state.query;
    search.addEventListener('input', () => {
      clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        state.query = search.value.trim().toLowerCase();
        state.visible = PAGE;
        renderBody();
      }, 180);
    });
    bar.appendChild(search);

    const close = el('button', 'abx-close', 'Close');
    close.type = 'button';
    close.dataset.action = 'close';
    bar.appendChild(close);
    root.appendChild(bar);
  }

  function buildToolbar(root) {
    const bar = el('div', 'abx-toolbar');
    const bulk = el('span', 'abx-selection', '0 selected');
    bulk.dataset.role = 'selection';
    bar.appendChild(bulk);

    const batch = [
      ['favorite', 'Favorite'], ['addTag', 'Add tag'],
      ['assignCategory', 'Categorize'], ['markRead', 'Mark read']
    ];
    for (const [op, label] of batch) {
      const b = el('button', 'abx-btn', label);
      b.type = 'button';
      b.dataset.batch = op;
      bar.appendChild(b);
    }
    for (const [action, label] of [['uncategorized', 'Uncategorized'], ['duplicates', 'Duplicates'], ['missing', 'Missing metadata']]) {
      const b = el('button', 'abx-btn abx-btn--quiet', label);
      b.type = 'button';
      b.dataset.report = action;
      bar.appendChild(b);
    }
    root.appendChild(bar);
  }

  // ------------------------------ hierarchy -------------------------------

  function matches(book) {
    if (!state.query) return true;
    const hay = [book.title, book.author, book.category, book.subcategory, book.subject]
      .filter(Boolean).join(' ').toLowerCase();
    return hay.includes(state.query);
  }

  function categoryRow(node, depth) {
    const row = el('div', 'abx-cat-row');
    row.style.paddingLeft = (10 + depth * 16) + 'px';
    row.dataset.categoryId = node.id;
    row.draggable = false;

    const chevron = el('button', 'abx-chevron', state.expanded.has(node.id) ? '▾' : '▸');
    chevron.type = 'button';
    chevron.dataset.chevron = node.id;
    row.appendChild(chevron);

    row.appendChild(el('span', 'abx-cat-name', node.name || 'Untitled category'));
    const count = node.documentCount != null ? node.documentCount : node.directCount;
    if (count != null) row.appendChild(el('span', 'abx-count', count));
    return row;
  }

  function renderHierarchy() {
    const wrap = el('div', 'abx-split');
    const tree = el('div', 'abx-tree');
    tree.appendChild(el('div', 'abx-panel-title', 'Categories'));

    const roots = Array.isArray(state.tree) ? state.tree : (state.tree && state.tree.tree) || [];
    if (!roots.length) tree.appendChild(el('div', 'abx-empty', 'No categories yet.'));

    const walk = (nodes, depth) => {
      for (const node of nodes) {
        if (!node) continue;
        tree.appendChild(categoryRow(node, depth));
        if (state.expanded.has(node.id)) {
          const kids = node.children || node.subcategories || [];
          walk(kids, depth + 1);
          const bookHost = el('div', 'abx-cat-books');
          bookHost.dataset.bookHost = node.id;
          tree.appendChild(bookHost);
          loadCategoryBooks(node.id).then((books) => {
            if (!bookHost.isConnected) return;
            const list = (Array.isArray(books) ? books : []).filter(matches).slice(0, PAGE);
            if (!list.length) bookHost.appendChild(el('div', 'abx-empty', 'No books in this category.'));
            for (const book of list) bookHost.appendChild(bookRow(book, true));
          });
        }
      }
    };
    walk(roots, 0);

    const detail = el('div', 'abx-detail');
    detail.appendChild(el('div', 'abx-panel-title', 'Crumb trail'));
    const crumbHost = el('div', 'abx-crumbs');
    crumbHost.dataset.role = 'crumbs';
    crumbHost.appendChild(el('span', 'abx-empty', 'Select a category.'));
    detail.appendChild(crumbHost);
    detail.appendChild(el('div', 'abx-hint',
      'Drag a book onto a category to file it. Original PDFs are never moved or copied.'));

    wrap.appendChild(tree);
    wrap.appendChild(detail);
    state.body.appendChild(wrap);
  }

  // ---------------------------- visual grid --------------------------------

  const QUICKTAG_OPTIONS = [
    { key: 'favorite', label: 'Favourite', icon: 'heart', mark: null },
    { key: 'reading', label: 'Reading', icon: 'book', mark: 'reading' },
    { key: 'to-read', label: 'To Read', icon: 'bookmark', mark: 'to-read' },
    { key: 'finished', label: 'Finished', icon: 'check', mark: 'finished' },
    { key: 'read', label: 'Read', icon: 'bookopen', mark: 'read' }
  ];

  function quickTagControl(book) {
    const wrap = el('div', 'book-quicktag');
    const stop = (e) => e.stopPropagation();
    wrap.addEventListener('click', stop);
    wrap.addEventListener('dblclick', stop);
    wrap.addEventListener('mousedown', stop);

    const btn = el('button', 'book-quicktag__btn');
    btn.type = 'button';
    btn.title = 'Quick tag';
    btn.setAttribute('aria-label', 'Quick tag: ' + (book.title || 'Untitled'));
    btn.setAttribute('aria-haspopup', 'menu');
    btn.appendChild(window.Icons ? window.Icons.icon('tag', { size: 12 }) : document.createTextNode('#'));

    const menu = el('div', 'book-quicktag__menu');
    menu.setAttribute('role', 'menu');
    menu.addEventListener('click', stop);
    menu.addEventListener('dblclick', stop);

    const itemNodes = [];
    const syncState = () => {
      const hasAny = Boolean(book.is_favorite || book.shelf);
      btn.classList.toggle('has-tag', hasAny);
      for (const { opt, item } of itemNodes) {
        const active = opt.key === 'favorite' ? Boolean(book.is_favorite) : book.shelf === opt.mark;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-checked', String(active));
      }
    };

    for (const opt of QUICKTAG_OPTIONS) {
      const item = el('button', 'book-quicktag__item');
      item.type = 'button';
      item.setAttribute('role', 'menuitemcheckbox');
      item.dataset.quicktag = opt.key;

      if (window.Icons) {
        const ic = window.Icons.icon(opt.icon, { size: 12 });
        ic.classList.add('book-quicktag__item-icon');
        item.appendChild(ic);
      }
      item.appendChild(el('span', 'book-quicktag__item-label', opt.label));
      const chk = el('span', 'book-quicktag__item-check', '✓');
      chk.setAttribute('aria-hidden', 'true');
      item.appendChild(chk);

      item.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const api = bridge();
        try {
          if (opt.key === 'favorite') {
            if (typeof api.toggleFavorite !== 'function') return;
            const on = await api.toggleFavorite(book.id);
            book.is_favorite = on ? 1 : 0;
            const cached = state.books.find((b) => b.id === book.id);
            if (cached && cached !== book) cached.is_favorite = book.is_favorite;
            toast(on ? 'Added to Favorites' : 'Removed from Favorites');
          } else {
            if (typeof api.setBookShelf !== 'function') return;
            const next = book.shelf === opt.mark ? null : opt.mark;
            const res = await api.setBookShelf(book.id, next);
            book.shelf = res && res.shelf !== undefined ? res.shelf : next;
            const cached = state.books.find((b) => b.id === book.id);
            if (cached && cached !== book) cached.shelf = book.shelf;
            toast(book.shelf ? 'Put on ' + opt.label : 'Taken off the shelves');
          }
          syncState();
          wrap.classList.remove('is-open');
          if (window.Library && typeof window.Library.refresh === 'function') {
            Promise.resolve(window.Library.refresh()).catch(() => {});
          }
        } catch (err) {
          toast('Could not update tag: ' + err.message);
        }
      });

      menu.appendChild(item);
      itemNodes.push({ opt, item });
    }

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      wrap.classList.toggle('is-open');
    });

    syncState();
    wrap.append(btn, menu);
    return wrap;
  }

  function bookRow(book, withRemove) {
    const row = el('div', 'abx-book');
    row.dataset.bookId = book.id;
    row.draggable = true;
    const pick = el('input', 'abx-pick');
    pick.type = 'checkbox';
    pick.dataset.pick = book.id;
    pick.checked = state.selected.has(book.id);
    row.appendChild(pick);

    const open = el('button', 'abx-book-open');
    open.type = 'button';
    open.dataset.open = book.id;
    open.appendChild(el('span', 'abx-book-title', book.title || 'Untitled'));
    if (book.author) open.appendChild(el('span', 'abx-book-author', book.author));
    row.appendChild(open);

    row.appendChild(quickTagControl(book));

    if (withRemove) {
      const rm = el('button', 'abx-btn abx-btn--quiet', 'Remove');
      rm.type = 'button';
      rm.dataset.removeFrom = book.id;
      row.appendChild(rm);
    }
    return row;
  }

  function renderGrid() {
    const groups = new Map();
    const books = state.books.filter(matches);
    for (const book of books) {
      const key = book.category || book.subcategory || book.subject || 'Uncategorized';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(book);
    }
    const keys = Array.from(groups.keys()).sort((a, b) => String(a).localeCompare(String(b)));
    for (const key of keys.slice(0, state.visible)) {
      const section = el('section', 'abx-group');
      const head = el('button', 'abx-group-head');
      head.type = 'button';
      head.dataset.group = key;
      head.appendChild(el('span', null, key));
      head.appendChild(el('span', 'abx-count', groups.get(key).length));
      section.appendChild(head);
      for (const book of groups.get(key).slice(0, PAGE)) section.appendChild(bookRow(book, false));
      state.body.appendChild(section);
    }
    if (!keys.length) state.body.appendChild(el('div', 'abx-empty', 'No books match this search.'));
  }

  // ------------------------------- graph -----------------------------------

  function renderGraph() {
    const host = el('div', 'abx-graph');
    state.body.appendChild(host);
    if (!window.KnowledgeGraph || typeof window.KnowledgeGraph.mount !== 'function') {
      host.appendChild(el('div', 'abx-empty', 'The knowledge graph is not available in this build.'));
      return;
    }
    try {
      state.graph = window.KnowledgeGraph.mount(host, { scope: 'library', embedded: true });
    } catch (err) {
      host.appendChild(el('div', 'abx-empty', 'The knowledge graph could not be mounted: ' + err.message));
    }
  }

  // ----------------------------- discovery ---------------------------------

  function normalizeRecommendations(raw) {
    if (Array.isArray(raw)) return raw;
    if (!raw) return [];
    return raw.recommendations || raw.data || raw.items || [];
  }

  function renderDiscovery() {
    const wrap = el('div', 'abx-discovery');
    wrap.appendChild(el('div', 'abx-panel-title', 'Based on your library and reading activity'));
    loadRecommendations().then((raw) => {
      if (!wrap.isConnected) return;
      const items = normalizeRecommendations(raw).filter((r) => {
        const key = String((r && (r.title || r.domain || r.name)) || '');
        return key && !state.dismissed.has(key);
      });
      if (!items.length) {
        wrap.appendChild(el('div', 'abx-empty', 'No recommendations available yet.'));
        return;
      }
      for (const item of items.slice(0, state.visible)) {
        const card = el('div', 'abx-rec');
        const key = String(item.title || item.domain || item.name);
        card.appendChild(el('div', 'abx-rec-title', key));
        const why = item.why || item.reason || item.source || 'Related to topics in your library.';
        card.appendChild(el('div', 'abx-rec-why', why));
        const dismiss = el('button', 'abx-btn abx-btn--quiet', 'Dismiss');
        dismiss.type = 'button';
        dismiss.dataset.dismiss = key;
        card.appendChild(dismiss);
        wrap.appendChild(card);
      }
    });
    state.body.appendChild(wrap);
  }

  // ------------------------------- render ----------------------------------

  function renderBody() {
    if (!state.mounted || !state.body) return;
    if (state.graph && typeof state.graph.destroy === 'function') {
      try { state.graph.destroy(); } catch (_) {}
    }
    state.graph = null;
    clear(state.body);
    if (state.mode === 'hierarchy') renderHierarchy();
    else if (state.mode === 'graph') renderGraph();
    else if (state.mode === 'discovery') renderDiscovery();
    else renderGrid();
    const sel = state.root.querySelector('[data-role="selection"]');
    if (sel) sel.textContent = state.selected.size + ' selected';
  }

  function report(kind) {
    if (kind === 'uncategorized') {
      const list = state.books.filter((b) => !b.category && !b.subcategory);
      toast(list.length + ' book(s) have no category assigned.');
    } else if (kind === 'duplicates') {
      loadDuplicates().then((rows) => toast('Duplicate groups: ' + (Array.isArray(rows) ? rows.length : 0)));
    } else if (kind === 'missing') {
      const list = state.books.filter((b) => !b.author || !b.page_count);
      toast(list.length + ' book(s) have missing metadata.');
    }
  }

  async function batch(op) {
    if (!state.selected.size) { toast('Select at least one book first.'); return; }
    const api = bridge().explorer;
    if (!api || typeof api.batch !== 'function') { toast('Bulk actions are unavailable in this build.'); return; }
    const value = op === 'addTag' ? 'explored' : undefined;
    const result = await safe(() => api.batch({ ids: Array.from(state.selected), op, value }), null)();
    toast(result ? 'Bulk action applied.' : 'Bulk action could not be applied.');
    state.selected.clear();
    renderBody();
  }

  function wire(root) {
    delegation(root, 'click', '[data-mode]', (_e, node) => {
      state.mode = node.dataset.mode;
      state.visible = PAGE;
      for (const b of root.querySelectorAll('[data-mode]')) b.classList.toggle('is-active', b === node);
      renderBody();
    });
    delegation(root, 'click', '[data-action="close"]', () => destroy());
    delegation(root, 'click', '[data-chevron]', (_e, node) => {
      const id = Number(node.dataset.chevron);
      if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
      renderBody();
    });
    delegation(root, 'click', '[data-open]', (_e, node) => {
      const book = state.books.find((b) => b.id === Number(node.dataset.open));
      openBook(book);
    });
    delegation(root, 'click', '[data-group]', (_e, node) => {
      const key = node.dataset.group;
      const siblings = node.parentElement.querySelectorAll('.abx-book');
      const hidden = siblings.length > 0 && Array.from(siblings).every((s) => s.hidden);
      for (const s of siblings) s.hidden = !hidden;
    });
    delegation(root, 'click', '[data-batch]', (_e, node) => batch(node.dataset.batch));
    delegation(root, 'click', '[data-report]', (_e, node) => report(node.dataset.report));
    delegation(root, 'click', '[data-dismiss]', (_e, node) => {
      state.dismissed.add(node.dataset.dismiss);
      renderBody();
    });
    delegation(root, 'click', '[data-removeFrom]', async (_e, node) => {
      const bookId = Number(node.dataset.removeFrom);
      const row = node.closest('[data-book-host]');
      const categoryId = row && Number(row.dataset.bookHost);
      const api = bridge().categories;
      if (!categoryId || !api || typeof api.removeBook !== 'function') return;
      await safe(() => api.removeBook(categoryId, bookId), null)();
      toast('Book removed from category.');
      renderBody();
    });
    delegation(root, 'change', '[data-pick]', (_e, node) => {
      const id = Number(node.dataset.pick);
      if (node.checked) state.selected.add(id); else state.selected.delete(id);
      const sel = root.querySelector('[data-role="selection"]');
      if (sel) sel.textContent = state.selected.size + ' selected';
    });
    delegation(root, 'dragstart', '.abx-book', (e, node) => {
      e.dataTransfer.setData('text/plain', String(node.dataset.bookId));
      e.dataTransfer.effectAllowed = 'copy';
    });
    delegation(root, 'dragover', '[data-category-id]', (e, node) => {
      e.preventDefault();
      node.classList.add('is-drop-target');
      e.dataTransfer.dropEffect = 'copy';
    });
    delegation(root, 'dragleave', '[data-category-id]', (_e, node) => node.classList.remove('is-drop-target'));
    delegation(root, 'drop', '[data-category-id]', async (e, node) => {
      e.preventDefault();
      node.classList.remove('is-drop-target');
      const bookId = Number(e.dataTransfer.getData('text/plain'));
      const categoryId = Number(node.dataset.categoryId);
      const api = bridge().categories;
      if (!bookId || !categoryId || !api || typeof api.addBook !== 'function') {
        toast('Category assignment is unavailable in this build.');
        return;
      }
      await safe(() => api.addBook(categoryId, bookId), null)();
      toast('Book filed under category.');
      renderBody();
    });
  }

  function mount() {
    destroy();
    const root = el('div', 'abx-root');
    root.id = 'allbooksExplorer';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Visual Knowledge Explorer');
    document.body.appendChild(root);
    buildHeader(root);
    buildToolbar(root);
    const body = el('div', 'abx-body');
    root.appendChild(body);
    state.root = root;
    state.body = body;
    state.mounted = true;
    wire(root);
    return Promise.all([loadBooks(), loadTree()]).then(([books, tree]) => {
      if (!state.mounted) return;
      state.books = Array.isArray(books) ? books : [];
      state.tree = Array.isArray(tree) ? tree : [];
      const crumbs = root.querySelector('[data-role="crumbs"]');
      if (crumbs) crumbTrailForFirst(tree, crumbs);
      renderBody();
    });
  }

  function crumbTrailForFirst(tree, host) {
    const first = Array.isArray(tree) && tree[0];
    if (!first) return;
    loadPath(first.id).then((path) => {
      if (!host.isConnected) return;
      clear(host);
      const parts = Array.isArray(path) ? path : [];
      if (!parts.length) host.appendChild(el('span', 'abx-empty', first.name || ''));
      for (const p of parts) host.appendChild(el('span', 'abx-crumb', p.name || 'Category'));
    });
  }

  function destroy() {
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    if (state.graph && typeof state.graph.destroy === 'function') {
      try { state.graph.destroy(); } catch (_) {}
    }
    state.graph = null;
    if (state.root && state.root.parentNode) state.root.parentNode.removeChild(state.root);
    state.root = null;
    state.body = null;
    state.mounted = false;
    state.selected.clear();
  }

  function refresh() {
    if (!state.mounted) return;
    Promise.all([loadBooks(), loadTree()]).then(([books, tree]) => {
      if (!state.mounted) return;
      state.books = Array.isArray(books) ? books : [];
      state.tree = Array.isArray(tree) ? tree : [];
      renderBody();
    });
  }

  window.AllBooksExplorer = { mount, destroy, refresh };
})();
