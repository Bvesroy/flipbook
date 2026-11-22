/**
 * renderer/annotate/notes-panel.js
 *
 * Sticky Notes Overview — one compact panel listing every note in the open
 * document, across every page.
 *
 * It reads the same annotation array the page surface renders and never writes
 * a copy, so the panel cannot disagree with the page. Actions are delegated to
 * the engine, which keeps persistence, history and the DOM in one place.
 */
(() => {
  'use strict';

  const M = (typeof window !== 'undefined' && window.AnnotationModel) ||
    (typeof require === 'function' ? require('./model.js') : null);

  const SEARCH_DEBOUNCE_MS = 120;
  const REVEAL_DELAY_MS = 340;

  function relativeTime(ts) {
    if (!ts) return 'just now';
    const delta = Date.now() - ts;
    if (delta < 45 * 1000) return 'just now';
    if (delta < 90 * 1000) return '1 min ago';
    if (delta < 60 * 60 * 1000) return `${Math.round(delta / 60000)} min ago`;
    if (delta < 24 * 60 * 60 * 1000) return `${Math.round(delta / 3600000)} h ago`;
    if (delta < 7 * 24 * 60 * 60 * 1000) return `${Math.round(delta / 86400000)} d ago`;
    try {
      return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch (_) {
      return '';
    }
  }

  class StickyNotesPanel {
    constructor(engine, options = {}) {
      this.engine = engine;
      this.host = options.host || document.getElementById('reader') || document.body;
      this.el = null;
      this.listEl = null;
      this.countEl = null;
      this.searchEl = null;
      this.sortEl = null;
      this.filterRow = null;
      this.query = '';
      this.color = 'all';
      this.sort = 'page';
      this.searchTimer = null;
      this.refreshTimer = null;
      this.revealTimer = null;
      this._onKeyDown = (e) => {
        if (e.key === 'Escape' && this.isOpen) {
          this.close();
          e.stopPropagation();
        }
      };
    }

    get isOpen() {
      return Boolean(this.el && !this.el.hidden);
    }

    mount() {
      if (this.el) return;
      const panel = document.createElement('aside');
      panel.className = 'sn-panel';
      panel.hidden = true;
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Sticky notes overview');

      panel.innerHTML = `
        <header class="sn-panel__head">
          <div class="sn-panel__title">
            <span class="sn-panel__glyph" aria-hidden="true">▤</span>
            <span>Sticky Notes</span>
            <span class="sn-panel__count" aria-live="polite">0</span>
          </div>
          <div class="sn-panel__head-actions">
            <button class="sn-panel__icon" type="button" data-act="toggle-visible" title="Show or hide all sticky notes" aria-label="Show or hide all sticky notes">
              <span aria-hidden="true" data-eye>◉</span>
            </button>
            <button class="sn-panel__icon" type="button" data-act="close" title="Close overview" aria-label="Close overview">
              <span aria-hidden="true">✕</span>
            </button>
          </div>
        </header>
        <div class="sn-panel__controls">
          <label class="sn-panel__search">
            <span class="sn-panel__search-glyph" aria-hidden="true">⌕</span>
            <input type="search" class="sn-panel__input" placeholder="Search notes" aria-label="Search sticky notes">
          </label>
          <button class="sn-panel__sort" type="button" title="Sort notes" aria-label="Sort notes">
            <span data-sort-label>Page</span>
            <span aria-hidden="true">⌄</span>
          </button>
        </div>
        <div class="sn-panel__filters" role="group" aria-label="Filter by colour"></div>
        <div class="sn-panel__list" role="list"></div>
        <footer class="sn-panel__foot">
          <button class="sn-panel__link" type="button" data-act="show-all">Show all</button>
          <button class="sn-panel__link" type="button" data-act="hide-all">Hide all</button>
        </footer>
      `;

      this.host.appendChild(panel);
      this.el = panel;
      this.listEl = panel.querySelector('.sn-panel__list');
      this.countEl = panel.querySelector('.sn-panel__count');
      this.searchEl = panel.querySelector('.sn-panel__input');
      this.sortEl = panel.querySelector('.sn-panel__sort');
      this.filterRow = panel.querySelector('.sn-panel__filters');

      this._buildFilters();

      // Toolbar visibility toggles and text edits reach the panel through the
      // engine. Chain any existing listener rather than replacing it.
      this._previousNotesChanged = this.engine.onNotesChanged;
      this._boundNotesChanged = (notes) => {
        if (typeof this._previousNotesChanged === 'function') this._previousNotesChanged(notes);
        if (this.isOpen) this.scheduleRefresh();
      };
      this.engine.onNotesChanged = this._boundNotesChanged;

      panel.querySelector('[data-act="close"]').addEventListener('click', () => this.close());
      panel.querySelector('[data-act="toggle-visible"]').addEventListener('click', () => {
        this.engine.setNotesVisible(!this.engine.notesVisible);
        this.syncVisibility();
      });
      panel.querySelector('[data-act="show-all"]').addEventListener('click', () => {
        this.engine.setNotesVisible(true);
        this.refresh();
        this.syncVisibility();
      });
      panel.querySelector('[data-act="hide-all"]').addEventListener('click', () => {
        this.engine.setNotesVisible(false);
        this.refresh();
        this.syncVisibility();
      });

      this.searchEl.addEventListener('input', () => {
        clearTimeout(this.searchTimer);
        this.searchTimer = setTimeout(() => {
          this.query = this.searchEl.value;
          this.refresh();
        }, SEARCH_DEBOUNCE_MS);
      });

      this.sortEl.addEventListener('click', () => {
        this.sort = this.sort === 'page' ? 'modified' : 'page';
        this.sortEl.querySelector('[data-sort-label]').textContent = this.sort === 'page' ? 'Page' : 'Edited';
        this.refresh();
      });

      panel.addEventListener('keydown', this._onKeyDown);
    }

    _buildFilters() {
      const all = document.createElement('button');
      all.type = 'button';
      all.className = 'sn-filter is-active';
      all.dataset.color = 'all';
      all.textContent = 'All';
      all.setAttribute('aria-pressed', 'true');
      this.filterRow.appendChild(all);

      for (const c of M.NOTE_COLORS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sn-filter sn-filter--swatch';
        b.dataset.color = c.value;
        b.style.setProperty('--swatch', c.value);
        b.title = c.label;
        b.setAttribute('aria-label', c.label);
        b.setAttribute('aria-pressed', 'false');
        this.filterRow.appendChild(b);
      }

      this.filterRow.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-color]');
        if (!btn) return;
        this.color = btn.dataset.color;
        this.filterRow.querySelectorAll('[data-color]').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', String(on));
        });
        this.refresh();
      });
    }

    open() {
      this.mount();
      this.el.hidden = false;
      this.el.classList.add('is-open');
      if (this.engine.notes && this.engine.notes.sync) this.engine.notes.sync();
      this.refresh();
      this.syncVisibility();
    }

    close() {
      if (!this.el) return;
      clearTimeout(this.revealTimer);
      this.el.hidden = true;
      this.el.classList.remove('is-open');
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }

    syncVisibility() {
      if (!this.el) return;
      const on = this.engine.notesVisible !== false && this.engine.annotationsVisible !== false;
      const eye = this.el.querySelector('[data-eye]');
      if (eye) {
        eye.textContent = on ? '◉' : '◌';
        eye.parentElement.classList.toggle('is-off', !on);
        eye.parentElement.title = on ? 'Hide all sticky notes' : 'Show all sticky notes';
      }
      this.listEl?.classList.toggle('is-dimmed', !on);
    }

    /** Coalesce bursts (typing, dragging) into one list rebuild. */
    scheduleRefresh() {
      if (!this.isOpen) return;
      clearTimeout(this.refreshTimer);
      this.refreshTimer = setTimeout(() => this.refresh(), 220);
    }

    refresh() {
      if (!this.el) return;
      const all = this.engine.annotations.filter((a) => a.type === 'sticky');
      const filtered = M.filterStickyNotes(all, { query: this.query, color: this.color, sort: this.sort });

      this.countEl.textContent = this.query || this.color !== 'all'
        ? `${filtered.length}/${all.length}`
        : String(all.length);

      const frag = document.createDocumentFragment();

      if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'sn-panel__empty';
        empty.textContent = all.length === 0
          ? 'No sticky notes yet. Choose Note in the CAP toolbar, then click a page.'
          : 'No notes match this search.';
        frag.appendChild(empty);
      } else {
        for (const note of filtered) {
          frag.appendChild(this._row(note));
        }
      }

      this.listEl.replaceChildren(frag);
      this.syncVisibility();
    }

    _row(note) {
      const palette = M.noteColor(note.color);
      const row = document.createElement('div');
      row.className = 'sn-panel__item';
      row.setAttribute('role', 'listitem');
      row.dataset.noteId = note.id;
      if (note.hidden) row.classList.add('is-hidden');
      if (note.collapsed) row.classList.add('is-collapsed');

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'sn-panel__open';
      main.setAttribute('aria-label', `Go to page ${note.page}`);
      main.style.setProperty('--swatch', palette.value);

      const dot = document.createElement('span');
      dot.className = 'sn-panel__swatch';
      dot.setAttribute('aria-hidden', 'true');

      const body = document.createElement('span');
      body.className = 'sn-panel__body';

      const preview = document.createElement('span');
      preview.className = 'sn-panel__preview';
      preview.textContent = M.notePreview(note.data && note.data.text, 96) || 'Empty note';

      const meta = document.createElement('span');
      meta.className = 'sn-panel__meta';
      const chips = [];
      chips.push(`Page ${note.page}`);
      chips.push(`Edited ${relativeTime(note.updatedAt || note.createdAt)}`);
      if (note.collapsed) chips.push('Collapsed');
      if (note.hidden) chips.push('Hidden');
      if (note.locked) chips.push('Locked');
      meta.textContent = chips.join(' · ');

      body.append(preview, meta);
      main.append(dot, body);

      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'sn-panel__icon sn-panel__eye';
      eye.title = note.hidden ? 'Show this note' : 'Hide this note';
      eye.setAttribute('aria-label', eye.title);
      eye.innerHTML = `<span aria-hidden="true">${note.hidden ? '◌' : '◉'}</span>`;
      eye.addEventListener('click', (e) => {
        e.stopPropagation();
        this.engine.setNoteHidden(note.id, !note.hidden);
      });

      main.addEventListener('click', () => {
        clearTimeout(this.revealTimer);
        const samePage = this.engine.activePage === note.page - 1;
        // Navigation belongs to the reader; the engine only knows pages. Jump
        // first, then reveal once the target page is on screen.
        const navigate = () => {
          if (window.Reader && window.Reader.goToPageNumber) window.Reader.goToPageNumber(note.page);
        };
        if (!samePage) navigate();
        this.engine.revealStickyNote(note.id, { navigate: false });
        if (!samePage) {
          this.revealTimer = setTimeout(() => {
            this.engine.revealStickyNote(note.id, { navigate: false });
          }, REVEAL_DELAY_MS);
        }
      });

      row.append(main, eye);
      return row;
    }

    destroy() {
      // Restore whatever listener the pane had before this panel mounted.
      if (this.engine.onNotesChanged === this._boundNotesChanged) {
        this.engine.onNotesChanged = this._previousNotesChanged || null;
      }
      clearTimeout(this.searchTimer);
      clearTimeout(this.refreshTimer);
      clearTimeout(this.revealTimer);
      if (this.el) {
        this.el.removeEventListener('keydown', this._onKeyDown);
        this.el.remove();
      }
      this.el = null;
      this.listEl = null;
    }
  }

  const api = { StickyNotesPanel, relativeTime };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.StickyNotesPanel = api;
  }
})();
