/* ============================================================================
   Library views: Home, All Books and collections, in four browsing modes.
   ========================================================================== */
(() => {
  const { $, formatBytes, formatPages, formatDate, greeting, plural, fileUrl, toast, confirm: confirmDialog } = window.FB;

  const app = $('app');
  const content = $('content');
  const viewTitle = $('viewTitle');
  const viewSubtitle = $('viewSubtitle');

  // ------------------------------- helpers --------------------------------

  const titleOf = (book) => book.title || 'Untitled';

  // ------------------------------ file state ------------------------------
  // How a book's bytes are described, in one place, so every view agrees.
  // The main process is authoritative (`Store.state.fileStates`); the fallbacks
  // below only matter for the first paint of a cloud book.
  const FILE_STATES = {
    local: { label: 'On this Mac', cls: 'filetag--local', icon: null },
    remote: { label: 'Cloud', cls: 'filetag--cloud', icon: 'cloud' },
    offline: { label: 'Offline copy', cls: 'filetag--offline', icon: 'check' },
    unavailable: { label: 'Missing', cls: 'filetag--missing', icon: 'info' }
  };

  const isCloudBook = (book) => !!book && ((book.origin || book.source) === 'remote');

  /** local | remote | offline | unavailable */
  // Above this many books the grid is windowed: the DOM only holds the rows the
  // reader can see plus a little overscan. Below it the plain build is cheaper
  // than the bookkeeping, so small libraries behave exactly as they always did.
  const VIRTUAL_THRESHOLD = 80;
  let virtualWindow = null;

  /**
   * Release the thumbnail state of every cover inside `root`.
   *
   * The thumbnail loader keeps an IntersectionObserver on each cover it mounts,
   * and an observed target is held strongly until it is unobserved. Rebuilding a
   * view without telling the loader would therefore keep every cover the user
   * ever scrolled past alive in Blink's heap — invisible to the JS heap counter,
   * which is exactly the kind of leak that only shows up after a long session.
   */
  function releaseThumbs(root) {
    if (!root || !root.querySelectorAll) return;
    for (const host of root.querySelectorAll('.thumb')) {
      const state = host.__thumbState;
      if (state && typeof state.destroy === 'function') {
        try {
          state.destroy();
        } catch (_) {}
      }
    }
  }

  function destroyVirtual() {
    if (!virtualWindow) return;
    try {
      virtualWindow.destroy();
    } catch (_) {}
    virtualWindow = null;
  }

  function stateOf(book) {
    if (!book) return 'unavailable';
    if (isCloudBook(book)) {
      if (window.Offline) {
        const off = window.Offline.stateOf(book);
        if (off === 'offline') return 'offline';
      }
      const known = window.Store.fileStateOf(book);
      if (known && known.state) return known.state;
      return 'remote';
    }
    const known = window.Store.fileStateOf(book);
    if (known && known.state) return known.state;
    return 'local';
  }

  /** What this book can do. Cached from the main process; conservative before. */
  function capsOf(book) {
    const state = stateOf(book);
    const known = window.Store.fileStateOf(book);
    if (known && known.state === state) return known;
    return {
      state,
      cloud: isCloudBook(book),
      canRead: true,
      canEdit: state === 'local',
      canRemove: state === 'local' || state === 'unavailable',
      canDelete: state === 'local',
      canRemoveOffline: state === 'offline',
      canDownload: state === 'remote'
    };
  }

  /**
   * The tag that says where a book's bytes are, in list and detail views.
   * Silent for a plain local file: a library of local PDFs should not carry a
   * badge on every row.
   */
  function fileTag(book) {
    const state = stateOf(book);
    if (state === 'local') return null;
    const spec = FILE_STATES[state] || FILE_STATES.unavailable;
    const tag = document.createElement('span');
    tag.className = 'filetag ' + spec.cls;
    tag.dataset.state = state;
    tag.title =
      state === 'remote'
        ? 'Streams from a link, not stored on this Mac'
        : state === 'offline'
          ? 'A copy is on this Mac; the cloud original is untouched'
          : 'The file is no longer where the library expects it';
    if (spec.icon) tag.appendChild(window.Icons.icon(spec.icon, { size: 10 }));
    const label = document.createElement('span');
    label.textContent = spec.label;
    tag.appendChild(label);
    return tag;
  }

  /**
   * Ask the main process about the visible books, then repaint once.
   * One round trip per render, not one per card.
   */
  async function loadFileStates(books) {
    const ids = (books || []).map((b) => b.id);
    if (!ids.length) {
      window.Store.setFileStates({});
      return;
    }
    try {
      const states = await window.flipbook.fileStates(ids);
      window.Store.setFileStates(states);
    } catch (err) {
      /* the fallbacks above keep the view usable */
    }
  }

  function authorOf(book) {
    return book.author && book.author.trim() ? book.author.trim() : '';
  }

  function progressOf(book) {
    if (!book.page_count) return 0;
    const page = book.last_page || 0;
    return Math.max(0, Math.min(1, page / book.page_count));
  }

  /** Cover element, with the title set on a plate when there is no artwork. */
  function coverEl(book, { lazy = true } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'book__cover';

    // The plate is the placeholder, not a fallback: it holds the shape while
    // the real first page is fetched, and stays if the document cannot be
    // read at all.
    wrap.appendChild(fallbackCover(book));
    mountThumbnail(wrap, book, 'grid');

    if (book.source === 'remote' || book.origin === 'remote') {
      const offlineState = stateOf(book) === 'offline' ? 'offline' : 'online';
      const cloud = document.createElement('span');
      cloud.className = 'book__cloud' + (offlineState === 'offline' ? ' is-offline' : '');
      cloud.title = offlineState === 'offline'
        ? 'Available offline'
        : 'Streams from a link, not stored on this Mac';
      cloud.appendChild(window.Icons.icon(offlineState === 'offline' ? 'check' : 'cloud', { size: 11 }));
      wrap.appendChild(cloud);
    } else if (stateOf(book) === 'unavailable') {
      const missing = document.createElement('span');
      missing.className = 'book__cloud book__cloud--missing';
      missing.title = 'The file is no longer where the library expects it';
      missing.appendChild(window.Icons.icon('info', { size: 11 }));
      wrap.appendChild(missing);
    }

    if (book.is_favorite) {
      const fav = document.createElement('span');
      fav.className = 'book__fav is-on';
      fav.appendChild(window.Icons.icon('heart', { size: 10 }));
      wrap.appendChild(fav);
    }

    const p = progressOf(book);
    if (p > 0 && p < 1) {
      const bar = document.createElement('div');
      bar.className = 'book__progress';
      const fill = document.createElement('span');
      fill.style.transform = `scaleX(${p})`;
      fill.style.display = 'block';
      fill.style.height = '100%';
      fill.style.background = 'var(--accent)';
      fill.style.transformOrigin = 'left center';
      bar.appendChild(fill);
      wrap.appendChild(bar);
    }
    return wrap;
  }

  /**
   * Hand a cover over to the shared thumbnail loader.
   *
   * Every layout goes through here, so there is one place that decides what a
   * cover is and one cache that answers it. A library row is addressed by id;
   * a file that is not in the library (a folder browse) by path.
   */
  function mountThumbnail(host, book, variant) {
    if (!window.Thumbnails) {
      // The loader is always present in the packaged app. If it is not, show
      // whatever artwork already exists rather than nothing.
      if (book.cover_path) {
        const img = document.createElement('img');
        img.src = fileUrl(book.cover_path);
        img.alt = '';
        img.loading = 'lazy';
        host.appendChild(img);
      }
      return null;
    }
    return window.Thumbnails.mount(host, {
      bookId: book.id != null ? book.id : undefined,
      filePath: book.id == null ? book.path : undefined,
      url: book.id == null ? (book.remote_url || undefined) : undefined,
      remoteId: book.remote_id || undefined,
      variant,
      alt: '',
      // The library payload carries the URL for any cover already on disk, so
      // the first paint does not wait for a request/response.
      preload: book.thumb_url
        ? {
            url: book.thumb_url,
            variant: book.thumb_variant || variant,
            width: book.thumb_width || null,
            height: book.thumb_height || null,
            aspectRatio: book.thumb_aspect || null,
            fallback: Boolean(book.thumb_fallback)
          }
        : null
    });
  }

  function fallbackCover(book) {
    const fb = document.createElement('div');
    fb.className = 'book__fallback';
    const t = document.createElement('div');
    t.className = 'book__fallback-title';
    t.textContent = titleOf(book);
    const rule = document.createElement('div');
    rule.className = 'book__fallback-rule';
    fb.appendChild(t);
    fb.appendChild(rule);
    return fb;
  }

  // ------------------------------- home view ------------------------------

  /** The books a shelf front page holds: the home payload's own collections,
   *  deduplicated. Store.state.books is empty until the All view has loaded, so
   *  shelving it on Home produced an arc with nothing in it. */
  function shelfHomeBooks(home) {
    const seen = new Set();
    const out = [];
    const push = (book) => {
      if (!book || seen.has(String(book.id))) return;
      seen.add(String(book.id));
      out.push(book);
    };
    (home.inProgress || []).forEach(push);
    (home.recent || []).forEach(push);
    (home.added || []).forEach(push);
    (home.favorites || []).forEach(push);
    // A shelf reads in order, not in batches: the four home lists are gathered
    // here, then shelved by title. Grouping them would put "in progress" first
    // and strand the row's opening book against the left edge every time.
    return out.sort((a, b) =>
      String(titleOf(a) || '').localeCompare(String(titleOf(b) || ''), undefined, {
        numeric: true,
        sensitivity: 'base'
      })
    );
  }

  /**
   * The ordinary home page's masthead: weekday, greeting, and what the library
   * holds. The archive front page states the same facts in its own header.
   */
  function homeGreeting({ inProgress, collections, folders, totals }) {
    const head = document.createElement('div');
    head.className = 'home__greeting';

    const eyebrow = document.createElement('div');
    eyebrow.className = 'home__eyebrow';
    eyebrow.textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

    const title = document.createElement('h2');
    title.className = 'home__title';
    title.textContent = `${greeting()}.`;

    head.appendChild(eyebrow);
    head.appendChild(title);

    const lede = document.createElement('p');
    lede.className = 'home__lede';
    if (totals.books > 0) {
      const reading = inProgress.length;
      const bits = [plural(totals.books, 'book')];
      if (reading) bits.push(`${reading} in progress`);
      if (collections.length) bits.push(plural(collections.length, 'collection'));
      if (folders.length) bits.push(plural(folders.length, 'folder'));
      lede.textContent = `${bits.join(' · ')} · ${formatBytes(totals.bytes)} on this Mac.`;
    } else if (folders.length > 0) {
      lede.textContent = `${plural(folders.length, 'folder')} in your library · Browse your folders below or import books directly.`;
    } else {
      lede.textContent = 'Your library is empty. Add a few books and they will appear here, ready to read.';
    }
    head.appendChild(lede);
    return head;
  }

  function renderHome(home) {
    const wrap = document.createElement('div');
    wrap.className = 'home';

    const inProgress = home.inProgress || [];
    const added = home.added || [];
    const favorites = home.favorites || [];
    const collections = home.collections || [];
    const folders = (window.Store && window.Store.state.folders) || [];
    const totals = home.totals || { books: 0, bytes: 0 };

    // The front page is the archive: one curved shelf of the library with the
    // film-archive chrome around it. It needs something to shelve and the
    // Archive module; otherwise the ordinary home page stands in.
    const shelved = shelfHomeBooks(home);
    const archive = shelved.length > 0 && !!window.Archive;
    if (archive) wrap.classList.add('home--archive');

    // The archive states the same facts in its own header, so the greeting
    // belongs to the ordinary home page only.
    if (!archive) wrap.appendChild(homeGreeting({ inProgress, collections, folders, totals }));

    // ---- empty library (only when both books and folders are empty) ----
    if (totals.books === 0 && folders.length === 0) {
      wrap.appendChild(
        emptyState({
          icon: 'logo',
          title: 'Start your library',
          body: 'Drop PDFs anywhere in this window, or import them from Finder. Everything stays on this Mac.',
          actions: [
            { label: 'Import Books…', primary: true, onClick: () => window.Library.importBooks() },
            { label: 'Import a Folder…', onClick: () => window.Library.importFolder() }
          ]
        })
      );
      return wrap;
    }

    // ---- reading lists ----
    // One bar, one selection. Picking a list narrows the page rather than
    // appending to it, so the archive hero and the section stack step aside:
    // a list is a request to see those books, not a fifth section of the home
    // page.
    const currentShelf = (window.Store && window.Store.state.shelf) || 'all';
    const showShelf = (id) => {
      window.Store.setShelf(id);
      if (window.Library && typeof window.Library.refresh === 'function') {
        Promise.resolve(window.Library.refresh()).catch(() => {});
      }
    };

    if (window.Shelves) wrap.appendChild(window.Shelves.strip(home, currentShelf));

    if (window.Shelves && currentShelf !== 'all') {
      const list = window.Shelves.booksFor(currentShelf, home);
      if (!list.length) {
        wrap.appendChild(
          emptyState({
            icon: 'shelf',
            title: `Nothing on ${window.Shelves.labelOf(currentShelf)} yet`,
            body: 'Right-click a book and put it on this list. It stays there until you take it off.',
            actions: [{ label: 'Show all books', primary: true, onClick: () => showShelf('all') }]
          })
        );
        return wrap;
      }
      const sec = section(window.Shelves.labelOf(currentShelf), plural(list.length, 'book'), {
        label: 'Show all books',
        onClick: () => showShelf('all')
      });
      if (layout === 'shelf' && window.Shelf) {
        const shelfStage = document.createElement('div');
        shelfStage.className = 'home__shelf-stage';
        window.Shelf.render(shelfStage, list);
        sec.appendChild(shelfStage);
      } else {
        sec.appendChild(renderBookCollection(list));
      }
      wrap.appendChild(sec);
      return wrap;
    }

    // ---- the archive sheet ----
    if (archive) {
      // Open on the book you are already reading — unless it sits at an end of
      // the row, where centring it would leave the shelf one-sided. A display
      // shelf shows a row, so the centre has to have neighbours.
      const at = (b) =>
        b ? shelved.findIndex((x) => String(x.id) === String(b.id)) : -1;
      const wanted =
        shelved.find((b) => inProgress.some((x) => String(x.id) === String(b.id))) ||
        null;
      const where = at(wanted);
      const resume =
        where > 0 && where < shelved.length - 1
          ? wanted
          : shelved[Math.floor(shelved.length / 2)];
      wrap.appendChild(
        window.Archive.hero(shelved, {
          bytes: totals.bytes ? formatBytes(totals.bytes) : '',
          folders: folders.length,
          collections: collections.length,
          startId: resume ? resume.id : null
        })
      );
    }

    // ---- intelligent home recommendations (Recently Read + Recommended For You) ----
    if (window.HomeRecommendations && typeof window.HomeRecommendations.mount === 'function') {
      const recHost = document.createElement('div');
      recHost.className = 'home__recommendations';
      wrap.appendChild(recHost);
      window.HomeRecommendations.mount(recHost, home, {
        mountThumbnail,
        openBook: openFrom,
        showBookMenu
      });
    } else {
      // Fallback when HomeRecommendations is unavailable
      if (inProgress.length) {
        const sec = section('Continue Reading', null, inProgress.length > 4
          ? { label: 'All in progress', onClick: () => window.Store.navigate('reading') }
          : null);
        const grid = document.createElement('div');
        grid.className = 'continue';
        for (const book of inProgress.slice(0, 4)) grid.appendChild(continueCard(book));
        sec.appendChild(grid);
        wrap.appendChild(sec);
      }

      if (added.length) {
        const sec = section('Recently Added', null, { label: 'All books', onClick: () => window.Store.navigate('all') });
        sec.appendChild(renderBookCollection(added, 6));
        wrap.appendChild(sec);
      }

      if (favorites.length) {
        const sec = section('Favorites', null, { label: 'See all', onClick: () => window.Store.navigate('favorites') });
        sec.appendChild(renderBookCollection(favorites, 6));
        wrap.appendChild(sec);
      }
    }

    // ---- reading status shelves ----
    const readingBooks = window.Shelves
      ? window.Shelves.booksFor('reading', home)
      : [...inProgress, ...(home.onReading || [])];
    const toReadBooks = window.Shelves ? window.Shelves.booksFor('toRead', home) : (home.toRead || []);
    const finishedBooks = window.Shelves ? window.Shelves.booksFor('finished', home) : (home.finished || []);
    const readBooks = window.Shelves ? window.Shelves.booksFor('read', home) : (home.read || []);

    const statusSections = [
      { id: 'reading', title: 'Reading', books: readingBooks },
      { id: 'toRead', title: 'To Read', books: toReadBooks },
      { id: 'finished', title: 'Finished', books: finishedBooks },
      { id: 'read', title: 'Read', books: readBooks }
    ];
    for (const s of statusSections) {
      if (!s.books.length) continue;
      const sec = section(s.title, null, { label: 'See all', onClick: () => showShelf(s.id) });
      sec.appendChild(renderBookCollection(s.books, 6));
      wrap.appendChild(sec);
    }

    function renderBookCollection(books, max) {
      const { layout } = window.Store.state;
      const slice = max ? books.slice(0, max) : books;
      if (layout === 'list' || layout === 'detail') {
        const list = document.createElement('div');
        list.className = 'booklist' + (layout === 'detail' ? ' booklist--detail' : '');
        for (const b of slice) list.appendChild(bookRow(b, { detail: layout === 'detail' }));
        return list;
      }
      const grid = document.createElement('div');
      grid.className = 'bookgrid is-entering' + (layout === 'compact' ? ' bookgrid--compact' : '');
      slice.forEach((b, i) => {
        const card = bookCard(b, { compact: layout === 'compact' });
        card.style.animationDelay = `${Math.min(300, i * 20)}ms`;
        grid.appendChild(card);
      });
      return grid;
    }

    // ---- collections ----
    if (collections.length) {
      const sec = section('Collections');
      const grid = document.createElement('div');
      grid.className = 'continue';
      for (const col of collections.slice(0, 6)) {
        const card = document.createElement('button');
        card.className = 'continuecard';
        card.type = 'button';
        const body = document.createElement('div');
        body.className = 'continuecard__body';
        const t = document.createElement('div');
        t.className = 'continuecard__title';
        t.textContent = col.name;
        const m = document.createElement('div');
        m.className = 'continuecard__meta';
        m.textContent = plural(col.count, 'book');
        body.appendChild(t);
        body.appendChild(m);
        card.appendChild(body);
        card.addEventListener('click', () => window.Store.navigate('collection', { collectionId: col.id }));
        grid.appendChild(card);
      }
      sec.appendChild(grid);
      wrap.appendChild(sec);
    }

    // ---- folders ----
    if (folders.length) {
      const sec = section('Folders', null, { label: 'Add Folder…', onClick: () => window.FolderView && window.FolderView.addFolderFromDialog() });
      const grid = document.createElement('div');
      grid.className = 'continue';
      for (const f of folders.slice(0, 8)) {
        const card = document.createElement('button');
        card.className = 'continuecard';
        card.type = 'button';
        card.setAttribute('aria-label', `Open folder ${f.name}`);
        const body = document.createElement('div');
        body.className = 'continuecard__body';
        const t = document.createElement('div');
        t.className = 'continuecard__title';
        t.textContent = f.name;
        const m = document.createElement('div');
        m.className = 'continuecard__meta';
        m.textContent = f.kind === 'cloud' ? 'Cloud folder' : (f.path ? f.path.replace(/^\/Users\/[^/]+/, '~') : 'Local folder');
        body.appendChild(t);
        body.appendChild(m);
        card.appendChild(body);
        card.addEventListener('click', () => window.FolderView && window.FolderView.openFolder(f.id));
        card.addEventListener('contextmenu', (e) =>
          window.FolderView && window.FolderView.showFolderMenu(e, f, {
            onRename: (target) => window.App && window.App.renameFolderEntry && window.App.renameFolderEntry(target),
            onRemove: (target) => window.FolderView.removeFolder(target)
          })
        );
        grid.appendChild(card);
      }
      sec.appendChild(grid);
      wrap.appendChild(sec);
    }

    return wrap;
  }

  function section(title, subtitle, action) {
    const sec = document.createElement('section');
    sec.className = 'section';
    const head = document.createElement('div');
    head.className = 'section__head';
    const t = document.createElement('h3');
    t.className = 'section__title';
    t.textContent = title;
    head.appendChild(t);
    if (action) {
      const btn = document.createElement('button');
      btn.className = 'section__action';
      btn.type = 'button';
      btn.textContent = action.label;
      btn.addEventListener('click', action.onClick);
      head.appendChild(btn);
    }
    sec.appendChild(head);
    return sec;
  }

  function continueCard(book) {
    const card = document.createElement('button');
    card.className = 'continuecard';
    card.type = 'button';

    const cover = document.createElement('div');
    cover.className = 'continuecard__cover';
    mountThumbnail(cover, book, 'grid');

    const body = document.createElement('div');
    body.className = 'continuecard__body';

    const t = document.createElement('div');
    t.className = 'continuecard__title';
    if (window.StatusIndicator) {
      window.StatusIndicator.attachToFilename(t, book, titleOf(book), { textClassName: 'continuecard__title-text' });
    } else {
      t.textContent = titleOf(book);
    }

    const meta = document.createElement('div');
    meta.className = 'continuecard__meta';
    const bits = [];
    if (authorOf(book)) bits.push(authorOf(book));
    if (book.page_count && book.last_page) bits.push(`Page ${book.last_page} of ${book.page_count}`);
    meta.textContent = bits.join(' · ');

    const prog = document.createElement('div');
    prog.className = 'continuecard__progress';
    const bar = document.createElement('div');
    bar.className = 'progress';
    const fill = document.createElement('div');
    fill.className = 'progress__fill';
    const p = progressOf(book);
    fill.style.transform = `scaleX(${p})`;
    bar.appendChild(fill);
    const pct = document.createElement('span');
    pct.className = 'progress__pct';
    pct.textContent = `${Math.round(p * 100)}%`;
    prog.appendChild(bar);
    prog.appendChild(pct);

    body.appendChild(t);
    body.appendChild(meta);
    body.appendChild(prog);
    card.appendChild(cover);
    card.appendChild(body);

    card.addEventListener('click', () => openFrom(cover, book));
    card.addEventListener('contextmenu', (e) => showBookMenu(e, book));
    return card;
  }

  /** Hand the reader the rect it should grow out of. The element is a hint
   *  only: if it is gone by the time the document resolves the reader simply
   *  appears, which is why nothing waits on it. */
  function openFrom(origin, book) {
    if (window.OpenEffect && origin) window.OpenEffect.captureFrom(origin);
    window.Library.openBook(book);
  }

  // ------------------------------- book card ------------------------------

  function bookCard(book, { compact = false } = {}) {
    const card = document.createElement('button');
    card.className = 'book' + (compact ? ' book--compact' : '');
    card.type = 'button';
    card.dataset.id = String(book.id);
    if (window.Store.state.selectionId === book.id) card.classList.add('is-selected');
    const isOnline = window.StatusIndicator ? window.StatusIndicator.isOnlineOnly(book) : false;
    card.setAttribute(
      'aria-label',
      `${titleOf(book)}${isOnline ? ' (Online only — Internet connection required)' : ''}${authorOf(book) ? ', by ' + authorOf(book) : ''}`
    );

    card.appendChild(coverEl(book));

    const t = document.createElement('div');
    t.className = 'book__title';
    if (window.StatusIndicator) {
      window.StatusIndicator.attachToFilename(t, book, titleOf(book), { textClassName: 'book__title-text' });
    } else {
      t.textContent = titleOf(book);
    }
    card.appendChild(t);

    if (!compact) {
      const a = document.createElement('div');
      a.className = 'book__author';
      a.textContent = authorOf(book) || formatPages(book.page_count) || 'PDF';
      card.appendChild(a);

      if (book.matchedFields && book.matchedFields.length > 0) {
        const matchBadge = document.createElement('div');
        matchBadge.className = 'book__matchbadge';
        const topMatch = book.matchedFields[0];
        matchBadge.textContent = topMatch.label || 'Match';
        card.appendChild(matchBadge);
      }

      if (window.TagPicker && typeof window.TagPicker.renderBookTags === 'function') {
        const tagHost = document.createElement('div');
        tagHost.className = 'book__tags';
        tagHost.addEventListener('click', (e) => e.stopPropagation());
        tagHost.addEventListener('dblclick', (e) => e.stopPropagation());
        card.appendChild(tagHost);
        window.TagPicker.renderBookTags(tagHost, book, { compact: true });
      }
    }

    card.addEventListener('click', () => {
      window.Store.select(book.id, true);
    });
    card.addEventListener('dblclick', () => openFrom(cover, book));
    card.addEventListener('contextmenu', (e) => showBookMenu(e, book));
    card.appendChild(quickTagControl(book));
    // A cloud book has no file on this Mac, so it gets no destructive
    // affordance at all: not a greyed-out button, none.
    if (!compact && capsOf(book).canRemove) card.appendChild(trashButton(book));
    return card;
  }

  const QUICKTAG_OPTIONS = [
    { key: 'favorite', label: 'Favourite', icon: 'heart', mark: null },
    { key: 'reading', label: 'Reading', icon: 'book', mark: 'reading' },
    { key: 'to-read', label: 'To Read', icon: 'bookmark', mark: 'to-read' },
    { key: 'finished', label: 'Finished', icon: 'check', mark: 'finished' },
    { key: 'read', label: 'Read', icon: 'bookopen', mark: 'read' }
  ];

  function quickTagControl(book) {
    const wrap = document.createElement('div');
    wrap.className = 'book-quicktag';
    const stop = (e) => e.stopPropagation();
    wrap.addEventListener('click', stop);
    wrap.addEventListener('dblclick', stop);
    wrap.addEventListener('mousedown', stop);

    const btn = document.createElement('button');
    btn.className = 'book-quicktag__btn';
    btn.type = 'button';
    btn.tabIndex = -1;
    btn.title = 'Quick tag';
    btn.setAttribute('aria-label', `Quick tag: ${titleOf(book)}`);
    btn.setAttribute('aria-haspopup', 'menu');
    btn.appendChild(window.Icons ? window.Icons.icon('tag', { size: 12 }) : document.createTextNode('#'));

    const menu = document.createElement('div');
    menu.className = 'book-quicktag__menu';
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
      const item = document.createElement('button');
      item.className = 'book-quicktag__item';
      item.type = 'button';
      item.setAttribute('role', 'menuitemcheckbox');
      item.dataset.quicktag = opt.key;

      if (window.Icons) {
        const ic = window.Icons.icon(opt.icon, { size: 12 });
        ic.classList.add('book-quicktag__item-icon');
        item.appendChild(ic);
      }
      const lbl = document.createElement('span');
      lbl.className = 'book-quicktag__item-label';
      lbl.textContent = opt.label;
      item.appendChild(lbl);

      const dot = document.createElement('span');
      dot.className = 'book-quicktag__item-check';
      dot.setAttribute('aria-hidden', 'true');
      dot.textContent = '✓';
      item.appendChild(dot);

      item.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          if (opt.key === 'favorite') {
            const on = await window.flipbook.toggleFavorite(book.id);
            book.is_favorite = on ? 1 : 0;
            if (toast) toast(on ? 'Added to Favorites' : 'Removed from Favorites');
          } else {
            const next = book.shelf === opt.mark ? null : opt.mark;
            const res = await window.flipbook.setBookShelf(book.id, next);
            book.shelf = res && res.shelf !== undefined ? res.shelf : next;
            if (toast) {
              toast(book.shelf ? `Put on ${opt.label}` : 'Taken off the shelves');
            }
          }
          syncState();
          wrap.classList.remove('is-open');
          if (window.Library && typeof window.Library.refresh === 'function') {
            await window.Library.refresh();
          }
        } catch (err) {
          if (toast) toast('Could not update tag: ' + err.message, { kind: 'error' });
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

  /**
   * The one visible destructive affordance on a cover.
   *
   * It is quiet until the cover is hovered or the card is selected, because a
   * library is for reading, not for cleaning. A cloud book never gets one: the
   * action it would offer does not exist.
   */
  function trashButton(book) {
    const caps = capsOf(book);
    const btn = document.createElement('button');
    btn.className = 'book__trash';
    btn.type = 'button';
    btn.tabIndex = -1;
    btn.title = caps.canDelete ? 'Delete' : 'Remove from Flipbook';
    btn.setAttribute('aria-label', `${btn.title}: ${titleOf(book)}`);
    btn.appendChild(window.Icons.icon('trash', { size: 12 }));
    btn.addEventListener('click', (e) => {
      // The cover underneath must not also open the book.
      e.preventDefault();
      e.stopPropagation();
      window.Library.removeBook(book);
    });
    btn.addEventListener('dblclick', (e) => e.stopPropagation());
    return btn;
  }

  function bookRow(book, { detail = false } = {}) {
    const row = document.createElement('button');
    row.className = 'bookrow';
    row.type = 'button';
    row.dataset.id = String(book.id);
    if (window.Store.state.selectionId === book.id) row.classList.add('is-selected');
    const isOnline = window.StatusIndicator ? window.StatusIndicator.isOnlineOnly(book) : false;
    row.setAttribute(
      'aria-label',
      `${titleOf(book)}${isOnline ? ' (Online only — Internet connection required)' : ''}${authorOf(book) ? ', by ' + authorOf(book) : ''}`
    );

    const cover = document.createElement('div');
    cover.className = 'bookrow__cover';
    mountThumbnail(cover, book, 'list');

    row.appendChild(cover);

    if (detail) {
      const main = document.createElement('div');
      main.className = 'bookrow__main';
      const t = document.createElement('div');
      t.className = 'bookrow__title';
      if (window.StatusIndicator) {
        window.StatusIndicator.attachToFilename(t, book, titleOf(book), { textClassName: 'bookrow__title-text' });
      } else {
        t.textContent = titleOf(book);
      }
      const sub = document.createElement('div');
      sub.className = 'bookrow__sub';
      const bits = [];
      if (authorOf(book)) bits.push(authorOf(book));
      if (book.page_count) bits.push(formatPages(book.page_count));
      if (book.size_bytes) bits.push(formatBytes(book.size_bytes));
      if (book.last_opened_at) bits.push(`Opened ${formatDate(book.last_opened_at)}`);
      if (book.matchedPage) bits.push(`Page ${book.matchedPage}`);
      sub.textContent = bits.join(' · ');
      main.appendChild(t);
      main.appendChild(sub);
      if (book.snippet) {
        const snipEl = document.createElement('div');
        snipEl.className = 'bookrow__snippet';
        snipEl.innerHTML = book.snippet;
        main.appendChild(snipEl);
      }
      const tag = fileTag(book);
      if (tag) main.appendChild(tag);
      if (window.TagPicker && typeof window.TagPicker.renderBookTags === 'function') {
        const tagHost = document.createElement('div');
        tagHost.className = 'bookrow__tags';
        tagHost.addEventListener('click', (e) => e.stopPropagation());
        tagHost.addEventListener('dblclick', (e) => e.stopPropagation());
        main.appendChild(tagHost);
        window.TagPicker.renderBookTags(tagHost, book, { compact: true });
      }
      row.appendChild(main);
    } else {
      const t = document.createElement('div');
      t.className = 'bookrow__title';
      if (window.StatusIndicator) {
        window.StatusIndicator.attachToFilename(t, book, titleOf(book), { textClassName: 'bookrow__title-text' });
      } else {
        t.textContent = titleOf(book);
      }
      if (window.TagPicker && typeof window.TagPicker.renderBookTags === 'function') {
        const tagHost = document.createElement('div');
        tagHost.className = 'bookrow__tags';
        tagHost.addEventListener('click', (e) => e.stopPropagation());
        tagHost.addEventListener('dblclick', (e) => e.stopPropagation());
        t.appendChild(tagHost);
        window.TagPicker.renderBookTags(tagHost, book, { compact: true });
      }
      const a = document.createElement('div');
      a.className = 'bookrow__author';
      a.textContent = authorOf(book) || '—';
      const p = document.createElement('div');
      p.className = 'bookrow__pages';
      p.textContent = book.page_count ? String(book.page_count) : '—';
      const s = document.createElement('div');
      s.className = 'bookrow__size';
      s.textContent = book.size_bytes ? formatBytes(book.size_bytes) : '—';
      row.appendChild(t);
      row.appendChild(a);
      row.appendChild(p);
      row.appendChild(s);
      const tag = fileTag(book);
      if (tag) row.appendChild(tag);
      else {
        // Keep the columns aligned whether or not a tag is present.
        const spacer = document.createElement('span');
        spacer.className = 'filetag filetag--none';
        row.appendChild(spacer);
      }
    }

    row.addEventListener('click', () => window.Store.select(book.id, true));
    row.addEventListener('dblclick', () => openFrom(row.querySelector('.thumb') || row, book));
    row.addEventListener('contextmenu', (e) => showBookMenu(e, book));
    row.appendChild(quickTagControl(book));
    if (capsOf(book).canRemove) row.appendChild(trashButton(book));
    return row;
  }

  // ----------------------------- context menu -----------------------------

  let activeContext = null;

  function closeContextMenu() {
    if (activeContext) {
      activeContext.remove();
      activeContext = null;
    }
  }

  document.addEventListener('mousedown', (e) => {
    if (activeContext && !activeContext.contains(e.target)) closeContextMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeContextMenu();
  });

  function showBookMenu(event, book) {
    event.preventDefault();
    event.stopPropagation();
    closeContextMenu();
    window.Store.select(book.id, true);

    const menu = document.createElement('div');
    menu.className = 'popover popover--context';
    menu.style.position = 'fixed';
    menu.style.top = `${Math.min(event.clientY, window.innerHeight - 240)}px`;
    menu.style.left = `${Math.min(event.clientX, window.innerWidth - 220)}px`;
    menu.style.transformOrigin = 'top left';

    const items = [
      { label: 'Read', run: () => window.Library.openBook(book) },
      { label: book.is_favorite ? 'Remove from Favorites' : 'Add to Favorites', run: () => window.Library.toggleFavorite(book) },
      // The manual shelves, next to the flag they sit beside in the bar. They
      // come from one place so the menu and the chips can never disagree about
      // which lists exist.
      ...(window.Shelves ? window.Shelves.menuItems(book) : []),
      { label: 'Edit Pages…', run: () => window.Library.editBook(book) },
      { label: 'Add to Collection…', run: () => window.Library.assignCollection(book) }
    ];

    // A cloud book gets its availability actions next to the rest. The list
    // comes from Offline so wording, state and action stay in one place.
    if (window.Offline) {
      const offlineItems = window.Offline.menuItemsFor(book);
      if (offlineItems.length) {
        items.push({ separator: true });
        items.push(...offlineItems);
      }
    }

    items.push({ separator: true });
    // The destructive pair. A cloud book offers neither, so it offers none of
    // this section at all: there is no local file to remove and none to delete.
    const caps = capsOf(book);
    if (caps.canRemove) {
      items.push({
        label: 'Remove from Flipbook',
        icon: 'trash',
        run: () => window.Library.removeBook(book)
      });
    }
    if (caps.canDelete) {
      items.push({
        label: 'Delete',
        icon: 'trash',
        danger: true,
        run: () => window.Library.deleteBook(book)
      });
    }

    for (const item of items) {
      if (item.separator) {
        const sep = document.createElement('div');
        sep.style.height = '1px';
        sep.style.background = 'var(--border-soft)';
        sep.style.margin = '4px 0';
        menu.appendChild(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.className = 'menuitem';
      btn.type = 'button';
      if (item.icon) {
        btn.appendChild(window.Icons.icon(item.icon, { size: 13 }));
        btn.classList.add('menuitem--icon');
      }
      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;
      btn.appendChild(labelSpan);
      if (item.danger) btn.style.color = 'var(--danger)';
      if (item.disabled) {
        btn.disabled = true;
        btn.classList.add('is-disabled');
      }
      if (item.note) {
        const note = document.createElement('span');
        note.className = 'menuitem__note';
        note.textContent = item.note;
        note.title = item.note;
        btn.appendChild(note);
        btn.title = item.note;
      }
      if (item.run) {
        btn.addEventListener('click', () => {
          closeContextMenu();
          item.run();
        });
      }
      menu.appendChild(btn);
    }

    // A live download shows its bar inside the menu itself, so progress is
    // visible exactly where the cancel action is.
    if (window.Offline && window.Offline.stateOf(book) === 'downloading') {
      menu.appendChild(window.Offline.progressBar(book.id));
    }

    document.body.appendChild(menu);
    activeContext = menu;
  }

  // ------------------------------ empty state -----------------------------

  function emptyState({ icon = 'books', title, body, actions = [] }) {
    const wrap = document.createElement('div');
    wrap.className = 'empty';
    const glyph = document.createElement('div');
    glyph.className = 'empty__glyph';
    if (icon === 'logo') {
      const img = document.createElement('img');
      img.src = 'logo.svg';
      img.alt = 'Flipbook Logo';
      img.className = 'empty__logo';
      img.width = 44;
      img.height = 44;
      img.draggable = false;
      glyph.appendChild(img);
    } else {
      glyph.appendChild(window.Icons.icon(icon, { size: 20 }));
    }
    const t = document.createElement('div');
    t.className = 'empty__title';
    t.textContent = title;
    const b = document.createElement('div');
    b.className = 'empty__body';
    b.textContent = body;
    wrap.appendChild(glyph);
    wrap.appendChild(t);
    wrap.appendChild(b);
    if (actions.length) {
      const row = document.createElement('div');
      row.className = 'empty__actions';
      for (const a of actions) {
        const btn = document.createElement('button');
        btn.className = 'btn' + (a.primary ? ' btn--primary' : '');
        btn.type = 'button';
        btn.textContent = a.label;
        btn.addEventListener('click', a.onClick);
        row.appendChild(btn);
      }
      wrap.appendChild(row);
    }
    return wrap;
  }

  // ------------------------------ skeleton --------------------------------

  function skeletonGrid(count = 12) {
    const grid = document.createElement('div');
    grid.className = 'skeletongrid';
    for (let i = 0; i < count; i++) {
      const item = document.createElement('div');
      const cover = document.createElement('div');
      cover.className = 'skeleton skeleton--cover';
      const l1 = document.createElement('div');
      l1.className = 'skeleton skeleton--line';
      const l2 = document.createElement('div');
      l2.className = 'skeleton skeleton--line short';
      item.appendChild(cover);
      item.appendChild(l1);
      item.appendChild(l2);
      grid.appendChild(item);
    }
    return grid;
  }

  // -------------------------------- render --------------------------------

  function booksForLayout(books) {
    const { layout } = window.Store.state;
    const wrap = document.createElement('div');
    wrap.className = 'view';
    if (layout === 'list' || layout === 'detail') {
      const list = document.createElement('div');
      list.className = 'booklist' + (layout === 'detail' ? ' booklist--detail' : '');
      for (const b of books) list.appendChild(bookRow(b, { detail: layout === 'detail' }));
      wrap.appendChild(list);
      return wrap;
    }
    const grid = document.createElement('div');
    grid.className = 'bookgrid is-entering' + (layout === 'compact' ? ' bookgrid--compact' : '');
    books.forEach((b, i) => {
      const card = bookCard(b, { compact: layout === 'compact' });
      card.style.animationDelay = `${Math.min(300, i * 20)}ms`;
      grid.appendChild(card);
    });
    wrap.appendChild(grid);
    return wrap;
  }

  function renderAllBooksCollectionNav() {
    const s = window.Store.state;
    const collections = Array.isArray(s.collections) ? s.collections : [];
    const activeId = s.allBooksCollectionId;

    const nav = document.createElement('nav');
    nav.className = 'allbooks-collections';
    nav.setAttribute('aria-label', 'Collections in All Books');

    const isAllActive = activeId == null;
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'allbooks-collections__item' + (isAllActive ? ' is-active' : '');
    allBtn.dataset.allbooksCollection = 'all';
    allBtn.setAttribute('aria-pressed', isAllActive ? 'true' : 'false');

    const allLabel = document.createElement('span');
    allLabel.className = 'allbooks-collections__label';
    allLabel.textContent = 'All Books';
    allBtn.appendChild(allLabel);

    const totalBooks = s.home && s.home.totals && s.home.totals.books != null ? s.home.totals.books : null;
    if (totalBooks != null) {
      const allCount = document.createElement('span');
      allCount.className = 'allbooks-collections__count';
      allCount.textContent = String(totalBooks);
      allBtn.appendChild(allCount);
    }

    allBtn.addEventListener('click', () => {
      if (window.Library && typeof window.Library.selectAllBooksCollection === 'function') {
        window.Library.selectAllBooksCollection(null);
      }
    });
    nav.appendChild(allBtn);

    for (const col of collections) {
      const isActive = activeId != null && (activeId === col.id || String(activeId) === String(col.id));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'allbooks-collections__item' + (isActive ? ' is-active' : '');
      btn.dataset.allbooksCollection = String(col.id);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');

      const dot = document.createElement('span');
      dot.className = 'allbooks-collections__dot';
      dot.dataset.color = col.color || 'slate';
      dot.setAttribute('aria-hidden', 'true');
      btn.appendChild(dot);

      const label = document.createElement('span');
      label.className = 'allbooks-collections__label';
      label.textContent = col.name || 'Collection';
      btn.appendChild(label);

      const countVal = col.itemCount != null ? col.itemCount : (col.count != null ? col.count : 0);
      const count = document.createElement('span');
      count.className = 'allbooks-collections__count';
      count.textContent = String(countVal);
      btn.appendChild(count);

      btn.addEventListener('click', () => {
        if (window.Library && typeof window.Library.selectAllBooksCollection === 'function') {
          window.Library.selectAllBooksCollection(col.id);
        }
      });
      nav.appendChild(btn);
    }

    return nav;
  }

  function renderGrid() {
    const { books, query, filter, searchFilters, view } = window.Store.state;
    const hasSearchFilters = searchFilters && Object.keys(searchFilters).length > 0;
    const filtered = window.Store.applyFilter(books);
    const allBooksNav = view === 'all' ? renderAllBooksCollectionNav() : null;

    if (filtered.length === 0) {
      if (query || hasSearchFilters) {
        const filterNames = hasSearchFilters ? Object.entries(searchFilters).map(([k, v]) => `${k}: ${v}`).join(', ') : '';
        const bodyText = query && hasSearchFilters
          ? `Nothing matches query “${query}” with active filters (${filterNames}).`
          : query
          ? `Nothing in your library matches “${query}”.`
          : `No documents match active filters (${filterNames}).`;

        const empty = emptyState({
          icon: 'search',
          title: 'No matches found',
          body: bodyText,
          actions: [
            { label: 'Clear Search & Filters', onClick: () => {
              window.Store.clearSearchFilters();
              window.Library.setQuery('');
            }}
          ]
        });
        content.replaceChildren(...(allBooksNav ? [allBooksNav, empty] : [empty]));
        return;
      }
      if (window.Store.state.view === 'collection') {
        const collection = window.Store.state.collections.find((entry) => entry.id === window.Store.state.collectionId);
        content.replaceChildren(emptyState({
          icon: collection && collection.icon ? collection.icon : 'books',
          title: collection ? `No books in ${collection.name}` : 'This collection is empty',
          body: 'Add PDFs, a folder, or books from a link. You can also add books here from their context menu.',
          actions: [
            { label: 'Add PDFs', onClick: () => window.Library.importBooks() },
            { label: 'Add a folder', onClick: () => window.Library.importFolder() },
            { label: 'Add from a link', onClick: () => window.Library.addFromLink() }
          ]
        }));
        return;
      }
      const messages = {
        favorites: { title: 'No favorites yet', body: 'Favorite the books you come back to. Right-click any book to add it here.' },
        unread: { title: 'Nothing unread', body: 'You have opened every book in your library.' },
        inprogress: { title: 'Nothing in progress', body: 'Open a book and it will appear here with your place kept.' },
        finished: { title: 'Nothing finished yet', body: 'Books you read to the last page will collect here.' },
        all: { title: 'This collection is empty', body: 'Add books to this collection from a book’s context menu.' }
      };
      const m = messages[filter] || messages.all;
      const empty = emptyState({ icon: 'books', title: m.title, body: m.body });
      content.replaceChildren(...(allBooksNav ? [allBooksNav, empty] : [empty]));
      return;
    }

    destroyVirtual();
    releaseThumbs(content);

    // The shelf is a surface of its own: one bounded pool of covers, its own
    // gestures, its own frame loop. It replaces the grid rather than nesting
    // inside it, so none of the grid's virtualisation applies.
    if (window.Store.state.layout === 'shelf' && window.Shelf) {
      if (allBooksNav) {
        const shelfHost = document.createElement('div');
        shelfHost.className = 'allbooks-shelf-host';
        content.replaceChildren(allBooksNav, shelfHost);
        window.Shelf.render(shelfHost, filtered);
      } else {
        window.Shelf.render(content, filtered);
      }
      return;
    }

    const { layout } = window.Store.state;
    if (filtered.length > VIRTUAL_THRESHOLD && window.Virtual) {
      const virtualHost = allBooksNav ? document.createElement('div') : content;
      if (allBooksNav) {
        virtualHost.className = 'allbooks-virtual-host';
        content.replaceChildren(allBooksNav, virtualHost);
      }
      const handle = window.Virtual.render(virtualHost, {
        items: filtered,
        layout,
        overscan: 3,
        maxMounted: layout === 'list' || layout === 'detail' ? 800 : 600,
        createItem: (book) => (layout === 'list' || layout === 'detail')
          ? bookRow(book, { detail: layout === 'detail' })
          : bookCard(book, { compact: layout === 'compact' }),
        disposeItem: (el) => releaseThumbs(el)
      });
      if (handle) {
        virtualWindow = handle;
        syncSelection();
        return;
      }
    }
    const gridEl = booksForLayout(filtered);
    content.replaceChildren(...(allBooksNav ? [allBooksNav, gridEl] : [gridEl]));
  }

  /** Highlight the selected card without rebuilding the list, so selection
   *  stays instant even in a large library. */
  function syncSelection() {
    const sel = window.Store.state.selectionId;
    content.querySelectorAll('.book, .bookrow').forEach((el) => {
      el.classList.toggle('is-selected', String(sel) === el.dataset.id);
    });
  }

  // ------------------------------ view chrome -----------------------------

  function updateChrome() {
    const s = window.Store.state;
    let title = 'Home';
    let subtitle = '';

    if (s.query || (s.searchFilters && Object.keys(s.searchFilters).length > 0)) {
      title = s.query ? `Search: “${s.query}”` : 'Filtered Search';
      const meta = s.searchResultsMeta;
      const count = s.books ? s.books.length : 0;
      const bits = [plural(count, 'result')];
      if (meta && meta.tookMs != null) bits.push(`${meta.tookMs}ms`);
      subtitle = bits.join(' · ');
    } else if (s.view === 'all') {
      if (s.allBooksCollectionId != null) {
        const col = Array.isArray(s.collections)
          ? s.collections.find((c) => c.id === s.allBooksCollectionId || String(c.id) === String(s.allBooksCollectionId))
          : null;
        title = col ? `All Books · ${col.name}` : 'All Books';
        subtitle = s.books.length ? plural(s.books.length, 'book') : '0 books';
      } else {
        title = 'All Books';
        subtitle = s.books.length ? plural(s.books.length, 'book') : '';
      }
    } else if (s.view === 'reading') {
      title = 'Currently Reading';
      subtitle = s.books.length ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'favorites') {
      title = 'Favorites';
      subtitle = s.books.length ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'to-read' || s.view === 'toRead') {
      title = 'To Read';
      subtitle = s.books.length ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'finished') {
      title = 'Finished';
      subtitle = s.books.length ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'read') {
      title = 'Read';
      subtitle = s.books.length ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'collection') {
      const col = s.collections.find((c) => c.id === s.collectionId);
      title = col ? col.name : 'Collection';
      subtitle = col ? plural(col.count, 'book') : '';
    } else if (s.view === 'category') {
      const pathNodes = s.categoryPath || [];
      title = pathNodes.length ? pathNodes[pathNodes.length - 1].name : 'Category';
      const pathTrail = pathNodes.map((n) => n.name).join(' › ');
      const countStr = s.books ? plural(s.books.length, 'book') : '';
      subtitle = pathTrail && pathNodes.length > 1 ? `${pathTrail} · ${countStr}` : countStr;
    } else if (s.view === 'tag') {
      title = s.tagName ? `#${s.tagName}` : 'Tag';
      subtitle = s.books ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'finder') {
      title = 'PDF Finder';
      subtitle = 'Find and save open-access PDFs for your books';
    } else if (s.view === 'explorer') {
      // The section and mode are the title's job to name, not the Explorer's:
      // the toolbar should say where you are at all times.
      const sections = { offline: 'Offline', cloud: 'Cloud', all: 'All Files' };
      const explorer = (window.Store.state.explorer || {});
      title = `Library Explorer — ${sections[explorer.scope] || 'Offline'}`;
      subtitle = 'Every document, in one place';
    } else if (s.view === 'archives') {
      title = 'Archives';
      subtitle = 'Folders created by AI organization';
    } else if (s.view === 'analytics') {
      title = 'Analytics';
      subtitle = 'What your reading, documents and marks add up to';
    } else if (s.view === 'personal-knowledge') {
      title = 'Second Brain';
      subtitle = 'Your connected personal knowledge';
    } else if (s.view === 'research') {
      const surface = s.researchView || 'discover';
      const titles = {
        discover: 'Research',
        search: 'Search arXiv',
        categories: 'Categories',
        latest: 'Latest submissions',
        popular: 'Popular this quarter',
        saved: 'Saved Papers',
        history: 'Reading History',
        downloads: 'Downloads',
        paper: 'Paper'
      };
      title = titles[surface] || 'Research';
      subtitle = 'arXiv';
      if (surface === 'paper' && s.researchId) subtitle = `arXiv:${s.researchId}`;
    } else if (s.view === 'learn') {
      // The Learn surfaces name themselves inside the page, so the toolbar only
      // has to say which kind of surface this is.
      const surface = s.learnSurface || 'home';
      title = surface === 'course' ? 'Course' : surface === 'folder' ? 'Learning Folder' : surface === 'category' ? 'Category' : 'Learn';
      subtitle = 'Courses and folders over your library';
    } else if (s.view === 'folder') {
      const listing = s.folderListing;
      title = listing ? listing.name : 'Folder';
      if (listing && listing.state === 'ok') {
        const nf = (listing.folders || []).length;
        const ni = (listing.files || []).length;
        const bits = [];
        if (nf) bits.push(plural(nf, 'folder'));
        if (ni) bits.push(plural(ni, 'file'));
        subtitle = bits.join(' · ');
      } else if (listing && listing.state === 'denied') {
        subtitle = 'No permission';
      } else if (listing && (listing.state === 'missing' || listing.state === 'relocate')) {
        subtitle = 'Not available';
      }
    }

    viewTitle.textContent = title;
    viewSubtitle.textContent = subtitle;
    document.title = title === 'Home' ? 'Flipbook' : `${title} — Flipbook`;
  }

  // -------------------------------- public --------------------------------

  /** Show or hide the history bar, and keep its arrows honest about what they
   *  will do. Breadcrumbs live inside the folder view, next to the contents
   *  they describe, rather than duplicating a full path in the toolbar. */
  function syncNavBar() {
    const bar = document.getElementById('navBar');
    const back = document.getElementById('navBack');
    const fwd = document.getElementById('navForward');
    if (!bar) return;
    const s = window.Store.state;
    const show = s.view === 'folder' || s.view === 'research' || s.view === 'finder' || s.view === 'analytics' || s.view === 'explorer' || s.view === 'journal' || s.view === 'learn' || s.view === 'personal-knowledge';
    bar.hidden = !show;
    if (!show) return;
    if (back) back.disabled = !window.Store.canGoBack();
    if (fwd) fwd.disabled = !window.Store.canGoForward();
  }

  function render() {
    const s = window.Store.state;
    // A new paint of the library supersedes whatever the previous one was
    // still fetching: those requests are cancelled rather than queued, and the
    // covers that are about to disappear release their observers.
    if (window.Thumbnails) window.Thumbnails.beginView();
    releaseThumbs(content);
    updateChrome();
    syncNavBar();
    app.classList.toggle('sidebar-hidden', !s.sidebarVisible);
    app.classList.toggle('inspector-open', s.inspectorOpen);

    content.classList.remove('is-entering');
    // The graph is full-bleed: it owns its own scroll, its own canvas and its
    // own inspector. The library's page padding would give the canvas no height.
    content.classList.toggle('is-graph', s.view === 'graph');
    // The Explorer owns the whole content area: one shell, one scroll region and
    // no outer page padding, so its six views can each decide how to scroll.
    content.classList.toggle('content--explorer', s.view === 'explorer');
    // The shelf owns a rAF loop, so the paint that replaces its surface has to
    // retire it. renderGrid() re-renders it; every other view drops it here.
    // The archive's tape deck rides the shelf, so it retires first: its loop
    // reads the shelf's position every frame.
    if (window.Archive && window.Archive.isActive()) window.Archive.destroy();
    if (window.Shelf && window.Shelf.isActive()) {
      const dropped = s.layout !== 'shelf' || [
        'research', 'graph', 'discovery', 'publication', 'folder', 'archives',
        'analytics', 'explorer', 'finder', 'journal', 'learn'
      ].indexOf(s.view) >= 0;
      if (dropped) window.Shelf.destroy();
    }

    // Batch 6 Second Brain owns the whole content area: ten live tiles, its
    // own scroll region and its own graph canvas. A repaint is a re-entry, not
    // a reset, so the shell keeps its state unless the view actually changed.
    if (s.view === 'personal-knowledge') {
      if (window.PersonalKnowledge && typeof window.PersonalKnowledge.mount === 'function') {
        window.PersonalKnowledge.mount(content);
      } else {
        content.replaceChildren(emptyState({
          icon: 'tree',
          title: 'Second Brain unavailable',
          body: 'The personal knowledge modules did not load. Reopen the window and try again.'
        }));
      }
      return;
    }

    // Unified Discovery owns its own surface (mounted additively by
    // discovery-v2/adapter.js). Do not paint a library grid over it.
    if (s.view === 'unified-discovery') return;

    if (s.view === 'home') {
      if (!s.home) {
        content.replaceChildren(skeletonGrid(8));
        return;
      }
      const page = renderHome(s.home);
      content.replaceChildren(page);
      // The archive hero is a live surface: its shelf measures the stage it is
      // given, so it can only be mounted once the page is in the document.
      if (page.classList.contains('home--archive') && window.Archive) {
        if (window.Thumbnails) window.Thumbnails.beginView();
        window.Archive.mount(page.querySelector('.archive'));
      } else {
        const stage = page.querySelector('.home__shelf-stage');
        if (stage && window.Shelf) {
          if (window.Thumbnails) window.Thumbnails.beginView();
          const list = window.Shelves ? window.Shelves.booksFor(s.shelf || 'all', s.home) : [];
          window.Shelf.render(stage, list);
        }
      }
    } else if (s.view === 'research') {
      // The research surfaces repaint themselves: they own their own scroll
      // position and their own loading states.
      window.Research.paint();
      return;
    } else if (s.view === 'research-lab') {
      // Batch 2 Research Lab paints into #content itself; never replace it
      // with the library grid on a refresh.
      if (window.ResearchLab && typeof window.ResearchLab.paint === 'function') {
        window.ResearchLab.paint();
      }
      return;
    } else if (s.view === 'graph') {
      const engine = window.FlipbookGraph || window.KnowledgeGraph;
      if (engine && typeof engine.mount === 'function') {
        engine.mount(content, { scope: 'library' });
      } else {
        content.replaceChildren(emptyState({
          icon: 'tree',
          title: 'Knowledge graph unavailable',
          body: 'The graph engine did not load. Reopen the window and try again.'
        }));
      }
      return;
    } else if (s.view === 'discovery') {
      // The hub owns its six panes, the embedded browser slot and the download
      // queue. It repaints from its own state, so a repaint here is a re-entry,
      // not a reset.
      if (window.DiscoveryHub) {
        window.DiscoveryHub.paint(content, s.discoveryView || 'search');
        void content.offsetWidth;
        content.classList.add('is-entering');
      } else if (window.Discovery) {
        window.Discovery.paint(content, s.discoveryView);
        void content.offsetWidth;
        content.classList.add('is-entering');
      }
      return;
    } else if (s.view === 'publication') {
      // The lookup pane owns its own state as well: a repaint here means the
      // view was re-entered, so the runtime status is refreshed behind it.
      window.Publications.activate();
      return;
    } else if (s.view === 'folder') {
      window.FolderView.paint();
      void content.offsetWidth;
      content.classList.add('is-entering');
      return;
    } else if (s.view === 'archives') {
      window.ArchivesView.paint();
      void content.offsetWidth;
      content.classList.add('is-entering');
      return;
    } else if (s.view === 'analytics') {
      // The dashboard owns its own loading state and layout; a repaint here
      // must not replace the widgets with the library's book grid.
      if (window.Intelligence) window.Intelligence.paint();
      return;
    } else if (s.view === 'explorer') {
      // The Explorer paints itself. Re-entering the view re-mounts the shell and
      // refetches, which is exactly what a refresh after an import should do.
      if (window.ExplorerShell) window.ExplorerShell.paint(content);
      return;
    } else if (s.view === 'finder') {
      // The finder owns its own panes, selection and batch state.
      window.FinderView.paint();
      return;
    } else if (s.view === 'learn') {
      // Learn paints its own dashboard, folder tree and course pages, and owns
      // its own scroll position. The library must not draw a book grid here.
      if (window.LearnView) {
        window.LearnView.paint(content);
      } else {
        content.replaceChildren(emptyState({
          icon: 'graduation',
          title: 'Learn is unavailable',
          body: 'The Learn module did not load. Reopen the window and try again.'
        }));
      }
      return;
    } else if (s.view === 'journal') {
      if (new URLSearchParams(window.location.search).get('window') !== 'journal') {
        window.flipbook?.openJournalWindow?.();
        window.Store.navigate('home');
        render();
        return;
      }
      // The journal shelf paints its own cards, and its covers are drawn with the
      // reader's page renderer rather than fetched as thumbnails.
      if (window.JournalView) window.JournalView.paint(content);
      return;
    } else {
      renderGrid();
    }
    syncSelection();
    // Restart the entrance animation without a frame leak.
    void content.offsetWidth;
    content.classList.add('is-entering');
  }

  window.Library = {
    render,
    syncSelection,
    stateOf,
    capsOf,
    fileTag,
    loadFileStates,
    updateChrome,
    syncNavBar,
    emptyState,
    skeletonGrid,
    thumbInto: (host, book, variant) => mountThumbnail(host, book, variant),
    originFor: (id) => {
      if (id == null) return null;
      const key = String(id).replace(/["\\]/g, '\\$&');
      const shelf = content.querySelector('.shelfview__book[data-book-id="' + key + '"] .shelfview__face');
      if (shelf) return shelf;
      const card = content.querySelector('.book[data-id="' + key + '"]');
      if (card) return card.querySelector('.thumb') || card;
      return null;
    },
    booksForLayout,
    bookCard,
    bookRow,
    coverEl,
    fileUrl,
    titleOf,
    authorOf,
    progressOf,
    closeContextMenu,
    setActiveContext: (menu) => {
      activeContext = menu;
    }
  };
})();
