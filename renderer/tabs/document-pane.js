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
      this.anchorPage = 1;
      // Set by a page-number jump, consumed by the engine's next 'flip' event.
      this.pendingAnchor = null;

      // A journal is a document type, not a second reader: the pane draws it
      // through the same page-flip engine and the same page elements a PDF
      // uses. `docKind` labels the document for the chrome; it never branches
      // how a page is drawn.
      this.docKind = 'pdf';
      this.journal = null;
      this.viewMode = 'book'; // book | single | double | scroll | grid
      this.flipSpeed = 'normal'; // slow | normal | quick | instant
      this.pageW = 0;
      this.pageH = 0;
      this.altPage = 1;
      this.surface = null;
      this.onViewModeChange = hooks.onViewModeChange || null;

      // Highlighting is per pane: two panes can show the same book at different
      // pages, so the controller keeps its own marks and its own text layers,
      // while storage stays keyed by book id and shared.
      this.highlights = null;
      this.bar = null;
      this.entries = [];
      this.textBuilds = [];
      this.selection = null;
      this.layerObserver = null;
      this.textRebuildTimer = 0;

      this.el = document.createElement('div');
      this.el.className = 'reader__book';
      this.el.dataset.pane = 'primary';
      this.host.appendChild(this.el);

      this.bar = document.createElement('div');
      this.bar.className = 'pane__selbar';
      this.bar.hidden = true;
      this.host.appendChild(this.bar);

      // Selection is read once, in the capture phase, so page-flip never sees a
      // drag that belonged to the text layer.
      this.el.addEventListener('mouseup', () => {
        if (this.highlights) this.highlights.selectionChanged();
      }, true);
      this.el.addEventListener('keyup', () => {
        if (this.highlights) this.highlights.selectionChanged();
      }, true);
      this.el.addEventListener('dblclick', (e) => {
        if (this.highlights && this.highlights.unitSelect(e, 'word')) e.preventDefault();
      }, true);
      this.el.addEventListener('click', (e) => {
        if (!this.highlights) return;
        if (e.detail >= 3) {
          if (this.highlights.unitSelect(e, 'paragraph')) e.preventDefault();
          return;
        }
        this.highlights.clickAt(e);
      }, true);
    }

    get isOpen() {
      return Boolean(this.pdf && this.flip);
    }

    /**
     * The page the reader is on.
     *
     * In a spread the engine can only report the left leaf, so asking for page 5
     * and being told 4 is the kind of off-by-one that makes bookmarks and reading
     * progress wrong. `anchorPage` remembers the page the reader actually asked
     * for while it is inside the current spread; a gesture past the spine
     * replaces it.
     */
    get page() {
      if (!this.flip) return 1;
      const spreadLeft = this.flip.getCurrentPageIndex();
      const anchor = this.anchorPage || spreadLeft + 1;
      const last = Math.min(this.total, spreadLeft + this.modeCols);
      return anchor >= spreadLeft + 1 && anchor <= last ? anchor : spreadLeft + 1;
    }

    get pageIndex() {
      if (this.viewMode === 'scroll' || this.viewMode === 'grid') return Math.max(0, this.altPage - 1);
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

    async open({ book, pdf, page, zoom, scrollTop = 0, scrollLeft = 0, streamed = false, journal = null, viewMode = null, flipSpeed = null }) {
      this.close();
      this.reattach();
      this.book = book || null;
      this.pdf = pdf;
      this.streamed = Boolean(streamed);
      this.journal = journal || (pdf && pdf.kind === 'journal' ? pdf.journal : null);
      this.docKind = this.journal ? 'journal' : 'pdf';
      if (viewMode && DocumentPane.VIEW_MODES.includes(viewMode)) this.viewMode = viewMode;
      if (flipSpeed) this.flipSpeed = flipSpeed;
      this.total = pdf.numPages;
      if (zoom) this.zoomPct = Math.max(60, Math.min(200, Math.round(Number(zoom) || 100)));

      this.el.innerHTML = '';
      this.pageEls = [];
      this.pageCanvases = [];
      this.entries = [];
      this.textBuilds = [];
      this.ensureHighlighter();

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

        // Marks paint under the text; the text layer stays transparent and only
        // exists to give the reader something selectable to drag across.
        const marks = document.createElement('div');
        marks.className = 'wspage__marks reader__marks';
        const textLayer = document.createElement('div');
        textLayer.className = 'textLayer hl-textlayer';
        textLayer.dataset.page = String(i + 1);
        // A press inside selectable text belongs to the reader, not to the
        // page-turn gesture.
        const claim = (e) => e.stopPropagation();
        textLayer.addEventListener('pointerdown', claim);
        textLayer.addEventListener('mousedown', claim);

        div.appendChild(canvas);
        div.appendChild(placeholder);
        div.appendChild(marks);
        div.appendChild(textLayer);
        fragment.appendChild(div);
        this.pageEls.push(div);
        this.entries.push({ index: i, paper: div, textLayer, hlLayer: marks });
        this.pageCanvases.push({ canvas, scale: renderScale, rendered: false, rendering: false });
      }
      this.el.appendChild(fragment);

      // page-flip resizes pages asynchronously (zoom, spread change, window
      // resize), and text spans are laid out in pixels, so the layer has to be
      // rebuilt once the page box actually settles. One observer for all pages
      // catches every one of those paths.
      if (this.layerObserver) this.layerObserver.disconnect();
      if (typeof ResizeObserver === 'function') {
        this.layerObserver = new ResizeObserver((records) => {
          for (const rec of records) {
            const n = Number(rec.target.dataset.page);
            const entry = this.entries[n - 1];
            if (!entry || !entry.hlText) continue;
            const width = Math.round(rec.contentRect.width || 0);
            if (width < 24 || entry.textLayer.dataset.builtWidth === String(width)) continue;
            clearTimeout(this.textRebuildTimer);
            this.textRebuildTimer = setTimeout(() => this.refreshTextLayers(), 40);
            break;
          }
        });
        for (const pageEl of this.pageEls) this.layerObserver.observe(pageEl);
      }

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
          await this.buildTextLayer(idx);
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
      this.createFlip(initialZeroIdx);
      // page-flip reads startPage as a page, and reports its own index once it
      // has laid out a spread; asking for the page again after construction is
      // what makes a restored position exact in both portrait and landscape.
      if (initialZeroIdx > 0 && this.flip && typeof this.flip.turnToPage === 'function') {
        this.flip.turnToPage(initialZeroIdx);
      }

      // Marks and text layers were built before page-flip claimed the pages; the
      // engine only needs the entry list, so wire it once the book is on screen.
      if (this.highlights && this.book && this.book.id) {
        void this.highlights.load(this.book.id);
      }
      this.wireFlipEvents();

      this.refit();
      if (scrollTop || scrollLeft) this.applyScroll(scrollTop, scrollLeft);
      this.scheduleNearbyPages(initialZeroIdx);
      this.refreshTextLayers();
      if (this.viewMode === 'scroll' || this.viewMode === 'grid') this.setViewMode(this.viewMode, { silent: true });
      return this;
    }

    // ---------------------------- page turning -----------------------------

    static get VIEW_MODES() {
      return ['book', 'single', 'double', 'scroll', 'grid'];
    }

    get modeCols() {
      return this.viewMode === 'single' ? 1 : 2;
    }

    /** The flip time a named speed stands for, so the chrome's speed control and
     *  the engine cannot disagree about what "quick" means. 500 ms is the
     *  reader's original turn: the speed control changes it, it does not set it. */
    get flippingTime() {
      const Model = window.JournalModel;
      if (Model && Model.flipTime) return Model.flipTime(this.flipSpeed);
      return { slow: 900, normal: 500, quick: 360, instant: 160 }[this.flipSpeed] || 500;
    }

    /**
     * Build the page-flip engine around the page elements this pane already
     * rendered. Rebuilding is how a view mode or a speed takes effect:
     * page-flip reads flippingTime, showCover and minWidth at construction, so a
     * fresh instance is the honest way to change them.
     */
    createFlip(startIndex) {
      const detached = document.createDocumentFragment();
      for (const pageEl of this.pageEls) detached.appendChild(pageEl);
      this.el.innerHTML = '';
      this.el.appendChild(detached);
      this.reattach();

      const cols = this.modeCols;
      const spread = this.viewMode !== 'single';
      // page-flip's settings describe ONE page: it derives the page box from
      // `width / height` and the block width, and a spread is two of those boxes
      // side by side. Handing it the block width instead halves the page height
      // and squeezes every spread document vertically, so the aspect here is the
      // page's, not the block's.
      //
      // These are the reader's original settings, kept because they are what the
      // turn is made of: `showCover: false` turns a spread from the first leaf
      // instead of rotating a lone hard cover, `usePortrait: false` never lets
      // the engine swap a spread for a one-page layout mid-session, and
      // `maxShadowOpacity: 0.7` is the shadow strength the soft-page renderer
      // was tuned against. Single mode is the one page layout, so it is the one
      // mode that asks for portrait.
      const baseOpts = {
        width: Math.max(200, this.pageW),
        height: Math.max(200, this.pageH),
        size: 'stretch',
        drawShadow: true,
        flippingTime: this.flippingTime,
        startPage: Math.max(0, Math.round(startIndex || 0)),
        showCover: false,
        swipeDistance: 20,
        clickEvent: true,
        disableFlipByClick: false,
        mobileScrollSupport: true,
        usePortrait: !spread,
        maxShadowOpacity: 0.7,
        minFlipWidth: 40,
        minWidth: Math.max(120, this.pageW),
        maxWidth: Math.max(2000, this.pageW * 4),
        minHeight: 120,
        maxHeight: Math.max(2000, this.pageH * 4)
      };
      const flipOpts = (window.FlipbookSettings && window.FlipbookSettings.getPageFlipOptions)
        ? { ...baseOpts, ...window.FlipbookSettings.getPageFlipOptions(this.pageW, this.pageH, startIndex) }
        : baseOpts;
      this.flip = new St.PageFlip(this.el, flipOpts);
      this.flip.loadFromHTML(this.pageEls);
      return this.flip;
    }

    /**
     * Switch presentation. Book, single and double all turn pages with the same
     * engine; scroll and grid are static surfaces beside it, because a scrolling
     * column is not a page turn and pretending otherwise would be a second
     * engine.
     */
    setViewMode(mode, options = {}) {
      const next = DocumentPane.VIEW_MODES.includes(mode) ? mode : 'book';
      const previousPage = Math.max(0, this.pageIndex - 1 + (this.pageIndex === 0 ? 0 : 0));
      const wasAlt = this.viewMode === 'scroll' || this.viewMode === 'grid';
      const keepIndex = wasAlt ? Math.max(0, this.altPage - 1) : previousPage;
      this.viewMode = next;
      this.el.hidden = next === 'scroll' || next === 'grid';
      this.host.dataset.viewMode = next;

      if (next === 'scroll' || next === 'grid') {
        const surface = this.ensureSurface();
        if (!surface) return next;
        surface.setOnPick((index) => {
          this.setViewMode('book');
          this.goToPage(index);
        });
        surface.setOnPosition((pageNumber) => {
          this.altPage = pageNumber;
          if (this.hooks.onFlip) this.hooks.onFlip(pageNumber);
        });
        surface.show(next);
        if (next === 'scroll') surface.scrollToPage(this.page + 1, false);
      } else {
        if (this.surface) this.surface.hide();
        // Rebuild whenever the spread shape or cover handling changed; a silent
        // open in a book mode keeps the engine it was just given.
        if (!options.silent || wasAlt) {
          this.destroyFlip();
          this.measureBase();
          this.createFlip(keepIndex);
          this.wireFlipEvents();
          this.refit();
          this.scheduleNearbyPages?.(keepIndex);
          this.refreshTextLayers();
          this.goToPage(keepIndex);
        }
      }
      if (!options.silent && this.onViewModeChange) this.onViewModeChange(next);
      return next;
    }

    setFlipSpeed(speed) {
      const next = ['slow', 'normal', 'quick', 'instant'].includes(speed) ? speed : 'normal';
      if (next === this.flipSpeed) return next;
      this.flipSpeed = next;
      if (this.flip && this.viewMode !== 'scroll' && this.viewMode !== 'grid') {
        const index = this.pageIndex;
        this.destroyFlip();
        this.createFlip(index);
        this.wireFlipEvents();
        this.refit();
      }
      return next;
    }

    wireFlipEvents() {
      if (!this.flip) return;
      this.flip.on('flip', () => {
        // A gesture moved the page: from here on the anchor follows the engine.
        // A page-number jump is the exception — the engine reports the leaf it
        // landed on, which in a spread is the left page, so honouring that would
        // silently drop a reader who asked for the right-hand page back one.
        const asked = this.pendingAnchor;
        this.pendingAnchor = null;
        this.anchorPage = asked || this.flip.getCurrentPageIndex() + 1;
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
    }

    destroyFlip() {
      if (!this.flip) return;
      try {
        this.flip.destroy();
      } catch (_) {
        /* already gone */
      }
      this.flip = null;
      this.reattach();
    }

    ensureSurface() {
      if (this.surface) return this.surface;
      const Surface = window.JournalViewModes && window.JournalViewModes.PageSurface;
      if (!Surface) return null;
      this.surface = new Surface({ host: this.host, pane: this });
      return this.surface;
    }

    /**
     * Paint one page into any canvas at any size. The page elements, the
     * scrolling column, the grid overview and the thumbnail strip all come
     * through here, so a page cannot look different depending on where it is
     * shown.
     */
    async paintPageInto(canvas, index, cssWidth) {
      if (!canvas || !this.pdf || index < 0 || index >= this.total) return false;
      const entry = this.pageCanvases[index];
      if (!entry) return false;
      if (!entry.rendered && this.renderPageAtIndex) {
        await this.renderPageAtIndex(index, this.renderedScale);
      }
      const src = entry.canvas;
      if (!src || !src.width) return false;
      const width = Math.max(40, Math.round(cssWidth));
      const height = Math.round(width * this.aspect);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
      return true;
    }

    /** Table of contents for the open document. A journal authors one and falls
     *  back to its headings; a PDF has none until one is built. */
    tableOfContents() {
      if (this.journal) return window.JournalModel ? window.JournalModel.tocOf(this.journal) : [];
      return [];
    }

    /** Search inside the open document. The adapter answers for a journal and
     *  pdf.js for a PDF, so the find bar has one implementation. */
    async searchWithin(query, options = {}) {
      if (!query) return [];
      if (this.journal) {
        const adapter = this.pdf;
        if (adapter && typeof adapter.search === 'function') return adapter.search(query, options);
        return [];
      }
      const hits = [];
      const limit = Number(options.limit) || 200;
      const needle = String(query).toLowerCase();
      for (let i = 0; i < this.total && hits.length < limit; i += 1) {
        const text = (await this.pageText(i + 1)) || '';
        const haystack = text.toLowerCase();
        let from = 0;
        while (hits.length < limit) {
          const at = haystack.indexOf(needle, from);
          if (at === -1) break;
          const start = Math.max(0, at - 40);
          hits.push({ page: i + 1, index: at, excerpt: text.slice(start, at + needle.length + 40), at: at - start });
          from = at + Math.max(1, needle.length);
        }
      }
      return hits;
    }

    // ----------------------------- highlighting ---------------------------

    ensureHighlighter() {
      if (this.highlights) return this.highlights;
      const engine = typeof window !== 'undefined' ? window.HighlightEngine : null;
      if (!engine || typeof engine.create !== 'function') return null;
      this.highlights = engine.create({
        host: this.host,
        bar: this.bar,
        pageSelector: '.page',
        toast: (msg) => {
          if (window.FB && window.FB.toast) window.FB.toast(msg);
        },
        entries: () => this.entries,
        goToPage: (page) => this.goToPageNumber(page),
        askAI: (payload) => {
          if (window.AIAssistant && window.AIAssistant.askSelection) {
            window.AIAssistant.askSelection(payload.text, payload.page, 'selection');
          }
        },
        onSelection: (sel) => {
          this.selection = sel;
          if (this.hooks.onSelection) this.hooks.onSelection(sel);
        },
        extraActions: [
          {
            label: 'Export PDF',
            title: 'Save a copy of this book with its highlights drawn into the pages',
            run: () => this.exportHighlightedPdf()
          }
        ]
      });
      return this.highlights;
    }

    /** Export this book plus its highlights to a new PDF. The original is never
     *  touched: the main process writes a copy and refuses to overwrite it. */
    async exportHighlightedPdf() {
      if (!this.highlights) return { ok: false, error: 'no document' };
      const result = await this.highlights.exportPdf();
      const say = (msg) => {
        if (window.FB && window.FB.toast) window.FB.toast(msg);
      };
      if (result && result.ok) say('Exported a highlighted copy');
      else if (result && result.error) say(result.error);
      return result;
    }

    /** Build the selectable layer for a rendered page at its current CSS size. */
    async buildTextLayer(idx) {
      const entry = this.entries[idx];
      if (!entry || !this.pdf || !entry.textLayer) return null;
      const width = Math.round(entry.paper.clientWidth || 0);
      if (width < 24) return null;
      if (entry.textLayer.dataset.builtWidth === String(width) && entry.hlText) return entry.hlText;
      const token = (this.textBuilds[idx] = (this.textBuilds[idx] || 0) + 1);
      try {
        const pg = await this.pdf.getPage(idx + 1);
        const base = pg.getViewport({ scale: 1 });
        const viewport = pg.getViewport({ scale: width / Math.max(1, base.width) });
        const textContent = await pg.getTextContent({ includeMarkedContent: false });
        if (token !== this.textBuilds[idx] || !entry.textLayer) return null;
        const result = window.HighlightTextLayer.build({
          container: entry.textLayer,
          textContent,
          viewport,
          pageNumber: idx + 1
        });
        entry.textLayer.dataset.builtWidth = String(width);
        entry.textLayer.style.width = '100%';
        entry.textLayer.style.height = '100%';
        entry.hlText = result;
        this.highlights?.attachPage(entry, result);
        return result;
      } catch (_) {
        // A page whose text cannot be laid out is still readable as an image;
        // it simply has no selectable layer.
        return null;
      }
    }

    /** Rebuild layers whose page box changed (zoom, resize, split view). */
    refreshTextLayers() {
      for (let i = 0; i < this.entries.length; i++) {
        const entry = this.entries[i];
        if (!entry || !entry.hlText) continue;
        const width = Math.round(entry.paper.clientWidth || 0);
        if (width >= 24 && entry.textLayer.dataset.builtWidth !== String(width)) {
          void this.buildTextLayer(i);
        }
      }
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
      this.anchorPage = idx + 1;
      // Held until the engine's own 'flip' event lands, so the requested page
      // survives a spread's left-leaf index.
      this.pendingAnchor = idx + 1;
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
      if (typeof this.flip.turnToPage === 'function') this.flip.turnToPage(idx);
      else if (typeof this.flip.flipToPage === 'function') this.flip.flipToPage(idx);
      else if (typeof this.flip.flip === 'function') this.flip.flip(idx);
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
      const rect = this.host.getBoundingClientRect();
      const availW = Math.max(220, (rect.width || window.innerWidth * 0.5) - 36);
      const availH = Math.max(220, (rect.height || window.innerHeight) - 56);
      const cols = this.modeCols;
      let pageW = availW / cols;
      let pageH = pageW * this.aspect;
      if (pageH > availH) {
        pageH = availH;
        pageW = pageH / this.aspect;
      }
      this.pageW = Math.max(120, pageW);
      this.pageH = Math.max(120, this.pageW * this.aspect);
      this.baseW = this.pageW * cols;
      this.baseH = this.pageH;
    }

    refit() {
      if (!this.flip || !this.pageW || !this.pageH) return;
      const zoom = this.zoomPct / 100;
      const cols = this.modeCols;
      const pageW = Math.max(120, this.pageW * zoom);
      const pageH = Math.max(120, this.pageH * zoom);
      const zoomed = zoom > 1.001;
      this.host.classList.toggle('is-zoomed', zoomed);
      // The element is the flip *block*: page-flip derives the page box from it,
      // so it must be exactly `cols` pages wide. In single mode that makes the
      // block narrower than 2×minWidth, which is the engine's portrait
      // condition — the one-page layout then falls out of geometry.
      this.el.style.width = `${Math.round(pageW * cols)}px`;
      this.el.style.height = `${Math.round(pageH)}px`;
      this.el.style.flex = 'none';
      this.resignaling = true;
      const settings = this.flip.getSettings ? this.flip.getSettings() : null;
      if (settings) {
        // Per page, for the same reason the constructor is: the block is `cols`
        // pages wide, the page box is one page wide.
        settings.width = pageW;
        settings.height = pageH;
        settings.minWidth = pageW;
        settings.maxWidth = Math.max(2000, pageW * 4);
        settings.minHeight = 120;
        settings.maxHeight = Math.max(2000, pageH * 4);
      }
      this.flip.update();
      if (!zoomed) this.resignaling = false;
      this.refreshTextLayers();
      if (this.surface && this.surface.active) this.surface.repaint();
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
      if (this.surface && this.surface.active) this.surface.repaint();
    }

    // -------------------------------- state --------------------------------

    captureState() {
      return {
        page: this.page,
        zoom: this.zoomPct,
        scrollTop: Math.round(this.host.scrollTop || 0),
        scrollLeft: Math.round(this.host.scrollLeft || 0),
        viewMode: this.viewMode,
        flipSpeed: this.flipSpeed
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
      if (this.surface) {
        this.surface.destroy();
        this.surface = null;
      }
      if (this.flip) {
        try {
          this.flip.destroy();
        } catch (_) {
          /* already gone */
        }
        this.flip = null;
      }
      if (this.layerObserver) {
        this.layerObserver.disconnect();
        this.layerObserver = null;
      }
      clearTimeout(this.textRebuildTimer);
      this.textRebuildTimer = 0;
      // The pdf.js document is *not* destroyed here: DocumentRegistry owns its
      // lifetime, and another tab may still be reading it.
      this.pdf = null;
      this.book = null;
      this.journal = null;
      this.docKind = 'pdf';
      this.altPage = 1;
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
      this.entries = [];
      this.textBuilds = [];
      this.selection = null;
      if (this.highlights) void this.highlights.load(null);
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