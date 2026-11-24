/* ============================================================================
   App controller: bootstraps the shell, owns data loading and wires every
   command (toolbar, sidebar, keyboard, menu) to the same functions.
   ========================================================================== */
(() => {
  const { $, toast, prompt: promptDialog, confirm: confirmDialog, formatPages } = window.FB;
  const Store = window.Store;

  const app = $('app');
  const content = $('content');

  // ------------------------------ data loading ----------------------------

  async function loadHome() {
    try {
      const s = Store.state;
      const [home, collections, folders, categoryTree, tags] = await Promise.all([
        window.flipbook.libraryHome({ sort: s.sort, order: s.sortOrder }),
        window.flipbook.listFolders(),
        window.flipbook.folders.list(),
        window.flipbook.categories.tree({ includeCounts: true }),
        window.flipbook.tags.list()
      ]);
      Store.set({ home, collections, folders, categoryTree, tags });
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
        const books = await window.flipbook.collectionBooks(s.collectionId, { sort: s.sort, order: s.sortOrder });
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
      if (s.view === 'research') {
        // The research surfaces own their fetching: each one knows what it asks
        // arXiv for, and the library list here would be unrelated to it. The
        // sidebar still has to be repainted, or the section it just left stays
        // highlighted and no research item is marked as current.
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
          Store.set({
            books: res.results.map((r) => r.book),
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
      const books = await window.flipbook.libraryAll({ sort: s.sort, order: s.sortOrder });
      Store.set({ books });
    } catch (err) {
      toast('Could not load books: ' + err.message, { kind: 'error' });
    }
  }

  async function refresh() {
    await loadView();
    try {
      const [folders, categoryTree, tags] = await Promise.all([
        window.flipbook.folders.list(),
        window.flipbook.categories.tree({ includeCounts: true }),
        window.flipbook.tags.list()
      ]);
      Store.set({ folders, categoryTree, tags });
    } catch (_) {}
    // Learn where each visible book's bytes are before painting, so badges and
    // menus are right on the first frame rather than a tick later.
    await window.Library.loadFileStates(visibleBooks());
    renderSidebar();
    window.Library.render();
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
    if (s.view === 'analytics' || s.view === 'explorer' || s.view === 'learn') return [];
    return s.books || [];
  }

  window.Library = window.Library || {};
  window.Library.refresh = refresh;
  window.Library.loadView = loadView;
  window.Library.visibleBooks = visibleBooks;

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

  function renderSidebar() {
    const s = Store.state;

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
        el.classList.toggle('is-active', s.view === 'discovery' && (el.dataset.discovery || 'search') === (s.discoveryView || 'search'));
        return;
      }
      el.classList.toggle('is-active', s.view === view);
    });

    // Collections
    const list = $('collectionList');
    list.replaceChildren();
    for (const col of s.collections) {
      const btn = navItem({
        label: col.name,
        icon: 'folder',
        count: col.count,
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
    const name = await promptDialog('New Collection', '', { confirm: 'Create' });
    if (!name || !name.trim()) return;
    try {
      await window.flipbook.createFolder(name.trim());
      await loadHome();
      renderSidebar();
      toast(`Created “${name.trim()}”`);
    } catch (err) {
      toast('Could not create that collection: ' + err.message, { kind: 'error' });
    }
  }

  async function renameCollection(col) {
    const name = await promptDialog('Rename Collection', col.name, { confirm: 'Rename' });
    if (!name || !name.trim() || name.trim() === col.name) return;
    try {
      await window.flipbook.renameFolder(col.id, name.trim());
      await loadHome();
      renderSidebar();
      toast('Collection renamed');
    } catch (err) {
      toast('Could not rename that collection: ' + err.message, { kind: 'error' });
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
      await window.flipbook.deleteFolder(col.id);
      if (Store.state.view === 'collection' && Store.state.collectionId === col.id) {
        Store.navigate('home');
      }
      await refresh();
      toast('Collection deleted');
    } catch (err) {
      toast('Could not delete that collection: ' + err.message, { kind: 'error' });
    }
  }

  async function assignCollection(book) {
    const s = Store.state;
    if (s.collections.length === 0) {
      const name = await promptDialog('New Collection', '', { confirm: 'Create' });
      if (!name || !name.trim()) return;
      try {
        const id = await window.flipbook.createFolder(name.trim());
        await window.flipbook.assignCollection(book.id, id);
        await refresh();
        toast(`Moved to “${name.trim()}”`);
      } catch (err) {
        toast('Could not create that collection: ' + err.message, { kind: 'error' });
      }
      return;
    }

    const choice = await new Promise((resolve) => {
      const scrim = document.createElement('div');
      scrim.className = 'modal-scrim';
      const box = document.createElement('div');
      box.className = 'modal';

      const h = document.createElement('h2');
      h.className = 'modal__title';
      h.textContent = 'Add to Collection';

      const list = document.createElement('div');
      list.className = 'menu';
      const options = [{ id: null, name: 'None (All Books)' }, ...s.collections];
      for (const col of options) {
        const btn = document.createElement('button');
        btn.className = 'menuitem' + (book.folder_id === col.id ? ' is-active' : '');
        btn.type = 'button';
        btn.textContent = col.name;
        btn.addEventListener('click', () => {
          scrim.remove();
          resolve(col.id);
        });
        list.appendChild(btn);
      }

      const actions = document.createElement('div');
      actions.className = 'modal__actions';
      const cancel = document.createElement('button');
      cancel.className = 'btn btn--quiet';
      cancel.type = 'button';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => {
        scrim.remove();
        resolve(undefined);
      });
      actions.appendChild(cancel);

      box.appendChild(h);
      box.appendChild(list);
      box.appendChild(actions);
      scrim.appendChild(box);
      document.body.appendChild(scrim);
    });

    if (choice === undefined) return;
    try {
      await window.flipbook.assignCollection(book.id, choice);
      await refresh();
      toast('Collection updated');
    } catch (err) {
      toast('Could not update the collection: ' + err.message, { kind: 'error' });
    }
  }

  async function importBooks() {
    try {
      const res = await window.flipbook.importBooks();
      reportImport(res);
    } catch (err) {
      toast('Import failed: ' + err.message, { kind: 'error' });
    }
  }

  async function importFolder() {
    try {
      toast('Scanning folder…');
      const res = await window.flipbook.importFolder();
      reportImport(res);
    } catch (err) {
      toast('Import failed: ' + err.message, { kind: 'error' });
    }
  }

  /**
   * Say what the import did, and — when something failed — why.
   *
   * "1 failed" on its own is the reason this report exists: the file was not
   * imported, and the person had no way to learn what was wrong with it. The
   * first described failure is shown, with the count of the rest.
   */
  function reportImport(res) {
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
      const bits = [`Imported ${imported} ${imported === 1 ? 'book' : 'books'}`];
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

  // Sidebar navigation
  document.querySelectorAll('[data-view]').forEach((el) => {
    el.addEventListener('click', () => {
      if (el.dataset.view === 'research') {
        const surface = el.dataset.research || 'discover';
        Store.openResearch(surface);
        refresh().then(() => {
          if (window.Research) window.Research.activate(surface);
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

  // ---- Mode switcher: General ↔ Journal ----
  const modeSwitcher = $('modeSwitcher');

  function syncModeSwitcher(view) {
    if (!modeSwitcher) return;
    const isJournal = view === 'journal';
    modeSwitcher.dataset.mode = isJournal ? 'journal' : 'general';
    modeSwitcher.setAttribute('aria-label', isJournal ? 'Switch to General mode' : 'Switch to Journal mode');
    modeSwitcher.title = isJournal
      ? 'Switch to General mode (⌘⇧J)'
      : 'Switch to Journal mode (⌘⇧J)';
    modeSwitcher.setAttribute('aria-pressed', String(isJournal));
  }

  if (modeSwitcher) {
    modeSwitcher.addEventListener('click', () => {
      const isJournal = modeSwitcher.dataset.mode === 'journal';
      if (isJournal) {
        Store.navigate('home');
      } else {
        Store.navigate('journal');
        if (window.JournalView) window.JournalView.load();
      }
    });
  }

  // Keep the pill in sync whenever the view changes
  Store.subscribe((s) => syncModeSwitcher(s.view));
  syncModeSwitcher(Store.state.view);

  // Keyboard shortcut ⌘⇧J (matches the File menu "New Journal" ⌘⇧J but with
  // no modifier conflict — navigate vs create — so we check the target view)
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'J') {
      if (!modeSwitcher) return;
      modeSwitcher.click();
      e.preventDefault();
    }
  });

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

    const items = [
      { label: 'PDF Files…', hint: '⌘O', run: importBooks },
      { label: 'Folder…', hint: '⌘⇧O', run: importFolder },
      { label: 'Folders to Browse…', hint: '', run: () => window.FolderView.addFolderFromDialog() },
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
    const links = await linkDialog();
    if (!links || !links.length) return;
    toast(`Adding ${links.length === 1 ? 'link' : links.length + ' links'}…`);
    try {
      const res = await window.flipbook.addStreamLinks(links);
      const ok = res.added.length;
      const bad = res.failed.length;
      const folderEntry = res.added.find((a) => a.isFolderEntry);
      if (ok) {
        if (folderEntry) {
          toast(`Added folder “${folderEntry.name}”`);
        } else {
          toast(`Added ${ok} ${ok === 1 ? 'book' : 'books'} from ${ok === 1 ? 'a link' : 'links'}`);
        }
      }
      for (const f of res.failed) toast(f.error, { kind: 'error' });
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
  function linkDialog() {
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
      help.textContent =
        'Paste a Google Drive, OneDrive, Dropbox or direct PDF link shared as “anyone with the link”. The book streams when you open it and is never saved to this Mac.';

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

  searchInput.addEventListener('focus', () => searchWrap.classList.add('is-focused'));
  searchInput.addEventListener('blur', () => searchWrap.classList.remove('is-focused'));
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const value = searchInput.value;
    searchTimer = setTimeout(() => setQuery(value), 160);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      searchInput.value = '';
      setQuery('');
      searchInput.blur();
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
    setQuery('');
    searchInput.focus();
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
    const files = [...(e.dataTransfer ? e.dataTransfer.files : [])]
      .filter((f) => f && f.name && f.name.toLowerCase().endsWith('.pdf'));
    if (!files.length) {
      const any = e.dataTransfer ? e.dataTransfer.files.length : 0;
      if (any) toast('Only PDFs can be imported', { kind: 'error' });
      return;
    }
    toast(`Importing ${files.length} ${files.length === 1 ? 'file' : 'files'}…`);
    const result = await window.flipbook.importPaths(files);
    reportImport(result);
  });

  // Content: clicking empty space clears the selection
  content.addEventListener('mousedown', (e) => {
    if (e.target === content) Store.closeInspector();
  });

  // Inspector follows the selection
  Store.subscribe((s) => {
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
        // Creating a journal is a document action, so it lands in the section
        // that owns documents and opens the same sheet the section's button does.
        Store.navigate('journal');
        refresh().then(() => {
          if (window.JournalView) window.JournalView.sheet();
        });
        break;
      case 'view':
        Store.navigate(payload);
        refresh();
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
    // The dashboard's aggregate is cached for a few seconds. A library change
    // makes it stale immediately, so drop the cache before re-reading.
    if (window.Intelligence && window.Intelligence.invalidate) window.Intelligence.invalidate();
    refresh();
  });

  // -------------------------------- boot ---------------------------------

  function boot() {
    window.Icons.hydrate(document);
    if (window.Organization && window.Organization.init) window.Organization.init();
    if (window.AIOrganizeModal && window.AIOrganizeModal.init) window.AIOrganizeModal.init();
    if (window.ArchivesView && window.ArchivesView.init) window.ArchivesView.init();
    document.querySelectorAll('[data-layout]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.layout === Store.state.layout);
    });
    syncSortMenus();
    updateSearchUI();
    content.focus();

    loadHome().then(() => {
      renderSidebar();
      window.Library.render();
      // Restoring the workspace is a tab operation, so it runs after the library
      // has painted: a session that reopens the reader should not race the
      // first view of the shelves.
      if (window.TabManager) window.TabManager.init().catch(() => {});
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
  window.Library.setQuery = setQuery;
  window.Library.setSearchFilter = setSearchFilter;
  window.Library.clearSearchFilter = clearSearchFilter;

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
