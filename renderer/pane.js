/* ============================================================================
   Document pane — one independently stateful document surface.

   A pane owns its own pdf.js document, its own scroll position, zoom, current
   page, search matches, selection and annotations. Nothing is shared with the
   other pane except the book row it was opened from and the *progress values*
   it publishes, which is what makes every state reset bug impossible: there is
   no module-level state to reset.

   Rendering is virtualised. Page shells exist for the whole document (so the
   scrollbar and normalized progress are honest from the start), but canvases
   are only rasterised near the viewport and are released again when they fall
   far behind it. That bound is the memory guarantee: a 2,000-page document
   never holds 2,000 bitmaps.
   ========================================================================== */
(() => {
  'use strict';

  const DPR = Math.max(1, Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));
  const RENDER_AHEAD_PX = 900;
  const LIVE_PAGE_WINDOW = 12; // pages allowed to keep a raster around the reader
  const MAX_CANVAS_PIXELS = 12e6;
  const MIN_ZOOM = 40;
  const MAX_ZOOM = 400;
  const SAVE_DEBOUNCE_MS = 900;

  let seq = 0;

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  function isReducedMotion() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function copyText(text) {
    if (!text) return Promise.resolve(false);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  function create(opts) {
    const options = opts || {};
    const id = options.id || `pane-${++seq}`;
    const host = options.host;
    if (!host) throw new Error('pane needs a host element');

    const listeners = { state: [], selection: [], loaded: [], error: [], active: [], progress: [] };

    const state = {
      id,
      bookId: null,
      book: null,
      title: '',
      total: 0,
      page: 1,
      zoom: 100,
      fit: 'width', // 'width' | 'page' | 'free'
      progress: 0,
      query: '',
      matches: [],
      matchCursor: -1,
      status: 'empty', // empty | loading | ready | error
      error: null,
      annotations: [],
      selection: null,
      active: false
    };

    let PDF = null;
    let pages = [];
    let pageAspect = 1 / 1.4;
    let observer = null;
    let scrollRaf = 0;
    let resizeTimer = 0;
    let saveTimer = 0;
    let rerenderTimer = 0;
    let searchToken = 0;
    let remoteStreamId = null;
    let destroyed = false;
    let sessionStartedAt = null;
    let lastSavedPage = null;
    let textCache = new Map();
    let textsPromise = null;
    let pendingRestore = null;

    // ------------------------------- chrome --------------------------------

    host.classList.add('pane');
    host.dataset.pane = id;
    host.replaceChildren();

    const scroller = node('div', 'pane__scroll');
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', 'Document panel');

    const pagesEl = node('div', 'pane__pages');
    scroller.appendChild(pagesEl);

    const empty = node('div', 'pane__empty');
    empty.hidden = true;

    const searchBar = node('div', 'pane__searchbar');
    searchBar.hidden = true;
    const searchInput = node('input', 'pane__searchinput');
    searchInput.type = 'search';
    searchInput.placeholder = 'Search this document';
    searchInput.setAttribute('aria-label', 'Search this document');
    const searchCount = node('span', 'pane__searchcount', '');
    const searchPrev = node('button', 'iconbtn iconbtn--xs', '');
    searchPrev.type = 'button';
    searchPrev.title = 'Previous match';
    searchPrev.setAttribute('aria-label', 'Previous match');
    searchPrev.innerHTML = '<span data-icon="chevron-up"></span>';
    const searchNext = node('button', 'iconbtn iconbtn--xs', '');
    searchNext.type = 'button';
    searchNext.title = 'Next match';
    searchNext.setAttribute('aria-label', 'Next match');
    searchNext.innerHTML = '<span data-icon="chevron-down"></span>';
    const searchClose = node('button', 'iconbtn iconbtn--xs', '');
    searchClose.type = 'button';
    searchClose.title = 'Close search';
    searchClose.setAttribute('aria-label', 'Close search');
    searchClose.innerHTML = '<span data-icon="xmark"></span>';
    searchBar.append(searchInput, searchCount, searchPrev, searchNext, searchClose);

    const floaters = node('div', 'pane__float');
    // `act` is both a test hook and a label for what the button does; naming the
    // action once keeps the DOM and the tests speaking the same language.
    const mkBtn = (icon, title, act) => {
      const b = node('button', 'iconbtn iconbtn--xs');
      b.type = 'button';
      b.title = title;
      b.dataset.act = act;
      b.setAttribute('aria-label', title);
      b.innerHTML = `<span data-icon="${icon}"></span>`;
      return b;
    };
    const prevBtn = mkBtn('chevron-left', 'Previous page', 'prev');
    const pageWrap = node('div', 'pane__pagebox');
    const pageInput = node('input', 'pane__pageinput');
    pageInput.type = 'text';
    pageInput.inputMode = 'numeric';
    pageInput.setAttribute('aria-label', 'Page number');
    const pageTotal = node('span', 'pane__pagetotal', '/ 0');
    pageWrap.append(pageInput, pageTotal);
    const nextBtn = mkBtn('chevron-right', 'Next page', 'next');
    const zoomOut = mkBtn('textformat', 'Zoom out', 'zoom-out');
    zoomOut.textContent = '−';
    const zoomLabel = node('span', 'pane__zoomlabel', '100%');
    zoomLabel.title = 'Reset to fit width';
    const zoomIn = mkBtn('textformat', 'Zoom in', 'zoom-in');
    zoomIn.textContent = '+';
    const fitWidthBtn = mkBtn('expand', 'Fit width', 'fit-width');
    fitWidthBtn.innerHTML = '<span class="pane__glyph">↔</span>';
    const fitPageBtn = mkBtn('expand', 'Fit page', 'fit-page');
    fitPageBtn.innerHTML = '<span class="pane__glyph">⤢</span>';
    const searchBtn = mkBtn('search', 'Search in this document', 'search');
    const maximizeBtn = mkBtn('grid', 'Maximize panel', 'maximize');
    maximizeBtn.innerHTML = '<span class="pane__glyph">⛶</span>';
    const closeBtn = mkBtn('xmark', 'Close panel', 'close');
    const replaceBtn = mkBtn('refresh', 'Replace document', 'replace');
    replaceBtn.innerHTML = '<span class="pane__glyph">⇄</span>';
    floaters.append(
      prevBtn,
      pageWrap,
      nextBtn,
      node('span', 'pane__divider'),
      zoomOut,
      zoomLabel,
      zoomIn,
      fitWidthBtn,
      fitPageBtn,
      node('span', 'pane__divider'),
      searchBtn,
      maximizeBtn,
      replaceBtn,
      closeBtn
    );

    const statusEl = node('div', 'pane__status');
    const selBar = node('div', 'pane__selbar');
    selBar.hidden = true;

    host.append(scroller, empty, searchBar, floaters, statusEl, selBar);

    // ------------------------------- events --------------------------------

    function on(evt, fn) {
      if (!listeners[evt]) listeners[evt] = [];
      listeners[evt].push(fn);
      return () => {
        listeners[evt] = listeners[evt].filter((f) => f !== fn);
      };
    }

    function emit(evt, payload) {
      for (const fn of listeners[evt] || []) {
        try {
          fn(payload);
        } catch (err) {
          /* a listener must not break the pane */
        }
      }
    }

    function emitState() {
      emit('state', snapshot());
    }

    function snapshot() {
      return {
        id,
        bookId: state.bookId,
        title: state.title,
        total: state.total,
        page: state.page,
        zoom: state.zoom,
        fit: state.fit,
        progress: state.progress,
        query: state.query,
        matches: state.matches.length,
        matchCursor: state.matchCursor,
        status: state.status,
        active: state.active,
        selection: state.selection
      };
    }

    // ------------------------------ rendering ------------------------------

    function sizeForPage(vp1) {
      const width = scroller.clientWidth || 600;
      const height = scroller.clientHeight || 700;
      const zoom = state.zoom / 100;
      const aspect = vp1.height / Math.max(1, vp1.width);

      if (state.fit === 'page') {
        const byHeight = Math.max(160, (height - 32) * zoom);
        const byWidth = Math.max(160, (width - 32) * zoom);
        const w = Math.min(byWidth, byHeight / aspect);
        return { cssWidth: w, cssHeight: w * aspect };
      }
      // width (and free zoom) both measure from the panel width, which is what
      // "fit width, then zoom" means to a reader.
      const w = Math.max(160, (width - 40) * zoom);
      return { cssWidth: w, cssHeight: w * aspect };
    }

    async function renderPage(index, force) {
      const entry = pages[index];
      if (!entry || !PDF || destroyed) return;
      if (entry.rendering) return;
      if (entry.rendered && !force) return;

      entry.rendering = true;
      const token = entry.token;

      try {
        const pg = await PDF.getPage(index + 1);
        if (destroyed || token !== entry.token) {
          entry.rendering = false;
          return;
        }
        const vp1 = pg.getViewport({ scale: 1 });
        const box = sizeForPage(vp1);

        // CSS box first: the shell may have been sized from page 1, and pages
        // in a scanned document are not always the same shape.
        entry.paper.style.width = `${Math.round(box.cssWidth)}px`;
        entry.paper.style.height = `${Math.round(box.cssHeight)}px`;
        entry.aspect = vp1.height / vp1.width;

        let scale = (box.cssWidth * DPR) / Math.max(1, vp1.width);
        // Bound the bitmap: a 400% zoom on a tabloid page is 100+ megapixels,
        // which is a crash, not a feature.
        const px = vp1.width * vp1.height * scale * scale;
        if (px > MAX_CANVAS_PIXELS) scale *= Math.sqrt(MAX_CANVAS_PIXELS / px);
        scale = Math.max(0.15, Math.min(4, scale));

        const vp = pg.getViewport({ scale });
        const canvas = entry.canvas;
        if (canvas.width !== Math.round(vp.width) || canvas.height !== Math.round(vp.height)) {
          canvas.width = Math.round(vp.width);
          canvas.height = Math.round(vp.height);
        }
        const ctx = canvas.getContext('2d', { alpha: false });
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await pg.render({ canvasContext: ctx, viewport: vp }).promise;
        if (destroyed || token !== entry.token) {
          entry.rendering = false;
          return;
        }

        entry.rendered = true;
        entry.scale = scale;
        entry.shell.classList.add('is-rendered');

        await buildTextLayer(entry, pg, box.cssWidth);
        paintAnnotations(entry);

        // The canvas the reader sees is a CSS-scaled bitmap; the text layer is
        // built at the same CSS size so selection boxes line up at any zoom.
        pg.cleanup();
      } catch (err) {
        entry.shell.classList.add('is-failed');
      } finally {
        entry.rendering = false;
      }
    }

    async function buildTextLayer(entry, pg, cssWidth) {
      if (!entry.textLayer) return;
      const vp1 = pg.getViewport({ scale: 1 });
      const cssScale = cssWidth / Math.max(1, vp1.width);
      const vp = pg.getViewport({ scale: cssScale });
      entry.textLayer.replaceChildren();
      entry.textLayer.style.width = `${Math.round(vp.width)}px`;
      entry.textLayer.style.height = `${Math.round(vp.height)}px`;
      // pdf.js sizes text spans with calc(var(--scale-factor) * Npx); without the
      // variable the layer renders at the wrong size and the browser warns.
      entry.textLayer.style.setProperty('--scale-factor', String(cssScale));
      try {
        const textContent = await pg.getTextContent({ includeMarkedContent: false });
        if (!window.pdfjsLib || typeof window.pdfjsLib.renderTextLayer !== 'function') return;
        const textDivs = [];
        const task = window.pdfjsLib.renderTextLayer({
          textContent,
          container: entry.textLayer,
          viewport: vp,
          textDivs,
          enhanceTextSelection: true
        });
        if (task && task.promise) await task.promise;
        entry.textDivs = textDivs;
      } catch (_) {
        /* a page with no text simply has no selectable layer */
      }
    }

    function releasePage(index, keepShell) {
      const entry = pages[index];
      if (!entry || !entry.rendered) return;
      entry.rendered = false;
      entry.scale = 0;
      entry.canvas.width = 1;
      entry.canvas.height = 1;
      entry.shell.classList.remove('is-rendered');
      if (!keepShell) {
        entry.textLayer.replaceChildren();
        entry.textDivs = [];
        entry.searchLayer.replaceChildren();
        entry.annoLayer.replaceChildren();
      }
    }

    /** Release canvases that fell out of the reading window. */
    function evictFarPages() {
      if (pages.length <= LIVE_PAGE_WINDOW + 2) return;
      const centre = state.page - 1;
      for (let i = 0; i < pages.length; i++) {
        if (Math.abs(i - centre) <= LIVE_PAGE_WINDOW) continue;
        releasePage(i, true);
      }
    }

    function buildShells() {
      pagesEl.replaceChildren();
      pages = [];
      for (let i = 0; i < state.total; i++) {
        const shell = node('div', 'wspage');
        shell.dataset.page = String(i + 1);
        shell.style.setProperty('--wspage-aspect', String(pageAspect));

        const paper = node('div', 'wspage__paper');
        const canvas = node('canvas', 'wspage__canvas');
        const textLayer = node('div', 'textLayer wspage__text');
        const searchLayer = node('div', 'wspage__hits');
        const annoLayer = node('div', 'wspage__annos');
        paper.append(canvas, textLayer, searchLayer, annoLayer);

        const badge = node('span', 'wspage__number', String(i + 1));
        shell.append(paper, badge);
        pagesEl.appendChild(shell);

        pages.push({
          index: i,
          shell,
          paper,
          canvas,
          textLayer,
          searchLayer,
          annoLayer,
          textDivs: [],
          rendered: false,
          rendering: false,
          scale: 0,
          aspect: pageAspect,
          token: 0
        });
      }
    }

    function observePages() {
      if (observer) observer.disconnect();
      if (typeof IntersectionObserver !== 'function') {
        // No observer (very old runtime): render what is visible and let
        // scrolling trigger a re-check through the same code path.
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (!e.isIntersecting) continue;
            const i = Number(e.target.dataset.index);
            if (Number.isInteger(i)) void renderPage(i);
          }
        },
        { root: scroller, rootMargin: `${RENDER_AHEAD_PX}px 0px` }
      );
      // Observe shells, not papers: a paper inside a zero-height shell is never
      // intersecting, and the shell is the stable box we control.
      pages.forEach((p, i) => {
        p.shell.dataset.index = String(i);
        observer.observe(p.shell);
      });
    }

    /** Render what is on screen without waiting for the observer to fire. */
    async function renderVisible() {
      if (!pages.length) return;
      const top = scroller.scrollTop;
      const bottom = top + scroller.clientHeight;
      for (let i = 0; i < pages.length; i++) {
        const p = pages[i];
        const y = p.shell.offsetTop;
        const h = p.shell.offsetHeight || 1;
        if (y + h < top - RENDER_AHEAD_PX) continue;
        if (y > bottom + RENDER_AHEAD_PX) break;
        if (!p.rendered && !p.rendering) await renderPage(i);
      }
      evictFarPages();
    }

    // --------------------------- scroll + progress -------------------------

    function updateFromScroll() {
      if (!pages.length || !PDF) {
        state.progress = 0;
        return;
      }
      const scrollable = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      state.progress = clamp(scroller.scrollTop / scrollable, 0, 1);

      // Current page = the page occupying the most of the viewport.
      const mid = scroller.scrollTop + scroller.clientHeight * 0.35;
      let page = state.page;
      for (let i = 0; i < pages.length; i++) {
        const top = pages[i].shell.offsetTop;
        const bottom = top + pages[i].shell.offsetHeight;
        if (mid >= top && mid < bottom) {
          page = i + 1;
          break;
        }
        if (top > mid) break;
      }
      if (page !== state.page) {
        state.page = page;
        queueProgressSave(page);
        emitState();
      }
      // Progress is published on every settled scroll frame, not only on a page
      // change: proportional synchronization needs the continuous value, and a
      // follower that only hears about whole pages would lurch.
      emit('progress', { id, page: state.page, total: state.total, progress: state.progress });
      syncChrome();
    }

    scroller.addEventListener(
      'scroll',
      () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          updateFromScroll();
        });
      },
      { passive: true }
    );

    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!PDF) return;
        if (state.fit === 'page') relayout();
        else syncChrome();
      }, 180);
    });

    // ------------------------------- chrome --------------------------------

    function syncChrome() {
      pageInput.value = String(state.page || 1);
      pageTotal.textContent = `/ ${state.total || 0}`;
      zoomLabel.textContent = `${Math.round(state.zoom)}%`;
      fitWidthBtn.classList.toggle('is-active', state.fit === 'width');
      fitPageBtn.classList.toggle('is-active', state.fit === 'page');
      statusEl.textContent = state.total ? `${state.page} / ${state.total}` : '';
      statusEl.hidden = state.status !== 'ready';
      empty.hidden = state.status === 'ready' && !!state.bookId;
      if (state.status === 'loading') {
        empty.hidden = true;
      }
      host.classList.toggle('is-ready', state.status === 'ready');
      host.classList.toggle('is-loading', state.status === 'loading');
      host.classList.toggle('is-active', state.active);
    }

    function showEmpty() {
      empty.replaceChildren();
      if (state.status === 'error') {
        const t = node('div', 'pane__empty-title', 'This document could not be opened');
        const d = node('div', 'pane__empty-desc', state.error || 'The file is not readable.');
        const retry = node('button', 'btn btn--sm', 'Try again');
        retry.type = 'button';
        retry.addEventListener('click', () => {
          if (state.bookId) load(state.bookId);
        });
        empty.append(t, d, retry);
      } else {
        const t = node('div', 'pane__empty-title', 'No document in this panel');
        const d = node('div', 'pane__empty-desc', 'Choose a book to start a second view, or drag a tab here.');
        const pick = node('button', 'btn btn--primary btn--sm', 'Choose a document…');
        pick.type = 'button';
        pick.addEventListener('click', () => emit('active', { id, requestPicker: true }));
        empty.append(t, d, pick);
      }
      empty.hidden = state.status === 'ready';
    }

    // ------------------------------- loading -------------------------------

    async function load(bookId) {
      if (destroyed) return false;
      const previousStream = remoteStreamId;
      await teardownDocument();

      state.bookId = bookId;
      state.status = 'loading';
      state.error = null;
      state.title = '';
      state.total = 0;
      state.page = 1;
      state.progress = 0;
      state.query = '';
      state.matches = [];
      state.matchCursor = -1;
      textCache = new Map();
      textsPromise = null;
      sessionStartedAt = new Date().toISOString();
      lastSavedPage = null;
      syncChrome();
      emitState();

      if (previousStream != null) {
        window.flipbook.closeStream(previousStream).catch(() => {});
      }

      try {
        const book = await window.flipbook.openBook(bookId);
        if (!book) throw new Error('Book not found');
        state.book = book;
        state.title = book.title || 'Untitled';
        host.dataset.bookId = String(bookId);

        const via = book.readVia || (book.source === 'remote' ? 'stream' : 'local');
        let docSource;
        if (via === 'stream') {
          docSource = await rangeSource(book);
        } else {
          const buf = await window.flipbook.readFile(bookId);
          docSource = { data: buf };
        }

        PDF = await window.pdfjsLib.getDocument(docSource).promise;
        if (destroyed) return false;

        state.total = PDF.numPages;
        const pg1 = await PDF.getPage(1);
        const vp1 = pg1.getViewport({ scale: 1 });
        pageAspect = vp1.height / Math.max(1, vp1.width);

        buildShells();
        observePages();
        state.status = 'ready';
        syncChrome();
        await renderVisible();

        const restore = pendingRestore || { page: book.resumePage || book.lastPage || 1 };
        pendingRestore = null;
        if (restore.page) goToPage(restore.page, { silent: true });
        if (restore.zoom) setZoom(restore.zoom, { silent: true });
        if (restore.scroll != null && !restore.page && !restore.query) setProgress(restore.scroll, { silent: true });
        if (restore.query) void runSearch(restore.query);

        void loadAnnotations(bookId);
        await renderVisible();
        updateFromScroll();
        emit('loaded', snapshot());
        emitState();
        return true;
      } catch (err) {
        if (destroyed) return false;
        state.status = 'error';
        state.error = err && err.message ? err.message : String(err);
        state.title = state.title || 'Unreadable document';
        showEmpty();
        syncChrome();
        emit('error', { id, error: state.error });
        emitState();
        return false;
      }
    }

    /** Range-backed source for a cloud book; bytes are fetched per window. */
    async function rangeSource(book) {
      const info = await window.flipbook.openStream(book.id);
      remoteStreamId = book.id;
      const transport = new window.pdfjsLib.PDFDataRangeTransport(info.length, null, false, info.fileName);
      transport.requestDataRange = async (begin, end) => {
        try {
          const bytes = await window.flipbook.readStreamRange(book.id, begin, end);
          transport.onDataRange(begin, bytes);
        } catch (err) {
          transport.onDataRange(begin, new Uint8Array(0));
        }
      };
      return {
        range: transport,
        length: info.length,
        disableRange: false,
        disableStream: false,
        rangeChunkSize: 524288
      };
    }

    async function teardownDocument() {
      clearTimeout(saveTimer);
      saveTimer = 0;
      flushProgressSave();
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      for (const p of pages) p.token += 1;
      pages = [];
      pagesEl.replaceChildren();
      const doc = PDF;
      PDF = null;
      if (doc && doc.destroy) {
        try {
          const p = doc.destroy();
          if (p && p.catch) p.catch(() => {});
        } catch (_) {}
      }
      if (remoteStreamId != null) {
        const stream = remoteStreamId;
        remoteStreamId = null;
        try {
          await window.flipbook.closeStream(stream);
        } catch (_) {}
      }
    }

    // ------------------------------ navigation -----------------------------

    function goToPage(pageNumber, opts = {}) {
      const n = clamp(Math.round(Number(pageNumber) || 1), 1, Math.max(1, state.total));
      const entry = pages[n - 1];
      state.page = n;
      if (entry) {
        const top = Math.max(0, entry.shell.offsetTop - 12);
        if (opts.silent) scroller.scrollTop = top;
        else scroller.scrollTo({ top, behavior: isReducedMotion() ? 'auto' : 'smooth' });
      }
      queueProgressSave(n);
      syncChrome();
      emit('progress', { id, page: n, total: state.total, progress: state.progress });
      emitState();
      void renderVisible();
    }

    function setProgress(progress, opts = {}) {
      const p = clamp(Number(progress) || 0, 0, 1);
      const scrollable = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
      const top = p * scrollable;
      if (opts.smooth === false || opts.silent) scroller.scrollTop = top;
      else scroller.scrollTo({ top, behavior: isReducedMotion() ? 'auto' : 'smooth' });
      state.progress = p;
      void renderVisible();
    }

    function relayout() {
      if (!PDF) return;
      for (const p of pages) {
        if (p.rendered) {
          p.token += 1;
          releasePage(p.index, false);
        }
      }
      syncChrome();
      void renderVisible();
    }

    function setZoom(pct, opts = {}) {
      const next = clamp(Math.round(Number(pct) || 100), MIN_ZOOM, MAX_ZOOM);
      if (next === state.zoom && !opts.force) return;
      const anchor = state.total ? state.page : 1;
      state.zoom = next;
      state.fit = opts.fit || (next === 100 ? 'width' : 'free');
      syncChrome();
      clearTimeout(rerenderTimer);
      rerenderTimer = setTimeout(() => {
        relayout();
        goToPage(anchor, { silent: true });
      }, 60);
      emit('progress', { id, page: state.page, total: state.total, progress: state.progress });
      emitState();
    }

    function fitMode(mode) {
      state.fit = mode;
      state.zoom = 100;
      syncChrome();
      relayout();
      goToPage(state.page, { silent: true });
      emitState();
    }

    // -------------------------------- search -------------------------------

    async function pageText(pageNumber) {
      if (textCache.has(pageNumber)) return textCache.get(pageNumber);
      if (!PDF) return '';
      try {
        const pg = await PDF.getPage(pageNumber);
        const tc = await pg.getTextContent({ includeMarkedContent: false });
        const text = (tc.items || [])
          .map((it) => (it.str ? it.str : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        textCache.set(pageNumber, text);
        return text;
      } catch (_) {
        textCache.set(pageNumber, '');
        return '';
      }
    }

    /** Whole-document text, cached. Used by the comparison panel. */
    async function texts() {
      if (textsPromise) return textsPromise;
      textsPromise = (async () => {
        const out = [];
        for (let i = 1; i <= state.total; i++) {
          if (destroyed) break;
          out.push(await pageText(i));
          // Yield between pages so a 500-page extraction cannot lock the window.
          if (i % 8 === 0) await new Promise((r) => setTimeout(r, 0));
        }
        return out;
      })();
      return textsPromise;
    }

    function paintHits(entry, query) {
      entry.searchLayer.replaceChildren();
      if (!query) return;
      const q = String(query).toLowerCase().trim();
      const tokens = q.split(/\s+/).filter((t) => t.length > 1);
      // Item-level boxes: a text item is the smallest unit pdf.js exposes with a
      // reliable transform, so a highlight is drawn over the words that carry
      // the match rather than over an invented glyph range. A multi-word query
      // is often split across items, so when no single item holds the phrase the
      // box falls back to the items that hold its longest token — which is
      // where the phrase actually is.
      const spans = Array.from(entry.textLayer.querySelectorAll('span'));
      const painted = [];
      for (const span of spans) {
        const text = (span.textContent || '').toLowerCase();
        if (!text.trim()) continue;
        if (text.includes(q)) painted.push(span);
      }
      if (!painted.length && tokens.length) {
        const longest = tokens.slice().sort((a, b) => b.length - a.length)[0];
        for (const span of spans) {
          const text = (span.textContent || '').toLowerCase();
          if (text.includes(longest)) painted.push(span);
        }
      }

      const hostRect = entry.textLayer.getBoundingClientRect();
      let hits = 0;
      for (const span of painted) {
        const rect = span.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const mark = node('span', 'wspage__hit');
        mark.style.left = `${((rect.left - hostRect.left) / Math.max(1, hostRect.width)) * 100}%`;
        mark.style.top = `${((rect.top - hostRect.top) / Math.max(1, hostRect.height)) * 100}%`;
        mark.style.width = `${(rect.width / Math.max(1, hostRect.width)) * 100}%`;
        mark.style.height = `${(rect.height / Math.max(1, hostRect.height)) * 100}%`;
        entry.searchLayer.appendChild(mark);
        if (++hits >= 200) break;
      }
    }

    async function runSearch(query) {
      const q = String(query || '').trim();
      state.query = q;
      state.matches = [];
      state.matchCursor = -1;
      searchCount.textContent = q ? '…' : '';
      for (const p of pages) p.searchLayer.replaceChildren();
      if (!q || !PDF) {
        syncChrome();
        emitState();
        return [];
      }

      const token = ++searchToken;
      const matches = [];
      for (let i = 1; i <= state.total; i++) {
        const text = await pageText(i);
        if (token !== searchToken || destroyed) return [];
        const hay = text.toLowerCase();
        let at = hay.indexOf(q.toLowerCase());
        let count = 0;
        while (at >= 0 && count < 200) {
          count++;
          at = hay.indexOf(q.toLowerCase(), at + q.length);
        }
        if (count) matches.push({ page: i, count });
      }

      state.matches = matches;
      state.matchCursor = matches.length ? 0 : -1;
      searchCount.textContent = matches.length
        ? `${matches.length} page${matches.length === 1 ? '' : 's'}`
        : 'No matches';
      if (matches.length) {
        goToPage(matches[0].page, { silent: false });
        paintPageHits(matches[0].page);
      }
      syncChrome();
      emitState();
      return matches;
    }

    async function paintPageHits(pageNumber) {
      const entry = pages[pageNumber - 1];
      if (!entry) return;
      if (!entry.rendered) await renderPage(pageNumber - 1);
      paintHits(entry, state.query);
    }

    function stepMatch(dir) {
      if (!state.matches.length) return;
      state.matchCursor = (state.matchCursor + dir + state.matches.length) % state.matches.length;
      const m = state.matches[state.matchCursor];
      searchCount.textContent = `${state.matchCursor + 1} of ${state.matches.length}`;
      goToPage(m.page);
      void paintPageHits(m.page);
      emitState();
    }

    function openSearch() {
      searchBar.hidden = false;
      searchInput.focus();
      searchInput.select();
    }

    function closeSearch() {
      searchBar.hidden = true;
      state.query = '';
      state.matches = [];
      state.matchCursor = -1;
      searchCount.textContent = '';
      for (const p of pages) p.searchLayer.replaceChildren();
      emitState();
    }

    // ----------------------------- annotations -----------------------------

    async function loadAnnotations(bookId) {
      if (!bookId) return;
      try {
        const list = (await window.flipbook.annotations.load(bookId)) || [];
        state.annotations = Array.isArray(list) ? list : [];
      } catch (_) {
        state.annotations = [];
      }
      for (const entry of pages) paintAnnotations(entry);
    }

    function paintAnnotations(entry) {
      entry.annoLayer.replaceChildren();
      for (const a of state.annotations) {
        if (Number(a.page) !== entry.index + 1) continue;
        const rects = (a.data && a.data.rects) || [];
        const color = (a.data && a.data.color) || '#ffd60a';
        for (const r of rects) {
          const d = node('div', `wspage__anno wspage__anno--${a.type || 'highlight'}`);
          d.style.left = `${clamp(r.x, 0, 1) * 100}%`;
          d.style.top = `${clamp(r.y, 0, 1) * 100}%`;
          d.style.width = `${clamp(r.w, 0, 1) * 100}%`;
          d.style.height = `${clamp(r.h, 0, 1) * 100}%`;
          d.style.setProperty('--anno-color', color);
          d.title = `${a.type || 'highlight'}${a.note ? ': ' + a.note : ''}`;
          entry.annoLayer.appendChild(d);
        }
      }
    }

    async function addHighlightFromSelection() {
      const sel = state.selection;
      if (!sel || !state.bookId) return false;
      const entry = pages[(sel.page || 1) - 1];
      if (!entry) return false;
      const hostRect = entry.textLayer.getBoundingClientRect();
      if (!hostRect.width) return false;
      const rects = sel.rects.map((r) => ({
        x: clamp((r.left - hostRect.left) / hostRect.width, 0, 1),
        y: clamp((r.top - hostRect.top) / hostRect.height, 0, 1),
        w: clamp(r.width / hostRect.width, 0, 1),
        h: clamp(r.height / hostRect.height, 0, 1)
      }));
      const anno = {
        id: `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        page: sel.page,
        type: 'highlight',
        data: { rects, color: '#ffd60a' },
        note: sel.text.slice(0, 280),
        createdAt: new Date().toISOString()
      };
      state.annotations.push(anno);
      paintAnnotations(entry);
      try {
        await window.flipbook.annotations.save(state.bookId, state.annotations);
        return true;
      } catch (err) {
        return false;
      }
    }

    // ------------------------------ selection ------------------------------

    function describeSelection() {
      const sel = window.getSelection ? window.getSelection() : null;
      if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
      const text = String(sel.toString() || '').replace(/\s+/g, ' ').trim();
      if (text.length < 2) return null;
      const range = sel.getRangeAt(0);
      if (!host.contains(range.commonAncestorContainer)) return null;

      // Page = the page shell that holds the start of the selection.
      let n = range.startContainer;
      while (n && n !== host) {
        if (n.nodeType === 1 && n.classList && n.classList.contains('wspage')) {
          const page = Number(n.dataset.page);
          const rects = Array.from(range.getClientRects())
            .filter((r) => r.width > 1 && r.height > 1)
            .slice(0, 60)
            .map((r) => ({ left: r.left, top: r.top, width: r.width, height: r.height }));
          return { text, page: Number.isFinite(page) ? page : 1, rects };
        }
        n = n.parentNode;
      }
      return null;
    }

    function showSelectionBar(sel) {
      state.selection = sel;
      if (!sel) {
        selBar.hidden = true;
        emit('selection', { id, selection: null });
        return;
      }
      selBar.replaceChildren();
      const label = node('span', 'pane__selbar-label', `p. ${sel.page}`);
      const copy = node('button', 'pane__selbtn', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        const ok = await copyText(sel.text);
        if (window.FB && window.FB.toast) window.FB.toast(ok ? 'Copied selection' : 'Could not copy');
      });
      const save = node('button', 'pane__selbtn', 'Save passage');
      save.type = 'button';
      save.addEventListener('click', () => emit('selection', { id, selection: sel, action: 'save' }));
      const compare = node('button', 'pane__selbtn', 'Compare');
      compare.type = 'button';
      compare.addEventListener('click', () => emit('selection', { id, selection: sel, action: 'compare' }));
      const highlight = node('button', 'pane__selbtn', 'Highlight');
      highlight.type = 'button';
      highlight.addEventListener('click', async () => {
        const ok = await addHighlightFromSelection();
        if (window.FB && window.FB.toast) window.FB.toast(ok ? 'Highlight saved' : 'Could not save highlight');
      });
      selBar.append(label, copy, save, compare, highlight);
      selBar.hidden = false;
      // Place the bar above the first selection rect, clamped to the pane.
      const first = sel.rects[0];
      if (first) {
        const hostRect = host.getBoundingClientRect();
        const maxTop = Math.max(8, hostRect.height - 46);
        const top = clamp(first.top - hostRect.top - 42, 8, maxTop);
        const left = clamp(first.left - hostRect.left, 8, Math.max(8, hostRect.width - 330));
        selBar.style.top = `${top}px`;
        selBar.style.left = `${left}px`;
      }
      emit('selection', { id, selection: sel });
    }

    host.addEventListener('mouseup', () => {
      // Wait for the browser to finalise the selection.
      setTimeout(() => showSelectionBar(describeSelection()), 0);
    });
    host.addEventListener('keyup', (e) => {
      if (e.shiftKey || e.key === 'Shift') setTimeout(() => showSelectionBar(describeSelection()), 0);
    });
    scroller.addEventListener('scroll', () => {
      if (!selBar.hidden) selBar.hidden = true;
    }, { passive: true });

    // ------------------------------ wiring ---------------------------------

    prevBtn.addEventListener('click', () => goToPage(state.page - 1));
    nextBtn.addEventListener('click', () => goToPage(state.page + 1));
    pageInput.addEventListener('change', () => goToPage(pageInput.value));
    pageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        goToPage(pageInput.value);
        pageInput.blur();
      }
      e.stopPropagation();
    });
    pageInput.addEventListener('focus', () => pageInput.select());
    zoomIn.addEventListener('click', () => setZoom(state.zoom + 10));
    zoomOut.addEventListener('click', () => setZoom(state.zoom - 10));
    zoomLabel.addEventListener('click', () => fitMode('width'));
    fitWidthBtn.addEventListener('click', () => fitMode('width'));
    fitPageBtn.addEventListener('click', () => fitMode('page'));
    searchBtn.addEventListener('click', () => (searchBar.hidden ? openSearch() : closeSearch()));
    maximizeBtn.addEventListener('click', () => emit('active', { id, action: 'maximize' }));
    closeBtn.addEventListener('click', () => emit('active', { id, action: 'close' }));
    replaceBtn.addEventListener('click', () => emit('active', { id, requestPicker: true }));

    searchInput.addEventListener('input', () => {
      clearTimeout(searchInput._timer);
      searchInput._timer = setTimeout(() => runSearch(searchInput.value), 220);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        stepMatch(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeSearch();
      }
      e.stopPropagation();
    });
    searchNext.addEventListener('click', () => stepMatch(1));
    searchPrev.addEventListener('click', () => stepMatch(-1));
    searchClose.addEventListener('click', () => closeSearch());

    host.addEventListener('mousedown', () => emit('active', { id, action: 'focus' }));
    scroller.addEventListener('focusin', () => emit('active', { id, action: 'focus' }));

    // Ctrl/Cmd-wheel and trackpad pinch zoom this pane only.
    let wheelAccum = 0;
    scroller.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        wheelAccum += e.deltaY;
        if (Math.abs(wheelAccum) < 12) return;
        const steps = Math.trunc(wheelAccum / 12);
        wheelAccum -= steps * 12;
        setZoom(state.zoom - steps * 5);
      },
      { passive: false }
    );

    // ---------------------------- progress save ----------------------------

    function queueProgressSave(page) {
      if (!state.bookId) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flushProgressSave, SAVE_DEBOUNCE_MS);
      state.page = page;
    }

    function flushProgressSave() {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = 0;
      }
      if (state.bookId == null || state.page == null) return;
      if (state.page === lastSavedPage) return;
      lastSavedPage = state.page;
      try {
        const p = window.flipbook.saveProgress(state.bookId, state.page, sessionStartedAt || undefined);
        if (p && p.catch) p.catch(() => {});
      } catch (_) {}
    }

    // ------------------------------ lifecycle ------------------------------

    function destroy() {
      destroyed = true;
      clearTimeout(resizeTimer);
      clearTimeout(rerenderTimer);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      teardownDocument().catch(() => {});
      if (selBar.parentNode) selBar.parentNode.removeChild(selBar);
      host.replaceChildren();
      host.classList.remove('pane', 'is-ready', 'is-loading', 'is-active');
    }

    function setActive(on) {
      state.active = !!on;
      host.classList.toggle('is-active', state.active);
      emitState();
    }

    function restore(next) {
      pendingRestore = next || null;
      if (state.status !== 'ready' || !next) return;
      pendingRestore = null;
      if (next.page) goToPage(next.page, { silent: true });
      if (next.zoom) setZoom(next.zoom, { silent: true });
      if (next.scroll != null && !next.page) setProgress(next.scroll, { silent: true });
      if (next.query) {
        searchInput.value = next.query;
        void runSearch(next.query);
      }
    }

    /** Jump to a page and draw a temporary hit box for a shared phrase. */
    async function reveal(page, query) {
      const n = clamp(Math.round(Number(page) || 1), 1, Math.max(1, state.total));
      goToPage(n);
      if (query) {
        state.query = query;
        await paintPageHits(n);
      }
      host.classList.add('is-flash');
      setTimeout(() => host.classList.remove('is-flash'), 700);
    }

    showEmpty();
    syncChrome();

    return {
      id,
      el: host,
      on,
      load,
      unload: async () => {
        await teardownDocument();
        state.bookId = null;
        state.book = null;
        state.title = '';
        state.total = 0;
        state.status = 'empty';
        showEmpty();
        syncChrome();
        emitState();
      },
      destroy,
      getState: snapshot,
      restore,
      texts,
      pageText,
      goToPage,
      setProgress,
      setZoom,
      fitMode,
      openSearch,
      closeSearch,
      search: runSearch,
      stepMatch,
      reveal,
      selection: () => state.selection,
      addHighlightFromSelection,
      annotations: () => state.annotations.slice(),
      setActive,
      focus: () => scroller.focus(),
      get progress() {
        return state.progress;
      },
      get total() {
        return state.total;
      },
      get page() {
        return state.page;
      },
      get bookId() {
        return state.bookId;
      },
      get book() {
        return state.book;
      },
      get title() {
        return state.title;
      },
      get status() {
        return state.status;
      }
    };
  }

  window.Pane = { create };
})();
