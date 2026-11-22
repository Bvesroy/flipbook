/* ============================================================================
   Cross-document search.

   The query runs against `book_page_texts_fts` — the index the reader already
   built when it opened each document — and never against a PDF. That is what
   makes the scope selector honest: searching 400 documents costs one FTS query,
   the same as searching one.

   Results are grouped per document, because a flat list of forty hits usually
   means one paper is mentioned forty times and nineteen others are invisible.
   Each hit carries its page and a highlighted snippet; opening it jumps to the
   page and flashes the term on it, so the answer to "where does it say that?" is
   one click away.
   ========================================================================== */
(() => {
  'use strict';

  const { $ } = window.FB || {};

  const SCOPES = [
    { id: 'document', label: 'This document' },
    { id: 'open', label: 'Open documents' },
    { id: 'workspace', label: 'Workspace' },
    { id: 'library', label: 'Whole library' }
  ];

  let lastScope = 'open';

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 13 });
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function api() {
    return window.flipbook || {};
  }

  function debounce(fn, ms) {
    let t = 0;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  /**
   * Flash a term in the page the reader just landed on.
   *
   * The page may not be rendered yet (the pane virtualises), so this retries
   * briefly and then gives up silently: a missing flash must never block the
   * navigation that caused it.
   */
  function flashTerm(term, attempts = 12) {
    clearFlash();
    const clean = String(term || '').trim();
    if (!clean || clean.length < 2) return;
    let tries = 0;
    const tick = () => {
      const page = window.Reader && window.Reader.pageElement ? window.Reader.pageElement(window.Reader.page()) : null;
      if (!page) {
        if (tries++ < attempts) setTimeout(tick, 120);
        return;
      }
      const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT, null);
      const needle = clean.toLowerCase();
      for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
        const value = textNode.nodeValue || '';
        const at = value.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(textNode, at);
        range.setEnd(textNode, at + clean.length);
        const mark = document.createElement('mark');
        mark.className = 'sp-find';
        try {
          range.surroundContents(mark);
        } catch (_) {
          return;
        }
        mark.dataset.flash = '1';
        setTimeout(clearFlash, 4200);
        return;
      }
      if (tries++ < attempts) setTimeout(tick, 120);
    };
    setTimeout(tick, 80);
  }

  function clearFlash() {
    document.querySelectorAll('mark.sp-find[data-flash="1"]').forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    });
  }

  function mount(host, ctx) {
    const state = {
      scope: lastScope,
      query: '',
      result: null,
      cursor: 0,
      flat: [],
      pending: 0
    };

    host.textContent = '';
    const seek = node('div', 'sp-search__bar');
    const input = node('input', 'sp-search__input');
    input.type = 'search';
    input.placeholder = 'Search the indexed text of your library…';
    input.setAttribute('aria-label', 'Search documents');
    const scopeSeg = node('div', 'segmented segmented--sm sp-search__scopes');
    scopeSeg.setAttribute('role', 'group');
    scopeSeg.setAttribute('aria-label', 'Search scope');
    seek.append(icon('search', 15), input);
    // The scopes get their own line: four labels pushed into the end of the
    // field collide as soon as the window is not very wide.
    const scopeRow = node('div', 'sp-search__scopeRow');
    const scopeLabel = node('span', 'sp-search__scopeLabel', 'in');
    scopeRow.append(scopeLabel, scopeSeg);
    const status = node('div', 'sp-search__status');
    const results = node('div', 'sp-search__results');
    host.append(seek, scopeRow, status, results);

    function scopeBookIds() {
      const openIds = (ctx.bookIds || []).map(Number);
      if (state.scope === 'document') {
        const id = ctx.activeBookId;
        return id != null ? [Number(id)] : [];
      }
      if (state.scope === 'open' || state.scope === 'workspace') return openIds;
      return null; // library
    }

    function renderScopes() {
      scopeSeg.textContent = '';
      for (const scope of SCOPES) {
        const btn = node('button', 'segmented__btn', scope.label);
        btn.type = 'button';
        btn.dataset.scope = scope.id;
        btn.classList.toggle('is-active', state.scope === scope.id);
        btn.addEventListener('click', () => {
          state.scope = scope.id;
          lastScope = scope.id;
          renderScopes();
          run();
        });
        scopeSeg.append(btn);
      }
    }

    function highlightSnippet(html) {
      const box = node('span', 'sp-hit__snippet');
      // The snippet is produced by SQLite's snippet() with our own <mark> tags.
      // It is not model text and it is not document HTML; allowing exactly those
      // tags keeps the highlight and nothing else.
      const safe = String(html || '')
        .replace(/&(?!(amp|lt|gt|quot|#\d+);)/g, '&amp;')
        .replace(/<(?!\/?mark(\s|>))/gi, '&lt;');
      box.innerHTML = safe;
      return box;
    }

    function run() {
      const query = input.value.trim();
      state.query = query;
      if (!query) {
        status.textContent = '';
        results.textContent = '';
        state.result = null;
        state.flat = [];
        renderEmpty();
        return;
      }
      state.pending += 1;
      const token = state.pending;
      status.textContent = 'Searching the index…';
      api()
        .search.crossDocument(query, { bookIds: scopeBookIds(), limit: 240, perBook: 4 })
        .then((result) => {
          if (token !== state.pending) return;
          state.result = result;
          state.cursor = 0;
          renderResults();
        })
        .catch((err) => {
          if (token !== state.pending) return;
          status.textContent = '';
          results.textContent = '';
          results.append(node('div', 'sp-empty', `Search failed: ${err.message}`));
        });
    }

    function renderEmpty() {
      results.textContent = '';
      const box = node('div', 'sp-search__hint');
      box.append(node('div', 'sp-search__hintTitle', 'Search every document at once'));
      const bullets = node('ul', 'sp-search__hintList');
      for (const line of [
        'Results come from the page index, so they are instant and cover text that is not on screen.',
        'Snippets show where the phrase appears; opening a hit jumps to the page and marks it.',
        'A document that matches by title is shown even when its pages never spell the title out.'
      ]) bullets.append(node('li', null, line));
      box.append(bullets);
      results.append(box);
      void refreshIndexStatus();
    }

    async function refreshIndexStatus() {
      if (!api().search || !api().search.indexStatus) return;
      try {
        const info = await api().search.indexStatus(scopeBookIds());
        if (!info || !info.total) return;
        status.textContent = info.pending
          ? `${info.indexed} of ${info.total} documents indexed — ${info.pending} still to index`
          : `${info.indexed} of ${info.total} documents searchable`;
        status.classList.toggle('is-warn', info.pending > 0);
      } catch (_) {}
    }

    function renderResults() {
      const result = state.result;
      results.textContent = '';
      state.flat = [];
      if (!result || !result.results.length) {
        status.textContent = `No matches for “${state.query}”`;
        results.append(node('div', 'sp-empty', 'Try a shorter phrase, or widen the scope.'));
        return;
      }
      const totalHits = result.results.reduce((sum, r) => sum + (r.hits ? r.hits.length : 0), 0);
      status.textContent = `${totalHits} match${totalHits === 1 ? '' : 'es'} in ${result.results.length} document${result.results.length === 1 ? '' : 's'} · ${result.tookMs} ms`;
      status.classList.remove('is-warn');

      for (const doc of result.results) {
        const card = node('article', 'sp-search__doc');
        const head = node('div', 'sp-search__docHead');
        const cover = ctx.thumb(doc);
        if (cover) head.append(cover);
        const labels = node('div', 'sp-search__docLabels');
        const titleBtn = node('button', 'sp-search__docTitle', doc.title || `Document ${doc.bookId}`);
        titleBtn.type = 'button';
        const openDoc = () => ctx.openBook(doc.bookId, { page: doc.hits[0] ? doc.hits[0].page : doc.lastPage || 1 });
        titleBtn.addEventListener('click', openDoc);
        labels.append(titleBtn);
        if (doc.author) labels.append(node('div', 'sp-search__docMeta', doc.author));
        if (doc.titleMatch) labels.append(node('div', 'sp-badge sp-badge--kind', 'title match'));
        head.append(labels, node('span', 'sp-grow'));
        head.append(node('span', 'sp-search__docCount', doc.hits.length ? `${doc.hits.length} hit${doc.hits.length === 1 ? '' : 's'}` : ''));
        card.append(head);

        for (const hit of doc.hits) {
          const row = node('button', 'sp-hit');
          row.type = 'button';
          row.dataset.page = String(hit.page);
          const pageTag = node('span', 'sp-hit__page', `p. ${hit.page}`);
          row.append(pageTag, highlightSnippet(hit.snippet));
          row.addEventListener('click', () => openHit(doc, hit));
          card.append(row);
          state.flat.push({ doc, hit, row });
        }
        if (!doc.hits.length) {
          const row = node('button', 'sp-hit sp-hit--title');
          row.type = 'button';
          row.append(node('span', 'sp-hit__page', 'title'), node('span', 'sp-hit__snippet', 'This document matches by title or author.'));
          row.addEventListener('click', () => ctx.openBook(doc.bookId, { page: doc.lastPage || 1 }));
          card.append(row);
        }
        results.append(card);
      }
      paintCursor();
    }

    function openHit(doc, hit) {
      ctx.openBook(doc.bookId, { page: hit.page || 1 });
      flashTerm(state.query);
    }

    function paintCursor() {
      for (let i = 0; i < state.flat.length; i += 1) {
        state.flat[i].row.classList.toggle('is-cursor', i === state.cursor);
      }
      const current = state.flat[state.cursor];
      if (current) current.row.scrollIntoView({ block: 'nearest' });
    }

    const search = debounce(run, 160);
    input.addEventListener('input', search);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.cursor = Math.min(state.flat.length - 1, state.cursor + 1);
        paintCursor();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.cursor = Math.max(0, state.cursor - 1);
        paintCursor();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const current = state.flat[state.cursor];
        if (current) openHit(current.doc, current.hit || { page: current.doc.lastPage || 1 });
      }
    });

    renderScopes();
    renderEmpty();
    setTimeout(() => input.focus({ preventScroll: true }), 30);
    return {
      refresh: () => {
        if (state.query) run();
      },
      destroy: () => {
        clearFlash();
        host.textContent = '';
      },
      focus: () => input.focus({ preventScroll: true })
    };
  }

  if (window.Spaces) {
    window.Spaces.registerOverlay('search', {
      title: 'Search library',
      icon: 'search',
      width: 860,
      mount
    });
  }
})();
