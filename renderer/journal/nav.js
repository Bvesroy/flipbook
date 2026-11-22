/* ============================================================================
   Journal (and PDF) navigation sidebar.

   Three ways into a document, one panel:

     Contents   the table of contents — authored for a journal, derived from
                headings when it is not;
     Pages      a thumbnail for every page, painted through the pane's own
                `paintPageInto`, so a thumbnail cannot disagree with the page;
     Recent     the pages this reader actually visited, newest first.

   The panel is document-kind agnostic on purpose. A PDF gets the same Pages
   strip and the same recent list, and its contents appear as soon as a table of
   contents exists — the journal did not get a private navigation surface.
   ========================================================================== */
(() => {
  'use strict';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  class JournalNav {
    constructor(root, options = {}) {
      this.root = root;
      this.getPane = options.getPane || (() => null);
      this.getDocument = options.getDocument || (() => null);
      this.open = false;
      this.tab = 'contents';
      this.painted = new Map();
      this.build();
    }

    build() {
      this.root.replaceChildren();
      const head = el('div', 'jnav__head');
      const title = el('div', 'jnav__title', 'Navigate');
      this.closeBtn = el('button', 'iconbtn iconbtn--xs');
      this.closeBtn.type = 'button';
      this.closeBtn.setAttribute('aria-label', 'Close navigation panel');
      if (window.Icons && window.Icons.icon) this.closeBtn.appendChild(window.Icons.icon('xmark', { size: 12 }));
      else this.closeBtn.textContent = '×';
      this.closeBtn.addEventListener('click', () => this.setOpen(false));
      head.append(title, this.closeBtn);

      const tabs = el('div', 'jnav__tabs');
      tabs.setAttribute('role', 'tablist');
      for (const [id, label] of [
        ['contents', 'Contents'],
        ['pages', 'Pages'],
        ['recent', 'Recent']
      ]) {
        const btn = el('button', 'jnav__tab', label);
        btn.type = 'button';
        btn.dataset.tab = id;
        btn.setAttribute('role', 'tab');
        btn.addEventListener('click', () => this.setTab(id));
        tabs.appendChild(btn);
      }

      this.body = el('div', 'jnav__body');
      this.root.append(head, tabs, this.body);
    }

    setOpen(open) {
      this.open = Boolean(open);
      this.root.classList.toggle('is-open', this.open);
      if (this.open) {
        this.root.removeAttribute('hidden');
        this.refresh();
      } else {
        this.root.setAttribute('hidden', '');
        if (window.Reader && window.Reader.focusStage) window.Reader.focusStage();
      }
      // The reader owns the space this drawer takes, so it is told either way,
      // including when the panel closed itself.
      if (window.Reader && window.Reader.syncNavLayout) window.Reader.syncNavLayout();
      return this.open;
    }

    toggle() {
      return this.setOpen(!this.open);
    }

    setTab(tab) {
      this.tab = ['contents', 'pages', 'recent'].includes(tab) ? tab : 'contents';
      for (const btn of this.root.querySelectorAll('.jnav__tab')) {
        btn.classList.toggle('is-active', btn.dataset.tab === this.tab);
        btn.setAttribute('aria-selected', btn.dataset.tab === this.tab ? 'true' : 'false');
      }
      this.refresh();
    }

    refresh() {
      if (!this.open) return;
      const pane = this.getPane();
      const doc = this.getDocument();
      for (const btn of this.root.querySelectorAll('.jnav__tab')) {
        btn.classList.toggle('is-active', btn.dataset.tab === this.tab);
      }
      this.body.replaceChildren();
      if (!pane || !pane.isOpen) {
        this.body.appendChild(el('div', 'jnav__empty', 'Open a document to navigate it.'));
        return;
      }
      if (this.tab === 'contents') this.renderContents(pane);
      else if (this.tab === 'pages') this.renderPages(pane);
      else this.renderRecent(pane, doc);
    }

    // ------------------------------- contents -------------------------------

    renderContents(pane) {
      const entries = (pane.tableOfContents && pane.tableOfContents()) || [];
      const journal = pane.journal || null;
      if (!entries.length) {
        const empty = el('div', 'jnav__empty');
        empty.appendChild(el('div', 'jnav__empty-title', 'No contents yet'));
        empty.appendChild(
          el('div', null, journal ? 'Add a heading to a page and it appears here.' : 'This document has no outline.')
        );
        this.body.appendChild(empty);
        return;
      }
      const list = el('div', 'jnav__toc');
      for (const entry of entries) {
        const row = el('button', 'jnav__toc-row');
        row.type = 'button';
        row.dataset.level = String(entry.level || 1);
        row.dataset.page = String(entry.page);
        row.append(el('span', 'jnav__toc-title', entry.title), el('span', 'jnav__toc-page', String(entry.page)));
        row.addEventListener('click', () => {
          pane.goToPageNumber(entry.page);
          if (window.TabManager && window.TabManager.onPaneState) {
            window.TabManager.onPaneState(0, { page: entry.page, zoom: pane.zoomPct });
          }
        });
        list.appendChild(row);
      }
      this.body.appendChild(list);
    }

    // -------------------------------- pages ---------------------------------

    renderPages(pane) {
      const list = el('div', 'jnav__thumbs');
      const total = pane.total || 0;
      const labels = (pane.tableOfContents && pane.tableOfContents()) || [];
      const current = pane.page;
      for (let i = 0; i < total; i += 1) {
        const cell = el('button', 'jnav__thumb');
        cell.type = 'button';
        cell.dataset.page = String(i + 1);
        cell.classList.toggle('is-current', i + 1 === current);
        const frame = el('div', 'jnav__thumb-frame');
        const canvas = el('canvas', 'jnav__thumb-canvas');
        frame.appendChild(canvas);
        const meta = el('div', 'jnav__thumb-meta');
        const label = labels.find((entry) => entry.page === i + 1);
        meta.append(el('span', 'jnav__thumb-num', String(i + 1)), el('span', 'jnav__thumb-title', label ? label.title : ''));
        cell.append(frame, meta);
        cell.addEventListener('click', () => {
          pane.goToPageNumber(i + 1);
          this.markCurrent(i + 1);
        });
        list.appendChild(cell);
      }
      this.body.appendChild(list);

      // Paint as the strip scrolls into view rather than all at once: a 400-page
      // journal must not render 400 pages to show eight of them.
      const paint = () => {
        const box = this.body.getBoundingClientRect();
        const jobs = [];
        for (const cell of list.children) {
          const canvas = cell.querySelector('canvas');
          if (!canvas || canvas.dataset.painted) continue;
          const rect = cell.getBoundingClientRect();
          const near = rect.bottom > box.top - 200 && rect.top < box.bottom + 200;
          if (!near) continue;
          const index = Number(cell.dataset.page) - 1;
          canvas.dataset.painted = '1';
          jobs.push(pane.paintPageInto(canvas, index, 108).catch(() => {}));
          if (jobs.length >= 8) break;
        }
        return Promise.all(jobs);
      };
      this.body.addEventListener('scroll', () => {
        clearTimeout(this.scrollTimer);
        this.scrollTimer = setTimeout(paint, 60);
      });
      paint();
    }

    markCurrent(pageNumber) {
      for (const cell of this.body.querySelectorAll('.jnav__thumb')) {
        cell.classList.toggle('is-current', Number(cell.dataset.page) === Number(pageNumber));
      }
    }

    // -------------------------------- recent --------------------------------

    renderRecent(pane, doc) {
      const recent = (doc && Array.isArray(doc.recentPages) ? doc.recentPages : []).slice(0, 24);
      if (!recent.length) {
        this.body.appendChild(el('div', 'jnav__empty', 'Pages you read will collect here.'));
        return;
      }
      const list = el('div', 'jnav__recent');
      for (const page of recent) {
        const row = el('button', 'jnav__recent-row');
        row.type = 'button';
        const toc = (pane.tableOfContents && pane.tableOfContents()) || [];
        const label = toc.find((entry) => entry.page === page);
        row.append(el('span', 'jnav__recent-page', `Page ${page}`), el('span', 'jnav__recent-title', label ? label.title : ''));
        row.addEventListener('click', () => pane.goToPageNumber(page));
        list.appendChild(row);
      }
      this.body.appendChild(list);
    }
  }

  const API = { JournalNav };
  if (typeof window !== 'undefined') window.JournalNavPanel = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();