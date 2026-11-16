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

    const hasArt = book.cover_path;
    if (hasArt) {
      const img = document.createElement('img');
      img.src = fileUrl(book.cover_path);
      img.alt = '';
      img.decoding = 'async';
      if (lazy) img.loading = 'lazy';
      img.addEventListener('error', () => {
        img.remove();
        wrap.appendChild(fallbackCover(book));
      });
      wrap.appendChild(img);
    } else {
      wrap.appendChild(fallbackCover(book));
    }

    if (book.source === 'remote') {
      const cloud = document.createElement('span');
      cloud.className = 'book__cloud';
      cloud.title = 'Streams from a link, not stored on this Mac';
      cloud.appendChild(window.Icons.icon('cloud', { size: 11 }));
      wrap.appendChild(cloud);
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

  function renderHome(home) {
    const wrap = document.createElement('div');
    wrap.className = 'home';

    const inProgress = home.inProgress || [];
    const added = home.added || [];
    const favorites = home.favorites || [];
    const collections = home.collections || [];
    const totals = home.totals || { books: 0, bytes: 0 };

    // ---- greeting ----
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

    if (totals.books > 0) {
      const lede = document.createElement('p');
      lede.className = 'home__lede';
      const reading = inProgress.length;
      const bits = [plural(totals.books, 'book')];
      if (reading) bits.push(`${reading} in progress`);
      if (collections.length) bits.push(plural(collections.length, 'collection'));
      lede.textContent = `${bits.join(' · ')} · ${formatBytes(totals.bytes)} on this Mac.`;
      head.appendChild(lede);
    } else {
      const lede = document.createElement('p');
      lede.className = 'home__lede';
      lede.textContent = 'Your library is empty. Add a few books and they will appear here, ready to read.';
      head.appendChild(lede);
    }
    wrap.appendChild(head);

    // ---- empty library ----
    if (totals.books === 0) {
      wrap.appendChild(
        emptyState({
          icon: 'books',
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

    // ---- continue reading ----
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

    // ---- recently added ----
    if (added.length) {
      const sec = section('Recently Added', null, { label: 'All books', onClick: () => window.Store.navigate('all') });
      const grid = document.createElement('div');
      grid.className = 'bookgrid';
      for (const book of added.slice(0, 6)) grid.appendChild(bookCard(book));
      sec.appendChild(grid);
      wrap.appendChild(sec);
    }

    // ---- favorites ----
    if (favorites.length) {
      const sec = section('Favorites', null, { label: 'See all', onClick: () => window.Store.navigate('favorites') });
      const grid = document.createElement('div');
      grid.className = 'bookgrid';
      for (const book of favorites.slice(0, 6)) grid.appendChild(bookCard(book));
      sec.appendChild(grid);
      wrap.appendChild(sec);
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
    if (book.cover_path) {
      const img = document.createElement('img');
      img.src = fileUrl(book.cover_path);
      img.alt = '';
      img.loading = 'lazy';
      cover.appendChild(img);
    }

    const body = document.createElement('div');
    body.className = 'continuecard__body';

    const t = document.createElement('div');
    t.className = 'continuecard__title';
    t.textContent = titleOf(book);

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

    card.addEventListener('click', () => window.Library.openBook(book));
    card.addEventListener('contextmenu', (e) => showBookMenu(e, book));
    return card;
  }

  // ------------------------------- book card ------------------------------

  function bookCard(book, { compact = false } = {}) {
    const card = document.createElement('button');
    card.className = 'book' + (compact ? ' book--compact' : '');
    card.type = 'button';
    card.dataset.id = String(book.id);
    if (window.Store.state.selectionId === book.id) card.classList.add('is-selected');
    card.setAttribute('aria-label', `${titleOf(book)}${authorOf(book) ? ', by ' + authorOf(book) : ''}`);

    card.appendChild(coverEl(book));

    const t = document.createElement('div');
    t.className = 'book__title';
    t.textContent = titleOf(book);
    card.appendChild(t);

    if (!compact) {
      const a = document.createElement('div');
      a.className = 'book__author';
      a.textContent = authorOf(book) || formatPages(book.page_count) || 'PDF';
      card.appendChild(a);
    }

    card.addEventListener('click', () => {
      window.Store.select(book.id, true);
    });
    card.addEventListener('dblclick', () => window.Library.openBook(book));
    card.addEventListener('contextmenu', (e) => showBookMenu(e, book));
    return card;
  }

  function bookRow(book, { detail = false } = {}) {
    const row = document.createElement('button');
    row.className = 'bookrow';
    row.type = 'button';
    row.dataset.id = String(book.id);
    if (window.Store.state.selectionId === book.id) row.classList.add('is-selected');

    const cover = document.createElement('div');
    cover.className = 'bookrow__cover';
    if (book.cover_path) {
      const img = document.createElement('img');
      img.src = fileUrl(book.cover_path);
      img.alt = '';
      img.loading = 'lazy';
      cover.appendChild(img);
    }

    row.appendChild(cover);

    if (detail) {
      const main = document.createElement('div');
      main.className = 'bookrow__main';
      const t = document.createElement('div');
      t.className = 'bookrow__title';
      t.textContent = titleOf(book);
      const sub = document.createElement('div');
      sub.className = 'bookrow__sub';
      const bits = [];
      if (authorOf(book)) bits.push(authorOf(book));
      if (book.page_count) bits.push(formatPages(book.page_count));
      if (book.size_bytes) bits.push(formatBytes(book.size_bytes));
      if (book.last_opened_at) bits.push(`Opened ${formatDate(book.last_opened_at)}`);
      sub.textContent = bits.join(' · ');
      main.appendChild(t);
      main.appendChild(sub);
      row.appendChild(main);
    } else {
      const t = document.createElement('div');
      t.className = 'bookrow__title';
      t.textContent = titleOf(book);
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
    }

    row.addEventListener('click', () => window.Store.select(book.id, true));
    row.addEventListener('dblclick', () => window.Library.openBook(book));
    row.addEventListener('contextmenu', (e) => showBookMenu(e, book));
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
      { label: 'Edit Pages…', run: () => window.Library.editBook(book) },
      { label: 'Add to Collection…', run: () => window.Library.assignCollection(book) },
      { separator: true },
      { label: 'Remove from Library…', danger: true, run: () => window.Library.removeBook(book) }
    ];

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
      btn.textContent = item.label;
      if (item.danger) btn.style.color = 'var(--danger)';
      btn.addEventListener('click', () => {
        closeContextMenu();
        item.run();
      });
      menu.appendChild(btn);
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
    glyph.appendChild(window.Icons.icon(icon, { size: 20 }));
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
    grid.className = 'bookgrid' + (layout === 'compact' ? ' bookgrid--compact' : '');
    for (const b of books) grid.appendChild(bookCard(b, { compact: layout === 'compact' }));
    wrap.appendChild(grid);
    return wrap;
  }

  function renderGrid() {
    const { books, query, filter } = window.Store.state;
    const filtered = window.Store.applyFilter(books);

    if (filtered.length === 0) {
      if (query) {
        content.replaceChildren(
          emptyState({
            icon: 'search',
            title: 'No matches',
            body: `Nothing in your library matches “${query}”.`,
            actions: [{ label: 'Clear Search', onClick: () => window.Library.setQuery('') }]
          })
        );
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
      content.replaceChildren(emptyState({ icon: 'books', title: m.title, body: m.body }));
      return;
    }

    content.replaceChildren(booksForLayout(filtered));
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

    if (s.view === 'all') {
      title = 'All Books';
      subtitle = s.books.length ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'reading') {
      title = 'Currently Reading';
      subtitle = s.books.length ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'favorites') {
      title = 'Favorites';
      subtitle = s.books.length ? plural(s.books.length, 'book') : '';
    } else if (s.view === 'collection') {
      const col = s.collections.find((c) => c.id === s.collectionId);
      title = col ? col.name : 'Collection';
      subtitle = col ? plural(col.count, 'book') : '';
    }

    viewTitle.textContent = title;
    viewSubtitle.textContent = subtitle;
    document.title = title === 'Home' ? 'Flipbook' : `${title} — Flipbook`;
  }

  // -------------------------------- public --------------------------------

  function render() {
    const s = window.Store.state;
    updateChrome();
    app.classList.toggle('sidebar-hidden', !s.sidebarVisible);
    app.classList.toggle('inspector-open', s.inspectorOpen);

    content.classList.remove('is-entering');
    if (s.view === 'home') {
      if (!s.home) {
        content.replaceChildren(skeletonGrid(8));
        return;
      }
      content.replaceChildren(renderHome(s.home));
    } else {
      renderGrid();
    }
    // Restart the entrance animation without a frame leak.
    void content.offsetWidth;
    content.classList.add('is-entering');
  }

  window.Library = {
    render,
    syncSelection,
    updateChrome,
    emptyState,
    skeletonGrid,
    booksForLayout,
    bookCard,
    bookRow,
    coverEl,
    fileUrl,
    titleOf,
    authorOf,
    progressOf
  };
})();
