/* ============================================================================
   renderer/reader/thumbnail-strip.js

   Thumbnail strip / page-navigator enhancement.

   Builds a virtualised thumbnail strip that sits at the bottom of the reader
   (below the page surface) or in the navigation drawer. Features:

     • Virtual rendering — only the thumbnails near the current viewport are
       rasterised; invisible ones show a numbered placeholder.
     • Per-page progress dots — tiny coloured dots for bookmarks and
       annotation presence.
     • Click-to-jump — clicking a thumbnail calls DocumentPane.goToPage().
     • Current-page highlight — the active page has a ring.
     • Keyboard navigation — ← / → inside the strip, Escape exits.
     • Scroll-to-current — the strip scrolls to keep the current thumbnail
       centred whenever the page changes.

   This module works alongside the existing JournalNavPanel and JournalViewModes
   (which own the grid/scroll surface). It does not replace them — it adds the
   bottom strip that the reader shows in book and single modes.

   Usage:
     const strip = new ThumbnailStrip(containerEl, { pane, getThumbnail });
     strip.setPage(currentPage);   // called by viewer.js on every flip
     strip.setTotal(pageCount);    // called once when a document opens
     strip.refresh();              // called when annotations change
     strip.destroy();
   ============================================================================ */
(() => {
  'use strict';

  const THUMB_W    = 68;   // px, CSS width of each thumbnail chip
  const THUMB_H    = 90;   // px, approximate height; may vary with aspect ratio
  const WINDOW_PX  = 400;  // rasterise thumbnails within this many px of scroll pos
  const RENDER_MS  = 16;   // min delay between batch renders (one rAF)

  class ThumbnailStrip {
    /**
     * @param {HTMLElement} host   — the container element
     * @param {object} opts
     *   opts.pane           — DocumentPane instance (provides paintPageInto)
     *   opts.getThumbnail   — optional fn(pageNumber) → Promise<string>  (data-URL)
     *   opts.onNavigate     — fn(zeroBased) called when user clicks a thumb
     */
    constructor(host, opts = {}) {
      this.host       = host;
      this.pane       = opts.pane       || null;
      this.getThumbnail = opts.getThumbnail || null;
      this.onNavigate = opts.onNavigate  || null;

      this.total      = 0;
      this.current    = 1; // 1-based
      this.bookmarks  = new Set();
      this.annotated  = new Set();

      this._chips     = [];   // array of { el, canvas, label, page }
      this._rendered  = new Set();
      this._rTimer    = null;
      this._destroyed = false;

      this._build();
    }

    // ---------------------------------------------------------------- //
    //  Build                                                            //
    // ---------------------------------------------------------------- //

    _build() {
      this.host.classList.add('thumb-strip');
      this.host.setAttribute('role', 'listbox');
      this.host.setAttribute('aria-label', 'Page thumbnails');
      this.host.setAttribute('tabindex', '0');

      this.host.addEventListener('keydown', (e) => this._onKey(e));
      this.host.addEventListener('scroll',  () => this._scheduleRender(), { passive: true });
    }

    // ---------------------------------------------------------------- //
    //  Public API                                                       //
    // ---------------------------------------------------------------- //

    setTotal(total) {
      this.total = Math.max(0, total);
      this._rendered.clear();
      this._chips = [];
      this._buildChips();
    }

    setPage(page) {
      const prev = this.current;
      this.current = Math.max(1, Math.min(this.total, page));
      if (prev !== this.current) {
        this._updateActive(prev, this.current);
        this._scrollToCurrent();
      }
    }

    setBookmarks(pageNumbers) {
      this.bookmarks = new Set((pageNumbers || []).map(Number));
      this._refreshDots();
    }

    setAnnotated(pageNumbers) {
      this.annotated = new Set((pageNumbers || []).map(Number));
      this._refreshDots();
    }

    refresh() {
      this._rendered.clear();
      this._scheduleRender();
    }

    destroy() {
      this._destroyed = true;
      clearTimeout(this._rTimer);
      this.host.replaceChildren();
      this._chips = [];
    }

    // ---------------------------------------------------------------- //
    //  Chip building                                                    //
    // ---------------------------------------------------------------- //

    _buildChips() {
      const frag = document.createDocumentFragment();
      this._chips = [];

      for (let i = 0; i < this.total; i++) {
        const page = i + 1;
        const chip = document.createElement('div');
        chip.className  = 'thumb-chip';
        chip.setAttribute('role', 'option');
        chip.setAttribute('aria-label', `Page ${page}`);
        chip.setAttribute('aria-selected', page === this.current ? 'true' : 'false');
        chip.dataset.page = String(page);
        chip.style.width  = `${THUMB_W}px`;

        // Canvas for the rasterised thumbnail.
        const canvas = document.createElement('canvas');
        canvas.width  = THUMB_W;
        canvas.height = THUMB_H;
        canvas.className = 'thumb-chip__canvas';

        // Placeholder number (shown before rasterisation).
        const label = document.createElement('span');
        label.className   = 'thumb-chip__label';
        label.textContent = String(page);

        // Dot row.
        const dots = document.createElement('span');
        dots.className = 'thumb-chip__dots';

        chip.appendChild(canvas);
        chip.appendChild(label);
        chip.appendChild(dots);

        chip.addEventListener('click', () => {
          this.setPage(page);
          if (this.onNavigate) this.onNavigate(page - 1);
        });

        chip.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            chip.click();
          }
        });

        if (page === this.current) chip.classList.add('is-active');

        frag.appendChild(chip);
        this._chips.push({ el: chip, canvas, label, page });
      }

      this.host.replaceChildren(frag);
      this._scheduleRender();
      this._scrollToCurrent();
    }

    // ---------------------------------------------------------------- //
    //  Rendering                                                        //
    // ---------------------------------------------------------------- //

    _scheduleRender() {
      if (this._destroyed) return;
      clearTimeout(this._rTimer);
      this._rTimer = setTimeout(() => this._render(), RENDER_MS);
    }

    async _render() {
      if (this._destroyed) return;
      const scrollLeft = this.host.scrollLeft;
      const viewLeft   = scrollLeft - WINDOW_PX;
      const viewRight  = scrollLeft + this.host.clientWidth + WINDOW_PX;

      for (const chip of this._chips) {
        if (this._rendered.has(chip.page)) continue;
        const chipLeft = (chip.page - 1) * (THUMB_W + 4); // 4 = gap
        if (chipLeft < viewLeft || chipLeft > viewRight) continue;

        this._rendered.add(chip.page);
        this._renderChip(chip);
      }
    }

    async _renderChip(chip) {
      if (this._destroyed) return;
      const { canvas, page } = chip;

      try {
        // Try the fast path: DocumentPane.paintPageInto uses already-rasterised
        // canvases and never re-parses a page.
        if (this.pane && typeof this.pane.paintPageInto === 'function') {
          const ok = await this.pane.paintPageInto(canvas, page - 1, THUMB_W);
          if (ok) {
            chip.el.classList.add('is-rendered');
            chip.label.hidden = true;
            return;
          }
        }

        // Fallback: external thumbnail service (IPC thumbnail engine).
        if (this.getThumbnail) {
          const dataUrl = await this.getThumbnail(page);
          if (dataUrl) {
            const img = new Image();
            img.onload = () => {
              const ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              chip.el.classList.add('is-rendered');
              chip.label.hidden = true;
            };
            img.src = dataUrl;
          }
        }
      } catch (_) {
        /* thumbnail render failure is non-fatal */
      }
    }

    // ---------------------------------------------------------------- //
    //  Dots                                                             //
    // ---------------------------------------------------------------- //

    _refreshDots() {
      for (const chip of this._chips) {
        const dots = chip.el.querySelector('.thumb-chip__dots');
        if (!dots) continue;
        dots.replaceChildren();
        if (this.bookmarks.has(chip.page)) {
          const d = document.createElement('span');
          d.className = 'thumb-chip__dot thumb-chip__dot--bookmark';
          d.title = 'Bookmarked';
          dots.appendChild(d);
        }
        if (this.annotated.has(chip.page)) {
          const d = document.createElement('span');
          d.className = 'thumb-chip__dot thumb-chip__dot--annotated';
          d.title = 'Has annotations';
          dots.appendChild(d);
        }
      }
    }

    // ---------------------------------------------------------------- //
    //  Active state                                                     //
    // ---------------------------------------------------------------- //

    _updateActive(prevPage, nextPage) {
      const prev = this._chips[prevPage - 1];
      const next = this._chips[nextPage - 1];
      if (prev) {
        prev.el.classList.remove('is-active');
        prev.el.setAttribute('aria-selected', 'false');
      }
      if (next) {
        next.el.classList.add('is-active');
        next.el.setAttribute('aria-selected', 'true');
      }
    }

    _scrollToCurrent() {
      const chip = this._chips[this.current - 1];
      if (!chip) return;
      const left = (this.current - 1) * (THUMB_W + 4);
      const centre = left - this.host.clientWidth / 2 + THUMB_W / 2;
      this.host.scrollTo({ left: Math.max(0, centre), behavior: 'smooth' });
      this._scheduleRender();
    }

    // ---------------------------------------------------------------- //
    //  Keyboard                                                         //
    // ---------------------------------------------------------------- //

    _onKey(e) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const p = Math.max(1, this.current - 1);
        this.setPage(p);
        if (this.onNavigate) this.onNavigate(p - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const p = Math.min(this.total, this.current + 1);
        this.setPage(p);
        if (this.onNavigate) this.onNavigate(p - 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        this.setPage(1);
        if (this.onNavigate) this.onNavigate(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        this.setPage(this.total);
        if (this.onNavigate) this.onNavigate(this.total - 1);
      } else if (e.key === 'Escape') {
        this.host.blur();
      }
    }
  }

  window.ThumbnailStrip = ThumbnailStrip;
})();
