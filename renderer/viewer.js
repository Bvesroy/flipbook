/* ============================================================================
   Reader. Page-flip rendering, progress, resume, bookmarks, annotations and
   full-screen chrome behaviour all preserved from the previous implementation;
   what changed is the surface, the chrome and the keyboard model.
   ========================================================================== */
(() => {
  const { $, toast, showLoading, setLoadingProgress, hideLoading, formatPages } = window.FB;

  const reader = $('reader');
  const stage = $('readerStage');
  const zoomSlider = $('readerZoom');
  const titleEl = $('readerTitle');
  const pageInput = $('readerPage');
  const totalEl = $('readerTotal');
  const scrub = $('readerScrub');

  let PDF = null;
  let total = 0;
  let flip = null;
  let aspect = 1;
  let BE = $('book');

  let currentBookId = null;
  let currentBook = null;
  let saveTimer = null;
  let pendingPage = null;
  let sessionStartedAt = null;
  let lastSavedPage = null;

  let baseW = 0;                 // unzoomed book size, measured once at open
  let baseH = 0;
  let remoteStreamId = null;    // book id of a streamed document, if any
  let renderedScale = 1;        // scale the page canvases were drawn at
  let pageCanvases = [];        // parallel to page elements
  let rerasterToken = 0;

  // PageFlip emits 'flip' whenever its internal layout changes, which includes
  // every zoom step. Sound must only follow a real page change, so we track the
  // page we last played for and ignore anything while a gesture is running.
  let resignaling = false;
  let lastSoundPage = null;

  let soundOn = localStorage.getItem('flipbook.pageSound') !== 'false';
  let currentPaper = localStorage.getItem('flipbook.paper') || 'light';
  let zoomPct = Number(localStorage.getItem('flipbook.readingZoom') || 100);
  let audioCtx = null;

  // ------------------------------- sound ----------------------------------

  function playFlipSound() {
    if (!soundOn) return;
    if (resignaling) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const d = audioCtx.createBuffer(1, audioCtx.sampleRate * 0.12, audioCtx.sampleRate);
      const b = d.getChannelData(0);
      for (let i = 0; i < b.length; i++) b[i] = (Math.random() * 2 - 1) * Math.exp(-i / (audioCtx.sampleRate * 0.02));
      const s = audioCtx.createBufferSource();
      s.buffer = d;
      const f = audioCtx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 800;
      f.Q.value = 0.5;
      const g = audioCtx.createGain();
      g.gain.value = 0.28;
      s.connect(f).connect(g).connect(audioCtx.destination);
      s.start();
    } catch (err) {
      /* audio unavailable: reading continues silently */
    }
  }

  // ------------------------------- paper ----------------------------------

  function setPaper(paper) {
    currentPaper = paper;
    localStorage.setItem('flipbook.paper', paper);
    reader.dataset.paper = paper;
    document.querySelectorAll('.papertype').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.paper === paper);
    });
    syncThemeButton();
  }

  /** Keep the one-click toggle's glyph and label honest about the current paper. */
  function syncThemeButton() {
    const btn = $('readerThemeBtn');
    if (!btn) return;
    const isDark = currentPaper === 'dark';
    const slot = btn.querySelector('[data-icon]');
    if (slot && slot.dataset.icon !== (isDark ? 'sun' : 'moon')) {
      slot.dataset.icon = isDark ? 'sun' : 'moon';
      slot.dataset.iconDone = '0';
      slot.replaceChildren();
      if (window.Icons && window.Icons.hydrate) window.Icons.hydrate(btn);
    }
    btn.classList.toggle('is-active', isDark);
    btn.title = isDark ? 'Switch to Light Paper' : 'Switch to Dark Paper';
    btn.setAttribute('aria-label', btn.title);
  }

  // --------------------------- page overview ------------------------------

  let pageViewToken = 0;

  function closePageView() {
    const pv = $('readerPageView');
    if (!pv || pv.hidden) return;
    pv.hidden = true;
    pv.classList.remove('is-open');
    // Invalidate in-flight thumbnail work so a slow render cannot paint into
    // a closed (and possibly reopened for another book) overlay.
    pageViewToken++;
  }

  async function openPageView() {
    if (!flip || !PDF) return;
    const pv = $('readerPageView');
    const body = $('pageViewBody');
    const token = ++pageViewToken;

    $('pageViewCount').textContent = `${total} page${total === 1 ? '' : 's'}`;
    body.replaceChildren();
    pv.hidden = false;
    pv.classList.add('is-open');
    if (window.Icons && window.Icons.hydrate) window.Icons.hydrate(pv);

    const currentIdx = flip.getCurrentPageIndex();

    for (let i = 0; i < total; i++) {
      if (token !== pageViewToken) return;

      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'pageview__item' + (i === currentIdx ? ' is-current' : '');
      item.dataset.page = String(i + 1);
      item.setAttribute('aria-label', `Go to page ${i + 1}`);

      const thumb = document.createElement('div');
      thumb.className = 'pageview__thumb';

      const label = document.createElement('div');
      label.className = 'pageview__label';
      label.textContent = String(i + 1);

      item.append(thumb, label);
      body.appendChild(item);

      item.addEventListener('click', () => {
        goToPage(i);
        closePageView();
      });
    }

    // Render thumbnails after the grid is in the DOM so the overlay paints
    // immediately and pages fill in progressively.
    renderPageThumbs(token, currentIdx);

    const current = body.querySelector('.pageview__item.is-current');
    if (current && current.scrollIntoView) {
      current.scrollIntoView({ block: 'center' });
    }
  }

  async function renderPageThumbs(token, currentIdx) {
    const items = $('pageViewBody').querySelectorAll('.pageview__item');
    for (let i = 0; i < items.length; i++) {
      if (token !== pageViewToken) return;
      const thumb = items[i].querySelector('.pageview__thumb');
      if (!thumb) continue;
      try {
        const pg = await PDF.getPage(i + 1);
        if (token !== pageViewToken) return;
        const base = pg.getViewport({ scale: 1 });
        // Width of the plate is CSS-driven; scale to a fixed 220px render width
        // so thumbnails stay crisp on retina without a layout read per page.
        const vp = pg.getViewport({ scale: 220 / base.width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        await pg.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport: vp }).promise;
        if (token !== pageViewToken) return;
        thumb.replaceChildren(canvas);
      } catch (err) {
        // A single unrenderable page must not abort the whole overview.
        thumb.textContent = '';
      }
    }
  }

  function setZoom(pct) {
    const next = Math.max(60, Math.min(200, Math.round(pct)));
    if (next === zoomPct) return;
    zoomPct = next;
    localStorage.setItem('flipbook.readingZoom', String(zoomPct));
    if (zoomSlider) zoomSlider.value = String(zoomPct);
    const label = $('readerZoomValue');
    if (label) label.textContent = `${zoomPct}%`;
    if (flip) refit();
  }

  function setSound(on) {
    soundOn = on;
    localStorage.setItem('flipbook.pageSound', String(on));
    const btn = $('readerAudioBtn');
    if (btn) {
      btn.classList.toggle('is-active', !on);
      btn.title = on ? 'Page Turn Sound On' : 'Page Turn Sound Off';
    }
  }

  // ---------------------------- progress saving ---------------------------

  function queueProgressSave(page) {
    if (currentBookId == null) return;
    pendingPage = page;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (currentBookId != null && pendingPage != null) flushProgressSave();
    }, 1200);
  }

  function flushProgressSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (currentBookId != null && pendingPage != null) {
      if (pendingPage !== lastSavedPage) {
        lastSavedPage = pendingPage;
        window.flipbook.saveProgress(currentBookId, pendingPage, sessionStartedAt || undefined).catch(() => {});
      }
    }
    pendingPage = null;
  }

  // ------------------------------ navigation ------------------------------

  function goToPage(zeroBased) {
    if (!flip) return;
    const idx = Math.max(0, Math.min(zeroBased, total - 1));
    if (typeof flip.flipToPage === 'function') flip.flipToPage(idx);
    else if (typeof flip.flip === 'function') flip.flip(idx);
    else if (typeof flip.turnToPage === 'function') flip.turnToPage(idx);
  }

  function goToPageNumber(page) {
    if (!flip) return;
    const p = Math.max(1, Math.min(parseInt(page, 10) || 1, total));
    goToPage(p - 1);
  }

  function syncPageUI() {
    if (!flip) return;
    const idx = flip.getCurrentPageIndex();
    const page = Math.min(idx + 1, total);
    if (pageInput.value !== String(page)) pageInput.value = String(page);
    if (scrub && scrub.max !== String(total)) scrub.max = String(total);
    if (scrub) scrub.value = String(page);
    if (currentBookId != null) queueProgressSave(page);
  }

  // ------------------------------- loading --------------------------------

  async function openBook(bookId) {
    if (remoteStreamId != null && remoteStreamId !== bookId) {
      const old = remoteStreamId;
      remoteStreamId = null;
      window.flipbook.closeStream(old).catch(() => {});
    }
    reader.hidden = false;
    showLoading('Opening book…');
    try {
      const book = await window.flipbook.openBook(bookId);
      if (!book) throw new Error('Book not found');
      currentBook = book;
      currentBookId = book.id;
      titleEl.textContent = book.title || 'Untitled';
      // readVia is the branch: a validated offline copy takes precedence over
      // streaming, so a downloaded book reads with no network at all. `source`
      // is the fallback for older payloads.
      const via = book.readVia || (book.source === 'remote' ? 'stream' : 'local');
      if (via === 'stream') {
        await renderRemotePDF(book);
      } else {
        const buf = await window.flipbook.readFile(book.id);
        await renderPDF(buf, book);
      }
      hideLoading();
      return true;
    } catch (err) {
      hideLoading();
      close();
      toast('Could not open that book: ' + err.message, { kind: 'error' });
      return false;
    }
  }

  /**
   * Open a cloud book. pdf.js gets a source whose getByteRange pulls windows
   * over IPC, so bytes are fetched on demand and never written to disk.
   * Rendering, flipping and progress all reuse the local path.
   */
  async function renderRemotePDF(book) {
    showLoading('Connecting…');
    const info = await window.flipbook.openStream(book.id);

    // pdf.js needs a PDFDataRangeTransport for range-backed documents: it asks
    // for windows and we answer over IPC. Fetch the first 64KB up front so the
    // document can start rendering immediately.
    const transport = new pdfjsLib.PDFDataRangeTransport(info.length, null, false, info.fileName);
    const pending = new Map();

    transport.requestDataRange = async (begin, end) => {
      try {
        const bytes = await window.flipbook.readStreamRange(book.id, begin, end);
        transport.onDataRange(begin, bytes);
      } catch (err) {
        transport.onDataRange(begin, new Uint8Array(0));
        transport.onDataProgress?.(0);
        toast('A part of the book could not be read: ' + err.message, { kind: 'error' });
      }
    };

    const source = {
      range: transport,
      length: info.length,
      disableRange: false,
      disableStream: false,
      // pdf.js consults this to decide whether ranges are viable.
      rangeChunkSize: 262144
    };

    remoteStreamId = book.id;
    try {
      await renderPDFSource(source, book, { streamed: true });
    } catch (err) {
      await window.flipbook.closeStream(book.id).catch(() => {});
      remoteStreamId = null;
      throw err;
    }
  }

  /** Pick a render scale from the on-screen size. Oversized canvases are
   *  re-rasterised every frame during a flip, which is what stalls page turns
   *  on long documents. */
  function renderScaleFor(viewport) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetCssWidth = Math.max(420, Math.min(900, Math.round(window.innerWidth * 0.45)));
    return Math.min(2.2, Math.max(1.2, (targetCssWidth * dpr * (zoomPct / 100)) / Math.max(1, viewport.width)));
  }

  async function renderPDF(buf, book) {
    return renderPDFSource({ data: buf }, book);
  }

  /** Shared body for local buffers and streamed range sources. */
  async function renderPDFSource(docSource, book, opts = {}) {
    sessionStartedAt = new Date().toISOString();
    lastSavedPage = null;

    if (flip) {
      try {
        flip.destroy();
      } catch (err) {
        /* already gone */
      }
      flip = null;
    }

    // page-flip's destroy() removes the container; recreate it if needed.
    BE = document.getElementById('book');
    if (!BE) {
      BE = document.createElement('div');
      BE.id = 'book';
      BE.className = 'reader__book';
      stage.appendChild(BE);
    }
    BE.innerHTML = '';

    PDF = await pdfjsLib.getDocument(docSource).promise;
    total = PDF.numPages;
    totalEl.textContent = `/ ${total}`;
    pageInput.max = total;
    pageInput.value = '1';
    scrub.max = String(total);
    scrub.value = '1';

    const pg1 = await PDF.getPage(1);
    const vp1 = pg1.getViewport({ scale: 1 });
    aspect = vp1.height / vp1.width;

    const renderScale = renderScaleFor(vp1);
    renderedScale = renderScale;
    pageCanvases = [];
    const pageEls = [];

    // PageFlip flips real canvases, so every page has to be rasterised before
    // the book can turn. For a streamed file that means its bytes are read in
    // full while it loads — they live in memory only, never on disk.
    const verb = opts.streamed ? 'Streaming' : 'Rendering';
    for (let i = 0; i < total; i++) {
      setLoadingProgress((i + 1) / total, `${verb} ${i + 1} of ${total}…`);
      await new Promise((r) => setTimeout(r, 0));
      const pg = await PDF.getPage(i + 1);
      const vp = pg.getViewport({ scale: renderScale });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
      pg.cleanup();
      const div = document.createElement('div');
      div.className = 'page';
      if (i === 0 || i === total - 1) div.dataset.density = 'hard';
      div.appendChild(c);
      BE.appendChild(div);
      pageEls.push(div);
      pageCanvases.push({ canvas: c, scale: renderScale });
    }

    setLoadingProgress(1, 'Building the book…');
    await new Promise((r) => setTimeout(r, 40));

    measureBase();
    const bw = baseW;
    const bh = baseH;

    flip = new St.PageFlip(BE, {
      width: Math.max(200, bw),
      height: Math.max(200, bh),
      size: 'stretch',
      drawShadow: true,
      flippingTime: 500,
      startPage: 0,
      showCover: false,
      swipeDistance: 20,
      clickEvent: true,
      disableFlipByClick: false,
      mobileScrollSupport: true,
      usePortrait: false,
      maxShadowOpacity: 0.7,
      minFlipWidth: 40
    });

    flip.loadFromHTML(BE.querySelectorAll('.page'));

    flip.on('flip', () => {
      const page = flip.getCurrentPageIndex() + 1;
      if (page !== lastSoundPage) {
        lastSoundPage = page;
        resignaling = false;
        playFlipSound();
      }
      syncPageUI();
    });
    flip.on('changeState', () => syncPageUI());

    // Resume where reading stopped last time.
    const resumePage = (book && (book.resumePage || book.lastPage)) || 1;
    if (resumePage > 1) {
      const target = Math.min(resumePage, total);
      setTimeout(() => {
        if (!flip) return;
        goToPage(target - 1);
        toast(`Resumed at page ${target}`);
      }, 80);
    }

    refit();
    syncPageUI();

    if (window.Annotations && window.Annotations.open) {
      window.Annotations.open(currentBookId, pageEls);
    }
  }

  // -------------------------------- close ---------------------------------

  function close() {
    flushProgressSave();
    if (window.Annotations && window.Annotations.close) window.Annotations.close();

    // Tear down the reader's own view of the document *before* releasing the
    // stream. pdf.js asks for byte windows while it is being destroyed, so
    // closing the stream first makes those reads fail against a dead handle.
    if (flip) {
      try {
        flip.destroy();
      } catch (err) {
        /* already gone */
      }
      flip = null;
    }
    const destroyDoc = PDF;
    PDF = null;
    if (destroyDoc && destroyDoc.destroy) {
      try {
        const p = destroyDoc.destroy();
        if (p && p.catch) p.catch(() => {});
      } catch (err) {
        /* already gone */
      }
    }

    // Only now drop the streamed bytes from memory.
    if (remoteStreamId != null) {
      const id = remoteStreamId;
      remoteStreamId = null;
      window.flipbook.closeStream(id).catch(() => {});
    }
    const old = document.getElementById('book');
    if (old) old.innerHTML = '';
    else {
      const fresh = document.createElement('div');
      fresh.id = 'book';
      fresh.className = 'reader__book';
      stage.appendChild(fresh);
    }
    BE = document.getElementById('book');
    total = 0;
    PDF = null;
    aspect = 1;
    currentBookId = null;
    currentBook = null;
    reader.hidden = true;
    reader.classList.remove('is-full', 'edge-top', 'edge-bottom', 'annotate');
    $('readerPanel').classList.remove('is-open');
    $('readerDisplayPop').hidden = true;
    closePageView();
    $('findBar').hidden = true;
    if (window.Reader && window.Reader.resetPanel) window.Reader.resetPanel();
    if (window.Library && window.Library.refresh) window.Library.refresh();
  }

  // ------------------------------- refitting ------------------------------

  /** Measure the unzoomed book box. Called at open and on window resize only,
   *  never from the zoom path, so a pinch cannot feed back into its own size. */
  function measureBase() {
    const rect = BE.getBoundingClientRect();
    let bw = rect.width - 16;
    let bh = rect.height;
    // `size: 'stretch'` splits this width across the two visible pages, so this
    // is the single-page box the flipbook expects, not the spread width.
    if (bh / aspect > bw) bh = bw * aspect;
    else bw = bh / aspect;
    if (bw <= 0 || bh <= 0) {
      bw = Math.max(200, stage.getBoundingClientRect().width / 2);
      bh = bw * aspect;
    }
    baseW = bw;
    baseH = bh;
  }

  function refit() {
    if (!flip || !baseW || !baseH) return;
    const zoom = zoomPct / 100;
    const bw = baseW * zoom;
    const bh = baseH * zoom;
    if (bw > 0 && bh > 0) {
      // Drive the container size from JS. A percentage width would clamp the
      // book to the stage and swallow the zoom.
      const zoomed = zoom > 1.001;
      stage.classList.toggle('is-zoomed', zoomed);
      BE.style.width = zoomed ? `${Math.round(bw * 2 + 16)}px` : '100%';
      BE.style.height = zoomed ? `${Math.round(bh)}px` : '100%';
      BE.style.flex = zoomed ? 'none' : '';
      resignaling = true;
      flip.update({ width: bw, height: bh });
      if (!zoomed) resignaling = false;
    }
  }

  /**
   * Redraw the visible pages at the current zoom so a magnified page is sharp
   * rather than an upscaled bitmap. Only the pages near the current spread are
   * redrawn; the rest keep their original canvases until they come into view.
   */
  async function rerasterizeForZoom() {
    if (!flip || !PDF) return;
    const pg1 = await PDF.getPage(1);
    const target = renderScaleFor(pg1.getViewport({ scale: 1 }));
    const scale = Math.max(renderedScale, target);
    if (scale <= renderedScale * 1.01) return;

    const token = ++rerasterToken;
    const current = flip.getCurrentPageIndex();
    const from = Math.max(0, current - 1);
    const to = Math.min(total - 1, current + 2);

    for (let i = from; i <= to; i++) {
      if (token !== rerasterToken) return;
      const entry = pageCanvases[i];
      if (!entry || entry.scale >= scale * 0.99) continue;
      try {
        const pg = await PDF.getPage(i + 1);
        const vp = pg.getViewport({ scale });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width);
        c.height = Math.round(vp.height);
        await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
        pg.cleanup();
        if (token !== rerasterToken) return;
        const old = entry.canvas;
        if (old && old.parentNode) old.parentNode.replaceChild(c, old);
        entry.canvas = c;
        entry.scale = scale;
      } catch (err) {
        /* leave the existing canvas in place if a page fails to redraw */
      }
    }
    if (token === rerasterToken) renderedScale = Math.min(scale, 2.2);
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!flip) return;
      stage.classList.remove('is-zoomed');
      measureBase();
      refit();
      if (window.Annotations && window.Annotations.align) window.Annotations.align();
    }, 200);
  });

  // ------------------------------ full screen -----------------------------

  async function toggleFull() {
    if (window.flipbook && window.flipbook.windowControl) {
      await window.flipbook.windowControl('fullscreen');
    }
  }

  function onFullScreenChange(isFull) {
    reader.classList.toggle('is-full', isFull);
    reader.classList.remove('edge-top', 'edge-bottom');
    requestAnimationFrame(() => {
      refit();
      setTimeout(refit, 80);
    });
    if (window.Annotations && window.Annotations.align) {
      setTimeout(() => window.Annotations.align(), 120);
    }
  }

  // Main process sends this on window enter/leave-full-screen.
  window.addEventListener('flipbook:fullscreen', (e) => onFullScreenChange(!!e.detail));

  // Edge-reveal chrome. Only the top and bottom bands wake the toolbars, so
  // reading stays undisturbed until it is wanted.
  let edgeTimer = null;
  reader.addEventListener('mousemove', (e) => {
    if (!reader.classList.contains('is-full')) return;
    const h = window.innerHeight;
    const band = Math.max(48, Math.round(h * 0.07));
    const top = e.clientY <= band;
    const bottom = e.clientY >= h - band;
    if (top || bottom) {
      if (edgeTimer) {
        clearTimeout(edgeTimer);
        edgeTimer = null;
      }
      reader.classList.toggle('edge-top', top);
      reader.classList.toggle('edge-bottom', bottom);
    } else if (!edgeTimer) {
      edgeTimer = setTimeout(() => {
        edgeTimer = null;
        if (reader.classList.contains('is-full')) reader.classList.remove('edge-top', 'edge-bottom');
      }, 900);
    }
  });

  ['.reader__chrome--top', '.reader__chrome--bottom'].forEach((sel) => {
    const el = reader.querySelector(sel);
    if (!el) return;
    el.addEventListener('mouseenter', () => {
      if (edgeTimer) {
        clearTimeout(edgeTimer);
        edgeTimer = null;
      }
      if (!reader.classList.contains('is-full')) return;
      reader.classList.toggle('edge-top', sel.includes('top'));
      reader.classList.toggle('edge-bottom', sel.includes('bottom'));
    });
  });

  // -------------------------------- wiring --------------------------------

  $('readerBack').addEventListener('click', close);
  $('readerClose').addEventListener('click', close);
  $('readerNext').addEventListener('click', () => flip && flip.flipNext());
  $('readerPrev').addEventListener('click', () => flip && flip.flipPrev());
  $('navNext').addEventListener('click', () => flip && flip.flipNext());
  $('navPrev').addEventListener('click', () => flip && flip.flipPrev());
  $('readerFullBtn').addEventListener('click', toggleFull);
  $('readerAudioBtn').addEventListener('click', () => setSound(!soundOn));

  pageInput.addEventListener('change', () => goToPageNumber(pageInput.value));
  pageInput.addEventListener('focus', () => pageInput.select());
  scrub.addEventListener('input', () => {
    if (!flip) return;
    pageInput.value = scrub.value;
  });
  scrub.addEventListener('change', () => goToPageNumber(scrub.value));

  // Reading appearance popover
  const displayPop = $('readerDisplayPop');
  $('readerDisplayBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    displayPop.hidden = !displayPop.hidden;
  });
  document.addEventListener('mousedown', (e) => {
    if (displayPop.hidden) return;
    if (displayPop.contains(e.target) || e.target.closest('#readerDisplayBtn')) return;
    displayPop.hidden = true;
  });
  document.querySelectorAll('.papertype').forEach((btn) => {
    btn.addEventListener('click', () => setPaper(btn.dataset.paper));
  });
  zoomSlider.addEventListener('input', () => setZoom(Number(zoomSlider.value)));

  // Pinch to zoom. macOS delivers a trackpad pinch as a wheel event with
  // ctrlKey set, which is also what ⌘-scroll sends; one handler covers both.
  // Two-finger scroll without ctrl is left alone so the stage can pan a
  // zoomed-in book.
  let pinchAccum = 0;
  let rerasterTimer = null;

  // Zoom sensitivity: how much of a trackpad pinch is needed before the zoom
  // moves, and how far it moves each time. 1 = default. Lower threshold and
  // higher per-step amount both make the gesture feel faster.
  const ZOOM_SENSITIVITY = {
    slow: { threshold: 14, step: 1 },
    normal: { threshold: 8, step: 2 },
    fast: { threshold: 5, step: 4 }
  };
  let zoomSensitivity = localStorage.getItem('flipbook.zoomSensitivity') || 'normal';
  if (!ZOOM_SENSITIVITY[zoomSensitivity]) zoomSensitivity = 'normal';

  function setZoomSensitivity(level) {
    zoomSensitivity = ZOOM_SENSITIVITY[level] ? level : 'normal';
    localStorage.setItem('flipbook.zoomSensitivity', zoomSensitivity);
  }

  function sensitivity() {
    return ZOOM_SENSITIVITY[zoomSensitivity] || ZOOM_SENSITIVITY.normal;
  }

  // How far a two-finger scroll pans a zoomed page, as a multiple of the
  // trackpad's own delta. 1 leaves macOS's native feel untouched.
  const SCROLL_SENSITIVITY = { slow: 0.5, normal: 1, fast: 2 };
  let scrollSensitivity = localStorage.getItem('flipbook.scrollSensitivity') || 'normal';
  if (!SCROLL_SENSITIVITY[scrollSensitivity]) scrollSensitivity = 'normal';

  function setScrollSensitivity(level) {
    scrollSensitivity = SCROLL_SENSITIVITY[level] ? level : 'normal';
    localStorage.setItem('flipbook.scrollSensitivity', scrollSensitivity);
  }

  function scrollFactor() {
    return SCROLL_SENSITIVITY[scrollSensitivity] || 1;
  }

  function scheduleRerasterize() {
    clearTimeout(rerasterTimer);
    rerasterTimer = setTimeout(() => {
      resignaling = false;
      rerasterizeForZoom();
    }, 260);
  }

  stage.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) {
        // Two fingers scrolling a zoomed page: pan by the trackpad delta scaled
        // by the chosen sensitivity. Handled here rather than by native
        // scrolling so Slow, Normal and Fast all behave consistently.
        if (!flip || !stage.classList.contains('is-zoomed')) return;
        e.preventDefault();
        const factor = scrollFactor();
        stage.scrollLeft += e.deltaX * factor;
        stage.scrollTop += e.deltaY * factor;
        return;
      }
      e.preventDefault();
      if (!flip) return;

      // Trackpads emit many small deltas; accumulate so a pinch feels
      // continuous instead of stepping once per notch.
      const sens = sensitivity();
      pinchAccum += e.deltaY;
      if (Math.abs(pinchAccum) >= sens.threshold) {
        const steps = Math.trunc(pinchAccum / sens.threshold);
        pinchAccum -= steps * sens.threshold;
        setZoom(zoomPct - steps * sens.step);
      }

      // Re-rasterise once the gesture settles so a zoomed page is sharp again.
      scheduleRerasterize();
    },
    { passive: false }
  );

  // Bookmarks and notes panel toggle
  $('readerNotesBtn').addEventListener('click', () => {
    const panel = $('readerPanel');
    panel.classList.toggle('is-open');
    if (panel.classList.contains('is-open') && window.Reader && window.Reader.refreshPanel) {
      window.Reader.refreshPanel();
    }
  });
  $('readerPanelClose').addEventListener('click', () => $('readerPanel').classList.remove('is-open'));

  $('readerMarkBtn').addEventListener('click', () => {
    if (window.Reader && window.Reader.addBookmark) window.Reader.addBookmark();
  });

  // Annotate mode
  $('readerAnnotateBtn').addEventListener('click', () => {
    reader.classList.toggle('annotate');
    const on = reader.classList.contains('annotate');
    $('anToolbar').hidden = !on;
    $('readerAnnotateBtn').classList.toggle('is-active', on);
    if (on && window.Annotations && window.Annotations.setMode) window.Annotations.setMode('highlight');
  });
  $('anDone').addEventListener('click', () => {
    reader.classList.remove('annotate');
    $('anToolbar').hidden = true;
    $('readerAnnotateBtn').classList.remove('is-active');
  });

  // Contents button opens a thumbnail overview of every page.
  $('readerTocBtn').addEventListener('click', () => openPageView());
  $('pageViewClose').addEventListener('click', () => closePageView());
  $('readerPageView').addEventListener('click', (e) => {
    if (e.target === $('readerPageView')) closePageView();
  });

  // One-click paper toggle. Cycles light <-> dark and mirrors the popover's
  // segmented control, so both stay in sync.
  $('readerThemeBtn').addEventListener('click', () => {
    setPaper(currentPaper === 'dark' ? 'light' : 'dark');
  });

  // ------------------------------- keyboard -------------------------------

  function onKeyDown(e) {
    if (reader.hidden) return;
    const tag = e.target.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA';

    // Find bar and page input own their keys.
    if (typing && e.target.id === 'findInput') {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (window.Find && window.Find.next) window.Find.next(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        $('findBar').hidden = true;
        e.target.blur();
      }
      return;
    }

    if (e.key === 'Escape') {
      // The overview sits above the reader, so it consumes Escape first.
      if (!$('readerPageView').hidden) {
        e.preventDefault();
        closePageView();
        return;
      }
      if (reader.classList.contains('is-full')) {
        toggleFull();
      } else if (typing) {
        e.target.blur();
      } else {
        close();
      }
      return;
    }

    if (typing) return;
    if (!flip) return;

    const meta = e.metaKey || e.ctrlKey;

    if (meta && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openFind();
      return;
    }
    if (meta && e.shiftKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      if (window.Reader && window.Reader.addBookmark) window.Reader.addBookmark();
      return;
    }
    if (meta && (e.key === '+' || e.key === '=')) {
      e.preventDefault();
      setZoom(zoomPct + 10);
      scheduleRerasterize();
      return;
    }
    if (meta && e.key === '-') {
      e.preventDefault();
      setZoom(zoomPct - 10);
      scheduleRerasterize();
      return;
    }

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
      case 'PageDown':
        e.preventDefault();
        flip.flipNext();
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'PageUp':
        e.preventDefault();
        flip.flipPrev();
        break;
      case 'Home':
        e.preventDefault();
        goToPage(0);
        break;
      case 'End':
        e.preventDefault();
        goToPage(total - 1);
        break;
      case 'f':
        toggleFull();
        break;
      default:
        break;
    }
  }

  document.addEventListener('keydown', onKeyDown);

  // ---------------------------- find in document --------------------------

  function openFind() {
    const bar = $('findBar');
    bar.hidden = false;
    const input = $('findInput');
    input.focus();
    input.select();
  }

  $('findClose').addEventListener('click', () => {
    $('findBar').hidden = true;
    $('findCount').textContent = '';
  });
  $('findNext').addEventListener('click', () => window.Find && window.Find.next(1));
  $('findPrev').addEventListener('click', () => window.Find && window.Find.next(-1));

  // Text search inside the rendered book. pdf.js keeps the text layer separate
  // from the canvas, so this walks the page text and reports which pages carry
  // the query, then navigates to each.
  let findMatches = [];
  let findIndex = -1;
  let findToken = 0;

  async function runFind(query) {
    findMatches = [];
    findIndex = -1;
    const countEl = $('findCount');
    const q = query.trim().toLowerCase();
    if (!q || !PDF) {
      countEl.textContent = '';
      return;
    }
    const token = ++findToken;
    for (let i = 1; i <= total; i++) {
      if (token !== findToken) return;
      try {
        const page = await PDF.getPage(i);
        const text = await page.getTextContent();
        const joined = text.items.map((it) => it.str).join(' ').toLowerCase();
        if (joined.includes(q)) findMatches.push(i);
      } catch (err) {
        /* a page that fails to expose text simply cannot match */
      }
    }
    if (findMatches.length) {
      findIndex = 0;
      countEl.textContent = `1 of ${findMatches.length}`;
      goToPageNumber(findMatches[0]);
    } else {
      countEl.textContent = 'No matches';
    }
  }

  let findTimer = null;
  $('findInput').addEventListener('input', (e) => {
    clearTimeout(findTimer);
    const value = e.target.value;
    findTimer = setTimeout(() => runFind(value), 220);
  });

  window.Find = {
    next(dir = 1) {
      if (!findMatches.length) return;
      findIndex = (findIndex + dir + findMatches.length) % findMatches.length;
      $('findCount').textContent = `${findIndex + 1} of ${findMatches.length}`;
      goToPageNumber(findMatches[findIndex]);
    }
  };

  // -------------------------------- public --------------------------------

  window.Reader = {
    openBook,
    close,
    setPaper,
    setZoom,
    setZoomSensitivity,
    setScrollSensitivity,
    get zoomSensitivity() { return zoomSensitivity; },
    get scrollSensitivity() { return scrollSensitivity; },
    setSound,
    refit,
    goToPageNumber,
    page() {
      return flip ? flip.getCurrentPageIndex() + 1 : 1;
    },
    get total() {
      return total;
    },
    get bookId() {
      return currentBookId;
    },
    get book() {
      return currentBook;
    },
    isOpen() {
      return !reader.hidden;
    }
  };

  window.flipbook.onFullScreen((isFull) => {
    if (window.__flipbookReader) window.__flipbookReader.onFullScreenChange(isFull);
  });

  // Restore saved reading preferences on boot.
  setPaper(currentPaper);
  setSound(soundOn);
  zoomSlider.value = String(zoomPct);
  const bootZoomLabel = $('readerZoomValue');
  if (bootZoomLabel) bootZoomLabel.textContent = `${zoomPct}%`;

  window.addEventListener('beforeunload', () => flushProgressSave());
  window.addEventListener('blur', () => flushProgressSave());

  // Expose for the main process full-screen event bridge.
  window.__flipbookReader = { onFullScreenChange };
})();
