/* ============================================================================
   Reader-side text: the find bridge, selection geometry, and page warm-up.

   This is the renderer's half of Feature 3. It adds no text layer of its own:
   the document pane already lays pdf.js's glyphs over each canvas for selection,
   and a third copy would be a third answer to "which glyph is under the cursor".

   What it does add:

     * a bridge between the reader's existing find bar and the document index in
       the main process — the old implementation walked every page through
       pdf.js and remembered only page numbers, so it could jump to a match but
       never show one. Hits now arrive with their own boxes;
     * a selection bridge: the DOM gives a string, the engine gives that string's
       offsets, boxes, provenance (native or OCR) and confidence;
     * page warm-up, native text only, for the pages the reader is about to see;
     * an honest scanned-page path: an index cannot see a scan, so the bar says
       how many pages that is and OCRs them only when asked.

   Every IPC call is an envelope (`{ok, data}` / `{ok:false, code, message}`).
   Nothing here throws into the reader: a text failure means no marks, not a
   broken page.
   ========================================================================== */

(() => {
  const STORE_KEY = 'flipbook.textLayer';
  const PAGE_FALLBACK = (n) => document.querySelector(`.reader__stage .page[data-page="${n}"]`);

  const state = {
    bookId: null,
    openedFor: null,
    results: [],
    index: -1,
    query: '',
    scannedPages: 0,
    ocrBusy: false,
    enabled: localStorage.getItem(STORE_KEY) !== 'false',
    lastSelection: null,
    progress: null
  };

  const api = () => (window.flipbook && window.flipbook.text) || null;
  const toast = (msg, tone) => (window.UI && window.UI.toast ? window.UI.toast(msg, tone) : null);

  function pageNode(n) {
    if (window.Reader && window.Reader.pageElement) {
      const el = window.Reader.pageElement(n);
      if (el) return el;
    }
    return PAGE_FALLBACK(n);
  }

  // --------------------------------------------------------------- document --

  /** Open the engine's document for whatever the reader is showing. Lazy on
   *  purpose: a reader who only flips pages should never pay for text. */
  async function ensureOpen() {
    const bookId = window.Reader && window.Reader.bookId ? window.Reader.bookId : null;
    if (!bookId) return null;
    if (state.openedFor === bookId) return bookId;
    const text = api();
    if (!text) return null;
    const res = await text.open(bookId);
    if (!res || !res.ok) {
      state.openedFor = null;
      return null;
    }
    state.bookId = bookId;
    state.openedFor = bookId;
    return bookId;
  }

  // ------------------------------------------------------------- warm pages --

  let prefetchTimer = 0;
  /** Warm native text around the visible page. Native only: a prefetch must never
   *  buy OCR for a page nobody has asked about. */
  function schedulePrefetch(page) {
    if (!state.enabled && !state.query) return;
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(async () => {
      const text = api();
      const bookId = await ensureOpen();
      if (!text || !bookId) return;
      const pages = [page, page + 1, page - 1, page + 2].filter((n) => n > 0);
      // No result is inspected: the page will be extracted on demand if this
      // fails, so a prefetch failure is not a reader-visible event.
      await text.prefetch(bookId, pages, { current: page });
    }, 240);
  }

  // ---------------------------------------------------------------- find bar --

  let els = null;

  /** Bind the reader's own find bar (index.html #findBar) to the engine. The
   *  viewer wires the buttons; this owns the query path and the count. */
  function bindFind(nodes) {
    if (!nodes || !nodes.input || els) return;
    els = nodes;
    els.hint = document.createElement('span');
    els.hint.className = 'findbar__hint';
    els.hint.id = 'findHint';
    els.hint.hidden = true;
    els.scan = document.createElement('button');
    els.scan.className = 'findbar__scan';
    els.scan.type = 'button';
    els.scan.hidden = true;
    els.scan.addEventListener('click', () => void indexScans());
    const host = els.input.closest('.findbar') || els.input.parentNode;
    if (host) {
      host.appendChild(els.scan);
      host.appendChild(els.hint);
    }

    let timer = 0;
    els.input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => void runSearch(els.input.value), 240);
    });
    els.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!state.results.length || els.input.value.trim() !== state.query) void runSearch(els.input.value);
        else step(e.shiftKey ? -1 : 1);
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        els.input.blur();
        close();
        if (window.Find && window.Find.hide) window.Find.hide();
      }
    });
  }

  function open() {
    if (els && els.input) {
      els.input.focus({ preventScroll: true });
      els.input.select();
    }
    void ensureOpen();
    const current = window.Reader && window.Reader.page ? window.Reader.page() : 1;
    schedulePrefetch(current);
  }

  function close() {
    clearMarks();
    if (els) {
      setHint('');
      if (els.scan) els.scan.hidden = true;
    }
  }

  function setCount(text) {
    if (els && els.count) els.count.textContent = text;
  }

  function setHint(text) {
    if (!els || !els.hint) return;
    els.hint.textContent = text || '';
    els.hint.hidden = !text;
  }

  /** Flatten the engine's page hits into one ordered match list. */
  async function runSearch(query) {
    const text = api();
    const bookId = await ensureOpen();
    const q = String(query || '').trim();
    state.query = q;
    if (!text || !bookId) {
      setCount(q ? '—' : '');
      setHint(q ? 'Text is not available for this book yet.' : '');
      return { ok: false };
    }
    if (!q) {
      state.results = [];
      state.scannedPages = 0;
      clearMarks();
      setCount('');
      setHint('');
      if (els && els.scan) els.scan.hidden = true;
      return { ok: true, hits: 0 };
    }
    setCount('…');
    const res = await text.search(bookId, q, { limit: 150 });
    if (!res || !res.ok) {
      setCount('!');
      setHint((res && res.message) || 'The search could not run.');
      return res;
    }
    const data = res.data || {};
    const flat = [];
    for (const page of data.pages || []) {
      for (const match of page.matches || []) {
        flat.push({
          page: page.page,
          start: match.start,
          end: match.end,
          text: match.text,
          rects: match.rects || [],
          context: match.context || null,
          source: page.source,
          kind: page.kind
        });
      }
    }
    state.results = flat;
    state.scannedPages = data.scannedPages || 0;
    state.index = flat.length ? 0 : -1;
    setCount(flat.length ? `1 of ${flat.length}` : 'No matches');
    if (els && els.scan) {
      const needs = state.scannedPages;
      els.scan.hidden = !needs;
      els.scan.textContent = needs ? `OCR ${needs} scan${needs === 1 ? '' : 's'}` : '';
    }
    if (state.scannedPages) {
      setHint(`${state.scannedPages} scanned page${state.scannedPages === 1 ? ' is' : 's are'} not searchable until OCR runs.`);
    } else if (data.partial) {
      setHint('Still reading the rest of the book. Matches will fill in.');
      followIndex(bookId, q);
    } else {
      setHint('');
    }
    clearMarks();
    if (flat.length) await show(0);
    return { ok: true, hits: flat.length, scannedPages: state.scannedPages, partial: Boolean(data.partial) };
  }

  /**
   * Watch a background index build, then re-run the query.
   *
   * The find bar promised matches would fill in, so it has to notice when they
   * do. Polling the state is enough here: it is one cheap call, it stops as soon
   * as the query changes, and it costs nothing when the index was already warm.
   */
  let followTimer = 0;
  function followIndex(bookId, query) {
    clearTimeout(followTimer);
    const text = api();
    if (!text) return;
    let attempts = 0;
    const tick = async () => {
      attempts += 1;
      if (state.query !== query) return;
      const res = await text.indexState(bookId);
      const ready = res && res.ok && res.data && res.data.ready;
      if (ready || attempts > 14) {
        if (state.query === query) await runSearch(query);
        return;
      }
      followTimer = setTimeout(tick, 900);
    };
    followTimer = setTimeout(tick, 900);
  }

  function clampIndex(i) {
    const n = state.results.length;
    if (!n) return -1;
    return ((i % n) + n) % n;
  }

  function step(delta) {
    if (!state.results.length) {
      if (els && els.input && els.input.value.trim()) void runSearch(els.input.value);
      return Promise.resolve(null);
    }
    return show(clampIndex(state.index + delta));
  }

  /** Land on a match: navigate, draw every hit on that page, emphasise this one. */
  async function show(index) {
    const hit = state.results[index];
    if (!hit) return null;
    state.index = index;
    setCount(`${index + 1} of ${state.results.length}`);
    if (window.Reader && window.Reader.goToPageNumber) window.Reader.goToPageNumber(hit.page);
    // The flip lands asynchronously; two frames is enough for the page element to
    // exist, and the redraw on render covers whatever lands later.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    drawPage(hit.page);
    scrollToHit(hit.page);
    return hit;
  }

  // ----------------------------------------------------------------- marks ----

  function layerFor(page) {
    const host = pageNode(page);
    if (!host) return null;
    let layer = host.querySelector(':scope > .tx-hits');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'tx-hits';
      layer.dataset.page = String(page);
      host.appendChild(layer);
    }
    return layer;
  }

  function clearMarks() {
    for (const layer of document.querySelectorAll('.tx-hits')) layer.replaceChildren();
  }

  /** Paint one page's marks from engine geometry. Each rect is normalized page
   *  space, so nothing is measured here: zoom, DPI and rotation are already
   *  resolved by the extractor. */
  function drawPage(page) {
    const layer = layerFor(page);
    if (!layer) return 0;
    layer.replaceChildren();
    let drawn = 0;
    state.results.forEach((hit, index) => {
      if (hit.page !== page) return;
      for (const rect of hit.rects || []) {
        const mark = document.createElement('div');
        mark.className = index === state.index ? 'tx-hit tx-hit--active' : 'tx-hit';
        mark.style.left = `${rect.x * 100}%`;
        mark.style.top = `${rect.y * 100}%`;
        mark.style.width = `${rect.w * 100}%`;
        mark.style.height = `${rect.h * 100}%`;
        layer.appendChild(mark);
        drawn += 1;
      }
    });
    return drawn;
  }

  function scrollToHit(page) {
    const layer = layerFor(page);
    if (!layer) return;
    const mark = layer.querySelector('.tx-hit--active') || layer.querySelector('.tx-hit');
    if (!mark) return;
    const stage = document.getElementById('readerStage');
    if (!stage) return;
    const scrollable = stage.scrollHeight > stage.clientHeight + 4 || stage.scrollWidth > stage.clientWidth + 4;
    if (!scrollable) return;
    const box = mark.getBoundingClientRect();
    const host = stage.getBoundingClientRect();
    if (box.top >= host.top && box.bottom <= host.bottom) return;
    mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // ------------------------------------------------------------- selection ----

  /** The DOM selection's text and page, if it sits inside one of the pane's text
   *  layers. The engine turns that into offsets and boxes; nothing here guesses a
   *  position from a page ratio. */
  function selectionInfo() {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const text = String(sel.toString() || '').replace(/\s+/g, ' ').trim();
    if (!text.length) return null;
    let node = sel.getRangeAt(0).startContainer;
    let layer = null;
    while (node) {
      if (node.nodeType === 1 && node.classList && node.classList.contains('textLayer')) { layer = node; break; }
      node = node.parentNode;
    }
    if (!layer) return null;
    const pageEl = layer.closest('.page');
    const page = pageEl ? Number(pageEl.dataset.page) : null;
    return { text, page: Number.isFinite(page) ? page : null };
  }

  /**
   * The current selection, resolved through the engine.
   *
   * @returns {Promise<{text,page,start,end,rects,bounds,source,kind,confidence}|null>}
   *   `source` is 'native' or 'ocr' and `confidence` is null for native text —
   *   the reader (and any consumer) can always tell where words came from.
   */
  async function selection() {
    const info = selectionInfo();
    if (!info || !info.page) return null;
    const text = api();
    const bookId = await ensureOpen();
    if (!text || !bookId) return null;
    const res = await text.quote(bookId, { page: info.page, quote: info.text, ocr: 'never' });
    if (!res || !res.ok) return null;
    state.lastSelection = res.data;
    return res.data;
  }

  // ----------------------------------------------------------- honest scan ----

  /** OCR the scanned pages so they become searchable. Explicit, bounded and
   *  cancellable: the only path in the reader that spends OCR on pages the
   *  reader is not looking at. */
  async function indexScans() {
    if (state.ocrBusy) return { ok: false, reason: 'busy' };
    const text = api();
    const bookId = await ensureOpen();
    if (!text || !bookId) return { ok: false, reason: 'unavailable' };
    state.ocrBusy = true;
    if (els && els.scan) { els.scan.disabled = true; els.scan.textContent = 'Reading scans…'; }
    try {
      const analysis = await text.analyze(bookId, { limit: 24 });
      const pages = [];
      if (analysis && analysis.ok) {
        for (const page of analysis.data.pages || []) {
          if (page.kind === 'scanned' || page.kind === 'partial' || page.kind === 'hybrid') pages.push(page.page);
        }
      }
      if (!pages.length) {
        setHint('No scanned pages were found to read.');
        return { ok: true, pages: 0 };
      }
      const res = await text.indexPages(bookId, pages.slice(0, 24));
      if (!res || !res.ok) {
        setHint((res && res.message) || 'OCR could not run.');
        return res;
      }
      toast(`Read ${pages.length} page${pages.length === 1 ? '' : 's'} with OCR.`);
      await runSearch(state.query);
      return res;
    } finally {
      state.ocrBusy = false;
      if (els && els.scan) els.scan.disabled = false;
    }
  }

  // ------------------------------------------------------------- lifecycle --

  /** Called by the viewer when a page finishes rasterising. */
  function pageRendered(pageNumber, paneIndex) {
    if (typeof paneIndex === 'number' && window.Reader && typeof window.Reader.focusedPaneIndex === 'function'
      && paneIndex !== window.Reader.focusedPaneIndex()) return;
    if (state.results.length && state.results.some((h) => h.page === pageNumber)) drawPage(pageNumber);
    schedulePrefetch(pageNumber);
  }

  /** Called when the focused pane changes: marks belong to the pane in front. */
  function onFocusChange() {
    if (!state.results.length) return;
    const current = window.Reader && window.Reader.page ? window.Reader.page() : null;
    clearMarks();
    if (current) drawPage(current);
  }

  /** A different book is in front, or none. */
  async function onBookChange(bookId) {
    const text = api();
    if (state.bookId && state.bookId !== bookId && text) {
      try { await text.close(state.bookId); } catch (err) { /* already closed */ }
    }
    state.bookId = null;
    state.openedFor = null;
    state.results = [];
    state.query = '';
    state.index = -1;
    state.scannedPages = 0;
    clearMarks();
    if (els) setCount('');
    if (bookId) void ensureOpen();
  }

  // ---------------------------------------------------------------- global --

  if (window.flipbook && typeof window.flipbook.text === 'object') {
    window.flipbook.text.onProgress((payload) => { state.progress = payload; });
  }

  window.TextSelect = {
    bindFind,
    open,
    close,
    find: (query) => runSearch(query),
    step,
    selection,
    selectionInfo,
    indexScans,
    onBookChange,
    pageRendered,
    onFocusChange,
    analyze: async () => {
      const text = api();
      const bookId = await ensureOpen();
      if (!text || !bookId) return null;
      const res = await text.analyze(bookId, { limit: 24 });
      return res && res.ok ? res.data : null;
    },
    summary: async () => {
      const text = api();
      const bookId = await ensureOpen();
      if (!text || !bookId) return null;
      const res = await text.summary(bookId);
      return res && res.ok ? res.data : null;
    },
    ocrStatus: async () => {
      const text = api();
      if (!text) return null;
      const res = await text.ocrStatus();
      return res && res.ok ? res.data : null;
    },
    stats: async () => {
      const text = api();
      if (!text) return null;
      const res = await text.stats();
      return res && res.ok ? res.data : null;
    },
    /** Geometry for an explicit range, for consumers outside the reader. */
    rects: async (bookId, page, start, end, opts) => {
      const text = api();
      if (!text) return null;
      const res = await text.select(bookId, { page, start, end, ...(opts || {}) });
      return res && res.ok ? res.data : null;
    },
    prefetch: async (pages) => {
      const text = api();
      const bookId = await ensureOpen();
      if (!text || !bookId) return null;
      const res = await text.prefetch(bookId, pages);
      return res && res.ok ? res.data : null;
    },
    get results() { return state.results.slice(); },
    get active() { return state.results[state.index] || null; },
    get lastSelection() { return state.lastSelection; },
    get query() { return state.query; }
  };

  // The viewer calls these on render and focus changes.
  window.TextLayer = { pageRendered, onFocusChange };
})();
