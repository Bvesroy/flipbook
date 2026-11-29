/* ============================================================================
   LibGen Direct Import Pane
   Standalone Discovery pane for searching Library Genesis mirrors, tracking
   live downloads, and importing books directly into FlipBook's library.
   ========================================================================== */

(() => {
  const TOPICS = [
    { id: 'all', label: 'All' },
    { id: 'libgen', label: 'Sci-Tech' },
    { id: 'fiction', label: 'Fiction' },
    { id: 'comics', label: 'Comics' },
    { id: 'articles', label: 'Articles' },
    { id: 'magazines', label: 'Magazines' }
  ];

  const COLUMNS = [
    { id: 'all', label: 'All Fields' },
    { id: 'title', label: 'Title' },
    { id: 'author', label: 'Author' },
    { id: 'isbn', label: 'ISBN' }
  ];

  const state = {
    query: '',
    topic: 'all',
    searchColumn: 'all',
    page: 1,
    hasMore: false,
    loading: false,
    error: null,
    results: null,
    mirrors: [],
    activeMirror: '',
    probingMirrors: false,
    downloads: {}, // md5 -> { stage, receivedBytes, totalBytes, percent, error }
    imported: {},  // md5 -> bookId
    subscribed: false,
    hostEl: null,
    ctx: null
  };

  function bridge() {
    return window.flipbook && window.flipbook.libgen ? window.flipbook.libgen : null;
  }

  function el(tag, className, text) {
    if (state.ctx && state.ctx.el) return state.ctx.el(tag, className, text);
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function icon(name, className = '') {
    if (state.ctx && state.ctx.icon) return state.ctx.icon(name, className);
    const span = el('span', `hub-icon ${className}`.trim());
    span.dataset.icon = name;
    if (window.Icons && typeof window.Icons.render === 'function') window.Icons.render(span, name);
    return span;
  }

  function button(label, opts = {}) {
    if (state.ctx && state.ctx.button) return state.ctx.button(label, opts);
    const btn = el('button', opts.className || 'btn btn--ghost btn--sm');
    btn.type = 'button';
    if (opts.title) btn.title = opts.title;
    if (opts.ariaLabel) btn.setAttribute('aria-label', opts.ariaLabel);
    btn.disabled = !!opts.disabled;
    if (opts.icon) btn.appendChild(icon(opts.icon));
    if (label) btn.appendChild(el('span', null, label));
    if (opts.onClick) btn.addEventListener('click', opts.onClick);
    return btn;
  }

  function toast(msg) {
    if (state.ctx && state.ctx.toast) state.ctx.toast(msg);
    else if (window.FB && typeof window.FB.toast === 'function') window.FB.toast(msg);
  }

  function openInReader(bookId) {
    if (!bookId) return;
    if (state.ctx && state.ctx.openBookRow) {
      state.ctx.openBookRow(bookId);
      return;
    }
    if (window.Library && typeof window.Library.openBook === 'function') {
      window.Library.openBook({ id: bookId });
    } else if (window.Tabs && typeof window.Tabs.openBook === 'function') {
      window.Tabs.openBook(bookId);
    }
  }

  function formatBytes(bytes) {
    if (state.ctx && state.ctx.formatBytes) return state.ctx.formatBytes(bytes);
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v.toFixed(v >= 10 ? 0 : 1)} ${units[i]}`;
  }

  function mirrorHost(url) {
    if (!url) return '';
    try {
      return new URL(url).hostname;
    } catch (_) {
      return String(url);
    }
  }

  function stageLabel(dl) {
    if (!dl) return '';
    const pct = Number.isFinite(dl.percent) ? Math.max(0, Math.min(100, Math.round(dl.percent))) : null;
    if (dl.stage === 'resolving') return 'Resolving mirror…';
    if (dl.stage === 'verifying' || dl.stage === 'importing') return 'Verifying & importing…';
    if (dl.stage === 'downloading') {
      if (pct !== null) return `Downloading… ${pct}%`;
      if (dl.receivedBytes > 0) return `Downloading… ${formatBytes(dl.receivedBytes)}`;
      return 'Downloading…';
    }
    if (dl.stage === 'cancelled') return 'Cancelled';
    if (dl.stage === 'error') return dl.error || 'Download failed';
    return 'Preparing…';
  }

  function ensureSubscribed() {
    if (state.subscribed) return [];
    const api = bridge();
    if (!api) return [];
    state.subscribed = true;
    const unsubs = [];

    if (typeof api.onProgress === 'function') {
      unsubs.push(api.onProgress((payload) => {
        if (!payload || !payload.md5) return;
        const md5 = payload.md5;
        if (payload.stage === 'imported' || payload.stage === 'done' || payload.bookId) {
          delete state.downloads[md5];
          if (payload.bookId) state.imported[md5] = payload.bookId;
          updateCardActions(md5);
          return;
        }
        if (payload.stage === 'cancelled') {
          delete state.downloads[md5];
          updateCardActions(md5);
          return;
        }
        if (payload.stage === 'error') {
          state.downloads[md5] = { ...payload, stage: 'error' };
          updateCardActions(md5);
          return;
        }
        state.downloads[md5] = {
          stage: payload.stage || 'downloading',
          receivedBytes: payload.receivedBytes || 0,
          totalBytes: payload.totalBytes || 0,
          percent: payload.percent
        };
        updateCardActions(md5);
      }));
    }

    if (typeof api.onChanged === 'function') {
      unsubs.push(api.onChanged((payload) => {
        if (!payload) return;
        if (payload.md5 && payload.bookId) {
          delete state.downloads[payload.md5];
          state.imported[payload.md5] = payload.bookId;
          updateCardActions(payload.md5);
        }
      }));
    }

    return unsubs;
  }

  async function loadInitialStatus() {
    const api = bridge();
    if (!api || typeof api.status !== 'function') return;
    try {
      const res = await api.status();
      if (!res || res.ok === false) return;
      const info = res.status || res.value || res;
      if (Array.isArray(info.mirrors) && info.mirrors.length) {
        state.mirrors = info.mirrors.map((m) => (typeof m === 'string' ? { url: m } : m));
      }
      if (info.activeMirror || info.mirror) {
        state.activeMirror = info.activeMirror || info.mirror;
      } else if (state.mirrors.length && !state.activeMirror) {
        state.activeMirror = state.mirrors[0].url || '';
      }
      if (state.hostEl && state.hostEl.isConnected) {
        updateBannerMirrorUi();
      }
    } catch (_) {}
  }

  async function checkMirrors() {
    const api = bridge();
    if (!api || typeof api.mirrors !== 'function') {
      toast('LibGen mirror check is unavailable.');
      return;
    }
    state.probingMirrors = true;
    updateBannerMirrorUi();
    try {
      const res = await api.mirrors();
      if (res && res.ok !== false) {
        const list = res.mirrors || (res.value && res.value.mirrors) || [];
        if (Array.isArray(list) && list.length) {
          state.mirrors = list.map((m) => (typeof m === 'string' ? { url: m } : m));
          const healthy = state.mirrors.find((m) => m.ok || m.reachable);
          if (healthy && healthy.url) state.activeMirror = healthy.url;
        }
        if (res.activeMirror) state.activeMirror = res.activeMirror;
      } else {
        toast((res && res.error) || 'Failed to check mirrors.');
      }
    } catch (err) {
      toast((err && err.message) || 'Failed to check mirrors.');
    } finally {
      state.probingMirrors = false;
      updateBannerMirrorUi();
    }
  }

  async function runSearch(page = 1) {
    const query = String(state.query || '').trim();
    if (!query) {
      state.error = 'Enter a book title, author, ISBN, or topic to search LibGen.';
      renderBody();
      return;
    }
    const api = bridge();
    if (!api || typeof api.search !== 'function') {
      state.error = 'LibGen search bridge is not available in this build.';
      renderBody();
      return;
    }
    state.loading = true;
    state.error = null;
    state.page = Math.max(1, Number(page) || 1);
    renderBody();

    try {
      const res = await api.search({
        query,
        page: state.page,
        topic: state.topic,
        searchColumn: state.searchColumn,
        mirror: state.activeMirror || undefined
      });
      if (!res || res.ok === false) {
        state.error = (res && res.error) || 'LibGen search failed.';
        state.results = null;
      } else {
        const items = res.items || res.results || (res.value && (res.value.items || res.value.results)) || [];
        state.results = Array.isArray(items) ? items : [];
        state.hasMore = Boolean(res.hasMore || (state.results.length >= 25));
        if (res.mirror || res.activeMirror) {
          state.activeMirror = res.mirror || res.activeMirror;
          updateBannerMirrorUi();
        }
      }
    } catch (err) {
      state.error = (err && err.message) || 'LibGen search failed.';
      state.results = null;
    } finally {
      state.loading = false;
      renderBody();
    }
  }

  async function startDownload(book) {
    const api = bridge();
    if (!api || typeof api.download !== 'function') {
      toast('LibGen download is not available.');
      return;
    }
    const md5 = book && book.md5;
    if (!md5) {
      toast('Book record is missing an MD5 identifier.');
      return;
    }
    state.downloads[md5] = { stage: 'resolving', receivedBytes: 0, totalBytes: 0, percent: 0 };
    updateCardActions(md5);

    try {
      const res = await api.download(book);
      if (!res || res.ok === false) {
        if (res && res.code === 'cancelled') {
          delete state.downloads[md5];
        } else {
          state.downloads[md5] = {
            stage: 'error',
            error: (res && res.error) || 'Download failed.'
          };
          toast((res && res.error) || 'Download failed.');
        }
      } else {
        delete state.downloads[md5];
        const bookId = res.bookId || (res.book && res.book.id) || (res.value && res.value.bookId);
        if (bookId) {
          state.imported[md5] = bookId;
        }
        toast(`Imported “${book.title || 'book'}” into your library.`);
      }
    } catch (err) {
      state.downloads[md5] = {
        stage: 'error',
        error: (err && err.message) || 'Download failed.'
      };
      toast((err && err.message) || 'Download failed.');
    }
    updateCardActions(md5);
  }

  async function cancelDownload(md5) {
    const api = bridge();
    if (!api || typeof api.cancel !== 'function' || !md5) return;
    try {
      await api.cancel(md5);
    } catch (_) {}
    delete state.downloads[md5];
    updateCardActions(md5);
  }

  function updateBannerMirrorUi() {
    if (!state.hostEl) return;
    const pill = state.hostEl.querySelector('.hub-libgen__mirror-pill');
    if (pill) {
      const activeObj = state.mirrors.find((m) => m.url === state.activeMirror);
      const isOnline = activeObj ? (activeObj.ok !== false && activeObj.reachable !== false) : Boolean(state.activeMirror);
      pill.classList.toggle('is-online', isOnline && !state.probingMirrors);
      pill.classList.toggle('is-probing', state.probingMirrors);
      const label = pill.querySelector('.hub-libgen__mirror-pill-text');
      if (label) {
        if (state.probingMirrors) label.textContent = 'Checking mirrors…';
        else if (state.activeMirror) label.textContent = `Mirror: ${mirrorHost(state.activeMirror)}`;
        else label.textContent = 'Auto mirror';
      }
    }

    const select = state.hostEl.querySelector('.hub-libgen__mirror-select');
    if (select) {
      const current = state.activeMirror;
      select.replaceChildren();
      const autoOpt = el('option', null, 'Auto (Best Mirror)');
      autoOpt.value = '';
      if (!current) autoOpt.selected = true;
      select.appendChild(autoOpt);

      for (const m of state.mirrors) {
        if (!m || !m.url) continue;
        const latency = Number.isFinite(m.latencyMs) ? ` (${m.latencyMs}ms)` : (m.reachable === false || m.ok === false ? ' (offline)' : '');
        const opt = el('option', null, `${mirrorHost(m.url)}${latency}`);
        opt.value = m.url;
        if (m.url === current) opt.selected = true;
        select.appendChild(opt);
      }
    }

    const probeBtn = state.hostEl.querySelector('.hub-libgen__probe-btn');
    if (probeBtn) {
      probeBtn.disabled = state.probingMirrors;
      const span = probeBtn.querySelector('span:last-child');
      if (span) span.textContent = state.probingMirrors ? 'Checking…' : 'Check Mirrors';
    }
  }

  function buildBanner() {
    const banner = el('header', 'hub-libgen__banner');

    const intro = el('div', 'hub-libgen__intro');
    const eyebrowRow = el('div', 'hub-libgen__eyebrow-row');
    eyebrowRow.appendChild(el('span', 'hub-libgen__eyebrow', 'Direct Library Import'));

    const pill = el('span', 'hub-libgen__mirror-pill');
    pill.appendChild(el('span', 'hub-libgen__mirror-dot'));
    pill.appendChild(el('span', 'hub-libgen__mirror-pill-text', state.activeMirror ? `Mirror: ${mirrorHost(state.activeMirror)}` : 'Auto mirror'));
    eyebrowRow.appendChild(pill);
    intro.appendChild(eyebrowRow);

    intro.appendChild(el('h2', 'hub-libgen__title', 'LibGen Direct'));
    intro.appendChild(el('p', 'hub-libgen__subtitle', 'Search Library Genesis mirrors and download PDFs, EPUBs, and books directly into your FlipBook library.'));
    banner.appendChild(intro);

    const controls = el('div', 'hub-libgen__banner-actions');

    const mirrorSelect = el('select', 'hub-select hub-libgen__mirror-select');
    mirrorSelect.setAttribute('aria-label', 'LibGen mirror');
    mirrorSelect.addEventListener('change', async () => {
      state.activeMirror = mirrorSelect.value;
      updateBannerMirrorUi();
      const api = bridge();
      if (api && typeof api.updateSettings === 'function') {
        try {
          await api.updateSettings({ mirror: state.activeMirror || null });
        } catch (_) {}
      }
    });
    controls.appendChild(mirrorSelect);

    const probeBtn = button('Check Mirrors', {
      className: 'btn btn--ghost btn--sm hub-libgen__probe-btn',
      icon: 'refresh',
      disabled: state.probingMirrors,
      onClick: () => void checkMirrors()
    });
    controls.appendChild(probeBtn);

    const openLibBtn = button('Open Library', {
      className: 'btn btn--ghost btn--sm hub-libgen__library-btn',
      icon: 'folder',
      onClick: async () => {
        const api = bridge();
        if (api && typeof api.revealLibrary === 'function') {
          await api.revealLibrary();
        } else if (window.Store && typeof window.Store.openView === 'function') {
          window.Store.openView('library');
        }
      }
    });
    controls.appendChild(openLibBtn);

    banner.appendChild(controls);
    return banner;
  }

  function buildSearchControls() {
    const wrap = el('div', 'hub-libgen__controls');

    const form = el('form', 'hub-libgen__search-bar');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void runSearch(1);
    });

    const inputWrap = el('div', 'hub-libgen__input-wrap');
    inputWrap.appendChild(icon('search', 'hub-libgen__search-icon'));
    const input = el('input', 'hub-input hub-libgen__search-input');
    input.type = 'search';
    input.placeholder = 'Search by title, author, ISBN, or topic…';
    input.value = state.query;
    input.setAttribute('aria-label', 'Search LibGen');
    input.addEventListener('input', () => {
      state.query = input.value;
    });
    inputWrap.appendChild(input);
    form.appendChild(inputWrap);

    const colSelect = el('select', 'hub-select hub-libgen__col-select');
    colSelect.setAttribute('aria-label', 'Search field');
    for (const col of COLUMNS) {
      const opt = el('option', null, col.label);
      opt.value = col.id;
      if (col.id === state.searchColumn) opt.selected = true;
      colSelect.appendChild(opt);
    }
    colSelect.addEventListener('change', () => {
      state.searchColumn = colSelect.value;
    });
    form.appendChild(colSelect);

    const submitBtn = el('button', 'btn btn--primary btn--sm hub-libgen__search-btn', 'Search');
    submitBtn.type = 'submit';
    form.appendChild(submitBtn);
    wrap.appendChild(form);

    const topicRow = el('div', 'hub-libgen__topics');
    topicRow.setAttribute('role', 'group');
    topicRow.setAttribute('aria-label', 'LibGen topics');
    for (const topic of TOPICS) {
      const pill = el('button', 'hub-libgen__topic-pill', topic.label);
      pill.type = 'button';
      pill.dataset.topic = topic.id;
      const active = state.topic === topic.id;
      pill.classList.toggle('is-active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
      pill.addEventListener('click', () => {
        if (state.topic === topic.id) return;
        state.topic = topic.id;
        topicRow.querySelectorAll('.hub-libgen__topic-pill').forEach((b) => {
          const isMatch = b.dataset.topic === state.topic;
          b.classList.toggle('is-active', isMatch);
          b.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
        });
        if (state.query.trim()) void runSearch(1);
      });
      topicRow.appendChild(pill);
    }
    wrap.appendChild(topicRow);

    return wrap;
  }

  function renderCardActions(container, book) {
    container.replaceChildren();
    const md5 = book && book.md5;
    const dl = md5 ? state.downloads[md5] : null;
    const importedBookId = (md5 && state.imported[md5]) || book.bookId || null;

    if (importedBookId) {
      container.appendChild(el('span', 'hub-libgen__imported-badge', 'Imported ✓'));
      container.appendChild(button('Open in Reader', {
        className: 'btn btn--primary btn--sm',
        icon: 'book',
        onClick: () => openInReader(importedBookId)
      }));
      return;
    }

    if (dl && dl.stage !== 'error') {
      const prog = el('div', 'hub-libgen__progress');
      const bar = el('div', 'hub-libgen__progress-track');
      const fill = el('div', 'hub-libgen__progress-fill');
      const pct = Number.isFinite(dl.percent) ? Math.max(4, Math.min(100, Math.round(dl.percent))) : 20;
      fill.style.width = `${pct}%`;
      if (!Number.isFinite(dl.percent) || dl.stage !== 'downloading') {
        fill.classList.add('is-indeterminate');
      }
      bar.appendChild(fill);
      prog.appendChild(bar);
      prog.appendChild(el('span', 'hub-libgen__progress-label', stageLabel(dl)));
      container.appendChild(prog);

      container.appendChild(button('Cancel', {
        className: 'btn btn--ghost btn--sm hub-libgen__cancel-btn',
        onClick: () => void cancelDownload(md5)
      }));
      return;
    }

    if (dl && dl.stage === 'error') {
      container.appendChild(el('span', 'hub-libgen__dl-error', dl.error || 'Failed'));
    }

    container.appendChild(button('Download & Import', {
      className: 'btn btn--primary btn--sm hub-libgen__download-btn',
      icon: 'download',
      onClick: () => void startDownload(book)
    }));
  }

  function updateCardActions(md5) {
    if (!state.hostEl || !md5) return;
    const card = state.hostEl.querySelector(`.hub-libgen__card[data-md5="${CSS.escape(md5)}"]`);
    if (!card) return;
    const actionsEl = card.querySelector('.hub-libgen__card-actions');
    const book = (state.results || []).find((b) => b.md5 === md5);
    if (actionsEl && book) {
      renderCardActions(actionsEl, book);
    }
  }

  function buildCover(book) {
    const plate = el('div', 'hub-libgen__cover');
    const ext = String(book.extension || 'BOOK').toUpperCase();
    const fallback = el('div', 'hub-libgen__cover-fallback');
    fallback.appendChild(icon('book', 'hub-libgen__cover-icon'));
    fallback.appendChild(el('span', 'hub-libgen__cover-ext', ext));

    if (book.coverUrl) {
      const img = el('img', 'hub-libgen__cover-img');
      img.src = book.coverUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => {
        img.remove();
        plate.appendChild(fallback);
      });
      plate.appendChild(img);
    } else {
      plate.appendChild(fallback);
    }
    return plate;
  }

  function buildBookCard(book) {
    const card = el('article', 'hub-libgen__card');
    if (book.md5) card.dataset.md5 = book.md5;

    card.appendChild(buildCover(book));

    const body = el('div', 'hub-libgen__card-body');
    const titleRow = el('div', 'hub-libgen__card-title-row');
    titleRow.appendChild(el('h3', 'hub-libgen__card-title', book.title || 'Untitled'));
    if (book.extension) {
      titleRow.appendChild(el('span', 'hub-libgen__format-badge', String(book.extension).toUpperCase()));
    }
    body.appendChild(titleRow);

    if (book.author) {
      body.appendChild(el('p', 'hub-libgen__card-author', book.author));
    }

    const metaParts = [];
    if (book.year) metaParts.push(String(book.year));
    if (book.publisher) metaParts.push(String(book.publisher));
    if (book.language) metaParts.push(String(book.language));
    if (book.size) metaParts.push(String(book.size));
    if (book.pages) metaParts.push(`${book.pages} pp.`);
    if (metaParts.length) {
      body.appendChild(el('p', 'hub-libgen__card-meta', metaParts.join(' · ')));
    }

    const actions = el('div', 'hub-libgen__card-actions');
    renderCardActions(actions, book);
    body.appendChild(actions);

    card.appendChild(body);
    return card;
  }

  function buildPagination() {
    const nav = el('div', 'hub-libgen__pagination');
    const prevBtn = button('Previous', {
      className: 'btn btn--ghost btn--sm',
      disabled: state.page <= 1 || state.loading,
      onClick: () => void runSearch(state.page - 1)
    });
    const pageLabel = el('span', 'hub-libgen__page-label', `Page ${state.page}`);
    const nextBtn = button('Next', {
      className: 'btn btn--ghost btn--sm',
      disabled: !state.hasMore || state.loading,
      onClick: () => void runSearch(state.page + 1)
    });
    nav.appendChild(prevBtn);
    nav.appendChild(pageLabel);
    nav.appendChild(nextBtn);
    return nav;
  }

  function renderBody() {
    if (!state.hostEl) return;
    const body = state.hostEl.querySelector('.hub-libgen__body');
    if (!body) return;
    body.replaceChildren();

    if (state.error) {
      body.appendChild(el('div', 'hub-libgen__error', state.error));
    }

    if (state.loading) {
      const skel = el('div', 'hub-libgen__loading');
      for (let i = 0; i < 4; i += 1) {
        const row = el('div', 'hub-libgen__skeleton');
        row.appendChild(el('div', 'hub-libgen__skeleton-cover'));
        const lines = el('div', 'hub-libgen__skeleton-lines');
        lines.appendChild(el('div', 'hub-libgen__skeleton-bar hub-libgen__skeleton-bar--wide'));
        lines.appendChild(el('div', 'hub-libgen__skeleton-bar'));
        lines.appendChild(el('div', 'hub-libgen__skeleton-bar hub-libgen__skeleton-bar--short'));
        row.appendChild(lines);
        skel.appendChild(row);
      }
      body.appendChild(skel);
      return;
    }

    if (!state.results) {
      const empty = el('div', 'hub-libgen__empty');
      empty.appendChild(icon('book', 'hub-libgen__empty-icon'));
      empty.appendChild(el('h3', 'hub-libgen__empty-title', 'Search Library Genesis'));
      empty.appendChild(el('p', 'hub-libgen__empty-desc', 'Find textbooks, monographs, fiction, and papers by title, author, or ISBN, then download and import them directly into FlipBook.'));
      body.appendChild(empty);
      return;
    }

    if (state.results.length === 0) {
      const empty = el('div', 'hub-libgen__empty');
      empty.appendChild(icon('search', 'hub-libgen__empty-icon'));
      empty.appendChild(el('h3', 'hub-libgen__empty-title', 'No matching books found'));
      empty.appendChild(el('p', 'hub-libgen__empty-desc', 'Try broadening your query, switching topic filters, or checking another mirror.'));
      body.appendChild(empty);
      return;
    }

    const list = el('div', 'hub-libgen__results');
    for (const book of state.results) {
      list.appendChild(buildBookCard(book));
    }
    body.appendChild(list);
    body.appendChild(buildPagination());
  }

  function build(ctx = {}) {
    state.ctx = ctx;
    const wrap = el('div', 'hub-libgen');
    state.hostEl = wrap;

    wrap.appendChild(buildBanner());
    wrap.appendChild(buildSearchControls());
    wrap.appendChild(el('div', 'hub-libgen__body'));

    updateBannerMirrorUi();
    renderBody();

    if (!state.mirrors.length) {
      void loadInitialStatus();
    }

    return wrap;
  }

  window.LibgenPane = {
    build,
    subscribe: ensureSubscribed,
    state
  };
})();
