/* ============================================================================
   Document pane: one page-flip surface rendering one already-parsed document.

   This is the reader's rendering engine, lifted out of viewer.js so that the
   chrome (toolbar, bookmarks, notes, find) can be bound to whichever pane is
   focused. Two panes exist in Split View; one exists the rest of the time.

   A pane owns no document identity. It is handed a pdf.js proxy by the caller
   (which got it from DocumentRegistry) and a view state, renders that state,
   and can report its state back. That division is what lets the same PDF be
   open in two tabs at two different pages without a second parse.
   ========================================================================== */
(() => {
  const SOUNDLESS = { onFlip: null, onPageRendered: null, onState: null, onError: null };

  class DocumentPane {
    constructor(host, hooks = {}) {
      this.host = host;
      this.hooks = { ...SOUNDLESS, ...hooks };
      this.pdf = null;
      this.book = null;
      this.total = 0;
      this.flip = null;
      this.aspect = 1;
      this.zoomPct = 100;
      this.baseW = 0;
      this.baseH = 0;
      this.renderedScale = 1;
      this.pageCanvases = [];
      this.pageEls = [];
      this.scheduleNearbyPages = null;
      this.renderPageAtIndex = null;
      this.rerasterToken = 0;
      this.scheduleTimer = null;
      this.resignaling = false;
      this.lastDirection = 1;
      this.streamed = false;

      this.el = document.createElement('div');
      this.el.className = 'reader__book';
      this.el.dataset.pane = 'primary';
      this.host.appendChild(this.el);
    }

    get isOpen() {
      return Boolean(this.pdf && this.flip);
    }

    get page() {
      return this.flip ? this.flip.getCurrentPageIndex() + 1 : 1;
    }

    get pageIndex() {
      return this.flip ? this.flip.getCurrentPageIndex() : 0;
    }

    // ------------------------------- opening -------------------------------

    /** Render `pdf` at the given view state. Resolves once the opening spread
     *  has pixels, so a tab switch never shows an empty book. */
    /** page-flip's destroy() detaches the container it was given, so the pane
     *  puts its own element back before anything renders into it. */
    reattach() {
      if (this.el.parentElement !== this.host) this.host.appendChild(this.el);
    }

    async open({ book, pdf, page, zoom, scrollTop = 0, scrollLeft = 0, streamed = false }) {
      this.close();
      this.reattach();
      this.book = book || null;
      this.pdf = pdf;
      this.streamed = Boolean(streamed);
      this.total = pdf.numPages;
      if (zoom) this.zoomPct = Math.max(60, Math.min(200, Math.round(Number(zoom) || 100)));

      this.el.innerHTML = '';
      this.pageEls = [];
      this.pageCanvases = [];

      const initialPage = Math.max(1, Math.min(Math.round(Number(page) || 1), this.total));
      const initialZeroIdx = initialPage - 1;

      const pg1 = await pdf.getPage(1);
      const vp1 = pg1.getViewport({ scale: 1 });
      this.aspect = vp1.height / vp1.width;

      const renderScale = this.renderScaleFor(vp1);
      this.renderedScale = renderScale;

      const fragment = document.createDocumentFragment();
      for (let i = 0; i < this.total; i++) {
        const div = document.createElement('div');
        div.className = 'page';
        if (i === 0 || i === this.total - 1) div.dataset.density = 'hard';
        div.dataset.page = String(i + 1);

        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp1.width * renderScale);
        canvas.height = Math.round(vp1.height * renderScale);

        const placeholder = document.createElement('div');
        placeholder.className = 'page__placeholder';
        placeholder.innerHTML = `<span class="page__number">${i + 1}</span>`;

        div.appendChild(canvas);
        div.appendChild(placeholder);
        fragment.appendChild(div);
        this.pageEls.push(div);
        this.pageCanvases.push({ canvas, scale: renderScale, rendered: false, rendering: false });
      }
      this.el.appendChild(fragment);

      this.renderPageAtIndex = async (idx, scale = this.renderedScale) => {
        if (idx < 0 || idx >= this.total) return;
        const entry = this.pageCanvases[idx];
        if (!entry || entry.rendered || entry.rendering) return;
        entry.rendering = true;
        try {
          const pg = await this.pdf.getPage(idx + 1);
          const vp = pg.getViewport({ scale });
          const targetW = Math.round(vp.width);
          const targetH = Math.round(vp.height);

          // Draw off-screen, then blit once: a half-painted page never appears
          // during a flip.
          const offscreen = document.createElement('canvas');
          offscreen.width = targetW;
          offscreen.height = targetH;
          const offCtx = offscreen.getContext('2d', { alpha: false });
          offCtx.fillStyle = '#ffffff';
          offCtx.fillRect(0, 0, targetW, targetH);
          await pg.render({ canvasContext: offCtx, viewport: vp }).promise;
          pg.cleanup();

          const canvas = entry.canvas;
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
          }
          canvas.getContext('2d').drawImage(offscreen, 0, 0);

          entry.rendered = true;
          entry.scale = scale;
          const pageDiv = this.pageEls[idx];
          if (pageDiv) pageDiv.classList.add('is-rendered');
          if (this.hooks.onPageRendered) this.hooks.onPageRendered(idx + 1);
        } catch (_) {
          /* a page that fails to render keeps its placeholder */
        } finally {
          entry.rendering = false;
        }
      };

      this.scheduleNearbyPages = (currentIdx) => {
        clearTimeout(this.scheduleTimer);
        this.scheduleTimer = setTimeout(async () => {
          if (!this.flip || !this.pdf) return;
          const left = Math.floor(currentIdx / 2) * 2;
          const targets = [left, left + 1, left + 2, left + 3, left - 2, left - 1, left + 4, left + 5, left - 4, left - 3].filter(
            (i) => i >= 0 && i < this.total
          );
          for (const idx of targets) {
            if (!this.flip || !this.pdf) break;
            const entry = this.pageCanvases[idx];
            if (entry && !entry.rendered && !entry.rendering) {
              await this.renderPageAtIndex(idx, this.renderedScale);
              await new Promise((r) => setTimeout(r, 4));
            }
          }
        }, 15);
      };

      const initialLeft = Math.floor(initialZeroIdx / 2) * 2;
      const initialRight = initialLeft + 1;
      const initialRenders = [this.renderPageAtIndex(initialLeft, renderScale)];
      if (initialRight < this.total) initialRenders.push(this.renderPageAtIndex(initialRight, renderScale));
      await Promise.all(initialRenders);

      this.measureBase();
      const flipOpts = (window.FlipbookSettings && window.FlipbookSettings.getPageFlipOptions)
        ? window.FlipbookSettings.getPageFlipOptions(this.baseW, this.baseH, initialZeroIdx)
        : {
            width: Math.max(200, this.baseW),
            height: Math.max(200, this.baseH),
            size: 'stretch',
            drawShadow: true,
            flippingTime: 400,
            startPage: initialZeroIdx,
            showCover: false,
            swipeDistance: 20,
            clickEvent: true,
            disableFlipByClick: false,
            mobileScrollSupport: true,
            usePortrait: false,
            maxShadowOpacity: 0.7,
            minFlipWidth: 40
          };
      this.flip = new St.PageFlip(this.el, flipOpts);

      this.flip.loadFromHTML(this.el.querySelectorAll('.page'));

      this.flip.on('flip', () => {
        this.syncNearby();
        if (this.hooks.onFlip) this.hooks.onFlip(this.page);
      });
      this.flip.on('changeState', (e) => {
        const state = e && e.data != null ? e.data : (this.flip && this.flip.getState ? this.flip.getState() : '');
        if (state === 'flipping' || state === 'user_fold' || state === 'fold_corner') {
          this.el.classList.add('is-page-flipping');
          this.el.style.setProperty('--flip-shadow-intensity', '0.52');
          this.el.style.setProperty('--flip-curl-radius', '6px');
        } else {
          this.el.classList.remove('is-page-flipping');
          this.el.style.setProperty('--flip-shadow-intensity', '0.35');
          this.el.style.setProperty('--flip-curl-radius', '2px');
        }
        this.syncNearby();
        if (this.hooks.onState) this.hooks.onState(this.page);
      });

      this.refit();
      if (scrollTop || scrollLeft) this.applyScroll(scrollTop, scrollLeft);
      this.scheduleNearbyPages(initialZeroIdx);
      return this;
    }

    syncNearby() {
      if (!this.flip) return;
      this.scheduleNearbyPages?.(this.flip.getCurrentPageIndex());
    }

    // ------------------------------ navigation -----------------------------

    async slidePageTo(targetZeroBased, direction = null) {
      if (!this.flip) return;
      const idx = Math.max(0, Math.min(Math.round(targetZeroBased), this.total - 1));
      const current = this.flip.getCurrentPageIndex ? this.flip.getCurrentPageIndex() : 0;
      if (idx === current) return this.page;

      const dir = direction != null ? direction : (idx < current ? -1 : 1);
      const stage = this.el;
      const outClass = dir > 0 ? 'reader-slide-out-left' : 'reader-slide-out-right';
      const inClass = dir > 0 ? 'reader-slide-in-right' : 'reader-slide-in-left';

      stage.classList.add(outClass);
      setTimeout(() => stage.classList.remove(outClass), 200);

      const result = await this.goToPage(idx);

      stage.classList.add(inClass);
      setTimeout(() => stage.classList.remove(inClass), 200);

      return result;
    }

    async goToPage(zeroBased) {
      if (!this.flip) return;
      const idx = Math.max(0, Math.min(Math.round(zeroBased), this.total - 1));
      const previous = this.flip.getCurrentPageIndex ? this.flip.getCurrentPageIndex() : 0;
      this.lastDirection = idx < previous ? -1 : 1;
      if (this.streamed && this.book && window.flipbook.setStreamDirection) {
        window.flipbook.setStreamDirection(this.book.id, this.lastDirection).catch(() => {});
      }
      const leftIdx = Math.floor(idx / 2) * 2;
      const rightIdx = leftIdx + 1;
      if (this.renderPageAtIndex) {
        const renders = [this.renderPageAtIndex(leftIdx, this.renderedScale)];
        if (rightIdx < this.total) renders.push(this.renderPageAtIndex(rightIdx, this.renderedScale));
        await Promise.all(renders);
      }
      if (typeof this.flip.flip === 'function') this.flip.flip(idx);
      else if (typeof this.flip.flipToPage === 'function') this.flip.flipToPage(idx);
      else if (typeof this.flip.turnToPage === 'function') this.flip.turnToPage(idx);
      this.syncNearby();
      return this.page;
    }

    goToPageNumber(page) {
      const p = Math.max(1, Math.min(parseInt(page, 10) || 1, this.total));
      return this.goToPage(p - 1);
    }

    next() {
      if (this.flip && typeof this.flip.flipNext === 'function') this.flip.flipNext();
    }

    prev() {
      if (this.flip && typeof this.flip.flipPrev === 'function') this.flip.flipPrev();
    }

    // -------------------------------- sizing -------------------------------

    renderScaleFor(viewport) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const hostWidth = Math.max(320, this.host.getBoundingClientRect().width || window.innerWidth * 0.5);
      const targetCssWidth = Math.max(420, Math.min(900, Math.round(hostWidth * 0.45)));
      return Math.min(2.2, Math.max(1.2, (targetCssWidth * dpr * (this.zoomPct / 100)) / Math.max(1, viewport.width)));
    }

    measureBase() {
      const rect = this.el.getBoundingClientRect();
      let bw = rect.width - 16;
      let bh = rect.height;
      if (bh / this.aspect > bw) bh = bw * this.aspect;
      else bw = bh / this.aspect;
      if (bw <= 0 || bh <= 0) {
        bw = Math.max(200, this.host.getBoundingClientRect().width / 2);
        bh = bw * this.aspect;
      }
      this.baseW = bw;
      this.baseH = bh;
    }

    refit() {
      if (!this.flip || !this.baseW || !this.baseH) return;
      const zoom = this.zoomPct / 100;
      const bw = this.baseW * zoom;
      const bh = this.baseH * zoom;
      if (bw <= 0 || bh <= 0) return;
      const zoomed = zoom > 1.001;
      this.host.classList.toggle('is-zoomed', zoomed);
      this.el.style.width = zoomed ? `${Math.round(bw * 2 + 16)}px` : '100%';
      this.el.style.height = zoomed ? `${Math.round(bh)}px` : '100%';
      this.el.style.flex = zoomed ? 'none' : '';
      this.resignaling = true;
      this.flip.update({ width: bw, height: bh });
      if (!zoomed) this.resignaling = false;
    }

    setZoomPct(pct) {
      const next = Math.max(60, Math.min(200, Math.round(pct)));
      if (next === this.zoomPct) return this.zoomPct;
      this.zoomPct = next;
      this.refit();
      return this.zoomPct;
    }

    /** Redraw the visible spread at the current zoom so a magnified page is
     *  sharp rather than an upscaled bitmap. */
    async rerasterizeForZoom() {
      if (!this.flip || !this.pdf) return;
      const pg1 = await this.pdf.getPage(1);
      const target = this.renderScaleFor(pg1.getViewport({ scale: 1 }));
      const scale = Math.max(this.renderedScale, target);
      if (scale <= this.renderedScale * 1.01) return;

      const token = ++this.rerasterToken;
      const current = this.flip.getCurrentPageIndex();
      const from = Math.max(0, current - 1);
      const to = Math.min(this.total - 1, current + 2);

      for (let i = from; i <= to; i++) {
        if (token !== this.rerasterToken) return;
        const entry = this.pageCanvases[i];
        if (!entry || entry.scale >= scale * 0.99) continue;
        try {
          const pg = await this.pdf.getPage(i + 1);
          const vp = pg.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(vp.width);
          canvas.height = Math.round(vp.height);
          await pg.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport: vp }).promise;
          pg.cleanup();
          if (token !== this.rerasterToken) return;
          const old = entry.canvas;
          if (old && old.parentNode) old.parentNode.replaceChild(canvas, old);
          entry.canvas = canvas;
          entry.scale = scale;
        } catch (_) {
          /* keep the existing canvas if a redraw fails */
        }
      }
      if (token === this.rerasterToken) this.renderedScale = Math.min(scale, 2.2);
    }

    onResize() {
      if (!this.flip) return;
      this.host.classList.remove('is-zoomed');
      this.measureBase();
      this.refit();
    }

    // -------------------------------- state --------------------------------

    captureState() {
      return {
        page: this.page,
        zoom: this.zoomPct,
        scrollTop: Math.round(this.host.scrollTop || 0),
        scrollLeft: Math.round(this.host.scrollLeft || 0)
      };
    }

    applyScroll(top, left = 0) {
      // The stage only scrolls when zoomed past the viewport; setting scrollTop
      // on a non-scrolling element is harmless and keeps the call unconditional.
      this.host.scrollTop = Math.max(0, Math.round(Number(top) || 0));
      this.host.scrollLeft = Math.max(0, Math.round(Number(left) || 0));
    }

    pageElement(pageNumber) {
      const n = Math.max(1, parseInt(pageNumber, 10) || 1);
      return this.pageEls[n - 1] || null;
    }

    async textInfo(pageNumber) {
      if (!this.pdf) return null;
      const n = Math.max(1, Math.min(this.total, parseInt(pageNumber, 10) || 1));
      const page = await this.pdf.getPage(n);
      return { page, viewport: page.getViewport({ scale: 1 }), pageNumber: n };
    }

    async pageText(pageNumber) {
      const info = await this.textInfo(pageNumber);
      if (!info) return '';
      try {
        const content = await info.page.getTextContent({ includeMarkedContent: false });
        return content.items.map((it) => it.str || '').join(' ').replace(/\s+/g, ' ').trim();
      } catch (_) {
        return '';
      }
    }

    // -------------------------------- teardown ------------------------------

    close() {
      clearTimeout(this.scheduleTimer);
      this.scheduleTimer = null;
      if (this.flip) {
        try {
          this.flip.destroy();
        } catch (_) {
          /* already gone */
        }
        this.flip = null;
      }
      // The pdf.js document is *not* destroyed here: DocumentRegistry owns its
      // lifetime, and another tab may still be reading it.
      this.pdf = null;
      this.book = null;
      this.total = 0;
      this.pageEls = [];
      this.pageCanvases = [];
      this.scheduleNearbyPages = null;
      this.renderPageAtIndex = null;
      this.aspect = 1;
      this.baseW = 0;
      this.baseH = 0;
      this.host.classList.remove('is-zoomed');
      this.el.innerHTML = '';
      this.el.style.width = '';
      this.el.style.height = '';
      this.el.style.flex = '';
      // destroy() took the container out of the document; the host owns the
      // slot, so put it back where the next open() expects to find it.
      this.reattach();
    }
  }

  window.DocumentPane = DocumentPane;
})();