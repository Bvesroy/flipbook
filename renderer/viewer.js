/* ============================================================================
   Reader. Page-flip rendering, progress, resume, bookmarks, annotations and
   full-screen chrome behaviour all preserved from the previous implementation;
   what changed is the surface, the chrome and the keyboard model.
   ========================================================================== */
(() => {
  const { $, toast, showLoading, setLoadingProgress, hideLoading, formatPages } = window.FB;

  const reader = $('reader');
  const stage = $('readerStage');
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

  let soundOn = localStorage.getItem('flipbook.pageSound') !== 'false';
  let currentPaper = localStorage.getItem('flipbook.paper') || 'light';
  let zoomPct = Number(localStorage.getItem('flipbook.readingZoom') || 100);
  let audioCtx = null;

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
  }

  function setZoom(pct) {
    zoomPct = pct;
    localStorage.setItem('flipbook.readingZoom', String(pct));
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
    reader.hidden = false;
    showLoading('Opening book…');
    try {
      const book = await window.flipbook.openBook(bookId);
      if (!book) throw new Error('Book not found');
      currentBook = book;
      currentBookId = book.id;
      titleEl.textContent = book.title || 'Untitled';
      const buf = await window.flipbook.readFile(book.id);
      await renderPDF(buf, book);
      hideLoading();
      return true;
    } catch (err) {
      hideLoading();
      close();
      toast('Could not open that book: ' + err.message, { kind: 'error' });
      return false;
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

    PDF = await pdfjsLib.getDocument({ data: buf }).promise;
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
    const pageEls = [];

    for (let i = 0; i < total; i++) {
      setLoadingProgress((i + 1) / total, `Rendering ${i + 1} of ${total}…`);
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
    }

    setLoadingProgress(1, 'Building the book…');
    await new Promise((r) => setTimeout(r, 40));

    const rect = BE.getBoundingClientRect();
    let bw = rect.width - 16;
    let bh = rect.height;
    if (bh / aspect > bw) bh = bw * aspect;
    else bw = bh / aspect;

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
      playFlipSound();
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

    syncPageUI();

    if (window.Annotations && window.Annotations.open) {
      window.Annotations.open(currentBookId, pageEls);
    }
  }

  // -------------------------------- close ---------------------------------

  function close() {
    flushProgressSave();
    if (window.Annotations && window.Annotations.close) window.Annotations.close();
    if (flip) {
      try {
        flip.destroy();
      } catch (err) {
        /* already gone */
      }
      flip = null;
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
    $('findBar').hidden = true;
    if (window.Reader && window.Reader.resetPanel) window.Reader.resetPanel();
    if (window.Library && window.Library.refresh) window.Library.refresh();
  }

  // ------------------------------- refitting ------------------------------

  function refit() {
    if (!flip) return;
    const rect = BE.getBoundingClientRect();
    let bw = rect.width - 16;
    let bh = rect.height;
    if (bh / aspect > bw) bh = bw * aspect;
    else bw = bh / aspect;
    if (bw > 0 && bh > 0) flip.update({ width: bw, height: bh });
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!flip) return;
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
  const zoomSlider = $('readerZoom');
  zoomSlider.addEventListener('input', () => setZoom(Number(zoomSlider.value)));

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

  // Contents button doubles as "go to page 1" when no outline is available.
  $('readerTocBtn').addEventListener('click', () => {
    goToPageNumber(1);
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
      setZoom(Math.min(200, zoomPct + 10));
      zoomSlider.value = String(zoomPct);
      return;
    }
    if (meta && e.key === '-') {
      e.preventDefault();
      setZoom(Math.max(60, zoomPct - 10));
      zoomSlider.value = String(zoomPct);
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

  window.addEventListener('beforeunload', () => flushProgressSave());
  window.addEventListener('blur', () => flushProgressSave());

  // Expose for the main process full-screen event bridge.
  window.__flipbookReader = { onFullScreenChange };
})();
