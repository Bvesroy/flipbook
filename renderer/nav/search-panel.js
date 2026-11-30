/* ============================================================================
   nav/search-panel.js — the search surface (⌘K).

   The toolbar field stays the place you type; this module is the panel that
   opens under it and answers while you type. It is deliberately a *panel* and
   not a second input: there is one query, one caret, and the library grid still
   receives the query when you press Enter, so nothing about the existing
   library search changes.

   What lives here:
     - suggestions and recent searches before the first keystroke
     - ranked results with cover, excerpt, page number and relevance
     - filter chips (kind, format, availability)
     - keyboard navigation, and Enter opens the document *at the matching page*
     - a quiet status line: hits, latency, and whether the match was widened

   The data comes from `window.flipbook.search` (main/search/ipc.js). This file
   never touches SQLite; if the bridge is missing every call degrades to an
   empty list rather than an exception.
   ========================================================================== */
(() => {
  'use strict';

  const PANEL_W = 680;
  const PAGE = 12;
  const DEBOUNCE = 90;

  const FILTERS = [
    { id: 'all', label: 'Everything', patch: {} },
    { id: 'book', label: 'Books', patch: { kind: 'book' } },
    { id: 'academy', label: 'Academy', patch: { format: 'academy' } },
    { id: 'note', label: 'Notes', patch: { kind: 'note' } },
    { id: 'annotation', label: 'Annotations', patch: { kind: 'annotation' } },
    { id: 'pdf', label: 'PDF', patch: { format: 'pdf' } },
    { id: 'epub', label: 'EPUB', patch: { format: 'epub' } },
    { id: 'offline', label: 'On disk', patch: { availability: 'local' } }
  ];

  const state = {
    open: false,
    query: '',
    filters: {},
    filterId: 'all',
    items: [],
    active: 0,
    total: 0,
    tookMs: 0,
    pass: '',
    semanticOnly: false,
    history: [],
    suggesting: false,
    error: '',
    seq: 0
  };

  let root = null;
  let bodyEl = null;
  let chipsEl = null;
  let footEl = null;
  let timer = null;
  let anchorEl = null;

  const bridge = () => (window.flipbook && window.flipbook.search) || null;

  /* --------------------------------------------------------------- helpers -- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * The main process already returns `<mark class="sx-mark">` snippets. Keep
   * those marks, drop every other tag: a snippet is text with emphasis, never
   * markup we did not ask for.
   */
  function safeSnippet(html) {
    const source = String(html || '');
    if (!source) return '';
    return escapeHtml(source)
      .replace(/&lt;mark class=&quot;sx-mark&quot;&gt;/g, '<mark class="sx-mark">')
      .replace(/&lt;\/mark&gt;/g, '</mark>');
  }

  function isAcademyItem(item) {
    const docId = String((item && item.docId) || '');
    return item && (item.kind === 'course' || item.kind === 'lesson' || docId.startsWith('course:') || docId.startsWith('lesson:'));
  }

  function kindLabel(item) {
    const docId = String((item && item.docId) || '');
    if (item.kind === 'course' || docId.startsWith('course:')) return 'Academy Course';
    if (item.kind === 'lesson' || docId.startsWith('lesson:')) return 'Academy Lesson';
    if (item.kind === 'note') return 'Note';
    if (item.kind === 'annotation') return item.extra && item.extra.annotationType ? String(item.extra.annotationType) : 'Annotation';
    if (item.format) return String(item.format).toUpperCase();
    return 'Book';
  }

  function metaLine(item) {
    const parts = [];
    if (item.author) parts.push(item.author);
    if (item.folder) parts.push(item.folder);
    parts.push(kindLabel(item));
    const docId = String((item && item.docId) || '');
    if (item.kind === 'lesson' || docId.startsWith('lesson:')) {
      if (item.page) parts.push(`Lesson #${item.page}`);
    } else if (item.kind === 'course' || docId.startsWith('course:')) {
      if (item.pages) parts.push(`${item.pages} lessons`);
    } else if (item.page) {
      parts.push(`p. ${item.page}`);
    } else if (item.pages) {
      parts.push(`${item.pages} pages`);
    }
    return parts.join(' · ');
  }

  function relevancePercent(item) {
    const score = Number(item.score) || 0;
    return Math.max(1, Math.min(100, Math.round(score * 100)));
  }

  /* ------------------------------------------------------------------ DOM -- */

  function build() {
    if (root) return;

    root = el('div', 'sxs');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Search results');
    root.hidden = true;

    const head = el('div', 'sxs__head');
    chipsEl = el('div', 'sxs__chips');
    chipsEl.setAttribute('role', 'group');
    chipsEl.setAttribute('aria-label', 'Filter results');
    head.appendChild(chipsEl);

    const hint = el('div', 'sxs__hint');
    hint.innerHTML = '<kbd>↑</kbd><kbd>↓</kbd> move <span>·</span> <kbd>↵</kbd> open <span>·</span> <kbd>tab</kbd> filter';
    head.appendChild(hint);

    bodyEl = el('div', 'sxs__body');
    bodyEl.setAttribute('role', 'listbox');
    bodyEl.id = 'searchPanelList';

    footEl = el('div', 'sxs__foot');

    root.appendChild(head);
    root.appendChild(bodyEl);
    root.appendChild(footEl);
    document.body.appendChild(root);

    chipsEl.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-filter]');
      if (!chip) return;
      event.preventDefault();
      setFilter(chip.dataset.filter);
    });

    // Mouse selection mirrors keyboard selection, so the two never disagree.
    bodyEl.addEventListener('mousemove', (event) => {
      const row = event.target.closest('[data-index]');
      if (!row) return;
      const index = Number(row.dataset.index);
      if (Number.isFinite(index) && index !== state.active) setActive(index, { scroll: false });
    });

    bodyEl.addEventListener('mousedown', (event) => {
      // Keep the caret in the toolbar field while clicking a result.
      event.preventDefault();
      const row = event.target.closest('[data-index]');
      if (row) activate(Number(row.dataset.index));
    });

    document.addEventListener('mousedown', (event) => {
      if (!state.open) return;
      if (root.contains(event.target)) return;
      if (anchorEl && anchorEl.contains(event.target)) return;
      close({ keepQuery: true });
    });

    window.addEventListener('resize', () => { if (state.open) position(); });
    window.addEventListener('blur', () => close({ keepQuery: true }));
  }

  function renderChips() {
    if (!chipsEl) return;
    chipsEl.innerHTML = '';
    for (const filter of FILTERS) {
      const chip = el('button', 'sxs__chip' + (filter.id === state.filterId ? ' is-on' : ''), filter.label);
      chip.type = 'button';
      chip.dataset.filter = filter.id;
      chip.setAttribute('aria-pressed', filter.id === state.filterId ? 'true' : 'false');
      chipsEl.appendChild(chip);
    }
  }

  /* -------------------------------------------------------------- position -- */

  function position() {
    if (!root || !anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const width = Math.min(PANEL_W, window.innerWidth - 32);
    let left = rect.right - width;
    left = Math.max(16, Math.min(left, window.innerWidth - width - 16));
    const top = Math.round(rect.bottom + 8);
    root.style.width = `${width}px`;
    root.style.left = `${Math.round(left)}px`;
    root.style.top = `${top}px`;
    root.style.maxHeight = `${Math.max(240, Math.min(window.innerHeight - top - 24, 620))}px`;
  }

  /* ----------------------------------------------------------------- render -- */

  function render() {
    if (!root) return;
    renderChips();
    bodyEl.innerHTML = '';

    if (state.error) {
      const box = el('div', 'sxs__empty');
      box.appendChild(el('p', 'sxs__empty-title', 'Search is unavailable'));
      box.appendChild(el('p', 'sxs__empty-note', state.error));
      bodyEl.appendChild(box);
      renderFoot();
      return;
    }

    if (!state.query.trim()) {
      renderIdle();
      renderFoot();
      return;
    }

    if (state.suggesting && !state.items.length) {
      const box = el('div', 'sxs__empty');
      box.appendChild(el('p', 'sxs__empty-title', 'Searching…'));
      bodyEl.appendChild(box);
      renderFoot();
      return;
    }

    if (!state.items.length) {
      const box = el('div', 'sxs__empty');
      box.appendChild(el('p', 'sxs__empty-title', 'Nothing matched'));
      box.appendChild(el('p', 'sxs__empty-note',
        'Try fewer words, a different filter, or a spelling you are less sure about — close matches are searched too.'));
      bodyEl.appendChild(box);
      renderFoot();
      return;
    }

    state.items.slice(0, PAGE).forEach((item, index) => {
      const row = el('div', 'sxs__row' + (index === state.active ? ' is-active' : ''));
      row.dataset.index = String(index);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', index === state.active ? 'true' : 'false');
      row.tabIndex = -1;

      const cover = el('div', 'sxs__cover');
      mountCover(cover, item);
      row.appendChild(cover);

      const main = el('div', 'sxs__main');

      const title = el('div', 'sxs__title');
      title.innerHTML = safeSnippet(item.snippetTitle) || escapeHtml(item.title || item.filename || 'Untitled');
      if (isAcademyItem(item)) {
        const badge = el('span', 'sxs__badge sxs__badge--academy', 'Academy');
        badge.style.marginLeft = '8px';
        badge.style.fontSize = '10px';
        badge.style.padding = '1px 6px';
        badge.style.borderRadius = '999px';
        badge.style.background = 'var(--accent-soft, rgba(99, 102, 241, 0.14))';
        badge.style.color = 'var(--accent, #6366f1)';
        badge.style.fontWeight = '600';
        badge.style.verticalAlign = 'middle';
        title.appendChild(badge);
      }
      row.title = item.title || '';
      main.appendChild(title);

      main.appendChild(el('div', 'sxs__meta', metaLine(item)));

      const snippetHtml = item.snippetHtml || '';
      if (snippetHtml) {
        const snippet = el('div', 'sxs__snippet');
        snippet.innerHTML = safeSnippet(snippetHtml);
        main.appendChild(snippet);
      }
      row.appendChild(main);

      const right = el('div', 'sxs__right');
      const meter = el('div', 'sxs__meter');
      const fill = el('i');
      fill.style.width = `${relevancePercent(item)}%`;
      meter.appendChild(fill);
      right.appendChild(meter);
      right.appendChild(el('div', 'sxs__score', `${relevancePercent(item)}`));
      row.appendChild(right);

      if (item.page) {
        const pageChip = el('div', 'sxs__page', `p. ${item.page}`);
        row.appendChild(pageChip);
      }

      bodyEl.appendChild(row);
    });

    if (state.total > PAGE) {
      const more = el('div', 'sxs__more', `${state.total - PAGE} more — press ↵ to see them in the library`);
      bodyEl.appendChild(more);
    }

    renderFoot();
  }

  function renderIdle() {
    bodyEl.innerHTML = '';
    const wrap = el('div', 'sxs__idle');

    if (state.history.length) {
      const group = el('div', 'sxs__group');
      group.appendChild(el('div', 'sxs__group-head', 'Recent searches'));
      const list = el('div', 'sxs__pills');
      state.history.slice(0, 6).forEach((entry) => {
        // The store returns rows ({ query, times }); accept a bare string too so
        // this keeps working if the history shape is ever simplified.
        const text = typeof entry === 'string' ? entry : String(entry && entry.query || '');
        if (!text) return;
        const pill = el('button', 'sxs__pill', text);
        pill.type = 'button';
        pill.dataset.history = text;
        list.appendChild(pill);
      });
      group.appendChild(list);
      wrap.appendChild(group);
    }

    const tips = el('div', 'sxs__group');
    tips.appendChild(el('div', 'sxs__group-head', 'Search everything'));
    const lines = el('div', 'sxs__tips');
    [
      ['"exact phrase"', 'a phrase, verbatim'],
      ['telescope AND mount', 'both words'],
      ['lens OR optics', 'either word'],
      ['telescope NOT cooking', 'exclude'],
      ['tag:astronomy', 'a tag · also author: folder: format:'],
      ['telescoope', 'typos are matched']
    ].forEach(([token, note]) => {
      const line = el('div', 'sxs__tip');
      line.appendChild(el('code', null, token));
      line.appendChild(el('span', null, note));
      tips.appendChild(line);
    });
    wrap.appendChild(tips);

    bodyEl.appendChild(wrap);

    wrap.addEventListener('click', (event) => {
      const pill = event.target.closest('[data-history]');
      if (!pill) return;
      setQuery(pill.dataset.history, { focus: true });
    });
  }

  function renderFoot() {
    if (!footEl) return;
    footEl.innerHTML = '';
    const left = el('div', 'sxs__foot-left');
    if (state.query.trim()) {
      const count = state.total === 0 ? 'no results' : `${state.total} result${state.total === 1 ? '' : 's'}`;
      left.appendChild(el('span', 'sxs__count', count));
      if (state.tookMs) left.appendChild(el('span', 'sxs__time', `${Math.max(1, Math.round(state.tookMs))} ms`));
      if (state.semanticOnly) left.appendChild(el('span', 'sxs__flag', 'widened'));
      else if (state.pass === 'fuzzy') left.appendChild(el('span', 'sxs__flag', 'close matches'));
    } else {
      left.appendChild(el('span', 'sxs__count', 'Search titles, authors, folders and every page'));
    }
    footEl.appendChild(left);

    const right = el('div', 'sxs__foot-right');
    if (window.flipbook && window.flipbook.search) {
      const status = el('button', 'sxs__link', 'Index');
      status.type = 'button';
      status.addEventListener('mousedown', (event) => {
        event.preventDefault();
        openIndexStatus();
      });
      right.appendChild(status);
    }
    footEl.appendChild(right);
  }

  function mountCover(host, item) {
    const ref = item.thumbRef;
    if (window.Thumbnails && item.kind === 'book' && item.id != null) {
      try {
        window.Thumbnails.mount(host, { bookId: item.id, variant: 'thumb' });
        return;
      } catch (_) { /* fall through to the plate */ }
    }
    if (typeof ref === 'string' && ref.startsWith('/')) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = `file://${ref}`;
      host.appendChild(img);
      return;
    }
    const plate = el('div', 'sxs__plate');
    plate.textContent = (item.title || '?').trim().charAt(0).toUpperCase() || '?';
    host.appendChild(plate);
  }

  /* ------------------------------------------------------------------- data -- */

  async function run(query) {
    const api = bridge();
    state.seq += 1;
    const seq = state.seq;

    if (!api) {
      state.error = 'The search bridge is not loaded.';
      state.items = [];
      render();
      return;
    }
    if (!String(query || '').trim()) {
      state.items = [];
      state.total = 0;
      state.suggesting = false;
      await loadIdle();
      if (seq === state.seq) render();
      return;
    }

    state.suggesting = true;
    if (seq === state.seq) render();

    try {
      const response = await api.query(query, state.filters, { limit: 40 });
      if (seq !== state.seq) return;
      state.error = '';
      state.items = Array.isArray(response.results) ? response.results : [];
      state.total = Number(response.total) || state.items.length;
      state.tookMs = Number(response.tookMs) || 0;
      state.pass = response.pass || 'strict';
      state.semanticOnly = Boolean(response.semanticOnly);
      state.active = 0;
    } catch (err) {
      if (seq !== state.seq) return;
      state.error = err && err.message ? err.message : 'Search failed';
      state.items = [];
      state.total = 0;
    } finally {
      if (seq === state.seq) {
        state.suggesting = false;
        render();
      }
    }
  }

  async function loadIdle() {
    const api = bridge();
    if (!api) return;
    try {
      const [history, suggestion] = await Promise.all([
        api.history(6).catch(() => []),
        api.suggest('', { limit: 6 }).catch(() => null)
      ]);
      state.history = Array.isArray(history)
        ? history.map((entry) => (typeof entry === 'string' ? entry : entry && entry.query)).filter(Boolean)
        : [];
      state.suggesting = Boolean(suggestion && suggestion.suggesting);
    } catch (_) {
      state.history = [];
    }
  }

  /* ---------------------------------------------------------------- actions -- */

  function setActive(index, options = {}) {
    const max = Math.min(state.items.length, PAGE) - 1;
    state.active = Math.max(0, Math.min(index, max));
    const rows = bodyEl.querySelectorAll('[data-index]');
    rows.forEach((row, i) => {
      const on = i === state.active;
      row.classList.toggle('is-active', on);
      row.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && options.scroll !== false) row.scrollIntoView({ block: 'nearest' });
    });
  }

  function setFilter(id) {
    const filter = FILTERS.find((f) => f.id === id) || FILTERS[0];
    state.filterId = filter.id;
    state.filters = { ...filter.patch };
    state.active = 0;
    if (state.query.trim()) run(state.query);
    else render();
    const input = anchorEl && anchorEl.querySelector('input');
    if (input) input.focus();
  }

  function cycleFilter(direction) {
    const index = FILTERS.findIndex((f) => f.id === state.filterId);
    const next = (index + direction + FILTERS.length) % FILTERS.length;
    setFilter(FILTERS[next].id);
  }

  async function openAtPage(bookId, page) {
    const target = Math.max(1, Number(page) || 1);
    const reader = window.Reader;
    if (!reader || typeof reader.openBook !== 'function') return;
    try {
      await reader.openBook(bookId);
    } catch (_) {
      return;
    }
    if (!reader.isOpen || !reader.isOpen()) return;
    // The reader mounts asynchronously; ask for the page until it lands, then stop.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const captured = reader.capturePaneState ? reader.capturePaneState(0) : null;
      if (captured && Number(captured.page) === target) return;
      if (reader.goToPageNumber) reader.goToPageNumber(target);
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
  }

  async function openJournal(journalId, page) {
    const reader = window.Reader;
    if (!reader || typeof reader.openJournal !== 'function') return;
    try {
      await reader.openJournal(journalId);
      if (page && reader.goToPageNumber) {
        setTimeout(() => reader.goToPageNumber(Math.max(1, Number(page) || 1)), 260);
      }
    } catch (_) { /* the journal tab failed to mount; nothing to do */ }
  }

  async function activate(index) {
    const item = state.items[index];
    if (!item) return;
    close({ keepQuery: true });

    const docId = String(item.docId || '');
    if (item.kind === 'course' || docId.startsWith('course:')) {
      const courseId = (item.extra && item.extra.courseId) || docId.replace(/^course:/, '');
      if (courseId) {
        if (window.Store && window.Store.navigate) {
          window.Store.navigate('academy', { courseId });
        }
        if (window.AcademyView && window.AcademyView.openCourse) {
          await window.AcademyView.openCourse(courseId);
        }
      }
      return;
    }
    if (item.kind === 'lesson' || docId.startsWith('lesson:')) {
      const rest = docId.replace(/^lesson:/, '');
      const lastColon = rest.lastIndexOf(':');
      const courseId = (item.extra && item.extra.courseId) || (lastColon > 0 ? rest.slice(0, lastColon) : rest);
      const lessonId = (item.extra && item.extra.lessonId != null)
        ? Number(item.extra.lessonId)
        : (lastColon > 0 ? Number(rest.slice(lastColon + 1)) : (item.page ? Number(item.page) : undefined));
      if (courseId) {
        if (window.Store && window.Store.navigate) {
          window.Store.navigate('academy', { courseId, lessonId });
        }
        if (window.AcademyView && window.AcademyView.openCourse) {
          await window.AcademyView.openCourse(courseId, lessonId);
        }
      }
      return;
    }

    const page = item.page || null;
    if (item.kind === 'journal' || String(item.docId || '').startsWith('journal:')) {
      const id = item.id != null ? item.id : String(item.docId || '').replace(/^journal:/, '');
      await openJournal(id, page);
      return;
    }
    const bookId = item.book_id != null ? item.book_id : item.id;
    if (bookId == null) return;
    await openAtPage(bookId, page);
  }

  async function openIndexStatus() {
    close({ keepQuery: true });
    const api = bridge();
    if (!api || !window.toast) return;
    try {
      const report = await api.coverage();
      window.toast(`Index: ${report.documents} documents · ${report.chunks} passages · ${report.terms} terms`, { kind: 'info' });
    } catch (_) { /* status is a courtesy, not a feature */ }
  }

  /* ------------------------------------------------------------ public API -- */

  function open(options = {}) {
    build();
    anchorEl = options.anchor || document.getElementById('searchWrap');
    if (!anchorEl) return;
    state.open = true;
    root.hidden = false;
    position();
    requestAnimationFrame(() => root.classList.add('is-open'));
    if (state.query.trim()) run(state.query);
    else {
      loadIdle().then(() => { if (state.open) render(); });
      render();
    }
  }

  function close(options = {}) {
    if (!state.open) return;
    state.open = false;
    if (root) {
      root.classList.remove('is-open');
      root.hidden = true;
    }
    if (!options.keepQuery) {
      state.query = '';
      state.items = [];
    }
  }

  function toggle(options = {}) {
    if (state.open) close({ keepQuery: true });
    else open(options);
  }

  function isOpen() {
    return state.open;
  }

  /** Called by the toolbar input on every edit. */
  function setQuery(query, options = {}) {
    state.query = String(query || '');
    if (state.open) position();
    clearTimeout(timer);
    timer = setTimeout(() => run(state.query), options.immediate ? 0 : DEBOUNCE);
    if (!state.open) open(options);
    if (options.focus) {
      const input = anchorEl && anchorEl.querySelector('input');
      if (input) {
        input.value = state.query;
        input.focus();
        input.setSelectionRange(state.query.length, state.query.length);
      }
    }
  }

  function handleKey(event) {
    if (!state.open) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      close({ keepQuery: true });
      return true;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(state.active + 1);
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(state.active - 1);
      return true;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      cycleFilter(event.shiftKey ? -1 : 1);
      return true;
    }
    if (event.key === 'Enter' && state.items.length) {
      event.preventDefault();
      activate(state.active);
      return true;
    }
    return false;
  }

  function init() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.ShortcutRegistry) {
      window.ShortcutRegistry.register('nav.search', {
        label: 'Search everything',
        group: 'Navigation',
        shortcut: 'Meta+K',
        handler: () => {
          const input = document.getElementById('searchInput');
          if (input) {
            input.focus();
            input.select();
          }
          open();
        }
      });
    }
  }

  window.SearchPanel = {
    init,
    open,
    close,
    toggle,
    isOpen,
    setQuery,
    setFilter,
    handleKey,
    /** Exposed for the diagnostics panel and tests. */
    state
  };

  init();
})();
