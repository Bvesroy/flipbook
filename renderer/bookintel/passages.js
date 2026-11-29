/* renderer/bookintel/passages.js — Batch 4 / Feature 35: Deep Search panel.
   Additive renderer module. Registers a Book Intelligence panel with id
   'passages'. Data comes only from window.flipbook.bookIntel (or ctx.api):
   passagesSearch, passagesIndex, jobsList, onEvent. No results are invented.
   All data text is written through DOM text nodes (never innerHTML). */
(function () {
  'use strict';

  var shell = window.BookIntel;
  if (!shell || typeof shell.registerPanel !== 'function') {
    if (typeof console !== 'undefined' && console.error) {
      console.error('[bookintel:passages] BookIntel shell not loaded; panel not registered.');
    }
    return;
  }

  var EXAMPLE_QUERY = 'How does a solid rocket motor generate thrust?';
  var DEBOUNCE_MS = 260;
  var MIN_TERM = 2;
  var PASSAGE_KINDS = [
    'paragraph', 'definition', 'explanation', 'example', 'proof', 'derivation',
    'table', 'caption', 'equation', 'reference', 'abstract'
  ];
  var STOPWORDS = {
    a: 1, an: 1, the: 1, and: 1, or: 1, of: 1, to: 1, in: 1, on: 1, for: 1,
    is: 1, are: 1, was: 1, were: 1, do: 1, does: 1, did: 1, how: 1, what: 1,
    why: 1, with: 1, by: 1, from: 1, at: 1, as: 1, it: 1, its: 1
  };

  var uidCount = 0;
  function uid(part) { uidCount += 1; return 'bi-passages-' + part + '-' + uidCount; }

  var state = {
    container: null, ctx: {}, books: [], results: [], total: 0,
    query: '', mode: 'idle', error: '', seq: 0, timer: null,
    indexSeq: 0, jobsSeq: 0, indexJobId: null, indexBookId: null,
    off: null, poll: null
  };

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function el(tag, attrs, children) { return shell.el(tag, attrs, children); }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function pick() {
    for (var i = 0; i < arguments.length; i += 1) {
      var v = arguments[i];
      if (v !== null && v !== undefined && v !== '') return v;
    }
    return null;
  }

  function str(v, fallback) {
    if (v === null || v === undefined || v === '') return fallback == null ? '' : String(fallback);
    return String(v);
  }

  function num(v, fallback) {
    if (v === null || v === undefined || v === '') return fallback === undefined ? null : fallback;
    var n = Number(v);
    return Number.isFinite(n) ? n : (fallback === undefined ? null : fallback);
  }

  function int(v, fallback) {
    var n = num(v, null);
    return n === null ? fallback : Math.max(0, Math.round(n));
  }

  /* The kernel escaper is the single canonical escaping step. Its output is
     decoded back into characters before being placed in a text node: textContent
     is the only sink used here, so no markup or entity can ever execute. */
  function decodeEntities(s) {
    return String(s)
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&amp;/g, '&');
  }

  function appendText(parent, value) {
    parent.appendChild(document.createTextNode(decodeEntities(shell.escapeHtml(value == null ? '' : value))));
    return parent;
  }

  function appendTextEl(tag, cls, value, attrs) {
    var node = el(tag, attrs || { class: cls });
    appendText(node, value);
    return node;
  }

  function unwrap(res) {
    if (res && typeof res === 'object' && Object.prototype.hasOwnProperty.call(res, 'ok')) {
      if (!res.ok) {
        var info = res.error || {};
        var failure = new Error(info.message || 'Book Intelligence request failed.');
        failure.code = info.code || 'INTERNAL';
        throw failure;
      }
      return res.data;
    }
    return res;
  }

  function message(err) {
    return err && err.message ? String(err.message) : String(err || 'Unknown error');
  }

  function getApi() {
    if (state.ctx && state.ctx.api && typeof state.ctx.api === 'object') return state.ctx.api;
    var bridge = window.flipbook && window.flipbook.bookIntel;
    if (bridge) return bridge;
    return shell.api || null;
  }

  function alive(node) {
    return !!node && state.container === node &&
      (typeof node.isConnected !== 'boolean' || node.isConnected);
  }

  function find(selector) {
    return state.container ? state.container.querySelector(selector) : null;
  }

  /* ------------------------------------------------------------------ */
  /* Search terms and highlighting                                       */
  /* ------------------------------------------------------------------ */

  function tokenize(query) {
    var seen = {};
    var out = [];
    String(query || '').toLowerCase().split(/[^a-z0-9]+/).forEach(function (token) {
      if (token.length < MIN_TERM || STOPWORDS[token] || seen[token]) return;
      seen[token] = 1;
      out.push(token);
    });
    return out;
  }

  function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function termsFromHit(hit, fallbackTerms) {
    var raw = (hit && hit.raw) || {};
    var source = pick(raw.matchedTerms, raw.matches, raw.highlights, raw.terms, null);
    var found = [];
    if (typeof source === 'string') source = [source];
    if (Array.isArray(source)) {
      source.forEach(function (entry) {
        var term = typeof entry === 'string'
          ? entry
          : (entry && pick(entry.term, entry.text, entry.value, entry.word, entry.match, null));
        if (term && String(term).trim().length >= MIN_TERM) found.push(String(term).trim());
      });
    }
    if (!found.length) found = (fallbackTerms || []).slice();
    var seen = {};
    return found.filter(function (t) {
      var k = String(t).toLowerCase();
      if (seen[k]) return false;
      seen[k] = 1;
      return true;
    });
  }

  /* Builds a DocumentFragment of text nodes and <mark> elements. There is no
     HTML parsing and no innerHTML assignment anywhere in this function. */
  function highlightFragment(text, terms) {
    var frag = document.createDocumentFragment();
    var value = str(text, '');
    var list = (terms || []).map(function (t) { return str(t, '').trim(); })
      .filter(function (t) { return t.length >= MIN_TERM; });
    if (!list.length) {
      appendText(frag, value);
      return frag;
    }
    var pattern = list.map(escapeRegExp).sort(function (a, b) { return b.length - a.length; }).join('|');
    var re = null;
    try { re = new RegExp('(' + pattern + ')', 'gi'); } catch (_) { re = null; }
    if (!re) {
      appendText(frag, value);
      return frag;
    }
    var cursor = 0;
    var match = re.exec(value);
    while (match) {
      if (match.index > cursor) appendText(frag, value.slice(cursor, match.index));
      if (match[0].length) {
        frag.appendChild(el('mark', { class: 'bi-passages-hit', text: match[0] }));
        cursor = match.index + match[0].length;
      } else {
        cursor += 1;
      }
      re.lastIndex = cursor;
      match = re.exec(value);
    }
    if (cursor < value.length) appendText(frag, value.slice(cursor));
    return frag;
  }

  /* ------------------------------------------------------------------ */
  /* Result normalisation (backend Passage + optional search enrichment)  */
  /* ------------------------------------------------------------------ */

  function normalizeNav(raw, hit) {
    var nav = (raw && typeof raw === 'object') ? raw : null;
    var ref = nav ? pick(nav.ref, nav.pageRef, nav.href, nav.label, null) : null;
    return {
      bookId: pick(nav && pick(nav.bookId, nav.documentId, nav.book && nav.book.id, null),
        hit.bookId, hit.documentId, hit.book && hit.book.id, null),
      page: int(pick(nav && pick(nav.page, nav.pageNumber, nav.pageStart, null),
        hit.page, hit.pageNumber, hit.pageStart, null), null),
      nodeId: pick(nav && pick(nav.nodeId, nav.node && nav.node.id, null),
        hit.nodeId, hit.node && hit.node.id, null),
      view: pick(nav && pick(nav.view, nav.section, null), null),
      ref: ref
    };
  }

  function normalizeHit(raw, fallbackTerms) {
    var hit = (raw && typeof raw === 'object') ? raw : {};
    var text = str(pick(hit.text, hit.passage, hit.snippet, hit.quote, ''), '');
    var kind = str(pick(hit.kind, hit.type, 'passage'), 'passage');
    var page = int(pick(hit.page, hit.pageNumber, hit.pageStart, null), null);
    var bookTitle = str(pick(hit.bookTitle, hit.title, hit.documentTitle,
      hit.book && pick(hit.book.title, hit.book.name, hit.book.fileName, null),
      hit.fileName, 'Untitled book'), 'Untitled book');
    var chapter = str(pick(hit.chapter, hit.chapterTitle, hit.nodeTitle, hit.sectionTitle,
      hit.section, hit.structure && hit.structure.title,
      hit.node && hit.node.title, null), '');
    var terms = termsFromHit(hit, fallbackTerms);
    var explanation = str(pick(hit.explanation, hit.why, hit.reason,
      hit.matchExplanation, hit.scoreExplanation, null), '');
    if (!explanation) {
      var matched = terms.filter(function (t) {
        return text.toLowerCase().indexOf(String(t).toLowerCase()) !== -1;
      });
      explanation = matched.length
        ? 'Matched ' + matched.length + ' query term' + (matched.length === 1 ? '' : 's') +
          ' (' + matched.slice(0, 4).join(', ') + ') in this ' + kind +
          ' passage' + (page ? ' on page ' + page : '') + '.'
        : 'Returned by the full-text index for this query; no individual terms were highlighted.';
    }
    var score = num(pick(hit.score, hit.relevance, null), null);
    return {
      id: pick(hit.id, hit.passageId, null),
      bookId: pick(hit.bookId, hit.documentId, hit.book && hit.book.id, null),
      bookTitle: bookTitle,
      chapter: chapter,
      page: page,
      kind: kind,
      text: text,
      terms: terms,
      explanation: explanation,
      score: score !== null && score >= 0 ? score : null,
      nav: normalizeNav(pick(hit.navigation, hit.nav, hit.open, hit.location, null), hit),
      raw: hit
    };
  }

  function pageRef(hit) {
    var parts = [hit.bookTitle];
    if (hit.chapter) parts.push(hit.chapter);
    parts.push(hit.page ? 'p. ' + hit.page : 'page not indexed');
    return parts.join(' - ');
  }

  function matchesChapter(hit) {
    var input = find('.bi-passages-chapter');
    var value = input ? String(input.value || '').trim().toLowerCase() : '';
    if (!value) return true;
    return [hit.chapter, hit.bookTitle, hit.nav.nodeId == null ? '' : String(hit.nav.nodeId)]
      .join(' ').toLowerCase().indexOf(value) !== -1;
  }

  /* ------------------------------------------------------------------ */
  /* Books / filters                                                     */
  /* ------------------------------------------------------------------ */

  function normalizeBooks(list) {
    if (!Array.isArray(list)) return [];
    var seen = {};
    return list.map(function (book) {
      if (book === null || book === undefined) return null;
      if (typeof book !== 'object') return { id: book, title: String(book) };
      return {
        id: pick(book.id, book.bookId, book.documentId, book.key, null),
        title: str(pick(book.title, book.name, book.fileName, book.label, 'Untitled'), 'Untitled')
      };
    }).filter(function (book) {
      if (!book || book.id === null || book.id === undefined || seen[String(book.id)]) return false;
      seen[String(book.id)] = 1;
      return true;
    });
  }

  function loadBooks() {
    var source = state.ctx && state.ctx.books;
    if (typeof source === 'function') {
      try { source = source(); } catch (_) { source = []; }
    }
    if (source && typeof source.then === 'function') {
      return Promise.resolve(source).then(normalizeBooks).catch(function () { return []; });
    }
    return Promise.resolve(normalizeBooks(source));
  }

  function mergeBooks(hits) {
    var map = {};
    state.books.forEach(function (b) { map[String(b.id)] = b; });
    var changed = false;
    hits.forEach(function (hit) {
      var id = hit.bookId !== null && hit.bookId !== undefined ? hit.bookId : (hit.raw && pick(hit.raw.documentId, null));
      if (id === null || id === undefined || map[String(id)]) return;
      map[String(id)] = { id: id, title: hit.bookTitle };
      state.books.push(map[String(id)]);
      changed = true;
    });
    if (changed) fillBookSelects();
  }

  function option(value, label) {
    var attrs = { value: value == null ? '' : String(value) };
    appendText(el('option', attrs), label);
    return el('option', attrs); // placeholder; replaced below by buildOption
  }

  function buildOption(value, label) {
    var node = el('option', { value: value == null ? '' : String(value) });
    appendText(node, label);
    return node;
  }

  function fillSelect(selector, withAll) {
    var select = find(selector);
    if (!select) return;
    var previous = String(select.value || '');
    clear(select);
    select.appendChild(buildOption('', withAll));
    state.books.forEach(function (book) {
      select.appendChild(buildOption(book.id, book.title));
    });
    if (!state.books.length) {
      var none = buildOption('', 'No books available');
      none.disabled = true;
      select.appendChild(none);
    }
    var exists = Array.prototype.some.call(select.options, function (o) { return String(o.value) === previous; });
    select.value = exists ? previous : '';
  }

  function fillBookSelects() {
    fillSelect('.bi-passages-book', 'All books');
    fillSelect('.bi-passages-index-book', 'Choose a book');
  }

  function buildFilters() {
    var filters = { sort: 'relevance' };
    var book = find('.bi-passages-book');
    if (book && book.value) filters.bookIds = [book.value];
    var from = find('.bi-passages-from');
    var to = find('.bi-passages-to');
    var fromValue = from ? int(from.value, null) : null;
    var toValue = to ? int(to.value, null) : null;
    if (fromValue !== null) filters.pageFrom = fromValue;
    if (toValue !== null) filters.pageTo = toValue;
    var kind = find('.bi-passages-kind');
    if (kind && kind.value) filters.kinds = [kind.value];
    var limit = find('.bi-passages-limit');
    if (limit && limit.value) filters.limit = int(limit.value, 25);
    return filters;
  }

  function setQuery(value) {
    var input = find('.bi-passages-input');
    if (input) input.value = value;
    state.query = String(value || '');
  }

  /* ------------------------------------------------------------------ */
  /* Status line                                                         */
  /* ------------------------------------------------------------------ */

  function setStatus(text, assertive) {
    var node = find('.bi-passages-status');
    if (!node) return;
    clear(node);
    appendText(node, text);
    if (assertive) node.setAttribute('aria-live', 'assertive');
    else node.setAttribute('aria-live', 'polite');
  }

  function setSearchBusy(busy) {
    var button = find('.bi-passages-submit');
    if (button) button.disabled = !!busy;
    var cancel = find('.bi-passages-cancel');
    if (cancel) cancel.hidden = !busy;
  }

  /* ------------------------------------------------------------------ */
  /* Search: debounce + stale-request guard                              */
  /* ------------------------------------------------------------------ */

  function scheduleSearch() {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(function () {
      state.timer = null;
      doSearch();
    }, DEBOUNCE_MS);
  }

  function doSearch() {
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    var input = find('.bi-passages-input');
    var query = input ? String(input.value || '').trim() : '';
    state.query = query;
    var mine = state.container;
    var seq = ++state.seq;

    if (!query) {
      state.mode = 'idle';
      state.results = [];
      state.total = 0;
      state.error = '';
      renderState();
      setStatus('Enter a question or keywords to search indexed passages.');
      return;
    }

    var api = getApi();
    if (!api || typeof api.passagesSearch !== 'function') {
      state.mode = 'error';
      state.error = 'Deep Search is unavailable: the Book Intelligence bridge is not loaded.';
      renderState();
      setStatus(state.error, true);
      return;
    }

    state.mode = 'loading';
    state.error = '';
    renderState();
    setStatus('Searching indexed passages for "' + query + '"...');
    var filters = buildFilters();

    Promise.resolve().then(function () {
      return api.passagesSearch(query, filters);
    }).then(function (res) {
      if (seq !== state.seq || !alive(mine)) return; // stale request guard
      var data = unwrap(res);
      var rows = data && Array.isArray(data.results)
        ? data.results
        : (Array.isArray(data) ? data : []);
      var total = data && typeof data.total === 'number' ? data.total : rows.length;
      var fallbackTerms = tokenize(query);
      state.results = rows.map(function (row) { return normalizeHit(row, fallbackTerms); });
      state.total = total;
      mergeBooks(state.results);
      state.mode = state.results.length ? 'results' : 'empty';
      renderState();
      setStatus(state.results.length
        ? state.results.length + ' passage' + (state.results.length === 1 ? '' : 's') + ' found.'
        : 'No passages matched this query.');
    }).catch(function (err) {
      if (seq !== state.seq || !alive(mine)) return;
      state.mode = 'error';
      state.error = message(err);
      state.results = [];
      renderState();
      setStatus('Search failed: ' + state.error, true);
    });
  }

  function cancelSearch() {
    state.seq += 1;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    state.mode = 'idle';
    state.results = [];
    renderState();
    setStatus('Search cancelled.');
  }

  function clearFilters() {
    var ids = ['.bi-passages-book', '.bi-passages-kind', '.bi-passages-limit'];
    ids.forEach(function (sel) {
      var node = find(sel);
      if (node && node.options && node.options.length) node.selectedIndex = 0;
    });
    ['.bi-passages-from', '.bi-passages-to', '.bi-passages-chapter'].forEach(function (sel) {
      var node = find(sel);
      if (node) node.value = '';
    });
    renderState();
  }

  /* ------------------------------------------------------------------ */
  /* Open page (navigation object -> ctx -> visible page reference)      */
  /* ------------------------------------------------------------------ */

  function openPage(hit) {
    var nav = hit.nav || {};
    var ref = nav.ref ? pageRef(hit) + ' (' + nav.ref + ')' : pageRef(hit);
    var handled = false;

    setStatus('Page reference: ' + ref + '.');
    var refBox = find('.bi-passages-ref');
    if (refBox) {
      clear(refBox);
      appendText(refBox, 'Last opened reference: ' + ref);
    }

    if (!handled && state.ctx && typeof state.ctx.openBook === 'function') {
      try { state.ctx.openBook(nav); handled = true; } catch (_) { handled = false; }
    }
    if (!handled && state.ctx && typeof state.ctx.navigate === 'function') {
      try {
        state.ctx.navigate(nav.view || 'reader', {
          bookId: nav.bookId, page: nav.page, nodeId: nav.nodeId, reference: nav.ref || ref
        });
        handled = true;
      } catch (_) { handled = false; }
    }
    if (!handled && nav.bookId !== null && nav.bookId !== undefined) {
      var library = window.Library;
      var tabs = window.TabManager;
      var reader = window.Reader;
      try {
        if (library && typeof library.openBook === 'function') {
          library.openBook({ id: nav.bookId, page: nav.page });
          handled = true;
        } else if (tabs && typeof tabs.openBook === 'function') {
          tabs.openBook(nav.bookId);
          handled = true;
        } else if (reader && typeof reader.openBook === 'function') {
          reader.openBook(nav.bookId, nav.page);
          handled = true;
        }
      } catch (_) { handled = false; }
    }
    if (!handled) setStatus('No reader bridge available; page reference shown: ' + ref + '.');
  }

  /* ------------------------------------------------------------------ */
  /* Index build + job progress                                          */
  /* ------------------------------------------------------------------ */

  function setIndexBusy(busy) {
    var button = find('.bi-passages-index-run');
    if (button) button.disabled = !!busy;
    var bar = find('.bi-passages-progress');
    if (bar) bar.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  function setIndexMessage(text, isError) {
    var node = find('.bi-passages-index-msg');
    if (!node) return;
    clear(node);
    appendText(node, text);
    if (isError) node.setAttribute('role', 'alert');
    else node.removeAttribute('role');
  }

  function setProgress(fraction, label) {
    var bar = find('.bi-passages-progress');
    var fill = find('.bi-passages-progress-fill');
    var value = Math.max(0, Math.min(1, Number(fraction) || 0));
    var pct = Math.round(value * 100);
    if (bar) {
      bar.setAttribute('aria-valuenow', String(pct));
      bar.setAttribute('aria-valuetext', label || (pct + '%'));
    }
    if (fill) fill.style.width = pct + '%';
  }

  function stopPolling() {
    if (state.poll) { clearInterval(state.poll); state.poll = null; }
  }

  function startPolling() {
    if (state.poll) return;
    state.poll = setInterval(refreshJobs, 900);
  }

  function findJob(jobs) {
    if (!Array.isArray(jobs)) return null;
    var i;
    if (state.indexJobId !== null && state.indexJobId !== undefined) {
      for (i = 0; i < jobs.length; i += 1) {
        var id = pick(jobs[i] && jobs[i].id, jobs[i] && jobs[i].jobId, null);
        if (id !== null && String(id) === String(state.indexJobId)) return jobs[i];
      }
      return null;
    }
    if (state.indexBookId === null || state.indexBookId === undefined) return null;
    for (i = jobs.length - 1; i >= 0; i -= 1) {
      var job = jobs[i];
      if (!job) continue;
      var docId = pick(job.documentId, null);
      var status = str(job.status, '');
      if (docId !== null && String(docId) === String(state.indexBookId) &&
          ['queued', 'running', 'paused'].indexOf(status) !== -1) return job;
    }
    return null;
  }

  function updateIndexProgress(job) {
    if (!job) {
      if (state.indexJobId !== null) setIndexMessage('Index job queued - waiting for the queue to report progress.');
      return;
    }
    var status = str(job.status, '');
    var done = int(job.progress, 0);
    var total = Math.max(1, int(job.total, 1));
    var fraction = total > 0 ? done / total : 0;
    var detail = str(job.message, '');
    setProgress(fraction, status + (detail ? ': ' + detail : ''));

    if (status === 'done') {
      stopPolling();
      setIndexBusy(false);
      setProgress(1, 'done');
      setIndexMessage('Passage index ready - ' + done + ' ' + (done === 1 ? 'unit' : 'units') + ' processed.');
      setStatus('Passage index finished.');
      if (state.query) doSearch();
      return;
    }
    if (status === 'failed') {
      stopPolling();
      setIndexBusy(false);
      setIndexMessage('Index failed: ' + (detail || 'unknown error'), true);
      return;
    }
    if (status === 'cancelled' || status === 'paused') {
      stopPolling();
      setIndexBusy(false);
      setIndexMessage('Index ' + status + (detail ? ': ' + detail : '') + '.');
      return;
    }
    setIndexBusy(true);
    setIndexMessage('Indexing ' + done + ' / ' + total + (detail ? ' - ' + detail : ''));
    startPolling();
  }

  function refreshJobs() {
    if (!alive(state.container)) { stopPolling(); return; }
    var api = getApi();
    if (!api || typeof api.jobsList !== 'function') return;
    var seq = ++state.jobsSeq;
    var mine = state.container;
    Promise.resolve().then(function () {
      return api.jobsList({ limit: 200 });
    }).then(function (res) {
      if (seq !== state.jobsSeq || !alive(mine)) return;
      updateIndexProgress(findJob(unwrap(res)));
    }).catch(function () {
      // Job events are advisory; a failed poll is not a fatal indexing error.
    });
  }

  function startIndex() {
    var select = find('.bi-passages-index-book');
    var bookId = select ? select.value : '';
    if (!bookId) {
      setIndexMessage('Choose a book to build its passage index.', true);
      return;
    }
    var api = getApi();
    if (!api || typeof api.passagesIndex !== 'function') {
      setIndexMessage('Indexing is unavailable: the Book Intelligence bridge is not loaded.', true);
      return;
    }
    var seq = ++state.indexSeq;
    var mine = state.container;
    state.indexBookId = bookId;
    state.indexJobId = null;
    stopPolling();
    setProgress(0, 'queued');
    setIndexBusy(true);
    setIndexMessage('Starting passage index...');

    Promise.resolve().then(function () {
      return api.passagesIndex(bookId);
    }).then(function (res) {
      if (seq !== state.indexSeq || !alive(mine)) return;
      var data = unwrap(res);
      var job = data && data.job ? data.job : data;
      var id = job && pick(job.id, job.jobId, null);
      state.indexJobId = id === null ? null : id;
      setIndexMessage('Index job queued. Building passages...');
      refreshJobs();
      startPolling();
    }).catch(function (err) {
      if (seq !== state.indexSeq || !alive(mine)) return;
      setIndexBusy(false);
      setIndexMessage('Index failed: ' + message(err), true);
    });
  }

  function ensureSubscribed() {
    if (state.off) return;
    var api = getApi();
    if (!api || typeof api.onEvent !== 'function') return;
    try {
      state.off = api.onEvent(function (evt) {
        if (!evt || !alive(state.container)) return;
        var name = str(evt.name, '');
        var relevant = name === 'bookintel:index' || name === 'bookintel:job' ||
          name.indexOf('passages') !== -1;
        if (!relevant) return;
        var job = evt.job || null;
        if (job && state.indexJobId !== null && state.indexJobId !== undefined) {
          var id = pick(job.id, job.jobId, null);
          if (id !== null && String(id) !== String(state.indexJobId)) return;
        }
        if (!job && evt.bookId !== null && evt.bookId !== undefined &&
            state.indexBookId !== null && state.indexBookId !== undefined &&
            String(evt.bookId) !== String(state.indexBookId)) return;
        refreshJobs();
        if (name === 'bookintel:index' && str(evt.phase, '') === 'done' && state.query) doSearch();
      });
    } catch (_) {
      state.off = null;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Results rendering                                                   */
  /* ------------------------------------------------------------------ */

  function labelled(labelText, control, helpText) {
    var wrap = el('div', { class: 'bi-passages-field' });
    var id = control.id || uid('field');
    control.id = id;
    var label = el('label', { class: 'bi-passages-label', for: id });
    appendText(label, labelText);
    wrap.appendChild(label);
    wrap.appendChild(control);
    if (helpText) wrap.appendChild(appendTextEl('span', 'bi-passages-field-help', helpText));
    return wrap;
  }

  function buildShell() {
    var root = el('div', { class: 'bi-passages' });

    var head = el('div', { class: 'bi-passages-head' }, [
      el('h2', { class: 'bi-passages-title', text: 'Deep Search' }),
      appendTextEl('p', 'bi-passages-lead',
        'Search the text of indexed passages. Every result comes from your local Book Intelligence index.')
    ]);
    root.appendChild(head);

    var searchInput = el('input', {
      class: 'bi-passages-input bi-input', type: 'search',
      placeholder: EXAMPLE_QUERY, autocomplete: 'off', spellcheck: 'false',
      'aria-label': 'Deep search question or keywords',
      oninput: function () {
        state.query = String(searchInput.value || '');
        scheduleSearch();
      },
      onkeydown: function (event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          setQuery('');
          cancelSearch();
        }
      }
    });
    var searchForm = el('form', {
      class: 'bi-passages-search', role: 'search',
      'aria-label': 'Deep search passages',
      onsubmit: function (event) { event.preventDefault(); doSearch(); }
    }, [
      labelled('Question or keywords', searchInput,
        'Example: ' + EXAMPLE_QUERY),
      el('div', { class: 'bi-passages-search-actions' }, [
        el('button', {
          class: 'bi-btn bi-passages-try', type: 'button', text: 'Use example',
          onclick: function () { setQuery(EXAMPLE_QUERY); doSearch(); }
        }),
        el('button', {
          class: 'bi-btn bi-passages-cancel', type: 'button', text: 'Cancel',
          hidden: true, onclick: cancelSearch
        }),
        el('button', {
          class: 'bi-btn primary bi-passages-submit', type: 'submit', text: 'Search'
        })
      ])
    ]);
    root.appendChild(searchForm);

    var bookFilter = el('select', { class: 'bi-passages-book bi-select' });
    var chapterFilter = el('input', {
      class: 'bi-passages-chapter bi-input', type: 'search',
      placeholder: 'Any chapter', 'aria-label': 'Filter results by chapter',
      oninput: function () { renderState(); }
    });
    var from = el('input', {
      class: 'bi-passages-from bi-input', type: 'number', min: '1', placeholder: 'From',
      'aria-label': 'From page', onchange: scheduleSearch
    });
    var to = el('input', {
      class: 'bi-passages-to bi-input', type: 'number', min: '1', placeholder: 'To',
      'aria-label': 'To page', onchange: scheduleSearch
    });
    var kind = el('select', { class: 'bi-passages-kind bi-select' });
    kind.appendChild(buildOption('', 'Any passage kind'));
    PASSAGE_KINDS.forEach(function (value) { kind.appendChild(buildOption(value, value)); });
    var limit = el('select', { class: 'bi-passages-limit bi-select' });
    [10, 25, 50, 100].forEach(function (value) {
      limit.appendChild(buildOption(value, String(value)));
    });
    limit.value = '25';

    var filters = el('section', {
      class: 'bi-passages-filters bi-card',
      role: 'group', 'aria-label': 'Search filters'
    }, [
      el('h3', { class: 'bi-passages-section-title', text: 'Filters' }),
      el('div', { class: 'bi-passages-fields' }, [
        labelled('Book', bookFilter),
        labelled('Chapter contains', chapterFilter, 'Filters the returned results by chapter title.'),
        labelled('Page range', from),
        labelled('To page', to),
        labelled('Passage kind', kind),
        labelled('Result limit', limit),
        el('div', { class: 'bi-passages-field bi-passages-field-action' },
          el('button', {
            class: 'bi-btn bi-passages-clear', type: 'button', text: 'Clear filters',
            onclick: clearFilters
          }))
      ])
    ]);
    root.appendChild(filters);

    var indexBook = el('select', {
      class: 'bi-passages-index-book bi-select',
      'aria-label': 'Book to index',
      onchange: function () { state.indexBookId = indexBook.value; }
    });
    var bar = el('div', {
      class: 'bi-passages-progress bi-bar', role: 'progressbar',
      'aria-label': 'Passage index progress',
      'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0',
      'aria-busy': 'false'
    }, el('span', { class: 'bi-passages-progress-fill' }));

    var indexSection = el('section', {
      class: 'bi-passages-index bi-card', 'aria-label': 'Build passage index'
    }, [
      el('h3', { class: 'bi-passages-section-title', text: 'Build passage index' }),
      el('p', { class: 'bi-passages-help', text: 'Index a book before its passages can be found by Deep Search.' }),
      el('div', { class: 'bi-passages-index-row' }, [
        labelled('Book to index', indexBook),
        el('button', {
          class: 'bi-btn primary bi-passages-index-run', type: 'button',
          text: 'Build index', onclick: startIndex
        })
      ]),
      bar,
      el('p', { class: 'bi-passages-index-msg bi-small bi-muted', text: 'No index job is running.' })
    ]);
    root.appendChild(indexSection);

    var status = el('p', {
      class: 'bi-passages-status bi-small', role: 'status', 'aria-live': 'polite',
      text: 'Enter a question or keywords to search indexed passages.'
    });
    root.appendChild(status);

    var results = el('section', {
      class: 'bi-passages-results', 'aria-label': 'Deep search results'
    });
    root.appendChild(results);

    root.appendChild(el('p', {
      class: 'bi-passages-ref bi-small bi-muted', 'aria-live': 'polite'
    }));
    return root;
  }

  function resultCard(hit) {
    var meta = el('div', { class: 'bi-passages-meta' }, [
      el('span', { class: 'bi-passages-kind bi-pill', text: hit.kind }),
      appendTextEl('strong', 'bi-passages-book-title', hit.bookTitle),
      hit.chapter ? appendTextEl('span', 'bi-passages-chapter', hit.chapter) : null,
      hit.page ? el('span', { class: 'bi-passages-page', text: 'p. ' + hit.page }) : null
    ]);

    var passage = el('p', { class: 'bi-passages-passage' });
    passage.appendChild(highlightFragment(hit.text, hit.terms));

    var why = el('p', { class: 'bi-passages-why bi-small' });
    appendText(why, 'Why this matched: ' + hit.explanation);

    var explainHost = el('div', {});
    var explainBtn = el('button', {
      class: 'bi-btn gemini bi-passages-explain', type: 'button', text: '✦ Explain with Gemini',
      'aria-label': 'Explain passage with Gemini for ' + pageRef(hit)
    });
    function runExplain() {
      var bridge = api();
      if (!bridge || typeof bridge.geminiExplain !== 'function' || !B.gemini) {
        if (B.gemini) B.gemini.renderExplainBox(explainHost, { error: new Error('Gemini explain bridge is unavailable.') });
        return;
      }
      explainBtn.disabled = true;
      B.gemini.renderExplainBox(explainHost, { loading: true });
      Promise.resolve(bridge.geminiExplain({
        type: 'passage',
        item: hit,
        text: hit.text,
        bookId: hit.bookId,
        bookTitle: hit.bookTitle
      })).then(function (r) {
        explainBtn.disabled = false;
        B.gemini.renderExplainBox(explainHost, { data: B.gemini.unwrap(r) }, function () { explainHost.innerHTML = ''; });
      }).catch(function (err) {
        explainBtn.disabled = false;
        B.gemini.renderExplainBox(explainHost, { error: err, retry: runExplain });
      });
    }
    explainBtn.addEventListener('click', runExplain);

    var footer = el('div', { class: 'bi-passages-card-foot' }, [
      hit.score !== null
        ? appendTextEl('span', 'bi-passages-score bi-small bi-muted', 'Index score: ' + hit.score.toFixed(2))
        : null,
      explainBtn,
      el('button', {
        class: 'bi-btn bi-passages-open', type: 'button', text: 'Open page',
        'aria-label': 'Open page for ' + pageRef(hit),
        onclick: function () { openPage(hit); }
      })
    ]);

    var card = el('article', { class: 'bi-passages-card' }, [
      meta, passage, why, footer, explainHost
    ]);
    card.setAttribute('aria-label', hit.bookTitle + (hit.chapter ? ', ' + hit.chapter : '') +
      (hit.page ? ', page ' + hit.page : ''));
    return el('li', { class: 'bi-passages-item' }, card);
  }

  function renderState() {
    var host = find('.bi-passages-results');
    if (!host) return;
    clear(host);
    setSearchBusy(state.mode === 'loading');

    if (state.mode === 'idle') {
      host.appendChild(el('div', { class: 'bi-passages-idle bi-card' }, [
        el('div', { class: 'bi-passages-idle-mark', 'aria-hidden': 'true', text: 'P' }),
        el('h3', { class: 'bi-passages-state-title', text: 'Ask your library a question' }),
        appendTextEl('p', 'bi-passages-state-text',
          'Deep Search reads passages that have already been indexed. Use the example question above or type your own query.'),
        el('button', {
          class: 'bi-btn bi-passages-try', type: 'button',
          text: 'Search the example question',
          onclick: function () { setQuery(EXAMPLE_QUERY); doSearch(); }
        })
      ]));
      return;
    }

    if (state.mode === 'loading') {
      host.appendChild(el('div', { class: 'bi-passages-loading bi-card', role: 'status' }, [
        el('span', { class: 'bi-passages-spinner', 'aria-hidden': 'true' }),
        el('h3', { class: 'bi-passages-state-title', text: 'Searching indexed passages...' }),
        appendTextEl('p', 'bi-passages-state-text', 'Query: ' + state.query)
      ]));
      return;
    }

    if (state.mode === 'error') {
      var errorBox = el('div', { class: 'bi-error bi-passages-error', role: 'alert' });
      appendText(errorBox, state.error);
      errorBox.appendChild(el('button', {
        class: 'bi-btn bi-passages-retry', type: 'button', text: 'Retry',
        onclick: doSearch
      }));
      host.appendChild(errorBox);
      return;
    }

    var visible = state.results.filter(matchesChapter);
    if (!visible.length) {
      var empty = el('div', { class: 'bi-passages-empty' }, [
        el('h3', { class: 'bi-passages-state-title', text: 'No matching passages' }),
        appendTextEl('p', 'bi-passages-state-text',
          state.results.length
            ? 'No results matched the current filters. Try clearing the chapter or book filter.'
            : 'Nothing was indexed for "' + state.query + '". Build a passage index above, then search again.')
      ]);
      empty.appendChild(el('button', {
        class: 'bi-btn bi-passages-clear', type: 'button', text: 'Clear filters',
        onclick: clearFilters
      }));
      host.appendChild(empty);
      return;
    }

    var summary = el('div', { class: 'bi-passages-summary' });
    appendText(summary, visible.length + ' result' + (visible.length === 1 ? '' : 's') +
      (state.total && state.total !== visible.length ? ' of ' + state.total + ' indexed matches' : '') +
      ' for "' + state.query + '"');
    host.appendChild(summary);
    var list = el('ol', { class: 'bi-passages-list' });
    visible.forEach(function (hit) { list.appendChild(resultCard(hit)); });
    host.appendChild(list);
  }

  /* ------------------------------------------------------------------ */
  /* Panel lifecycle                                                     */
  /* ------------------------------------------------------------------ */

  function render(container, ctx) {
    state.container = container;
    state.ctx = ctx || {};
    state.seq += 1;
    state.indexSeq += 1;
    state.jobsSeq += 1;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    stopPolling();
    state.results = [];
    state.total = 0;
    state.query = '';
    state.mode = 'idle';
    state.error = '';
    state.indexJobId = null;
    state.indexBookId = null;

    container.appendChild(buildShell());
    renderState();
    ensureSubscribed();

    return loadBooks().then(function (books) {
      if (!alive(container)) return;
      state.books = books;
      fillBookSelects();
      renderState();
    });
  }

  function activate() { ensureSubscribed(); }

  function deactivate() {
    state.seq += 1;
    state.indexSeq += 1;
    state.jobsSeq += 1;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    stopPolling();
    if (state.off) {
      try { state.off(); } catch (_) {}
      state.off = null;
    }
  }

  window.BookIntel.registerPanel({
    id: 'passages', title: 'Deep Search', order: 5, icon: 'P',
    render: render, activate: activate, deactivate: deactivate
  });
})();
