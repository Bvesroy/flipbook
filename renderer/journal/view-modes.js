/* ============================================================================
   Alternate page presentations: continuous scroll and grid overview.

   Page-flip owns the "realistic book" experience, and it stays the only
   page-turn engine. Two reading modes are not page turns at all — scrolling a
   column of pages, and looking at all of them at once — so they are drawn on a
   second surface beside the flip book instead of being faked inside it.

   Every page here is painted through the pane's own `paintPageInto`, which
   means a PDF page and a journal page take the same path: the surface never
   knows which kind of document it is showing.
   ========================================================================== */
(() => {
  'use strict';

  class PageSurface {
    constructor({ host, pane }) {
      this.host = host;
      this.pane = pane;
      this.mode = null;
      this.el = document.createElement('div');
      this.el.className = 'jv';
      this.el.hidden = true;
      this.host.appendChild(this.el);
      this.cells = [];
      this.observer = null;
      this.currentPage = 1;
      this.token = 0;
    }

    get active() {
      return Boolean(this.mode);
    }

    // ------------------------------- building -------------------------------

    build(mode) {
      this.mode = mode;
      this.token += 1;
      const token = this.token;
      this.el.className = `jv jv--${mode}`;
      this.el.hidden = false;
      this.el.replaceChildren();
      this.cells = [];
      const total = this.pane.total || 0;
      if (!total) return;

      const list = document.createElement('div');
      list.className = mode === 'grid' ? 'jv__grid' : 'jv__column';
      this.list = list;

      for (let i = 0; i < total; i += 1) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'jv__cell';
        cell.dataset.page = String(i + 1);
        cell.setAttribute('aria-label', `Page ${i + 1}`);
        const canvas = document.createElement('canvas');
        canvas.className = 'jv__canvas';
        const label = document.createElement('span');
        label.className = 'jv__label';
        label.textContent = String(i + 1);
        cell.append(canvas, label);
        cell.addEventListener('click', () => {
          if (this.onPick) this.onPick(i);
        });
        list.appendChild(cell);
        this.cells.push({ index: i, cell, canvas, painted: 0, painting: false });
      }

      this.el.appendChild(list);
      this.el.addEventListener('scroll', () => this.scheduleReadPosition(), { passive: true });
      this.paintVisible(token);
      if (mode === 'scroll') this.scrollToPage((this.pane.pageIndex || 0) + 1, false);
    }

    destroy() {
      this.token += 1;
      if (this.observer) {
        this.observer.disconnect();
        this.observer = null;
      }
      this.el.remove();
      this.cells = [];
      this.mode = null;
    }

    hide() {
      this.el.hidden = true;
    }

    show(mode) {
      if (this.mode !== mode) this.build(mode);
      else this.el.hidden = false;
      this.paintVisible(this.token);
    }

    // -------------------------------- painting ------------------------------

    async paintVisible(token) {
      if (!this.pane || token !== this.token) return;
      const box = this.el.getBoundingClientRect();
      if (!box.width) return;
      const jobs = [];
      for (const entry of this.cells) {
        if (entry.painted || entry.painting) continue;
        const rect = entry.cell.getBoundingClientRect();
        const near = rect.bottom > box.top - box.height * 0.5 && rect.top < box.bottom + box.height * 0.5;
        if (near) jobs.push(this.paintCell(entry, token));
        if (jobs.length >= 6) break;
      }
      await Promise.all(jobs);
    }

    async paintCell(entry, token) {
      entry.painting = true;
      try {
        const box = entry.cell.getBoundingClientRect();
        const width = Math.max(90, Math.round(box.width));
        await this.pane.paintPageInto(entry.canvas, entry.index, width);
        if (token === this.token) entry.painted = width;
      } catch (_) {
        /* a page that will not paint keeps its empty frame */
      } finally {
        entry.painting = false;
      }
    }

    scheduleReadPosition() {
      if (this.mode !== 'scroll') return;
      clearTimeout(this.scrollTimer);
      this.scrollTimer = setTimeout(() => {
        if (!this.cells.length) return;
        const mid = this.el.scrollTop + this.el.clientHeight * 0.35;
        let best = this.cells[0];
        for (const entry of this.cells) {
          if (entry.cell.offsetTop <= mid) best = entry;
          else break;
        }
        if (best) {
          this.currentPage = best.index + 1;
          if (this.onPosition) this.onPosition(this.currentPage);
        }
      }, 80);
    }

    scrollToPage(pageNumber, animate = true) {
      if (this.mode !== 'scroll') return;
      const entry = this.cells[Math.max(0, Math.min(this.cells.length - 1, pageNumber - 1))];
      if (!entry) return;
      try {
        this.el.scrollTo({ top: Math.max(0, entry.cell.offsetTop - 12), behavior: animate ? 'smooth' : 'auto' });
      } catch (_) {
        this.el.scrollTop = Math.max(0, entry.cell.offsetTop - 12);
      }
      this.currentPage = pageNumber;
    }

    /** Repaint everything at its current width (zoom, resize, split change). */
    repaint() {
      if (!this.active) return;
      const token = this.token;
      for (const entry of this.cells) {
        entry.painted = 0;
        entry.painting = false;
      }
      this.paintVisible(token);
    }

    setOnPick(fn) {
      this.onPick = fn;
    }

    setOnPosition(fn) {
      this.onPosition = fn;
    }
  }

  const API = { PageSurface };
  if (typeof window !== 'undefined') window.JournalViewModes = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();