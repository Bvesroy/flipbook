/* ============================================================================
   App controller: bootstraps the shell, owns data loading and wires every
   command (toolbar, sidebar, keyboard, menu) to the same functions.
   ========================================================================== */
(() => {
  const { $, toast, prompt: promptDialog, confirm: confirmDialog, formatPages } = window.FB;
  const Store = window.Store;
  const isJournalWindow = new URLSearchParams(window.location.search).get('window') === 'journal';
  const isCorsoeWindow = new URLSearchParams(window.location.search).get('window') === 'corsoe';

  if (isJournalWindow) {
    document.body.classList.add('journal-window');
    document.title = 'Journal — Flipbook';
  } else if (isCorsoeWindow) {
    document.body.classList.add('corsoe-window');
    document.title = 'Corsoe — Athenaeum Course Library';
  }

  const app = $('app');
  const content = $('content');

  // ------------------------------ data loading ----------------------------

  async function loadHome() {
    try {
      const s = Store.state;
      const [home, collections, folders, categoryTree, tags] = await Promise.all([
        window.flipbook.libraryHome({ sort: s.sort, order: s.sortOrder }),
        window.flipbook.collections.list(),
        window.flipbook.folders.list(),
        window.flipbook.categories.tree({ includeCounts: true }),
        window.flipbook.tags.list()
      ]);
      Store.set({
        home,
        collections: collections.map((collection) => ({ ...collection, count: collection.itemCount })),
        folders,
        categoryTree,
        tags
      });
      return home;
    } catch (err) {
      toast('Could not load your library: ' + err.message, { kind: 'error' });
      return null;
    }
  }

  async function loadView() {
    const s = Store.state;
    try {
      if (s.view === 'home') {
        await loadHome();
        return;
      }
      if (s.view === 'publication') {
        // The publication lookup holds its own state; there is no book list to
        // load and nothing here should overwrite the pane it painted.
        return;
      }
      if (s.view === 'research-lab') {
        // The Research Lab fetches its own projects, sessions and sources.
        if (window.ResearchLab && typeof window.ResearchLab.paint === 'function') {
          window.ResearchLab.paint();
        }
        return;
      }
      if (s.view === 'favorites') {
        const books = await window.flipbook.libraryFavorites({ sort: s.sort, order: s.sortOrder });
        Store.set({ books });
        return;
      }
      if (s.view === 'reading') {
        const books = await window.flipbook.libraryInProgress(200);
        Store.set({ books });
        return;
      }
      if (s.view === 'to-read' || s.view === 'toRead' || s.view === 'finished') {
        const mark = s.view === 'toRead' ? 'to-read' : s.view;
        const books = await window.flipbook.libraryShelf(mark, { sort: s.sort, order: s.sortOrder });
        Store.set({ books });
        return;
      }
      if (s.view === 'collection') {
        const books = await window.flipbook.collections.books(s.collectionId, { sort: s.sort, order: s.sortOrder });
        Store.set({ books });
        return;
      }
      if (s.view === 'category') {
        const books = await window.flipbook.categories.books(s.categoryId, { recursive: true, sort: s.sort, order: s.sortOrder });
        Store.set({ books });
        return;
      }
      if (s.view === 'tag') {
        const books = await window.flipbook.tags.books(s.tagName, { sort: s.sort, order: s.sortOrder });
        Store.set({ books });
        return;
      }
      if (s.view === 'folder') {
        // A folder renders its own view; there is no book list to load.
        return;
      }
      if (s.view === 'learn') {
        // Learn owns its dashboard, folder tree, course lists and category
        // pages. It fetches exactly the surface the store names, so there is no
        // library slice to load here; only the sidebar needs repainting.
        renderSidebar();
        return;
      }
      if (s.view === 'corsoe' || s.view === 'academy') {
        // Corsoe (formerly Academy) owns its catalog, collections, learning paths,
        // drawer and player. Mounted/unmounted via Library.render wrapper below.
        renderSidebar();
        return;
      }
      if (s.view === 'bookintel') {
        // Batch 4 Book Intelligence owns its own shell and ten panels. It reads
        // through the `bookIntel` preload bridge; there is no library slice to
        // fetch here. Mount it into the same content surface other views use.
        if (window.BookIntel && typeof window.BookIntel.mount === 'function') {
          window.BookIntel.mount(content, {
            context: {
              api: (window.flipbook && window.flipbook.bookIntel) || null,
              books: Array.isArray(s.books) ? s.books : [],
              navigate: (bookId, page) => {
                if (window.flipbook && typeof window.flipbook.openBookAtPage === 'function') window.flipbook.openBookAtPage(bookId, page || 1);
                else Store.navigate('home');
              },
              openBook: (bookId) => { if (window.flipbook && typeof window.flipbook.openBook === 'function') window.flipbook.openBook(bookId); }
            }
          });
        }
        renderSidebar();
        return;
      }
      if (s.view === 'research') {
        // The research surfaces own their fetching: each one knows what it asks
        // arXiv for, and the library list here would be unrelated to it. The
        // sidebar still has to be repainted, or the section it just left stays
        // highlighted and no research item is marked as current.
        renderSidebar();
        return;
      }
      if (s.view === 'unified-discovery') {
        // Unified Discovery owns its own surface and bridges, so skip loading a
        // library book list here.
        renderSidebar();
        return;
      }
      if (s.view === 'discovery') {
        // Discovery surfaces fetch their own data through the discovery IPC
        // namespace, so there is no book list to load here either.
        renderSidebar();
        return;
      }
      if (s.view === 'graph') {
        // The knowledge graph reads its own snapshot through the graph IPC
        // namespace and keeps its own camera, filters and selection. Loading a
        // book list here would fetch data the surface never displays.
        renderSidebar();
        return;
      }
      if (s.view === 'personal-knowledge') {
        // Batch 6 Second Brain owns its own surface and fetches its own data
        // through the pk: bridge. Loading a book list here would paint data the
        // dashboard does not display and would cost a full library scan.
        renderSidebar();
        return;
      }
      if (s.view === 'journal') {
        // Journals fetch their own shelf and keep their own selection. There is
        // no library slice to load: a journal is a document, not a book row.
        if (window.JournalView) await window.JournalView.load();
        renderSidebar();
        return;
      }
      if (s.view === 'archives') {
        // Archives renders the folders AI runs created, not a book list.
        await window.ArchivesView.load();
        return;
      }
      if (s.view === 'analytics') {
        // The dashboard fetches its own aggregate from the intelligence IPC and
        // keeps its state across navigation, so there is no library slice to
        // load here.
        if (window.Intelligence) window.Intelligence.activate();
        renderSidebar();
        return;
      }
      if (s.view === 'finder') {
        // The finder loads the library itself: it needs every book, not the
        // current view's slice, and it keeps its own selection.
        await window.FinderView.load();
        return;
      }
      if (s.view === 'explorer') {
        // The Explorer owns its data, its chrome and its only scrolling region.
        // There is no book list for this function to load: the shell asks the
        // main process for exactly what the current section and view need.
        if (window.ExplorerShell) window.ExplorerShell.paint(content);
        renderSidebar();
        return;
      }
      const hasSearchFilters = s.searchFilters && Object.keys(s.searchFilters).length > 0;
      if (s.query || hasSearchFilters) {
        if (window.flipbook.searchUniversal) {
          const res = await window.flipbook.searchUniversal(s.query, s.searchFilters, { limit: 500 });
          // Search results are ranked by relevance; honor the same sort menu the
          // library uses so every display mode shows the requested order.
          let hits = Array.isArray(res.results) ? res.results.slice() : [];
          const scoreOf = (r) => Number(r && (r.score != null ? r.score : r.relevance)) || 0;
          const textOf = (r, key) => String((r && r.book && r.book[key]) || '').toLowerCase();
          if (s.sort === 'relevance') {
            hits.sort((a, b) => scoreOf(b) - scoreOf(a));
            if (s.sortOrder === 'asc') hits.reverse();
          } else if (s.sort === 'title' || s.sort === 'author' || s.sort === 'subcategory' || s.sort === 'published_at') {
            const key = s.sort === 'subcategory' ? 'subcategory' : s.sort === 'published_at' ? 'published_at' : s.sort;
            hits.sort((a, b) => textOf(a, key).localeCompare(textOf(b, key)));
            if (s.sortOrder === 'desc') hits.reverse();
          }
          Store.set({
            books: hits.map((r) => r.book),
            searchResultsMeta: {
              tookMs: res.tookMs,
              total: res.total,
              query: res.query,
              filters: res.filters
            }
          });
        } else {
          const books = await window.flipbook.librarySearch(s.query);
          Store.set({ books, searchResultsMeta: null });
        }
        return;
      }
      Store.set({ searchResultsMeta: null });
      if (s.view === 'all' && s.allBooksCollectionId != null) {
        const books = await window.flipbook.collections.books(s.allBooksCollectionId, { sort: s.sort, order: s.sortOrder });
        Store.set({ books });
      } else {
        const books = await window.flipbook.libraryAll({ sort: s.sort, order: s.sortOrder });
        Store.set({ books });
      }
    } catch (err) {
      toast('Could not load books: ' + err.message, { kind: 'error' });
    }
  }

  async function refresh() {
    await loadView();
    try {
      const [collections, folders, categoryTree, tags] = await Promise.all([
        window.flipbook.collections.list(),
        window.flipbook.folders.list(),
        window.flipbook.categories.tree({ includeCounts: true }),
        window.flipbook.tags.list()
      ]);
      Store.set({
        collections: collections.map((collection) => ({ ...collection, count: collection.itemCount })),
        folders,
        categoryTree,
        tags
      });
    } catch (_) {}
    // Learn where each visible book's bytes are before painting, so badges and
    // menus are right on the first frame rather than a tick later.
    await window.Library.loadFileStates(visibleBooks());
    renderSidebar();
    window.Library.render();
    // The additive explorer follows library changes without altering the view.
    if (window.AllBooksExplorer && typeof window.AllBooksExplorer.refresh === 'function') {
      window.AllBooksExplorer.refresh();
    }
    if (Store.state.inspectorOpen) {
      window.Inspector.render(Store.selectedBook());
    }
  }

  /** Every book the current view will draw. */
  function visibleBooks() {
    const s = Store.state;
    if (s.view === 'home' && s.home) {
      const seen = new Map();
      for (const b of [...s.home.inProgress, ...s.home.recent, ...s.home.added, ...s.home.favorites]) {
        if (b && b.id != null) seen.set(b.id, b);
      }
      return [...seen.values()];
    }
    if (s.view === 'archives' || s.view === 'finder') return window.FinderView && window.FinderView.state ? window.FinderView.state.books : [];
    if (s.view === 'analytics' || s.view === 'explorer' || s.view === 'learn' || s.view === 'academy' || s.view === 'corsoe') return [];
    return s.books || [];
  }

  window.Library = window.Library || {};
  window.Library.refresh = refresh;
  window.Library.loadView = loadView;
  window.Library.visibleBooks = visibleBooks;

  let academyMounted = false;
  const origLibraryRender = window.Library.render;
  if (typeof origLibraryRender === 'function') {
    window.Library.render = function patchedLibraryRender(...args) {
      const s = Store.state;
      if (s.view === 'corsoe' || s.view === 'academy') {
        if (!academyMounted) {
          academyMounted = true;
          content.innerHTML = '';
          if (window.AcademyView && typeof window.AcademyView.mount === 'function') {
            window.AcademyView.mount(content, {
              courseId: s.academyCourseId || null,
              lessonId: s.academyLessonId || null
            });
          }
        } else if (s.academyCourseId && window.AcademyView && typeof window.AcademyView.openCourse === 'function') {
          window.AcademyView.openCourse(s.academyCourseId, s.academyLessonId || null);
        }
        return;
      }
      if (academyMounted) {
        academyMounted = false;
        if (window.AcademyView && typeof window.AcademyView.unmount === 'function') {
          window.AcademyView.unmount();
        }
      }
      return origLibraryRender.apply(this, args);
    };
  }

  if (window.flipbook && window.flipbook.academy && typeof window.flipbook.academy.onChanged === 'function') {
    window.flipbook.academy.onChanged(() => {
      if (academyMounted && (Store.state.view === 'corsoe' || Store.state.view === 'academy') && window.AcademyView && typeof window.AcademyView.refresh === 'function') {
        window.AcademyView.refresh();
      }
    });
  }

  // -------------------------------- sidebar -------------------------------

  function navItem({ label, icon, count, active, onClick }) {    const btn = document.createElement('button');
    btn.className = 'navitem' + (active ? ' is-active' : '');
    btn.type = 'button';
    const iconWrap = document.createElement('span');
    iconWrap.className = 'navitem__icon';
    iconWrap.appendChild(window.Icons.icon(icon, { size: 15 }));
    const text = document.createElement('span');
    text.className = 'navitem__label';
    text.textContent = label;
    btn.appendChild(iconWrap);
    btn.appendChild(text);
    if (count != null) {
      const c = document.createElement('span');
      c.className = 'navitem__count';
      c.textContent = String(count);
      btn.appendChild(c);
    }
    btn.addEventListener('click', onClick);
    return btn;
  }

  let draggingCollectionId = null;

  function collectCollectionDescendants(rootId, collections) {
    const blocked = new Set([String(rootId)]);
    const childrenByParent = new Map();
    for (const item of collections || []) {
      if (!item || !item.parentId) continue;
      const parentKey = String(item.parentId);
      if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, []);
      childrenByParent.get(parentKey).push(String(item.id));
    }
    const queue = [String(rootId)];
    while (queue.length > 0) {
      const current = queue.shift();
      for (const childId of childrenByParent.get(current) || []) {
        if (!blocked.has(childId)) {
          blocked.add(childId);
          queue.push(childId);
        }
      }
    }
    return blocked;
  }

  function buildCollectionTree(collections) {
    const items = Array.isArray(collections) ? collections : [];
    const byId = new Map(items.map((c) => [String(c.id), c]));
    const childrenByParent = new Map();
    const roots = [];
    for (const col of items) {
      const id = String(col.id);
      const parentId = col.parentId ? String(col.parentId) : null;
      if (parentId && parentId !== id && byId.has(parentId)) {
        if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
        childrenByParent.get(parentId).push(col);
      } else {
        roots.push(col);
      }
    }
    const rows = [];
    const visited = new Set();
    const walk = (col, depth) => {
      const id = String(col.id);
      if (visited.has(id)) return;
      visited.add(id);
      rows.push({ col, depth });
      for (const child of childrenByParent.get(id) || []) {
        walk(child, depth + 1);
      }
    };
    for (const root of roots) walk(root, 0);
    for (const col of items) {
      if (!visited.has(String(col.id))) walk(col, 0);
    }
    return rows;
  }

  function renderSidebar() {
    const s = Store.state;

    // While Discovery is on screen the hub owns the subsection: its top nav and
    // rail switch panes without routing through Store, so read the hub state to
    // keep the sidebar highlight in agreement. Top-nav subview names
    // (discover/journals/topics/collections/saved/history) are all the hub's
    // search pane — see discovery-hub.js buildTopNav.
    let effectiveDiscovery = s.discoveryView || 'search';
    if (s.view === 'discovery' && window.DiscoveryHub && window.DiscoveryHub.state) {
      const hubState = window.DiscoveryHub.state;
      // The pane is the sidebar's unit; subview names (journals, topics, saved…)
      // are only sections inside the search pane.
      effectiveDiscovery = hubState.pane || hubState.subview || effectiveDiscovery;
      if (effectiveDiscovery === 'discover' || effectiveDiscovery === 'journals' ||
          effectiveDiscovery === 'topics' || effectiveDiscovery === 'collections' ||
          effectiveDiscovery === 'saved' || effectiveDiscovery === 'history') {
        effectiveDiscovery = 'search';
      }
    }

    document.querySelectorAll('[data-view]').forEach((el) => {
      const view = el.dataset.view;
      // Research is one section with eight surfaces, so a bare view match would
      // light up all eight at once.
      if (view === 'research') {
        el.classList.toggle('is-active', s.view === 'research' && (el.dataset.research || 'discover') === (s.researchView || 'discover'));
        return;
      }
      // Discovery is likewise one section with five surfaces.
      if (view === 'discovery') {
        el.classList.toggle('is-active', s.view === 'discovery' && (el.dataset.discovery || 'search') === effectiveDiscovery);
        return;
      }
      const currentView = s.view === 'academy' ? 'corsoe' : s.view;
      const targetView = view === 'academy' ? 'corsoe' : view;
      el.classList.toggle('is-active', currentView === targetView);
    });

    // Screen readers get the same active-section signal as the visual highlight.
    document.querySelectorAll('#discoveryGroup .navitem[data-discovery]').forEach((btn) => {
      const active = s.view === 'discovery' && (btn.dataset.discovery || 'search') === effectiveDiscovery;
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    document.querySelectorAll('#discoveryGroup .navitem[data-view="unified-discovery"]').forEach((btn) => {
      if (s.view === 'unified-discovery') btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    // Collections (rendered as a nested tree via col.parentId)
    const list = $('collectionList');
    list.replaceChildren();
    const treeRows = buildCollectionTree(s.collections);
    for (const { col, depth } of treeRows) {
      const btn = navItem({
        label: col.name,
        icon: col.icon || 'folder',
        count: col.itemCount,
        active: s.view === 'collection' && s.collectionId === col.id,
        onClick: () => {
          Store.navigate('collection', { collectionId: col.id });
          loadView().then(() => {
            renderSidebar();
            window.Library.render();
          });
        }
      });
      btn.dataset.collection = String(col.id);
      btn.dataset.depth = String(depth);
      if (col.parentId) btn.dataset.parentId = String(col.parentId);
      if (depth > 0) {
        btn.classList.add('navitem--nested');
        btn.style.paddingLeft = `calc(var(--space-2) + ${depth * 14}px)`;
        const branch = document.createElement('span');
        branch.className = 'navitem__branch';
        branch.setAttribute('aria-hidden', 'true');
        btn.prepend(branch);
      }
      const icon = btn.querySelector('.navitem__icon');
      if (icon) {
        icon.classList.add('collection-nav__icon');
        icon.dataset.color = col.color || 'slate';
      }
      btn.draggable = true;
      btn.addEventListener('dragstart', (e) => {
        draggingCollectionId = String(col.id);
        btn.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(col.id));
        }
      });
      btn.addEventListener('dragend', () => {
        draggingCollectionId = null;
        btn.classList.remove('is-dragging');
        list.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
      });
      btn.addEventListener('dragover', (e) => {
        const sourceId = draggingCollectionId;
        if (!sourceId || sourceId === String(col.id)) return;
        const blocked = collectCollectionDescendants(sourceId, s.collections);
        if (blocked.has(String(col.id))) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        btn.classList.add('is-drop-target');
      });
      btn.addEventListener('dragleave', () => {
        btn.classList.remove('is-drop-target');
      });
      btn.addEventListener('drop', async (e) => {
        e.preventDefault();
        btn.classList.remove('is-drop-target');
        const childId = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || draggingCollectionId;
        draggingCollectionId = null;
        if (!childId || String(childId) === String(col.id)) return;
        const blocked = collectCollectionDescendants(childId, Store.state.collections);
        if (blocked.has(String(col.id))) return;
        try {
          await window.flipbook.collections.link(childId, col.id);
          await loadHome();
          renderSidebar();
          const child = Store.state.collections.find((c) => String(c.id) === String(childId));
          toast(`Linked “${child ? child.name : 'collection'}” under “${col.name}”`);
        } catch (err) {
          toast('Could not link collection: ' + err.message, { kind: 'error' });
        }
      });
      btn.addEventListener('contextmenu', (e) => collectionMenu(e, col));
      list.appendChild(btn);
    }
    if (s.collections.length === 0) {
      const hint = document.createElement('div');
      hint.style.padding = '2px var(--space-3)';
      hint.style.fontSize = 'var(--text-xs)';
      hint.style.color = 'var(--fg-quaternary)';
      hint.textContent = 'No collections yet';
      list.appendChild(hint);
    }

    renderFolderList(s);
    if (window.Organization && window.Organization.renderTree) {
      window.Organization.renderTree();
    }

    // Counts
    if (s.home && s.home.totals) {
      const countAll = $('countAll');
      if (countAll) countAll.textContent = s.home.totals.books ? String(s.home.totals.books) : '';
    }
    // Research counts are refreshed by the section itself, because they describe
    // papers rather than the whole library.
    if (window.Research && window.Research.counts) {
      const counts = window.Research.counts();
      const savedEl = $('countResearchSaved');
      const dlEl = $('countResearchDownloads');
      if (savedEl) savedEl.textContent = counts.saved ? String(counts.saved) : '';
      if (dlEl) dlEl.textContent = counts.downloaded ? String(counts.downloaded) : '';
    }
    // Anna's Archive counts are its own: a saved archive record is not a saved
    // paper, and mixing the two would make both badges lie.
    if (window.Annas && window.Annas.counts) {
      const counts = window.Annas.counts();
      const savedEl = $('countAnnasSaved');
      const dlEl = $('countAnnasDownloads');
      if (savedEl) savedEl.textContent = counts.saved ? String(counts.saved) : '';
      if (dlEl) dlEl.textContent = counts.downloads ? String(counts.downloads) : '';
    }
    const archiveCount = $('countArchives');
    if (archiveCount) {
      // The count is the number of AI-created folders, read from the same
      // report the view renders, so the badge never disagrees with the page.
      archiveCount.textContent = s.archiveFolderCount ? String(s.archiveFolderCount) : '';
    }
    // Movement indicator and hover depth follow the row that is now current.
    if (window.NavMotion) window.NavMotion.sync();
  }

  // ------------------------------- folders --------------------------------

  /**
   * The Folders group in the sidebar: registered real directories, plus the
   * two ways to add one. Separate from Collections because a folder is a place
   * you browse and a collection is a label you apply to books.
   */
  function renderFolderList(s) {
    const host = $('folderList');
    if (!host) return;
    host.replaceChildren();

    for (const folder of s.folders || []) {
      const btn = navItem({
        label: folder.name,
        icon: folder.kind === 'cloud' ? 'cloud' : 'folder',
        active: s.view === 'folder' && s.folderId === folder.id,
        onClick: () => window.FolderView.openFolder(folder.id)
      });
      btn.dataset.folder = String(folder.id);
      btn.title = folder.path || folder.name;
      btn.addEventListener('contextmenu', (e) =>
        window.FolderView.showFolderMenu(e, folder, {
          onRename: (f) => renameFolderEntry(f),
          onRemove: (f) => window.FolderView.removeFolder(f),
          onDelete: (f) => window.FolderView.deleteFolder(f)
        })
      );
      host.appendChild(btn);
    }

    if (!(s.folders || []).length) {
      const hint = document.createElement('div');
      hint.className = 'sidebar__hint';
      hint.textContent = 'No folders yet';
      host.appendChild(hint);
    }
  }

  async function renameFolderEntry(folder) {
    const name = await promptDialog('Rename Folder', folder.name, { confirm: 'Rename' });
    if (!name || !name.trim() || name.trim() === folder.name) return;
    try {
      await window.flipbook.folders.rename(folder.id, name.trim());
      await refresh();
      toast('Folder renamed');
    } catch (err) {
      toast('Could not rename that folder: ' + err.message, { kind: 'error' });
    }
  }

  function collectionMenu(event, col) {
    event.preventDefault();    event.stopPropagation();
    const menu = document.createElement('div');
    menu.className = 'popover popover--context';
    menu.style.position = 'fixed';
    menu.style.top = `${event.clientY}px`;
    menu.style.left = `${event.clientX}px`;
    menu.style.transformOrigin = 'top left';

    const items = [
      { label: 'Rename…', run: () => renameCollection(col) },
      { label: 'Link under Collection…', run: () => linkCollectionToParent(col) },
      ...(col.parentId ? [{ label: 'Unlink from Parent', run: () => unlinkCollectionFromParent(col) }] : []),
      { label: 'Delete Collection…', danger: true, run: () => deleteCollection(col) }
    ];
    for (const item of items) {
      const btn = document.createElement('button');
      btn.className = 'menuitem';
      btn.type = 'button';
      btn.textContent = item.label;
      if (item.danger) btn.style.color = 'var(--danger)';
      btn.addEventListener('click', () => {
        menu.remove();
        item.run();
      });
      menu.appendChild(btn);
    }
    document.body.appendChild(menu);
    const close = (e) => {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener('mousedown', close, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  // ------------------------------- commands -------------------------------

  async function newCollection() {
    const details = await window.CollectionDialogs.create();
    if (!details) return;
    try {
      const collection = await window.flipbook.collections.create(details);
      await loadHome();
      Store.navigate('collection', { collectionId: collection.id });
      await loadView();
      renderSidebar();
      window.Library.render();
      toast(`Created “${collection.name}”`);

      const localPaths = [
        ...(Array.isArray(details.books) ? details.books : []),
        ...(Array.isArray(details.folders) ? details.folders : [])
      ];
      if (localPaths.length > 0) {
        const res = await window.flipbook.importPaths(localPaths);
        await addImportedBooks(res && res.imported, collection);
        reportImport(res, collection);
      }

      const driveLinks = Array.isArray(details.driveLinks) && details.driveLinks.length > 0
        ? details.driveLinks
        : (details.sourceType === 'google-drive' && details.sourceUrl ? [details.sourceUrl] : []);
      if (driveLinks.length > 0) {
        await importLinksToCollection(driveLinks, collection);
      }
    } catch (err) {
      toast('Could not create that collection: ' + err.message, { kind: 'error' });
    }
  }

  async function renameCollection(col) {
    const name = await promptDialog('Rename Collection', col.name, { confirm: 'Rename' });
    if (!name || !name.trim() || name.trim() === col.name) return;
    try {
      await window.flipbook.collections.update(col.id, { name: name.trim() });
      await loadHome();
      renderSidebar();
      toast('Collection renamed');
    } catch (err) {
      toast('Could not rename that collection: ' + err.message, { kind: 'error' });
    }
  }

  async function linkCollectionToParent(col) {
    const parentId = await window.CollectionDialogs.linkCollection(col, Store.state.collections);
    if (parentId === undefined) return;
    try {
      await window.flipbook.collections.link(col.id, parentId);
      await loadHome();
      renderSidebar();
      if (parentId === null) {
        toast(`Unlinked “${col.name}”`);
      } else {
        const parent = Store.state.collections.find((c) => String(c.id) === String(parentId));
        toast(`Linked “${col.name}” under “${parent ? parent.name : 'collection'}”`);
      }
    } catch (err) {
      toast('Could not link that collection: ' + err.message, { kind: 'error' });
    }
  }

  async function unlinkCollectionFromParent(col) {
    try {
      await window.flipbook.collections.link(col.id, null);
      await loadHome();
      renderSidebar();
      toast(`Unlinked “${col.name}”`);
    } catch (err) {
      toast('Could not unlink that collection: ' + err.message, { kind: 'error' });
    }
  }

  async function deleteCollection(col) {
    const ok = await confirmDialog(
      `Delete “${col.name}”?`,
      'The books stay in your library. Only the collection is removed.',
      { confirm: 'Delete Collection', danger: true }
    );
    if (!ok) return;
    try {
      await window.flipbook.collections.remove(col.id);
      if (Store.state.allBooksCollectionId === col.id) {
        Store.set({ allBooksCollectionId: null });
      }
      if (Store.state.view === 'collection' && Store.state.collectionId === col.id) {
        Store.navigate('home');
      }
      await refresh();
      toast('Collection deleted');
    } catch (err) {
      toast('Could not delete that collection: ' + err.message, { kind: 'error' });
    }
  }

  async function promptImportDestinations({ summary, selectedCollectionId = null } = {}) {
    const [courses] = await Promise.all([
      window.flipbook.learn?.courses?.list ? window.flipbook.learn.courses.list().catch(() => []) : Promise.resolve([]),
      loadHome()
    ]);
    return window.CollectionDialogs.destinations({
      workspaces: window.TabManager ? window.TabManager.spaces() : [],
      collections: Store.state.collections,
      courses,
      selectedCollectionId,
      summary
    });
  }

  function formatDestinationSummary(applied) {
    if (!applied || !applied.bookCount || !applied.placeCount) return '';
    const parts = [];
    if (applied.collectionCount) parts.push(`${applied.collectionCount} ${applied.collectionCount === 1 ? 'collection' : 'collections'}`);
    if (applied.workspaceCount) parts.push(`${applied.workspaceCount} ${applied.workspaceCount === 1 ? 'workplace' : 'workplaces'}`);
    if (applied.courseCount) parts.push(`${applied.courseCount} ${applied.courseCount === 1 ? 'course' : 'courses'}`);
    const bookLabel = `${applied.bookCount} ${applied.bookCount === 1 ? 'book' : 'books'}`;
    return parts.length
      ? `Added ${bookLabel} to ${parts.join(', ')}`
      : `Added ${bookLabel} to ${applied.placeCount} ${applied.placeCount === 1 ? 'place' : 'places'}`;
  }

  async function assignCollection(book) {
    try {
      const destinations = await promptImportDestinations({
        summary: `Add “${book.title || 'this book'}” to any combination of places.`
      });
      if (!destinations) return;
      const applied = await applyDestinations([book.id], destinations, [book]);
      await refresh();
      const summary = formatDestinationSummary(applied);
      if (summary) toast(summary);
    } catch (err) {
      toast('Could not add the book: ' + err.message, { kind: 'error' });
    }
  }

  async function importBooks(collection) {
    const explicitCollection = collection && collection.id != null ? collection : null;
    const targetCollection = explicitCollection || activeCollection();
    try {
      if (!explicitCollection
          && window.flipbook
          && typeof window.flipbook.pickPaths === 'function'
          && typeof window.flipbook.importPaths === 'function'
          && window.CollectionDialogs
          && typeof window.CollectionDialogs.destinations === 'function') {
        const picked = await window.flipbook.pickPaths({ mode: 'files' });
        if (!picked || picked.canceled || !Array.isArray(picked.filePaths) || !picked.filePaths.length) return;
        const names = picked.filePaths.map((p) => String(p).split(/[\\/]/).pop()).filter(Boolean);
        const firstNames = names.slice(0, 3).join(', ');
        const summary = `Choose where to add ${picked.filePaths.length === 1 ? 'this book' : `these ${picked.filePaths.length} books`}${firstNames ? `: ${firstNames}${names.length > 3 ? ', …' : ''}` : ''}.`;
        const destinations = await promptImportDestinations({
          selectedCollectionId: targetCollection && targetCollection.id,
          summary
        });
        if (!destinations) return;
        toast(`Importing ${picked.filePaths.length} ${picked.filePaths.length === 1 ? 'book' : 'books'}…`);
        const res = await window.flipbook.importPaths(picked.filePaths);
        const imported = Array.isArray(res && res.imported) ? res.imported : [];
        const ids = [...new Set(imported.filter((book) => book && book.id != null).map((book) => Number(book.id)))];
        if (ids.length) {
          const applied = await applyDestinations(ids, destinations, imported);
          const msg = formatDestinationSummary(applied);
          if (msg) toast(msg);
        }
        reportImport(res);
        await refresh();
        return;
      }

      const res = await window.flipbook.importBooks();
      await addImportedBooks(res && res.imported, targetCollection);
      reportImport(res, targetCollection);
    } catch (err) {
      toast('Import failed: ' + err.message, { kind: 'error' });
    }
  }

  async function importFolder(collection) {
    const targetCollection = (collection && collection.id != null ? collection : null) || activeCollection();
    try {
      if (window.flipbook
          && typeof window.flipbook.pickPaths === 'function'
          && typeof window.flipbook.importPaths === 'function'
          && window.CollectionDialogs
          && typeof window.CollectionDialogs.destinations === 'function') {
        const picked = await window.flipbook.pickPaths({ mode: 'folders' });
        if (!picked || picked.canceled || !Array.isArray(picked.filePaths) || !picked.filePaths.length) return;
        const names = picked.filePaths.map((p) => String(p).split(/[\\/]/).pop()).filter(Boolean);
        const firstNames = names.slice(0, 3).join(', ');
        const summary = `Choose where to add books from ${picked.filePaths.length === 1 ? 'this folder' : `these ${picked.filePaths.length} folders`}${firstNames ? `: ${firstNames}${names.length > 3 ? ', …' : ''}` : ''}.`;
        const destinations = await promptImportDestinations({
          selectedCollectionId: targetCollection && targetCollection.id,
          summary
        });
        if (!destinations) return;
        toast('Scanning folder…');
        const res = await window.flipbook.importPaths(picked.filePaths);
        const imported = Array.isArray(res && res.imported) ? res.imported : [];
        const ids = [...new Set(imported.filter((book) => book && book.id != null).map((book) => Number(book.id)))];
        if (ids.length) {
          const applied = await applyDestinations(ids, destinations, imported);
          const msg = formatDestinationSummary(applied);
          if (msg) toast(msg);
        }
        reportImport(res);
        await refresh();
        return;
      }

      toast('Scanning folder…');
      const res = await window.flipbook.importFolder();
      await addImportedBooks(res && res.imported, targetCollection);
      reportImport(res, targetCollection);
    } catch (err) {
      toast('Import failed: ' + err.message, { kind: 'error' });
    }
  }

  function activeCollection() {
    const s = Store.state;
    if (s.view !== 'collection' || s.collectionId == null) return null;
    return s.collections.find((collection) => collection.id === s.collectionId) || {
      id: s.collectionId,
      name: 'this collection'
    };
  }

  async function addImportedBooks(books, collection) {
    if (!collection || !Array.isArray(books)) return;
    const ids = [...new Set(books.filter((book) => book && book.id != null).map((book) => Number(book.id)))];
    await Promise.all(ids.map((bookId) => window.flipbook.collections.addItem(collection.id, { bookId })));
  }

  async function applyDestinations(bookIds, destinations, books = []) {
    const ids = [...new Set((bookIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
    if (!ids.length || !destinations) {
      return { bookCount: 0, collectionCount: 0, workspaceCount: 0, courseCount: 0, placeCount: 0 };
    }
    const collectionIds = [...new Set((destinations.collections || []).map((id) => String(id)))];
    const newCollections = Array.isArray(destinations.newCollections) ? destinations.newCollections : [];
    const workspaces = destinations.workspaces || [];
    const courses = destinations.courses || [];

    for (const rawName of newCollections) {
      const name = String(rawName || '').trim();
      if (!name) continue;
      const created = await window.flipbook.collections.create({ name, icon: 'folder', color: 'blue' });
      if (created && created.id != null && !collectionIds.includes(String(created.id))) {
        collectionIds.push(String(created.id));
      }
    }

    for (const collectionId of collectionIds) {
      await Promise.all(ids.map((bookId) => window.flipbook.collections.addItem(collectionId, { bookId })));
    }
    for (const workspaceId of workspaces) {
      const result = window.TabManager && window.TabManager.addBooksToSpace(ids, workspaceId, books);
      if (!result || result.missing) throw new Error('A selected workplace is no longer available.');
    }
    for (const courseId of courses) {
      await window.flipbook.learn.courses.addBooks(courseId, ids);
    }
    return {
      bookCount: ids.length,
      collectionCount: collectionIds.length,
      workspaceCount: workspaces.length,
      courseCount: courses.length,
      placeCount: collectionIds.length + workspaces.length + courses.length
    };
  }

  async function addFolderContentsToCollection(folderId, collection) {
    const result = await window.flipbook.folders.importContents(folderId, { recursive: true });
    await addImportedBooks(result.imported, collection);
    return result;
  }

  async function addFolderToCollection(collection) {
    try {
      const entry = await window.flipbook.folders.addFromDialog();
      if (!entry) return;
      const result = await addFolderContentsToCollection(entry.folder.id, collection);
      const count = (result.imported || []).length;
      if (count) {
        toast(`Added ${count} ${count === 1 ? 'book' : 'books'} from “${entry.folder.name}” to “${collection.name}”`);
      } else {
        toast(`“${entry.folder.name}” was added to your library, but it contains no readable books for “${collection.name}”.`);
      }
      if (result.failed) toast(`${result.failed} files could not be added`, { kind: 'error' });
      await refresh();
    } catch (err) {
      toast('Could not add that folder to the collection: ' + err.message, { kind: 'error' });
    }
  }

  async function importLinksToCollection(links, collection) {
    try {
      const result = await window.flipbook.addStreamLinks(links);
      const added = Array.isArray(result && result.added) ? result.added : [];
      const failed = Array.isArray(result && result.failed) ? result.failed : [];
      const books = added.filter((entry) => entry && !entry.isFolderEntry);
      const folderEntries = added.filter((entry) => entry && entry.isFolderEntry);
      for (const folder of folderEntries) {
        try {
          const contents = await window.flipbook.folders.importContents(folder.id, { recursive: true });
          books.push(...(contents.imported || []));
          if (contents.failed) failed.push({ error: `${contents.failed} books in “${folder.name}” could not be imported` });
        } catch (error) {
          failed.push({ error: `Could not import “${folder.name}”: ${error.message}` });
        }
      }
      await addImportedBooks(books, collection);
      const count = new Set(books.filter((book) => book && book.id != null).map((book) => String(book.id))).size;
      if (count) {
        toast(`Added ${count} ${count === 1 ? 'book' : 'books'} to “${collection.name}”`);
      } else if (folderEntries.length) {
        toast(`Added “${folderEntries[0].name}” to your library, but it contains no readable books for “${collection.name}”.`);
      }
      for (const item of failed) toast(item.error, { kind: 'error' });
      if (failed.length && !added.length) toast('Nothing could be added', { kind: 'error' });
      if (!count && !failed.length && !folderEntries.length) toast('No books were found at that link', { kind: 'error' });
      await refresh();
      return { added: count, failed: failed.length };
    } catch (error) {
      toast('Could not add that link: ' + error.message, { kind: 'error' });
      return { added: 0, failed: 1 };
    }
  }

  async function handleDroppedFiles(files) {
    const dropped = Array.from(files || []).filter(Boolean);
    if (!dropped.length) return;
    try {
      const collection = activeCollection();
      const names = dropped.map((file) => typeof file === 'string' ? file.split(/[\\/]/).pop() : file.name).filter(Boolean);
      const firstNames = names.slice(0, 3).join(', ');
      const summary = `Choose where to add ${dropped.length === 1 ? 'this item' : `these ${dropped.length} items`}${firstNames ? `: ${firstNames}${names.length > 3 ? ', …' : ''}` : ''}.`;
      const destinations = await promptImportDestinations({
        selectedCollectionId: collection && collection.id,
        summary
      });
      if (!destinations) return;

      toast(`Importing ${dropped.length} ${dropped.length === 1 ? 'item' : 'items'}…`);
      const result = await window.flipbook.importPaths(dropped);
      const imported = Array.isArray(result && result.imported) ? result.imported : [];
      const ids = [...new Set(imported.filter((book) => book && book.id != null).map((book) => Number(book.id)))];
      if (ids.length) {
        const applied = await applyDestinations(ids, destinations, imported);
        const msg = formatDestinationSummary(applied);
        if (msg) toast(msg);
      }
      reportImport(result);
      if (result && Array.isArray(result.collections) && result.collections.length) {
        const firstCol = result.collections[0];
        if (firstCol && firstCol.name) {
          toast(`Collection "${firstCol.name}" will auto-update when new books are added`);
        }
      }
      await refresh();
    } catch (error) {
      toast('Could not add the dropped files: ' + error.message, { kind: 'error' });
    }
  }

  /**
   * Say what the import did, and — when something failed — why.
   *
   * "1 failed" on its own is the reason this report exists: the file was not
   * imported, and the person had no way to learn what was wrong with it. The
   * first described failure is shown, with the count of the rest.
   */
  function reportImport(res, collection = null) {
    const payload = Array.isArray(res) ? { imported: res, failed: 0, errors: [] } : (res || {});
    const imported = Array.isArray(payload.imported) ? payload.imported.length : 0;
    const failures = Array.isArray(payload.errors) ? payload.errors.filter((entry) => entry && entry.message) : [];
    const failed = Number(payload.failed) || failures.length;

    if (imported === 0 && failed === 0) {
      toast('Nothing new to import');
    } else if (imported === 0 && failures.length) {
      const first = failures[0].message;
      const extra = failures.length > 1 ? ` (+${failures.length - 1} more)` : '';
      toast(`Import failed: ${first}${extra}`, { kind: 'error' });
    } else {
      const destination = collection ? ` to “${collection.name}”` : '';
      const bits = [`Imported ${imported} ${imported === 1 ? 'book' : 'books'}${destination}`];
      if (failed) bits.push(`${failed} failed${failures.length ? `: ${failures[0].message}` : ''}`);
      toast(bits.join(' · '), failed ? { kind: 'error' } : undefined);
    }
    refresh();
  }

  async function openSelected() {
    const book = Store.selectedBook();
    if (book) openBook(book);
  }

  async function toggleFavorite(book) {
    const target = book || Store.selectedBook();
    if (!target) return;
    try {
      const on = await window.flipbook.toggleFavorite(target.id);
      target.is_favorite = on ? 1 : 0;
      toast(on ? 'Added to Favorites' : 'Removed from Favorites');
      await refresh();
    } catch (err) {
      toast('Could not update favorites: ' + err.message, { kind: 'error' });
    }
  }

  /**
   * Removing and deleting are separate commands, and neither is guessed from
   * the other. Both start from the same sheet so the choice is explicit:
   * leaving the library, or moving the file to the Trash.
   *
   * `deleteBook` is the fast path for "Move to Trash" being chosen directly.
   */
  async function removeBook(book) {
    return runRemoval(book, { intent: 'remove' });
  }

  async function deleteBook(book) {
    return runRemoval(book, { intent: 'delete' });
  }

  async function runRemoval(book, { intent }) {
    const target = book || Store.selectedBook();
    if (!target) return false;

    // Ask the main process what this book can do instead of inferring it here.
    // A cloud book therefore cannot even reach a destructive path.
    let caps;
    try {
      caps = await window.flipbook.capabilities(target.id);
    } catch (err) {
      toast('That book is no longer in the library', { kind: 'error' });
      await refresh();
      return false;
    }

    if (caps.cloud) {
      toast('Cloud books have no file on this Mac to remove or delete.', { kind: 'error' });
      return false;
    }

    let choice;
    if (intent === 'delete') {
      if (!caps.canDelete) {
        toast('This book has no local file to move to the Trash', { kind: 'error' });
        return false;
      }
      let ok = false;
      if (window.flipbook && window.flipbook.confirmDelete) {
        try {
          ok = await window.flipbook.confirmDelete({
            title: target.title || 'Untitled',
            path: target.path,
            isFolder: false
          });
        } catch (e) {
          ok = await confirmDialog(
            `Move “${target.title}” to the Trash?`,
            `The file at “${target.path}” will be moved to the macOS Trash and removed from Flipbook. You can put it back from Finder.`,
            { confirm: 'Move to Trash', danger: true }
          );
        }
      } else {
        ok = await confirmDialog(
          `Move “${target.title}” to the Trash?`,
          `The file at “${target.path}” will be moved to the macOS Trash and removed from Flipbook. You can put it back from Finder.`,
          { confirm: 'Move to Trash', danger: true }
        );
      }
      if (!ok) return false;
      choice = 'delete';
    } else if (intent === 'remove') {
      if (!caps.canRemove) return false;
      choice = 'remove';
    } else {
      choice = await window.RemoveSheet.ask(target, caps);
      if (!choice) return false;
    }

    if (choice === 'delete' && !caps.canDelete) {
      toast('This book has no local file to move to the Trash', { kind: 'error' });
      return false;
    }

    try {
      if (Store.state.selectionId === target.id) Store.closeInspector();

      const result =
        choice === 'delete'
          ? await window.flipbook.deleteFile(target.id)
          : await window.flipbook.removeFromLibrary(target.id);

      // Let the item leave the grid before the list is rebuilt, so the motion
      // reads as the item going away rather than the view reloading.
      await window.RemoveSheet.animateOut(target.id);

      await refresh();

      if (choice === 'delete') {
        toast(`“${result.title || target.title}” moved to the Trash`);
      } else {
        toast(`“${result.title || target.title}” removed from Flipbook`);
      }
      for (const w of result.warnings || []) toast(w, { kind: 'error' });
      return true;
    } catch (err) {
      // A refused or failed operation changes nothing, so the library is left
      // exactly as it was and the reason is reported.
      toast(err.message || 'That book could not be removed', { kind: 'error' });
      return false;
    }
  }

  async function openBook(book) {
    if (!book) return;
    // 3D Shared-Axis Book Opening Choreography
    const bookId = book.id != null ? book.id : book;
    const coverEl = document.querySelector(`.book[data-id="${bookId}"] .book__cover`) ||
                    document.querySelector(`[data-book-id="${bookId}"] .book__cover`) ||
                    document.querySelector(`.book .book__cover`);
    const prefersReduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (coverEl && !prefersReduced) {
      try {
        const rect = coverEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const proxy = document.createElement('div');
          proxy.className = 'book-opening-proxy';
          proxy.style.left = `${rect.left}px`;
          proxy.style.top = `${rect.top}px`;
          proxy.style.width = `${rect.width}px`;
          proxy.style.height = `${rect.height}px`;

          const img = coverEl.querySelector('img');
          if (img && img.src) {
            const proxyImg = document.createElement('img');
            proxyImg.src = img.src;
            proxyImg.style.width = '100%';
            proxyImg.style.height = '100%';
            proxyImg.style.objectFit = 'contain';
            proxy.appendChild(proxyImg);
          }
          document.body.appendChild(proxy);
          setTimeout(() => proxy.remove(), 400);
        }
      } catch (_) {}
    }

    const readerEl = $('reader');
    if (readerEl && !prefersReduced) {
      readerEl.classList.add('reader-entering');
      setTimeout(() => readerEl.classList.remove('reader-entering'), 400);
    }

    const ok = await window.Reader.openBook(bookId);
    if (ok) {
      if (readerEl) {
        readerEl.classList.remove('annotate');
        $('anToolbar').hidden = true;
      }
    }
  }

  function setQuery(query) {
    Store.set({ query });
    updateSearchUI();
    if (Store.state.view === 'home' && query) {
      Store.set({ view: 'all' });
      renderSidebar();
    }
    loadView().then(() => {
      window.Library.render();
      renderSidebar();
    });
  }

  function setSearchFilter(filterPatch) {
    Store.setSearchFilters(filterPatch);
    if (Store.state.view === 'home') {
      Store.set({ view: 'all' });
      renderSidebar();
    }
    loadView().then(() => {
      window.Library.render();
      renderSidebar();
    });
  }

  function clearSearchFilter() {
    Store.clearSearchFilters();
    loadView().then(() => {
      window.Library.render();
      renderSidebar();
    });
  }

  function updateSearchUI() {
    const input = $('searchInput');
    const clear = $('searchClear');
    if (input.value !== Store.state.query) input.value = Store.state.query;
    clear.hidden = !Store.state.query;
  }

  // -------------------------------- wiring --------------------------------

  function deactivateUnifiedDiscoveryIfNeeded(view) {
    if (view === 'unified-discovery') return;
    if (window.UnifiedDiscovery && typeof window.UnifiedDiscovery.deactivate === 'function') {
      const mounted = typeof window.UnifiedDiscovery.isMounted === 'function'
        ? window.UnifiedDiscovery.isMounted()
        : true;
      if (mounted) window.UnifiedDiscovery.deactivate();
    }
  }

  // Sidebar navigation
  document.querySelectorAll('[data-view]').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.dataset.view !== 'unified-discovery') {
        deactivateUnifiedDiscoveryIfNeeded(el.dataset.view);
      }
      if (el.dataset.view === 'research') {
        const surface = el.dataset.research || 'discover';
        Store.openResearch(surface);
        refresh().then(() => {
          if (window.Research) window.Research.activate(surface);
        });
        return;
      }
      if (el.dataset.view === 'unified-discovery') {
        // Additive: activate the new unified engine surface without touching the
        // existing hub, reader, or any prior view.
        Store.navigate('unified-discovery');
        refresh().then(() => {
          if (window.UnifiedDiscovery) window.UnifiedDiscovery.activate();
        });
        return;
      }
      if (el.dataset.view === 'discovery') {
        const surface = el.dataset.discovery || 'search';
        Store.openDiscovery(surface);
        refresh().then(() => {
          // The hub replaced the old five read-only discovery surfaces; the
          // legacy module is still loaded for the reader's Related panel, but
          // navigation belongs to the hub.
          if (window.DiscoveryHub) window.DiscoveryHub.activate(surface);
          else if (window.Discovery) window.Discovery.activate(surface);
        });
        return;
      }
      Store.navigate(el.dataset.view);
      refresh();
    });
  });

  $('newCollectionBtn').addEventListener('click', newCollection);
  $('settingsBtn').addEventListener('click', () => window.Settings.open());
  const finderSettingsBtn = $('finderSettingsBtn');
  if (finderSettingsBtn) {
    finderSettingsBtn.addEventListener('click', () => {
      // The finder's options are ordinary settings, so they live in the settings
      // sheet rather than in a second preferences dialog.
      window.Settings.open('finder');
    });
  }

  function showAddFolderMenu(anchor) {
    const menu = document.createElement('div');
    menu.className = 'popover popover--context';
    const r = anchor.getBoundingClientRect();
    menu.style.position = 'fixed';
    menu.style.top = `${Math.round(r.bottom + 4)}px`;
    menu.style.left = `${Math.max(8, Math.round(r.left))}px`;
    menu.style.width = '230px';

    const items = [
      {
        label: 'Choose Folder on Mac…',
        run: () => window.FolderView && window.FolderView.addFolderFromDialog()
      },
      {
        label: 'Add Folder from Link…',
        run: async () => {
          const raw = await promptDialog('Add Folder from Link', '', {
            confirm: 'Add Folder',
            placeholder: 'https://drive.google.com/drive/folders/…'
          });
          if (raw && raw.trim() && window.FolderView && window.FolderView.addFolderFromLink) {
            await window.FolderView.addFolderFromLink(raw.trim());
          }
        }
      }
    ];

    for (const item of items) {
      const btn = document.createElement('button');
      btn.className = 'menuitem';
      btn.type = 'button';
      const label = document.createElement('span');
      label.textContent = item.label;
      btn.appendChild(label);
      btn.addEventListener('click', () => {
        menu.remove();
        item.run();
      });
      menu.appendChild(btn);
    }

    document.body.appendChild(menu);
    const close = (e) => {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener('mousedown', close, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  // Folders: the sidebar add button, the history arrows, and the import menu
  // all funnel into the same folder view.
  const addFolderBtn = $('addFolderBtn');
  if (addFolderBtn) {
    addFolderBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      showAddFolderMenu(addFolderBtn);
    });
  }

  // Extract every PDF in the registered folders into real library rows, so it
  // shows up in All Books, the Finder and a category named after its folder.
  // Folder links and source files are never removed.
  const extractFolderBooksBtn = $('extractFolderBooksBtn');
  if (extractFolderBooksBtn) {
    extractFolderBooksBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!window.flipbook || !window.flipbook.folders || typeof window.flipbook.folders.extractAll !== 'function') {
        toast('Folder extraction is unavailable in this build', { kind: 'error' });
        return;
      }
      extractFolderBooksBtn.disabled = true;
      try {
        const report = await window.flipbook.folders.extractAll();
        const totals = (report && report.totals) || {};
        const summary = [
          `Imported ${totals.imported || 0} books`,
          `${totals.reused || 0} already in the library`,
          `${totals.failed || 0} file${totals.failed === 1 ? '' : 's'} could not be imported`
        ];
        if (report && report.truncated) summary.push('Some folders were truncated');
        const limitsHit = Array.isArray(totals.limitsHit) ? totals.limitsHit : [];
        if (limitsHit.length) summary.push(`Limited by: ${limitsHit.join(', ')}`);
        toast(summary.join(' · '));
        if (totals.imported || totals.reused) await refresh();
      } catch (err) {
        toast('Could not extract folder books: ' + (err && err.message ? err.message : String(err)), { kind: 'error' });
      } finally {
        extractFolderBooksBtn.disabled = false;
      }
    });
  }

  const navBack = $('navBack');
  const navForward = $('navForward');
  if (navBack) {
    navBack.addEventListener('click', () => {
      if (window.Store.goBack()) {
        renderSidebar();
        window.Library.render();
      }
    });
  }
  if (navForward) {
    navForward.addEventListener('click', () => {
      if (window.Store.goForward()) {
        renderSidebar();
        window.Library.render();
      }
    });
  }

  // Sidebar toggle. Two faces of one command: the brand button in the
  // titlebar and the compact one that appears once the rail is folded. Both
  // read their pressed state and their label from the store, never from the
  // click that caused the change.
  const brandToggle = $('brandToggle');
  const sidebarToggle = $('sidebarToggle');

  function syncSidebarToggle(visible) {
    for (const btn of [brandToggle, sidebarToggle]) {
      if (!btn) continue;
      btn.setAttribute('aria-expanded', String(visible));
      btn.title = `${visible ? 'Hide' : 'Show'} sidebar (⌘⌃S)`;
      btn.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} sidebar`);
    }
    // The clipped button is unreachable by pointer and by Tab; the reserved
    // toolbar slot is only live while the rail is folded. Neither hidden face
    // is announced: there is exactly one sidebar toggle at any moment.
    if (brandToggle) {
      brandToggle.tabIndex = visible ? 0 : -1;
      brandToggle.setAttribute('aria-hidden', String(!visible));
    }
    if (sidebarToggle) {
      sidebarToggle.tabIndex = visible ? -1 : 0;
      sidebarToggle.setAttribute('aria-hidden', String(visible));
    }
  }

  for (const btn of [brandToggle, sidebarToggle]) {
    if (btn) btn.addEventListener('click', () => Store.toggleSidebar());
  }
  syncSidebarToggle(Store.state.sidebarVisible);

  // The main toolbar opens the dedicated Journal window; its counterpart
  // returns to the library without changing either window's navigation state.
  const windowSwitcherBtn = $('windowSwitcherBtn');
  const windowSwitcherLabel = $('windowSwitcherLabel');
  if (windowSwitcherBtn) {
    windowSwitcherBtn.addEventListener('click', () => {
      if (isJournalWindow) window.flipbook.openMainWindow();
      else window.flipbook.openJournalWindow();
    });
  }

  // Layout switch
  document.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      Store.setLayout(btn.dataset.layout);
      document.querySelectorAll('[data-layout]').forEach((b) => b.classList.toggle('is-active', b === btn));
      window.Library.render();
    });
  });

  // Sort and filter popover
  const sortPop = $('sortPop');
  const sortBtn = $('sortBtn');
  sortBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    sortPop.hidden = !sortPop.hidden;
    sortBtn.setAttribute('aria-expanded', String(!sortPop.hidden));
  });
  document.addEventListener('mousedown', (e) => {
    if (sortPop.hidden) return;
    if (sortPop.contains(e.target) || e.target.closest('#sortBtn')) return;
    sortPop.hidden = true;
    sortBtn.setAttribute('aria-expanded', 'false');
  });

  // Additive Visual Knowledge Explorer. The existing grid/list view stays put;
  // this simply mounts a self-contained panel above it on demand.
  const exploreBtn = $('allbooksExploreBtn');
  if (exploreBtn) {
    exploreBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!window.AllBooksExplorer || typeof window.AllBooksExplorer.mount !== 'function') {
        toast('The visual explorer is not available in this build.', { kind: 'error' });
        return;
      }
      const open = exploreBtn.getAttribute('aria-expanded') === 'true';
      if (open) {
        window.AllBooksExplorer.destroy();
        exploreBtn.setAttribute('aria-expanded', 'false');
        return;
      }
      if (Store.state.view !== 'all') {
        Store.navigate('all');
        await refresh();
      }
      await window.AllBooksExplorer.mount(content);
      exploreBtn.setAttribute('aria-expanded', 'true');
    });
  }

  // Related passages: the Batch 5 cross-links drawer. It used to reveal itself
  // over the library on every launch, empty and covering the grid. It is now a
  // control the user asks for — here and in the reader chrome — and it opens
  // scoped to the book in hand when that book has links recorded.
  const relatedButtons = [$('relatedPassagesBtn'), $('readerLinksBtn')].filter(Boolean);

  function syncRelatedButtons(open) {
    for (const btn of relatedButtons) btn.setAttribute('aria-expanded', String(Boolean(open)));
  }

  function currentRelatedBookId() {
    if (window.Reader && window.Reader.isOpen && window.Reader.isOpen()) return window.Reader.bookId;
    return Store.state.selectionId;
  }

  function toggleRelatedPassages() {
    const module = window.Batch5 && window.Batch5['cross-links'];
    if (!module || typeof module.toggle !== 'function') {
      toast('Related passages are not available in this build.', { kind: 'error' });
      return;
    }
    const open = module.toggle({ bookId: currentRelatedBookId() });
    syncRelatedButtons(open);
  }

  for (const btn of relatedButtons) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleRelatedPassages();
    });
  }

  // The drawer closes itself on Escape and on its own close button; keep the
  // toolbar controls' expanded state honest about that.
  document.addEventListener('batch5:cross-links:visibility', (e) => {
    syncRelatedButtons(e && e.detail ? e.detail.open : false);
  });

  document.querySelectorAll('[data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => {
      Store.setSort(btn.dataset.sort);
      syncSortMenus();
      sortPop.hidden = true;
      if (Store.state.view === 'folder') {
        window.Library.render();
      } else {
        loadView().then(() => window.Library.render());
      }
    });
  });
  document.querySelectorAll('[data-order]').forEach((btn) => {
    btn.addEventListener('click', () => {
      Store.setSortOrder(btn.dataset.order);
      syncSortMenus();
      sortPop.hidden = true;
      if (Store.state.view === 'folder') {
        window.Library.render();
      } else {
        loadView().then(() => window.Library.render());
      }
    });
  });
  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      Store.setFilter(btn.dataset.filter);
      syncSortMenus();
      window.Library.render();
    });
  });

  document.querySelectorAll('[data-search-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const field = btn.dataset.searchFilter;
      const val = btn.dataset.filterVal;
      setSearchFilter({ [field]: val });
      syncSortMenus();
    });
  });

  const clearAllFiltersBtn = $('clearAllFiltersBtn');
  if (clearAllFiltersBtn) {
    clearAllFiltersBtn.addEventListener('click', () => {
      clearSearchFilter();
      syncSortMenus();
    });
  }

  function syncSortMenus() {
    document.querySelectorAll('[data-sort]').forEach((b) => b.classList.toggle('is-active', b.dataset.sort === Store.state.sort));
    document.querySelectorAll('[data-order]').forEach((b) => b.classList.toggle('is-active', b.dataset.order === Store.state.sortOrder));
    document.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('is-active', b.dataset.filter === Store.state.filter));

    const sf = Store.state.searchFilters || {};
    document.querySelectorAll('[data-search-filter]').forEach((b) => {
      const field = b.dataset.searchFilter;
      const val = b.dataset.filterVal;
      const active = (sf[field] || 'all') === val;
      b.classList.toggle('is-active', active);
    });

    const chipsEl = $('filterChips');
    const chipsSec = $('activeFiltersSection');
    if (chipsEl && chipsSec) {
      const entries = Object.entries(sf);
      chipsSec.hidden = entries.length === 0;
      chipsEl.replaceChildren();
      for (const [k, v] of entries) {
        const chip = document.createElement('span');
        chip.className = 'filter-chip';
        chip.textContent = `${k}: ${v} ✕`;
        chip.addEventListener('click', () => {
          setSearchFilter({ [k]: null });
          syncSortMenus();
        });
        chipsEl.appendChild(chip);
      }
    }
  }

  // Import. A small menu keeps the three sources one click apart without
  // turning the toolbar into a row of buttons.
  function importMenu(anchor) {
    const menu = document.createElement('div');
    menu.className = 'popover popover--context';
    const r = anchor.getBoundingClientRect();
    menu.style.position = 'fixed';
    menu.style.top = `${Math.round(r.bottom + 6)}px`;
    menu.style.left = `${Math.round(r.right - 210)}px`;
    menu.style.width = '210px';

    const collection = activeCollection();
    const items = [
      { label: 'PDF Files…', hint: '⌘O', run: importBooks },
      { label: 'Folder…', hint: '⌘⇧O', run: importFolder },
      {
        label: collection ? 'Add Folder Contents…' : 'Folders to Browse…',
        hint: '',
        run: () => collection ? addFolderToCollection(collection) : window.FolderView.addFolderFromDialog()
      },
      { label: 'From a Link…', hint: '', run: () => addFromLink() }
    ];

    for (const item of items) {
      const btn = document.createElement('button');
      btn.className = 'menuitem';
      btn.type = 'button';
      const label = document.createElement('span');
      label.textContent = item.label;
      btn.appendChild(label);
      if (item.hint) {
        const hint = document.createElement('span');
        hint.className = 'metarow__key';
        hint.textContent = item.hint;
        btn.appendChild(hint);
      }
      btn.addEventListener('click', () => {
        menu.remove();
        item.run();
      });
      menu.appendChild(btn);
    }

    document.body.appendChild(menu);
    const close = (e) => {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener('mousedown', close, true);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', close, true), 0);
  }

  async function addFromLink() {
    const collection = activeCollection();
    const links = await linkDialog(collection);
    if (!links || !links.length) return;
    toast(`Adding ${links.length === 1 ? 'link' : links.length + ' links'}…`);
    try {
      const res = await window.flipbook.addStreamLinks(links);
      const added = Array.isArray(res.added) ? res.added : [];
      const failed = Array.isArray(res.failed) ? res.failed : [];
      const folderEntry = added.find((entry) => entry.isFolderEntry);
      if (collection) {
        await importLinksToCollection(links, collection);
        return;
      }

      const ok = added.length;
      const bad = failed.length;
      if (ok) {
        if (folderEntry) {
          toast(`Added folder “${folderEntry.name}”`);
        } else {
          toast(`Added ${ok} ${ok === 1 ? 'book' : 'books'} from ${ok === 1 ? 'a link' : 'links'}`);
        }
      }
      for (const f of failed) toast(f.error, { kind: 'error' });
      if (bad && !ok) toast('Nothing could be added', { kind: 'error' });
      await refresh();
      if (folderEntry && window.FolderView && window.FolderView.openFolder) {
        window.FolderView.openFolder(folderEntry.id);
      }
    } catch (err) {
      toast('Could not add that link: ' + err.message, { kind: 'error' });
    }
  }

  /** Paste one or more share links. Each line is treated as one link. */
  function linkDialog(collection = null) {
    return new Promise((resolve) => {
      const scrim = document.createElement('div');
      scrim.className = 'modal-scrim';
      const box = document.createElement('div');
      box.className = 'modal';
      box.style.width = '460px';

      const h = document.createElement('h2');
      h.className = 'modal__title';
      h.textContent = 'Add from a Link';

      const help = document.createElement('p');
      help.className = 'modal__body';
      help.textContent = collection
        ? 'Paste a Google Drive file or folder link, OneDrive or Dropbox share, or direct PDF link shared as “anyone with the link”. Books stream when opened; Drive folder contents are added to this collection.'
        : 'Paste a Google Drive file or folder link, OneDrive or Dropbox share, or direct PDF link shared as “anyone with the link”. Books stream when opened; Drive folders appear in Folders to Browse.';

      const field = document.createElement('textarea');
      field.className = 'panel-field';
      field.style.minHeight = '88px';
      field.style.fontFamily = 'var(--font-ui)';
      field.style.fontSize = 'var(--text-base)';
      field.placeholder = 'https://drive.google.com/file/d/…/view   (one per line)';
      field.setAttribute('aria-label', 'Share links');

      const status = document.createElement('div');
      // Only takes space once there is something to say.
      status.className = 'modal__body';
      status.style.display = 'none';
      status.style.color = 'var(--danger)';

      const actions = document.createElement('div');
      actions.className = 'modal__actions';
      const cancel = document.createElement('button');
      cancel.className = 'btn btn--quiet';
      cancel.type = 'button';
      cancel.textContent = 'Cancel';
      const add = document.createElement('button');
      add.className = 'btn btn--primary';
      add.type = 'button';
      add.textContent = 'Add';

      const close = (value) => {
        scrim.remove();
        document.removeEventListener('keydown', onKey, true);
        resolve(value);
      };
      const submit = () => {
        const lines = field.value
          .split(/[\n\s]+/)
          .map((x) => x.trim())
          .filter((x) => /^https?:\/\//i.test(x));
        if (!lines.length) {
          status.textContent = 'Paste at least one http(s) link.';
          status.style.display = '';
          field.focus();
          return;
        }
        close(lines);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close(null);
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          submit();
        }
      };

      cancel.addEventListener('click', () => close(null));
      add.addEventListener('click', submit);
      scrim.addEventListener('mousedown', (e) => {
        if (e.target === scrim) close(null);
      });
      document.addEventListener('keydown', onKey, true);

      actions.appendChild(cancel);
      actions.appendChild(add);
      box.appendChild(h);
      box.appendChild(help);
      box.appendChild(field);
      box.appendChild(status);
      box.appendChild(actions);
      scrim.appendChild(box);
      document.body.appendChild(scrim);
      requestAnimationFrame(() => field.focus());
    });
  }

  $('importBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    importMenu(e.currentTarget);
  });

  // Search
  const searchInput = $('searchInput');
  const searchWrap = $('searchWrap');
  let searchTimer = null;

  /**
   * The ⌘K panel answers while you type; the grid follows at a calmer pace so
   * the library underneath never flickers mid-word. Both read the same query.
   */
  function searchPanel() {
    return window.SearchPanel && window.SearchPanel.isOpen ? window.SearchPanel : null;
  }

  function syncSearchPanelState() {
    const shown = Boolean(searchPanel() && searchPanel().isOpen());
    searchWrap.classList.toggle('is-open', shown);
    searchInput.setAttribute('aria-expanded', shown ? 'true' : 'false');
  }

  // The panel closes itself on an outside click or window blur; mirror that in
  // the toolbar so the focused ring never lies about where the surface is.
  document.addEventListener('mousedown', () => {
    if (!searchPanel()) syncSearchPanelState();
  }, true);
  window.addEventListener('blur', () => syncSearchPanelState());

  searchInput.addEventListener('focus', () => {
    searchWrap.classList.add('is-focused');
    if (window.SearchPanel) {
      window.SearchPanel.open({ anchor: searchWrap });
      syncSearchPanelState();
    }
  });
  searchInput.addEventListener('blur', () => searchWrap.classList.remove('is-focused'));
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const value = searchInput.value;
    if (window.SearchPanel) {
      window.SearchPanel.setQuery(value, { anchor: searchWrap });
      syncSearchPanelState();
    }
    searchTimer = setTimeout(() => setQuery(value), 160);
  });
  searchInput.addEventListener('keydown', (e) => {
    // The panel gets first refusal on navigation keys while it is showing
    // results: arrows walk matches, Enter opens one at its page, Escape
    // dismisses the panel before it clears the query.
    if (window.SearchPanel && window.SearchPanel.handleKey(e)) {
      syncSearchPanelState();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (window.SearchPanel) window.SearchPanel.close();
      searchInput.value = '';
      setQuery('');
      searchInput.blur();
      syncSearchPanelState();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const firstCard = content.querySelector('.book, .bookrow');
      if (firstCard) {
        firstCard.focus();
        const id = Number(firstCard.dataset.id);
        if (id) Store.select(id, true);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const selected = Store.selectedBook();
      if (selected) {
        openBook(selected);
      } else {
        const first = Store.state.books && Store.state.books[0];
        if (first) openBook(first);
      }
    }
  });
  $('searchClear').addEventListener('click', () => {
    searchInput.value = '';
    if (window.SearchPanel) window.SearchPanel.close();
    setQuery('');
    searchInput.focus();
    syncSearchPanelState();
  });

  // Drag and drop import
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.types.includes('Files')) return;
    dragDepth++;
    if (dragDepth === 1) content.classList.add('is-drop-target');
  });
  document.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) content.classList.remove('is-drop-target');
  });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    content.classList.remove('is-drop-target');
    // A drop is about files, not about the open page, so it is honoured with a
    // book open too. It used to be ignored there, which looked like a broken
    // import: the reader stayed as it was and nothing was said.
    const files = [...(e.dataTransfer ? e.dataTransfer.files : [])].filter((file) => file && file.name);
    if (!files.length) {
      const any = e.dataTransfer ? e.dataTransfer.files.length : 0;
      if (any) toast('Those items could not be imported', { kind: 'error' });
      return;
    }
    await handleDroppedFiles(files);
  });

  // Content: clicking empty space clears the selection
  content.addEventListener('mousedown', (e) => {
    if (e.target === content) Store.closeInspector();
  });

  // Inspector follows the selection
  let lastSubscribedView = Store.state.view;
  Store.subscribe((s) => {
    if (s.view !== 'unified-discovery') {
      deactivateUnifiedDiscoveryIfNeeded(s.view);
    } else if (lastSubscribedView !== 'unified-discovery'
        && window.UnifiedDiscovery
        && typeof window.UnifiedDiscovery.activate === 'function') {
      window.UnifiedDiscovery.activate();
    }
    lastSubscribedView = s.view;

    // Whatever moved the state - a sidebar click, a control inside a view, or
    // the research section opening a surface itself - the sidebar marks the
    // current item from the state, not from the click that caused it.
    renderSidebar();
    app.classList.toggle('inspector-open', s.inspectorOpen);
    app.classList.toggle('sidebar-hidden', !s.sidebarVisible);
    syncSidebarToggle(s.sidebarVisible);
    $('inspector').setAttribute('aria-hidden', String(!s.inspectorOpen));
    window.Library.syncSelection();
    if (s.inspectorOpen) window.Inspector.render(Store.selectedBook());
  });

  // ------------------------------ keyboard --------------------------------

  function focusSearch() {
    searchInput.focus();
    searchInput.select();
  }

  const isTyping = (e) => {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  };

  document.addEventListener('keydown', (e) => {
    const meta = e.metaKey || e.ctrlKey;

    if (meta && e.key.toLowerCase() === 'f' && !window.Reader.isOpen()) {
      e.preventDefault();
      focusSearch();
      return;
    }
    if (meta && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      if (e.shiftKey) importFolder();
      else importBooks();
      return;
    }
    if (meta && e.key.toLowerCase() === 'n' && !isTyping(e)) {
      e.preventDefault();
      newCollection();
      return;
    }
    // Finder-style history: Cmd+[ back, Cmd+] forward.
    if (meta && (e.key === '[' || e.key === ']') && !isTyping(e)) {
      const moved = e.key === '[' ? Store.goBack() : Store.goForward();
      if (moved) {
        e.preventDefault();
        renderSidebar();
        window.Library.render();
      }
      return;
    }
    // Cmd+Shift+D adds a folder to browse, distinct from Cmd+Shift+O which
    // imports a folder's files into the library.
    if (meta && e.shiftKey && e.key.toLowerCase() === 'd' && !isTyping(e)) {
      e.preventDefault();
      window.FolderView.addFolderFromDialog();
      return;
    }
    if (meta && e.shiftKey && e.key.toLowerCase() === 'j' && !isTyping(e)) {
      e.preventDefault();
      window.flipbook?.openJournalWindow?.();
      return;
    }
    if (meta && e.shiftKey && e.key.toLowerCase() === 'l' && !isTyping(e)) {
      e.preventDefault();
      window.flipbook?.openMainWindow?.();
      return;
    }
    // Remove and delete from the keyboard, matching Finder's own pair.
    if (meta && e.key === 'Backspace' && !window.Reader.isOpen() && !isTyping(e)) {
      if (!Store.selectedBook()) return;
      e.preventDefault();
      if (e.shiftKey || e.altKey) deleteBook();
      else removeBook();
      return;
    }
    if (meta && e.key === ',') {
      e.preventDefault();
      window.Settings.open();
      return;
    }
    if (meta && e.shiftKey && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      Store.set({ inspectorOpen: !Store.state.inspectorOpen });
      if (Store.state.inspectorOpen) window.Inspector.render(Store.selectedBook());
      return;
    }
    if (meta && e.ctrlKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      Store.toggleSidebar();
      return;
    }
    if (e.key === 'Escape' && !window.Reader.isOpen()) {
      if (!$('modalScrim').hidden || !$('settingsScrim').hidden || !$('editor').hidden) return;
      if (Store.state.query) {
        setQuery('');
        searchInput.value = '';
      } else if (Store.state.inspectorOpen) {
        Store.closeInspector();
      }
      return;
    }

    if (isTyping(e)) return;

    // Arrow-key traversal of the book grid.
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) && !window.Reader.isOpen()) {
      if (!content.contains(e.target) && !Store.state.selectionId) return;
      const books = window.Store.applyFilter(Store.state.books);
      if (!books.length) return;
      const idx = books.findIndex((b) => b.id === Store.state.selectionId);
      const cols = gridColumnCount();
      let next = idx;
      if (e.key === 'ArrowRight') next = Math.min(books.length - 1, idx + 1);
      else if (e.key === 'ArrowLeft') next = Math.max(0, idx - 1);
      else if (e.key === 'ArrowDown') next = Math.min(books.length - 1, idx + cols);
      else if (e.key === 'ArrowUp') next = Math.max(0, idx - cols);
      if (idx === -1) next = 0;
      e.preventDefault();
      Store.select(books[next].id, true);
      scrollSelectionIntoView();
    }
  });

  function gridColumnCount() {
    const first = content.querySelector('.bookgrid, .booklist');
    if (!first) return 1;
    if (first.classList.contains('booklist')) return 1;
    const style = getComputedStyle(first);
    const cols = style.gridTemplateColumns.split(' ').filter(Boolean).length;
    return Math.max(1, cols);
  }

  function scrollSelectionIntoView() {
    const el = content.querySelector('.book.is-selected, .bookrow.is-selected');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  // -------------------------------- menu ---------------------------------

  window.flipbook.onMenu((action, payload) => {
    if (isJournalWindow && !window.JournalWindowPolicy?.allows(action)) return;
    switch (action) {
      case 'settings':
        window.Settings.open();
        break;
      case 'import':
        importBooks();
        break;
      case 'importFolder':
        importFolder();
        break;
      case 'addFolder':
        window.FolderView.addFolderFromDialog();
        break;
      case 'newCollection':
        newCollection();
        break;
      case 'newJournal':
        if (isJournalWindow) {
          if (window.JournalView) window.JournalView.sheet();
        } else {
          window.flipbook.openJournalWindow({ create: true });
        }
        break;
      case 'view':
        if (!isJournalWindow) {
          Store.navigate(payload);
          refresh();
        }
        break;
      case 'layout':
        if (payload) {
          Store.setLayout(payload);
          document.querySelectorAll('[data-layout]').forEach((b) => b.classList.toggle('is-active', b.dataset.layout === payload));
          window.Library.render();
        }
        break;
      case 'addBookmark':
        if (window.Reader && window.Reader.isOpen() && window.Reader.addBookmark) {
          window.Reader.addBookmark();
        }
        break;
      case 'aiAssist':
        if (window.AIAssistant) window.AIAssistant.toggle();
        break;
      case 'nextPage':
        if (window.Reader && window.Reader.isOpen() && window.Reader.nextPage) {
          window.Reader.nextPage();
        }
        break;
      case 'prevPage':
        if (window.Reader && window.Reader.isOpen() && window.Reader.prevPage) {
          window.Reader.prevPage();
        }
        break;
      case 'toggleSidebar':
        Store.toggleSidebar();
        break;
      case 'toggleInspector':
        Store.set({ inspectorOpen: !Store.state.inspectorOpen });
        if (Store.state.inspectorOpen) window.Inspector.render(Store.selectedBook());
        break;
      case 'search':
        focusSearch();
        break;
      case 'openSelected':
        openSelected();
        break;
      case 'toggleFavorite':
        toggleFavorite();
        break;
      case 'editPages':
        if (Store.selectedBook()) window.Library.editBook(Store.selectedBook());
        break;
      case 'removeSelected':
        removeBook();
        break;
      case 'deleteSelected':
        deleteBook();
        break;
      case 'downloadOffline':
        if (Store.selectedBook() && window.Offline) window.Offline.makeAvailable(Store.selectedBook());
        break;
      case 'removeOffline':
        if (Store.selectedBook() && window.Offline) window.Offline.removeCopy(Store.selectedBook());
        break;
      case 'exportBackup':
        if (window.BackupUI) window.BackupUI.openExport();
        break;
      case 'exportAnnotatedPdf':
        if (window.Annotations && window.Annotations.exportPdf) {
          void window.Annotations.exportPdf().then((res) => {
            if (res && res.ok) window.Toast?.show?.(`Annotated copy saved to ${res.path || res.destPath}`);
          });
        }
        break;
      case 'importRestore':
        if (window.BackupUI) window.BackupUI.openRestore();
        break;
      // ------------------------------ tabs ------------------------------
      case 'newTab':
        if (window.TabManager) window.TabManager.newTab();
        break;
      case 'closeTab':
        if (window.TabManager) window.TabManager.closeActive();
        else if (window.Reader) window.Reader.hide();
        break;
      case 'closeAllTabs':
        if (window.TabManager) window.TabManager.closeAllTabs();
        break;
      case 'reopenTab':
        if (window.TabManager) window.TabManager.reopenClosed();
        break;
      case 'selectTab':
        if (window.TabManager && payload) window.TabManager.activate(payload);
        break;
      case 'nextTab':
        if (window.TabManager) window.TabManager.cycle(1);
        break;
      case 'prevTab':
        if (window.TabManager) window.TabManager.cycle(-1);
        break;
      case 'splitView':
        if (window.TabManager) window.TabManager.splitWithNext();
        break;
      case 'saveWorkspace':
        if (window.TabManager) window.TabManager.saveWorkspace();
        break;
      case 'snapshotWorkspace':
        if (window.TabManager) window.TabManager.saveWorkspace();
        break;
      case 'restoreSession':
        if (window.TabManager) window.TabManager.restoreSession();
        break;
      default:
        break;
    }
  });

  // The main process can change the library on its own — an offline copy being
  // discarded, a delete finishing, a file disappearing. Re-read rather than
  // assume the renderer's snapshot is still true.
  window.flipbook.onLibraryChanged(() => {
    if (isJournalWindow) return;
    // The dashboard's aggregate is cached for a few seconds. A library change
    // makes it stale immediately, so drop the cache before re-reading.
    if (window.Intelligence && window.Intelligence.invalidate) window.Intelligence.invalidate();
    refresh();
  });

  if (typeof window.flipbook.onCollectionUpdated === 'function') {
    window.flipbook.onCollectionUpdated(async ({ collection, books } = {}) => {
      if (isJournalWindow) return;
      await refresh();
      if (books && books.length && collection && collection.name) {
        toast(`Updated "${collection.name}" (+${books.length} ${books.length === 1 ? 'book' : 'books'})`);
      }
    });
  }

  // -------------------------------- boot ---------------------------------

  function boot() {
    window.Icons.hydrate(document);
    const corsoeWindowBtn = $('corsoeWindowBtn');
    if (corsoeWindowBtn) {
      corsoeWindowBtn.addEventListener('click', () => {
        window.flipbook?.openCorsoeWindow?.();
      });
    }

    if (isCorsoeWindow) {
      const params = new URLSearchParams(window.location.search);
      const courseId = params.get('courseId') || null;
      const lessonRaw = params.get('lessonId');
      const lessonId = lessonRaw != null && lessonRaw !== '' ? Number(lessonRaw) : null;
      Store.set({
        view: 'corsoe',
        academyCourseId: courseId,
        academyLessonId: Number.isFinite(lessonId) ? lessonId : null
      });
      content.innerHTML = '';
      content.focus();
      if (window.AcademyView && typeof window.AcademyView.mount === 'function') {
        void window.AcademyView.mount(content, {
          courseId,
          lessonId: Number.isFinite(lessonId) ? lessonId : null
        });
      }
      return;
    }

    if (isJournalWindow) {
      if (windowSwitcherBtn) {
        if (windowSwitcherLabel) windowSwitcherLabel.textContent = 'Library';
        windowSwitcherBtn.setAttribute('aria-label', 'Show Flipbook Library (⌘⇧L)');
        windowSwitcherBtn.title = 'Show Flipbook Library (⌘⇧L)';
        const switcherIcon = windowSwitcherBtn.querySelector('[data-icon]');
        if (switcherIcon && window.Icons && typeof window.Icons.icon === 'function') {
          switcherIcon.dataset.icon = 'books';
          switcherIcon.dataset.iconDone = '1';
          switcherIcon.replaceChildren(window.Icons.icon('books', { size: 16 }));
        }
      }
      const title = $('viewTitle');
      if (title) title.textContent = 'Journal';
      const readerBack = $('readerBack');
      if (readerBack) {
        readerBack.title = 'Back to Journals';
        readerBack.setAttribute('aria-label', 'Back to journals');
      }
      const startTitle = document.querySelector('#readerStart .start__title');
      if (startTitle) startTitle.textContent = 'Choose a Journal';
      const startHint = document.querySelector('#readerStart .start__hint');
      if (startHint) startHint.textContent = 'Open a journal from your shelf to write, sketch, or browse its pages.';
      const startOpenBtn = $('startOpenBtn');
      if (startOpenBtn) {
        startOpenBtn.textContent = 'New Journal…';
        startOpenBtn.addEventListener('click', (e) => {
          e.stopImmediatePropagation();
          if (window.JournalView && typeof window.JournalView.sheet === 'function') {
            window.JournalView.sheet();
          }
        }, true);
      }
      const startBrowseBtn = $('startBrowseBtn');
      if (startBrowseBtn) {
        startBrowseBtn.textContent = 'All Journals';
        startBrowseBtn.addEventListener('click', (e) => {
          e.stopImmediatePropagation();
          if (window.Reader && typeof window.Reader.hide === 'function') {
            window.Reader.hide();
          }
        }, true);
      }
      content.focus();
      void (async () => {
        if (window.TabManager) {
          await window.TabManager.init({ restoreSession: false, persistSession: false });
        }
        if (window.JournalView) {
          await window.JournalView.load();
          window.JournalView.paint(content);
        }
      })();
      return;
    }
    const maybeOpenJournalOnStartup = () => {
      if (window.SettingsCore && window.SettingsCore.get && window.SettingsCore.get('general.openJournalOnStartup')) {
        window.flipbook?.openJournalWindow?.();
      }
    };
    if (window.SettingsCore && typeof window.SettingsCore.ready === 'function') {
      Promise.resolve(window.SettingsCore.ready()).then(maybeOpenJournalOnStartup).catch(() => {});
    } else {
      maybeOpenJournalOnStartup();
    }
    if (window.Organization && window.Organization.init) window.Organization.init();
    if (window.AIOrganizeModal && window.AIOrganizeModal.init) window.AIOrganizeModal.init();
    if (window.ArchivesView && window.ArchivesView.init) window.ArchivesView.init();
    document.querySelectorAll('[data-layout]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.layout === Store.state.layout);
    });
    syncSortMenus();
    updateSearchUI();
    content.focus();

    const parseCorsoeHash = (rawHash) => {
      const hash = String(rawHash || '').trim();
      if (!hash || hash === '#') return null;
      const body = hash.startsWith('#') ? hash.slice(1) : hash;
      const [prefix, queryPart = ''] = body.split('?');
      if (prefix === '/corsoe' || prefix === 'corsoe' || prefix === '/academy' || prefix === 'academy') {
        const params = new URLSearchParams(queryPart);
        return {
          courseId: params.get('course') || null,
          lessonId: params.get('lesson') || null
        };
      }
      if (/(?:^|&)course=/.test(body)) {
        const params = new URLSearchParams(body);
        const courseId = params.get('course') || null;
        if (courseId) {
          return {
            courseId,
            lessonId: params.get('lesson') || null
          };
        }
      }
      return null;
    };

    const applyCorsoeHash = (rawHash, { shouldRefresh = true } = {}) => {
      const route = parseCorsoeHash(rawHash);
      if (!route) return false;
      Store.navigate('corsoe', {
        academyCourseId: route.courseId,
        academyLessonId: route.lessonId
      });
      if (shouldRefresh) refresh();
      return true;
    };

    applyCorsoeHash(window.location.hash, { shouldRefresh: false });
    window.addEventListener('hashchange', () => {
      if (!isJournalWindow) applyCorsoeHash(window.location.hash);
    });

    // Lock the Home-first policy before any lazy open path can initialize tabs.
    // Saved tabs return as metadata; selecting one mounts it through the reader.
    if (window.TabManager) window.TabManager.init({ mountRestored: false }).catch(() => {});

    loadHome().then(() => {
      renderSidebar();
      window.Library.render();
      // Batch 5 features extend the reader; they never replace it. Faults are
      // contained by bootstrap.js and cannot stop the library from painting.
      if (window.Batch5Boot && window.Batch5Boot.start) {
        try { window.Batch5Boot.start({ host: document.body }); } catch (_) { /* non-fatal */ }
      }
      // The Archives badge is derived from real rows, so read them once at boot
      // instead of showing an empty slot until the reader happens to open it.
      void window.flipbook.archives
        .folders()
        .then((folders) => {
          const count = Array.isArray(folders) ? folders.length : 0;
          if (window.Store.state.archiveFolderCount !== count) {
            window.Store.set({ archiveFolderCount: count });
            renderSidebar();
          }
        })
        .catch(() => {});
    });
  }

  // Public command surface used by other modules.
  window.Library.importBooks = importBooks;
  window.Library.addFromLink = addFromLink;
  window.Library.importFolder = importFolder;
  window.Library.openBook = openBook;
  window.Library.toggleFavorite = toggleFavorite;
  window.Library.removeBook = removeBook;
  window.Library.deleteBook = deleteBook;
  window.Library.newCollection = newCollection;
  window.Library.assignCollection = assignCollection;
  window.Library.handleDroppedFiles = handleDroppedFiles;
  window.Library.setQuery = setQuery;
  window.Library.setSearchFilter = setSearchFilter;
  window.Library.clearSearchFilter = clearSearchFilter;
  window.Library.selectAllBooksCollection = async (collectionId) => {
    Store.set({ allBooksCollectionId: collectionId == null ? null : collectionId });
    await loadView();
    await window.Library.loadFileStates(visibleBooks());
    renderSidebar();
    window.Library.render();
  };

  // A hidden window has nothing visible to keep up to date, so the main-process
  // scheduler stops admitting P2/P3 work (thumbnails, prefetch, cache sweeps)
  // while it is in the background. Coming back resumes it immediately: the
  // paused work is still queued, nothing is lost.
  function syncVisibility() {
    if (!window.flipbook || !window.flipbook.scheduler) return;
    const hidden = document.visibilityState === 'hidden';
    try {
      const pending = window.flipbook.scheduler.pause(hidden);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_) {}
  }
  document.addEventListener('visibilitychange', syncVisibility);
  window.addEventListener('focus', () => {
    if (window.Thumbnails && window.Thumbnails.refreshVisible) window.Thumbnails.refreshVisible();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
