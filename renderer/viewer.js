/* ============================================================================
   Reader chrome.

   The page-flip engine lives in DocumentPane and document parsing in
   DocumentRegistry; this file owns the surface around them: the toolbar, the
   bookmarks and notes panel, find-in-document, the page overview, paper and
   sound preferences, full-screen behaviour, and the keyboard model.

   It binds itself to a *pane*, not to a document, so a tab switch is a pane
   mount rather than a rebuild of the reader. Splitting the view mounts a second
   pane and moves the focus between them.
   ========================================================================== */
(() => {
  const { $, toast, showLoading, setLoadingProgress, hideLoading, formatBytes } = window.FB;

  const reader = $('reader');
  const readerBody = $('readerBody');
  const zoomSlider = $('readerZoom');
  const titleEl = $('readerTitle');
  const pageInput = $('readerPage');
  const totalEl = $('readerTotal');
  const scrub = $('readerScrub');

  // ------------------------------- state ----------------------------------

  const panes = [null, null]; // { index, stage, pane, tabId, bookId, book, lastSoundPage }
  let focused = 0;

  let currentBookId = null;
  let currentBook = null;
  let saveTimer = null;
  let pendingPage = null;
  let sessionStartedAt = null;
  let lastSavedPage = null;
  let pendingOpenBookId = null;

  let soundOn = localStorage.getItem('flipbook.pageSound') !== 'false';
  let currentPaper = localStorage.getItem('flipbook.paper') || 'light';
  let zoomPct = Number(localStorage.getItem('flipbook.readingZoom') || 100);
  let audioCtx = null;

  function paneRecord(index = focused) {
    return panes[index] || null;
  }

  function activePane() {
    const record = paneRecord();
    return record ? record.pane : null;
  }

  // ------------------------------- sound ----------------------------------

  function playFlipSound() {
    if (!soundOn) return;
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

  function setZoom(pct) {
    const pane = activePane();
    if (!pane) {
      zoomPct = Math.max(60, Math.min(200, Math.round(pct)));
      return zoomPct;
    }
    zoomPct = pane.setZoomPct(pct);
    localStorage.setItem('flipbook.readingZoom', String(zoomPct));
    if (zoomSlider) zoomSlider.value = String(zoomPct);
    const label = $('readerZoomValue');
    if (label) label.textContent = `${zoomPct}%`;
    scheduleRerasterize();
    return zoomPct;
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
    if (currentBookId != null && pendingPage != null && pendingPage !== lastSavedPage) {
      lastSavedPage = pendingPage;
      window.flipbook.saveProgress(currentBookId, pendingPage, sessionStartedAt || undefined).catch(() => {});
    }
    pendingPage = null;
  }

  // ------------------------------ navigation ------------------------------

  async function goToPage(zeroBased) {
    const pane = activePane();
    if (!pane) return;
    await pane.goToPage(zeroBased);
    syncPageUI();
  }

  function goToPageNumber(page) {
    const pane = activePane();
    if (!pane) return;
    const p = Math.max(1, Math.min(parseInt(page, 10) || 1, pane.total));
    goToPage(p - 1);
  }

  function syncPageUI() {
    const pane = activePane();
    if (!pane) return;
    const page = Math.min(pane.page, pane.total);
    if (pageInput.value !== String(page)) pageInput.value = String(page);
    if (scrub && scrub.max !== String(pane.total)) scrub.max = String(pane.total);
    if (scrub) scrub.value = String(page);
    if (currentBookId != null) queueProgressSave(page);
    updateBookmarkUI();
    if (window.TabManager && window.TabManager.onPaneState) {
      window.TabManager.onPaneState(focused, { page, zoom: pane.zoomPct });
    }
  }

  function onPaneFlip(index, page) {
    const record = paneRecord(index);
    if (!record) return;
    if (record.lastSoundPage !== page) {
      record.lastSoundPage = page;
      record.pane.resignaling = false;
      playFlipSound();
    }
    if (index === focused) syncPageUI();
  }

  function onPaneState(index) {
    if (index === focused) syncPageUI();
  }

  // ------------------------------ pane mounting ---------------------------

  function ensureStage(index) {
    if (index === 0) return $('readerStage');
    let stage = $('readerSplitStage');
    if (!stage) {
      stage = document.createElement('div');
      stage.className = 'reader__stage reader__stage--split';
      stage.id = 'readerSplitStage';
      stage.dataset.pane = '1';
      stage.hidden = true;
      readerBody.appendChild(stage);
    }
    return stage;
  }

  function ensurePane(index) {
    if (panes[index]) return panes[index];
    const stage = ensureStage(index);
    const pane = new window.DocumentPane(stage, {
      onFlip: (page) => onPaneFlip(index, page),
      onState: () => onPaneState(index),
      onPageRendered: (pageNumber) => {
        if (index === focused && window.AIText && window.AIText.pageRendered) window.AIText.pageRendered(pageNumber);
      }
    });
    pane.el.dataset.pane = String(index);
    if (index === 0) pane.el.id = 'book';
    const record = { index, stage, pane, tabId: null, bookId: null, book: null, lastSoundPage: null, ownsRef: false };
    panes[index] = record;
    stage.addEventListener('pointerdown', () => focusPane(index), true);
    return record;
  }

  /** Tear down a pane's view of its document, keeping the element in place.
   *  The parsed document itself is not released here: the tab that owns it may
   *  be closed later, or re-shown when the reader comes back. */
  function unmountPane(index) {
    const record = panes[index];
    if (!record) return null;
    const state = record.pane.isOpen ? record.pane.captureState() : null;
    record.pane.close();
    if (record.ownsRef && record.bookId != null) {
      window.DocumentRegistry.release(record.bookId);
      record.ownsRef = false;
    }
    record.tabId = null;
    record.bookId = null;
    record.book = null;
    record.lastSoundPage = null;
    if (index === 1) record.stage.hidden = true;
    return state;
  }

  function focusPane(index) {
    if (index === focused) return;
    if (!panes[index] || !panes[index].pane.isOpen) return;
    focused = index;
    reader.dataset.focus = String(index);
    if (window.TabManager && window.TabManager.onPaneFocused) window.TabManager.onPaneFocused(index);
    syncChromeForPane();
  }

  /** Bind the toolbar, page counter and bookmark state to a pane's document. */
  function syncChromeForPane() {
    const record = paneRecord();
    if (!record) return;
    currentBookId = record.bookId;
    currentBook = record.book;
    const pane = record.pane;
    if (titleEl && window.TabManager) titleEl.textContent = window.TabManager.titleForPane(focused);
    totalEl.textContent = `/ ${pane.total}`;
    pageInput.max = pane.total;
    zoomPct = pane.zoomPct;
    if (zoomSlider) zoomSlider.value = String(zoomPct);
    const label = $('readerZoomValue');
    if (label) label.textContent = `${zoomPct}%`;
    syncPageUI();
    loadBookmarks(currentBookId).then(() => loadNotes(currentBookId));
    if (window.Annotations && window.Annotations.open) window.Annotations.open(currentBookId, pane.pageEls);
  }

  /**
   * Mount a tab's document into a pane.
   *
   * `quiet` is the tab-switch path: the document is already parsed (or its
   * cached handle is one promise away), so the blocking "Opening book…" overlay
   * would be a lie as well as a flicker.
   */
  async function mountTab(tab, options = {}) {
    if (!tab) return false;
    const index = options.pane === 1 ? 1 : 0;
    const record = ensurePane(index);
    const quiet = options.quiet !== false;

    if (index === 1) record.stage.hidden = false;
    readerBody.classList.toggle('is-split', Boolean(panes[1]) && !panes[1].stage.hidden);
    reader.hidden = false;
    hideStart();

    // Anything bound to the previous document in this pane must let go first.
    if (record.tabId !== tab.id || String(record.bookId) !== String(tab.bookId)) {
      if (window.Annotations && window.Annotations.close && index === focused) window.Annotations.close();
      if (window.AIText && window.AIText.reset) window.AIText.reset();
    }

    if (tab.bookId == null) {
      unmountPane(index);
      record.tabId = tab.id;
      if (index === 0) {
        currentBookId = null;
        currentBook = null;
        if (titleEl && window.TabManager) titleEl.textContent = window.TabManager.titleForPane(0);
        totalEl.textContent = '/ 0';
        showStart();
      }
      return true;
    }

    // Already showing that document at that position: nothing to re-render.
    if (record.tabId === tab.id && record.pane.isOpen) {
      if (index === focused) syncChromeForPane();
      return true;
    }

    if (record.bookId != null && String(record.bookId) !== String(tab.bookId)) unmountPane(index);

    pendingOpenBookId = String(tab.bookId);
    if (!quiet) showLoading('Opening book…');
    try {
      // The tab manager owns the parsed document and hands it over already
      // acquired; the fallback below only exists for callers outside the tab
      // system (tests, the SDK surface).
      let handle = options.handle || null;
      if (!handle) {
        handle = await window.DocumentRegistry.acquire(tab.bookId);
        record.ownsRef = true;
      }
      record.book = handle.book;
      record.bookId = String(handle.book.id);
      record.tabId = tab.id;
      sessionStartedAt = new Date().toISOString();
      lastSavedPage = null;

      await record.pane.open({
        book: handle.book,
        pdf: handle.pdf,
        page: tab.view ? tab.view.page : 1,
        zoom: (tab.view && tab.view.zoom) || zoomPct,
        scrollTop: tab.view ? tab.view.scrollTop : 0,
        scrollLeft: tab.view ? tab.view.scrollLeft : 0,
        streamed: handle.via === 'stream'
      });

      if (index === focused) {
        syncChromeForPane();
        if (window.AIAssistant && window.AIAssistant.onDocumentOpen) window.AIAssistant.onDocumentOpen(handle.book);
      }
      hideLoading();
      pendingOpenBookId = null;
      syncSplitLayout();
      return true;
    } catch (err) {
      hideLoading();
      pendingOpenBookId = null;
      record.tabId = tab.id;
      record.bookId = null;
      if (index === focused) {
        toast('Could not open that book: ' + (err.message || err), { kind: 'error' });
      }
      return false;
    }
  }

  function syncSplitLayout() {
    const secondary = panes[1];
    readerBody.classList.toggle('is-split', Boolean(secondary) && !secondary.stage.hidden);
    // A pane that just appeared has never been measured at its new width.
    requestAnimationFrame(() => {
      for (const record of panes) if (record) record.pane.onResize();
    });
  }

  function setSplitVisible(visible) {
    const record = ensurePane(1);
    record.stage.hidden = !visible;
    if (!visible) unmountPane(1);
    syncSplitLayout();
    if (!visible && focused === 1) {
      focused = 0;
      reader.dataset.focus = '0';
      syncChromeForPane();
    }
  }

  function capturePaneState(index = focused) {
    const record = paneRecord(index);
    if (!record || !record.pane.isOpen) return null;
    return record.pane.captureState();
  }

  // ---------------------------- start surface -----------------------------

  let startWired = false;

  function showStart() {
    const start = $('readerStart');
    if (!start) return;
    start.hidden = false;
    readerBody.classList.add('is-start');
    if (!startWired) {
      startWired = true;
      const openBtn = $('startOpenBtn');
      if (openBtn) {
        openBtn.addEventListener('click', async () => {
          const res = await window.flipbook.importBooks().catch(() => null);
          const imported = res && Array.isArray(res.imported) ? res.imported : [];
          if (!imported.length) return;
          for (const book of imported) {
            if (window.TabManager) window.TabManager.openBook(book.id, { force: true });
          }
        });
      }
      const browseBtn = $('startBrowseBtn');
      if (browseBtn) browseBtn.addEventListener('click', () => goToLibrary());
    }
    renderStartRecent();
  }

  function hideStart() {
    const start = $('readerStart');
    if (start) start.hidden = true;
    readerBody.classList.remove('is-start');
  }

  async function renderStartRecent() {
    const list = $('startRecent');
    if (!list) return;
    list.replaceChildren();
    let books = [];
    try {
      books = (await window.flipbook.listBooks({ sort: 'last_opened_at', order: 'desc', limit: 8 })) || [];
    } catch (_) {
      books = [];
    }
    books = books.filter((b) => b && b.last_opened_at).slice(0, 8);
    if (!books.length) {
      const empty = document.createElement('div');
      empty.className = 'start__empty';
      empty.textContent = 'Nothing read yet. Open a PDF to start.';
      list.appendChild(empty);
      return;
    }
    for (const book of books) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'start__item';
      item.title = book.title || 'Untitled';
      const label = document.createElement('span');
      label.className = 'start__item-title';
      label.textContent = book.title || 'Untitled';
      const meta = document.createElement('span');
      meta.className = 'start__item-meta';
      meta.textContent = book.page_count ? `${book.page_count} pages` : '';
      item.append(label, meta);
      item.addEventListener('click', () => {
        if (window.TabManager) window.TabManager.openBook(book.id);
      });
      list.appendChild(item);
    }
  }

  // -------------------------------- closing -------------------------------

  /**
   * Leave the reader without forgetting the workspace. Tabs and their reading
   * positions survive; the parsed documents are released so a background
   * reader is not holding memory that nothing is drawing.
   */
  function hide() {
    flushProgressSave();
    if (window.Annotations && window.Annotations.close) window.Annotations.close();
    if (window.AIAssistant && window.AIAssistant.onDocumentClose) window.AIAssistant.onDocumentClose();
    if (window.AIText && window.AIText.reset) window.AIText.reset();
    for (const index of [1, 0]) if (panes[index]) unmountPane(index);
    reader.hidden = true;
    reader.classList.remove('is-full', 'edge-top', 'edge-bottom', 'annotate');
    readerBody.classList.remove('is-split');
    $('readerPanel').classList.remove('is-open');
    $('readerDisplayPop').hidden = true;
    closePageView();
    $('findBar').hidden = true;
    focused = 0;
    currentBookId = null;
    currentBook = null;
    currentBookmarks = [];
    currentNotes = [];
    updateBookmarkUI();
    if (window.Reader && window.Reader.resetPanel) window.Reader.resetPanel();
    if (window.Library && window.Library.refresh) window.Library.refresh();
  }

  /** Back to the library, keeping the tabs alive. */
  function goToLibrary() {
    const prefersReduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!prefersReduced && !reader.hidden) {
      reader.classList.add('reader-closing');
      setTimeout(() => {
        reader.classList.remove('reader-closing');
        if (window.TabManager) window.TabManager.goToLibrary();
        else hide();
      }, 220);
    } else {
      if (window.TabManager) window.TabManager.goToLibrary();
      else hide();
    }
  }

  function close() {
    hide();
  }

  // ------------------------------- refitting ------------------------------

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      for (const record of panes) {
        if (!record || !record.pane.isOpen) continue;
        record.pane.onResize();
      }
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
      for (const record of panes) if (record) record.pane.onResize();
      setTimeout(() => {
        for (const record of panes) if (record) record.pane.onResize();
      }, 80);
    });
    if (window.Annotations && window.Annotations.align) {
      setTimeout(() => window.Annotations.align(), 120);
    }
  }

  window.addEventListener('flipbook:fullscreen', (e) => onFullScreenChange(!!e.detail));

  // Edge-reveal chrome with momentum peek.
  let edgeTimer = null;
  reader.addEventListener('mousemove', (e) => {
    if (!reader.classList.contains('is-full')) return;
    const h = window.innerHeight;
    const edgeBand = Math.max(48, Math.round(h * 0.06));
    const peekBand = Math.max(96, Math.round(h * 0.13));

    const edgeTop = e.clientY <= edgeBand;
    const edgeBottom = e.clientY >= h - edgeBand;
    const peekTop = !edgeTop && e.clientY <= peekBand;
    const peekBottom = !edgeBottom && e.clientY >= h - peekBand;

    if (edgeTop || edgeBottom || peekTop || peekBottom) {
      if (edgeTimer) {
        clearTimeout(edgeTimer);
        edgeTimer = null;
      }
      reader.classList.toggle('edge-top', edgeTop);
      reader.classList.toggle('edge-bottom', edgeBottom);
      reader.classList.toggle('peek-top', peekTop);
      reader.classList.toggle('peek-bottom', peekBottom);
    } else if (!edgeTimer) {
      edgeTimer = setTimeout(() => {
        edgeTimer = null;
        if (reader.classList.contains('is-full')) {
          reader.classList.remove('edge-top', 'edge-bottom', 'peek-top', 'peek-bottom');
        }
      }, 1100);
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
      reader.classList.remove('peek-top', 'peek-bottom');
      reader.classList.toggle('edge-top', sel.includes('top'));
      reader.classList.toggle('edge-bottom', sel.includes('bottom'));
    });
  });

  // ------------------------- loading / stream progress --------------------

  if (window.DocumentRegistry) {
    window.DocumentRegistry.onProgress((event) => {
      if (!pendingOpenBookId || event.bookId !== pendingOpenBookId) return;
      if (event.phase === 'streaming') {
        const pct = event.percent || (event.total ? Math.round((event.received / event.total) * 100) : 0);
        const text = event.total
          ? `Streaming… ${formatBytes(event.received)} / ${formatBytes(event.total)} (${pct}%)`
          : `Streaming… ${formatBytes(event.received)}`;
        setLoadingProgress(event.total ? event.received / event.total : Math.min(0.9, (pct || 50) / 100), text);
      } else if (event.phase === 'parsing') {
        setLoadingProgress(0.92, 'Opening book…');
      }
    });
  }

  // ----------------------------- page overview ----------------------------

  let pageViewToken = 0;

  function closePageView() {
    const pv = $('readerPageView');
    if (!pv || pv.hidden) return;
    pv.hidden = true;
    pv.classList.remove('is-open');
    pageViewToken++;
  }

  async function openPageView() {
    const pane = activePane();
    if (!pane || !pane.isOpen) return;
    const pv = $('readerPageView');
    const body = $('pageViewBody');
    const token = ++pageViewToken;

    $('pageViewCount').textContent = `${pane.total} page${pane.total === 1 ? '' : 's'}`;
    body.replaceChildren();
    pv.hidden = false;
    pv.classList.add('is-open');
    if (window.Icons && window.Icons.hydrate) window.Icons.hydrate(pv);

    const currentIdx = pane.pageIndex;

    for (let i = 0; i < pane.total; i++) {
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

    renderPageThumbs(token, currentIdx);

    const current = body.querySelector('.pageview__item.is-current');
    if (current && current.scrollIntoView) current.scrollIntoView({ block: 'center' });
  }

  async function renderPageThumbs(token, currentIdx) {
    const pane = activePane();
    if (!pane) return;
    const pdf = pane.pdf;
    const items = $('pageViewBody').querySelectorAll('.pageview__item');
    for (let i = 0; i < items.length; i++) {
      if (token !== pageViewToken || !pdf) return;
      const thumb = items[i].querySelector('.pageview__thumb');
      if (!thumb) continue;
      try {
        const pg = await pdf.getPage(i + 1);
        if (token !== pageViewToken) return;
        const base = pg.getViewport({ scale: 1 });
        const vp = pg.getViewport({ scale: 220 / base.width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        await pg.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport: vp }).promise;
        if (token !== pageViewToken) return;
        thumb.replaceChildren(canvas);
      } catch (err) {
        thumb.textContent = '';
      }
    }
    void currentIdx;
  }

  // ---------------------- pinch / scroll sensitivity ----------------------

  let pinchAccum = 0;
  let rerasterTimer = null;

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
      const pane = activePane();
      if (pane) pane.rerasterizeForZoom();
    }, 260);
  }

  let horizontalAccum = 0;
  let horizontalFlipTimer = null;

  reader.addEventListener(
    'wheel',
    (e) => {
      const pane = activePane();
      if (!pane) return;
      if (!e.ctrlKey) {
        // Two fingers scrolling:
        // Case A: When zoomed in, pan by trackpad delta
        const record = panes[focused];
        if (record && record.stage && record.stage.classList.contains('is-zoomed')) {
          e.preventDefault();
          const factor = scrollFactor();
          record.stage.scrollLeft += e.deltaX * factor;
          record.stage.scrollTop += e.deltaY * factor;
          return;
        }

        // Case B: In normal unzoomed reading, two-finger horizontal swipe/sliding turns the page
        const dX = e.deltaX;
        const dY = e.deltaY;
        if (Math.abs(dX) > Math.abs(dY) && Math.abs(dX) > 4) {
          e.preventDefault();
          horizontalAccum += dX;
          clearTimeout(horizontalFlipTimer);
          horizontalFlipTimer = setTimeout(() => {
            horizontalAccum = 0;
          }, 180);

          const SWIPE_THRESHOLD = 50;
          if (Math.abs(horizontalAccum) >= SWIPE_THRESHOLD) {
            if (horizontalAccum > 0) {
              pane.next();
            } else {
              pane.prev();
            }
            horizontalAccum = 0;
          }
          return;
        }
        return;
      }
      e.preventDefault();
      const sens = sensitivity();
      pinchAccum += e.deltaY;
      if (Math.abs(pinchAccum) >= sens.threshold) {
        const steps = Math.trunc(pinchAccum / sens.threshold);
        pinchAccum -= steps * sens.threshold;
        setZoom(pane.zoomPct - steps * sens.step);
      }
      scheduleRerasterize();
    },
    { passive: false }
  );

  // ------------------------- bookmarks & notes ---------------------------

  let currentBookmarks = [];
  let currentNotes = [];
  let currentPanelTab = 'bookmarks';

  function updateBookmarkUI() {
    const markBtn = $('readerMarkBtn');
    if (!markBtn) return;
    const pane = activePane();
    if (!currentBookId || !pane || !pane.isOpen) {
      markBtn.classList.remove('is-active');
      markBtn.title = 'Add Bookmark (⌘⇧B)';
      markBtn.setAttribute('aria-label', 'Add bookmark');
      return;
    }
    const page = pane.page;
    const isBookmarked = currentBookmarks.some((b) => Number(b.page) === Number(page));
    markBtn.classList.toggle('is-active', isBookmarked);
    markBtn.title = isBookmarked ? 'Remove Bookmark (⌘⇧B)' : 'Add Bookmark (⌘⇧B)';
    markBtn.setAttribute('aria-label', isBookmarked ? 'Remove bookmark' : 'Add bookmark');
  }

  async function loadBookmarks(bookId) {
    if (!bookId) {
      currentBookmarks = [];
      return;
    }
    try {
      currentBookmarks = (await window.flipbook.listBookmarks(bookId)) || [];
      currentBookmarks.sort((a, b) => a.page - b.page);
    } catch (_) {
      currentBookmarks = [];
    }
    updateBookmarkUI();
  }

  async function loadNotes(bookId) {
    if (!bookId) {
      currentNotes = [];
      return;
    }
    try {
      currentNotes = (await window.flipbook.listNotes(bookId)) || [];
    } catch (_) {
      currentNotes = [];
    }
  }

  async function toggleBookmark() {
    const pane = activePane();
    if (!currentBookId || !pane) return;
    const page = pane.page;
    const existing = currentBookmarks.find((b) => Number(b.page) === Number(page));
    if (existing) {
      try {
        await window.flipbook.removeBookmark(existing.id);
        currentBookmarks = currentBookmarks.filter((b) => b.id !== existing.id);
        window.FB.toast(`Removed bookmark for page ${page}`);
      } catch (err) {
        window.FB.toast('Could not remove bookmark: ' + err.message, { kind: 'error' });
      }
    } else {
      try {
        const label = `Page ${page}`;
        const id = await window.flipbook.addBookmark(currentBookId, page, label);
        currentBookmarks.push({ id, book_id: currentBookId, page, label, created_at: new Date().toISOString() });
        currentBookmarks.sort((a, b) => a.page - b.page);
        window.FB.toast(`Bookmarked page ${page}`);
      } catch (err) {
        window.FB.toast('Could not add bookmark: ' + err.message, { kind: 'error' });
      }
    }
    updateBookmarkUI();
    if ($('readerPanel').classList.contains('is-open')) refreshPanel();
  }

  async function removeBookmark(id) {
    if (!id) return;
    try {
      await window.flipbook.removeBookmark(id);
      currentBookmarks = currentBookmarks.filter((b) => b.id !== id);
      window.FB.toast('Bookmark removed');
    } catch (err) {
      window.FB.toast('Could not remove bookmark: ' + err.message, { kind: 'error' });
    }
    updateBookmarkUI();
    if ($('readerPanel').classList.contains('is-open')) refreshPanel();
  }

  async function addNote(content) {
    const pane = activePane();
    if (!currentBookId || !content || !content.trim()) return;
    const page = pane ? pane.page : 1;
    try {
      const id = await window.flipbook.addNote(currentBookId, page, content.trim());
      currentNotes.unshift({ id, book_id: currentBookId, page, content: content.trim(), created_at: new Date().toISOString() });
      window.FB.toast(`Note added for page ${page}`);
      if (window.TabManager && window.TabManager.markUnsaved) window.TabManager.markUnsaved(currentBookId, false);
      refreshPanel();
    } catch (err) {
      window.FB.toast('Could not add note: ' + err.message, { kind: 'error' });
    }
  }

  async function removeNote(id) {
    if (!id) return;
    try {
      if (window.flipbook.removeNote) await window.flipbook.removeNote(id);
      currentNotes = currentNotes.filter((n) => n.id !== id);
      window.FB.toast('Note removed');
      refreshPanel();
    } catch (err) {
      window.FB.toast('Could not remove note: ' + err.message, { kind: 'error' });
    }
  }

  function renderBookmarksTab(body) {
    if (!currentBookmarks.length) {
      const empty = document.createElement('div');
      empty.className = 'panel-empty';
      const icon = document.createElement('div');
      icon.style.marginBottom = 'var(--space-2)';
      icon.appendChild(window.Icons.icon('bookmark', { size: 28 }));
      const title = document.createElement('div');
      title.style.fontWeight = 'var(--weight-semibold)';
      title.style.marginBottom = 'var(--space-1)';
      title.textContent = 'No bookmarks yet';
      const desc = document.createElement('div');
      desc.textContent = 'Click the bookmark icon in the toolbar or press ⌘⇧B to bookmark the current page.';
      empty.appendChild(icon);
      empty.appendChild(title);
      empty.appendChild(desc);
      body.appendChild(empty);
      return;
    }

    for (const bm of currentBookmarks) {
      const item = document.createElement('div');
      item.className = 'bm-item';
      item.tabIndex = 0;
      item.role = 'button';
      item.setAttribute('aria-label', `Jump to page ${bm.page}`);

      const page = document.createElement('span');
      page.className = 'bm-item__page';
      page.textContent = `p. ${bm.page}`;

      const label = document.createElement('span');
      label.className = 'bm-item__label';
      label.textContent = bm.label || `Page ${bm.page}`;

      const del = document.createElement('button');
      del.className = 'iconbtn iconbtn--xs';
      del.type = 'button';
      del.title = 'Remove bookmark';
      del.setAttribute('aria-label', `Remove bookmark for page ${bm.page}`);
      del.appendChild(window.Icons.icon('trash', { size: 12 }));
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        removeBookmark(bm.id);
      });

      item.appendChild(page);
      item.appendChild(label);
      item.appendChild(del);

      item.addEventListener('click', () => goToPageNumber(bm.page));
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          goToPageNumber(bm.page);
        }
      });

      body.appendChild(item);
    }
  }

  function renderNotesTab(body) {
    const pane = activePane();
    const page = pane ? pane.page : 1;

    const form = document.createElement('div');
    form.className = 'note-form';

    const textarea = document.createElement('textarea');
    textarea.className = 'panel-field';
    textarea.placeholder = `Add a note for page ${page}…`;
    textarea.rows = 3;

    const row = document.createElement('div');
    row.className = 'note-form__actions';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'btn btn--primary btn--sm';
    saveBtn.type = 'button';
    saveBtn.textContent = 'Save Note';
    saveBtn.addEventListener('click', () => {
      if (textarea.value.trim()) {
        addNote(textarea.value);
        textarea.value = '';
      }
    });

    row.appendChild(saveBtn);
    form.appendChild(textarea);
    form.appendChild(row);
    body.appendChild(form);

    if (!currentNotes.length) {
      const empty = document.createElement('div');
      empty.className = 'panel-empty';
      const icon = document.createElement('div');
      icon.style.marginBottom = 'var(--space-2)';
      icon.appendChild(window.Icons.icon('note', { size: 28 }));
      const title = document.createElement('div');
      title.style.fontWeight = 'var(--weight-semibold)';
      title.style.marginBottom = 'var(--space-1)';
      title.textContent = 'No notes yet';
      const desc = document.createElement('div');
      desc.textContent = 'Type a thought or highlight note above to save it with this page.';
      empty.appendChild(icon);
      empty.appendChild(title);
      empty.appendChild(desc);
      body.appendChild(empty);
      return;
    }

    for (const note of currentNotes) {
      const item = document.createElement('div');
      item.className = 'note-item';

      const head = document.createElement('div');
      head.className = 'note-item__head';

      const pageEl = document.createElement('span');
      pageEl.className = 'note-item__page';
      pageEl.textContent = note.page ? `Page ${note.page}` : 'General Note';
      pageEl.style.cursor = note.page ? 'pointer' : 'default';
      if (note.page) {
        pageEl.title = `Jump to page ${note.page}`;
        pageEl.addEventListener('click', () => goToPageNumber(note.page));
      }

      const del = document.createElement('button');
      del.className = 'iconbtn iconbtn--xs';
      del.type = 'button';
      del.title = 'Delete note';
      del.setAttribute('aria-label', 'Delete note');
      del.appendChild(window.Icons.icon('trash', { size: 12 }));
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        removeNote(note.id);
      });

      head.appendChild(pageEl);
      head.appendChild(del);

      const contentEl = document.createElement('div');
      contentEl.className = 'note-item__body';
      contentEl.textContent = note.content;

      item.appendChild(head);
      item.appendChild(contentEl);
      body.appendChild(item);
    }
  }

  function refreshPanel() {
    const body = $('readerPanelBody');
    if (!body) return;
    body.replaceChildren();

    document.querySelectorAll('[data-rtab]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.rtab === currentPanelTab);
    });

    const related = $('readerRelated');
    const isRelated = currentPanelTab === 'related';
    body.hidden = isRelated;
    if (related) related.hidden = !isRelated;
    if (isRelated) {
      if (window.Discovery && window.Discovery.renderRelated) window.Discovery.renderRelated(related);
      return;
    }

    if (currentPanelTab === 'bookmarks') renderBookmarksTab(body);
    else renderNotesTab(body);
  }

  document.querySelectorAll('[data-rtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentPanelTab = btn.dataset.rtab;
      refreshPanel();
    });
  });

  $('readerDiscoverBtn').addEventListener('click', () => {
    const panel = $('readerPanel');
    if (panel.classList.contains('is-open') && currentPanelTab === 'related') {
      panel.classList.remove('is-open');
      return;
    }
    currentPanelTab = 'related';
    panel.classList.add('is-open');
    refreshPanel();
  });

  window.__flipbookPanel = {
    open: (tab) => {
      currentPanelTab = tab || 'bookmarks';
      $('readerPanel').classList.add('is-open');
      refreshPanel();
    },
    current: () => currentPanelTab
  };

  $('readerNotesBtn').addEventListener('click', () => {
    const panel = $('readerPanel');
    panel.classList.toggle('is-open');
    if (panel.classList.contains('is-open') && window.Reader && window.Reader.refreshPanel) window.Reader.refreshPanel();
  });
  $('readerPanelClose').addEventListener('click', () => $('readerPanel').classList.remove('is-open'));

  $('readerMarkBtn').addEventListener('click', () => {
    if (window.Reader && window.Reader.addBookmark) window.Reader.addBookmark();
  });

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

  $('readerTocBtn').addEventListener('click', () => openPageView());
  $('pageViewClose').addEventListener('click', () => closePageView());
  $('readerPageView').addEventListener('click', (e) => {
    if (e.target === $('readerPageView')) closePageView();
  });

  $('readerThemeBtn').addEventListener('click', () => {
    setPaper(currentPaper === 'dark' ? 'light' : 'dark');
  });

  // ------------------------------- keyboard -------------------------------

  function onKeyDown(e) {
    if (reader.hidden) return;
    const tag = e.target.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable;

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
        goToLibrary();
      }
      return;
    }

    if (typing) return;
    const pane = activePane();
    if (!pane || !pane.isOpen) return;

    const meta = e.metaKey || e.ctrlKey;

    // Tab navigation lives here as well as in the menu, so the keys still work
    // when the reader was opened without going through a menu item.
    if (meta && e.shiftKey && e.code === 'BracketLeft') {
      e.preventDefault();
      if (window.TabManager) window.TabManager.cycle(-1);
      return;
    }
    if (meta && e.shiftKey && e.code === 'BracketRight') {
      e.preventDefault();
      if (window.TabManager) window.TabManager.cycle(1);
      return;
    }
    if (meta && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      if (window.TabManager) window.TabManager.cycle(e.key === 'ArrowRight' ? 1 : -1);
      return;
    }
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
      setZoom(pane.zoomPct + 10);
      return;
    }
    if (meta && e.key === '-') {
      e.preventDefault();
      setZoom(pane.zoomPct - 10);
      return;
    }

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
      case 'PageDown':
        e.preventDefault();
        pane.next();
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'PageUp':
        e.preventDefault();
        pane.prev();
        break;
      case 'Home':
        e.preventDefault();
        goToPage(0);
        break;
      case 'End':
        e.preventDefault();
        goToPage(pane.total - 1);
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

  let findMatches = [];
  let findIndex = -1;
  let findToken = 0;

  async function runFind(query) {
    const pane = activePane();
    findMatches = [];
    findIndex = -1;
    const countEl = $('findCount');
    const q = query.trim().toLowerCase();
    if (!q || !pane || !pane.pdf) {
      countEl.textContent = '';
      return;
    }
    const token = ++findToken;
    for (let i = 1; i <= pane.total; i++) {
      if (token !== findToken) return;
      try {
        const text = await pane.pageText(i);
        if (text.toLowerCase().includes(q)) findMatches.push(i);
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

  // -------------------------------- wiring --------------------------------

  $('readerBack').addEventListener('click', goToLibrary);
  $('readerClose').addEventListener('click', () => {
    if (window.TabManager) window.TabManager.closeActive();
    else hide();
  });
  $('readerNext').addEventListener('click', () => {
    const pane = activePane();
    if (pane) pane.next();
  });
  $('readerPrev').addEventListener('click', () => {
    const pane = activePane();
    if (pane) pane.prev();
  });
  $('navNext').addEventListener('click', () => {
    const pane = activePane();
    if (pane) pane.next();
  });
  $('navPrev').addEventListener('click', () => {
    const pane = activePane();
    if (pane) pane.prev();
  });
  $('readerFullBtn').addEventListener('click', toggleFull);
  $('readerAudioBtn').addEventListener('click', () => setSound(!soundOn));

  pageInput.addEventListener('change', () => goToPageNumber(pageInput.value));
  pageInput.addEventListener('focus', () => pageInput.select());
  // ----------------------- filmstrip / scrub preview -----------------------
  const scrubPreview = $('readerScrubPreview');
  const scrubCanvas = $('scrubPreviewCanvas');
  const scrubPageEl = $('scrubPreviewPage');
  const scrubTotalEl = $('scrubPreviewTotal');
  const scrubShimmer = $('scrubPreviewShimmer');
  const scrubThumbCache = new Map();
  let scrubRenderToken = 0;
  let scrubInertiaTimer = null;

  function updateScrubPreview(clientX) {
    const pane = activePane();
    if (!pane || !pane.total || !scrubPreview || !scrub) return;

    const scrubRect = scrub.getBoundingClientRect();
    if (scrubRect.width <= 0) return;
    const clampedX = Math.max(scrubRect.left, Math.min(clientX, scrubRect.right));
    const frac = (clampedX - scrubRect.left) / scrubRect.width;
    const targetPage = Math.max(1, Math.min(pane.total, Math.round(frac * (pane.total - 1)) + 1));

    // Align preview horizontally with cursor, constrained within viewport
    const halfWidth = 70;
    const popX = Math.max(halfWidth + 12, Math.min(window.innerWidth - halfWidth - 12, clampedX));
    scrubPreview.style.left = `${popX}px`;
    scrubPreview.hidden = false;
    scrubPreview.classList.add('is-active');

    if (scrubPageEl) scrubPageEl.textContent = `Page ${targetPage}`;
    if (scrubTotalEl) scrubTotalEl.textContent = `/ ${pane.total}`;

    renderScrubThumbnail(targetPage, pane);
    return targetPage;
  }

  async function renderScrubThumbnail(pageNumber, pane) {
    if (!scrubCanvas || !pane || !pane.pdf) return;
    const token = ++scrubRenderToken;

    if (scrubThumbCache.has(pageNumber)) {
      const cached = scrubThumbCache.get(pageNumber);
      scrubCanvas.width = cached.width;
      scrubCanvas.height = cached.height;
      const ctx = scrubCanvas.getContext('2d');
      ctx.drawImage(cached, 0, 0);
      if (scrubShimmer) scrubShimmer.hidden = true;
      return;
    }

    if (scrubShimmer) scrubShimmer.hidden = false;
    try {
      const page = await pane.pdf.getPage(pageNumber);
      if (token !== scrubRenderToken) return;
      const baseVp = page.getViewport({ scale: 1 });
      const targetW = 120;
      const scale = targetW / baseVp.width;
      const vp = page.getViewport({ scale });

      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.floor(vp.width));
      offscreen.height = Math.max(1, Math.floor(vp.height));
      const ctx = offscreen.getContext('2d', { alpha: false });
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      if (token !== scrubRenderToken) return;
      scrubThumbCache.set(pageNumber, offscreen);

      scrubCanvas.width = offscreen.width;
      scrubCanvas.height = offscreen.height;
      const mainCtx = scrubCanvas.getContext('2d');
      mainCtx.drawImage(offscreen, 0, 0);
      if (scrubShimmer) scrubShimmer.hidden = true;
    } catch (_) {
      // Keep previous canvas on render error
    }
  }

  function hideScrubPreview() {
    if (!scrubPreview) return;
    scrubPreview.classList.remove('is-active');
    setTimeout(() => {
      if (!scrubPreview.classList.contains('is-active')) {
        scrubPreview.hidden = true;
      }
    }, 180);
  }

  scrub.addEventListener('pointermove', (e) => {
    updateScrubPreview(e.clientX);
  });
  scrub.addEventListener('pointerleave', () => {
    hideScrubPreview();
  });
  scrub.addEventListener('input', () => {
    const pane = activePane();
    if (!pane) return;
    pageInput.value = scrub.value;
    const scrubRect = scrub.getBoundingClientRect();
    const frac = Number(scrub.max) > 1 ? (Number(scrub.value) - 1) / (Number(scrub.max) - 1) : 0;
    const clientX = scrubRect.left + frac * scrubRect.width;
    updateScrubPreview(clientX);

    // Inertial scrolling update
    clearTimeout(scrubInertiaTimer);
    scrubInertiaTimer = setTimeout(() => {
      goToPageNumber(scrub.value);
    }, 90);
  });
  scrub.addEventListener('change', () => {
    hideScrubPreview();
    goToPageNumber(scrub.value);
  });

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

  // -------------------------------- public --------------------------------

  window.Reader = {
    // Opening by id is a tab operation: the tab manager decides whether to
    // reuse the tab already showing that book or to add another.
    openBook(bookId) {
      if (window.TabManager) return window.TabManager.openBook(bookId);
      return Promise.resolve(false);
    },
    mountTab,
    unmountPane,
    focusPane,
    setSplitVisible,
    capturePaneState,
    captureViewState: () => capturePaneState(focused),
    hide,
    close,
    goToLibrary,
    setPaper,
    setZoom,
    setZoomSensitivity,
    setScrollSensitivity,
    get zoomSensitivity() {
      return zoomSensitivity;
    },
    get scrollSensitivity() {
      return scrollSensitivity;
    },
    setSound,
    refit() {
      for (const record of panes) if (record) record.pane.refit();
    },
    goToPageNumber,
    addBookmark: toggleBookmark,
    toggleBookmark,
    removeBookmark,
    refreshPanel,
    resetPanel: () => {
      $('readerPanel').classList.remove('is-open');
    },
    listBookmarks() {
      return currentBookmarks;
    },
    listNotes() {
      return currentNotes;
    },
    nextPage() {
      const pane = activePane();
      if (pane) pane.next();
    },
    prevPage() {
      const pane = activePane();
      if (pane) pane.prev();
    },
    page() {
      const pane = activePane();
      return pane ? pane.page : 1;
    },
    get total() {
      const pane = activePane();
      return pane ? pane.total : 0;
    },
    get bookId() {
      return currentBookId;
    },
    get book() {
      return currentBook;
    },
    get focusedPane() {
      return focused;
    },
    isOpen() {
      return !reader.hidden;
    },
    isSplit() {
      return Boolean(panes[1] && !panes[1].stage.hidden && panes[1].tabId);
    },
    /** The rendered page node, or null when that page is a placeholder. */
    pageElement(pageNumber) {
      const pane = activePane();
      return pane ? pane.pageElement(pageNumber) : null;
    },
    async textInfo(pageNumber) {
      const pane = activePane();
      return pane ? pane.textInfo(pageNumber) : null;
    },
    async pageText(pageNumber) {
      const pane = activePane();
      return pane ? pane.pageText(pageNumber) : '';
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
  window.addEventListener('pagehide', () => flushProgressSave());
  window.addEventListener('blur', () => flushProgressSave());

  window.__flipbookReader = { onFullScreenChange };
})();