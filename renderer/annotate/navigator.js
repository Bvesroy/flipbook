/**
 * renderer/annotate/navigator.js
 *
 * The annotation overview: a compact map of where the annotations are, a filter,
 * a search field, and next/previous stepping.
 *
 * The index is plain data so it can be tested without a DOM. The panel renders
 * that index through a small windowed list: a four-thousand-annotation document
 * builds the rows that are on screen, not four thousand rows.
 *
 * Search covers everything a reader can actually search:
 *   - sticky note text
 *   - text annotations
 *   - recognised handwriting, when the document carries it. Flipbook has no OCR
 *     engine; `data.recognizedText` is the field an external recogniser writes,
 *     and the panel says so rather than pretending to find what it cannot.
 *
 * Dual-environment: index helpers and `CAPNavigator` are exported for Node;
 * mounting the panel needs a DOM.
 */
(() => {
  'use strict';

  const L = (typeof window !== 'undefined' && window.CAPLayers) ||
    (typeof require === 'function' ? require('./layers.js') : null);

  const TYPE_FILTERS = Object.freeze([
    { id: 'all', label: 'All', types: null },
    { id: 'ink', label: 'Ink', types: ['freehand', 'highlight', 'underline'] },
    { id: 'shape', label: 'Shapes', types: ['shape'] },
    { id: 'arrow', label: 'Arrows', types: ['arrow', 'connector'] },
    { id: 'note', label: 'Notes', types: ['sticky'] },
    { id: 'text', label: 'Text', types: ['text'] }
  ]);

  function filterById(id) {
    return TYPE_FILTERS.find((f) => f.id === id) || TYPE_FILTERS[0];
  }

  /** Text an annotation can be searched by. */
  function searchableText(annotation) {
    if (!annotation) return '';
    const d = annotation.data || {};
    const parts = [];
    if (typeof d.text === 'string') parts.push(d.text);
    if (typeof annotation.note === 'string') parts.push(annotation.note);
    if (typeof d.recognizedText === 'string') parts.push(d.recognizedText);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function hasRecognisedText(annotations) {
    return (annotations || []).some((a) => a && a.data && typeof a.data.recognizedText === 'string' && a.data.recognizedText.trim());
  }

  /**
   * Build the per-page index.
   *
   * @param {Array} annotations
   * @param {object} [registry] LayerRegistry; layers it reports hidden are
   *        excluded so the overview matches what the reader can see.
   * @param {object} [options] { typeFilter, query }
   */
  function buildIndex(annotations, registry, options = {}) {
    const filter = filterById(options.typeFilter || 'all');
    const query = String(options.query || '').trim().toLowerCase();
    const pages = new Map();
    let total = 0;
    const byType = {};

    for (const a of annotations || []) {
      if (!a) continue;
      if (registry && typeof registry.accepts === 'function' && !registry.accepts(a)) continue;
      if (filter.types && !filter.types.includes(a.type)) continue;
      if (query) {
        const haystack = searchableText(a).toLowerCase();
        if (!haystack.includes(query)) continue;
      }

      total += 1;
      byType[a.type] = (byType[a.type] || 0) + 1;

      const page = Number(a.page) || 1;
      let entry = pages.get(page);
      if (!entry) {
        entry = { page, count: 0, types: {}, snippet: '', notes: 0, ink: 0 };
        pages.set(page, entry);
      }
      entry.count += 1;
      entry.types[a.type] = (entry.types[a.type] || 0) + 1;
      if (a.type === 'sticky') entry.notes += 1;
      if (a.type === 'freehand') entry.ink += 1;
      if (!entry.snippet) {
        const text = searchableText(a);
        if (text) entry.snippet = text.slice(0, 90);
      }
    }

    const list = Array.from(pages.values()).sort((p, q) => p.page - q.page);
    return {
      pages: list,
      total,
      pageCount: list.length,
      byType,
      maxPage: list.length ? list[list.length - 1].page : 0,
      hasRecognisedText: hasRecognisedText(annotations),
      filtered: Boolean(filter.types || query)
    };
  }

  /** Annotations in reading order, for next/previous stepping. */
  function orderedAnnotations(annotations, registry, options = {}) {
    const filter = filterById(options.typeFilter || 'all');
    const query = String(options.query || '').trim().toLowerCase();
    const out = [];
    for (const a of annotations || []) {
      if (!a) continue;
      if (registry && typeof registry.accepts === 'function' && !registry.accepts(a)) continue;
      if (filter.types && !filter.types.includes(a.type)) continue;
      if (query && !searchableText(a).toLowerCase().includes(query)) continue;
      out.push(a);
    }
    out.sort((p, q) => {
      if (p.page !== q.page) return p.page - q.page;
      const rank = registry && registry.rank ? registry.rank(registry.layerOf(p)) - registry.rank(registry.layerOf(q)) : 0;
      if (rank) return rank;
      if (p.y !== q.y) return (p.y || 0) - (q.y || 0);
      return (p.x || 0) - (q.x || 0);
    });
    return out;
  }

  /**
   * Index of the next/previous annotation relative to a cursor position.
   * `anchor` is { page, x, y } of the current view; when there is no cursor the
   * first annotation after the anchor is chosen, wrapping at the ends.
   */
  function stepTarget(list, cursor, direction, anchor) {
    if (!list || !list.length) return -1;
    if (cursor == null || cursor < 0 || cursor >= list.length) {
      if (!anchor) return direction > 0 ? 0 : list.length - 1;
      if (direction > 0) {
        const next = list.findIndex((a) => a.page > anchor.page || (a.page === anchor.page && (a.y || 0) > (anchor.y || 0) + 0.001));
        return next < 0 ? 0 : next;
      }
      for (let i = list.length - 1; i >= 0; i--) {
        const a = list[i];
        if (a.page < anchor.page || (a.page === anchor.page && (a.y || 0) < (anchor.y || 0) - 0.001)) return i;
      }
      return list.length - 1;
    }
    return (cursor + direction + list.length) % list.length;
  }

  function formatCount(n) {
    return n > 999 ? `${(n / 1000).toFixed(1)}k` : String(n);
  }

  // ---------------------------------------------------------------------------
  // Panel
  // ---------------------------------------------------------------------------

  const ROW_HEIGHT = 46;
  const OVERSCAN = 6;

  class Navigator {
    /**
     * @param {object} options
     * @param {object} options.engine      AnnotationEngine
     * @param {(page:number) => void} options.onJump
     * @param {() => {page:number, y:number}} [options.currentAnchor]
     * @param {HTMLElement} [options.host]
     */
    constructor(options = {}) {
      this.engine = options.engine;
      this.onJump = options.onJump || (() => {});
      this.currentAnchor = options.currentAnchor || null;
      this.host = options.host || (typeof document !== 'undefined' ? document.body : null);

      this.filter = 'all';
      this.query = '';
      this.cursor = -1;
      this.index = { pages: [], total: 0, pageCount: 0, byType: {}, maxPage: 0 };
      this.list = [];
      this.isOpen = false;
      this.el = null;
      this.rowsEl = null;
      this._scrollTop = 0;
      this._renderScheduled = false;
    }

    // -----------------------------------------------------------------------
    // DOM
    // -----------------------------------------------------------------------

    mount() {
      if (this.el || typeof document === 'undefined') return this.el;
      const panel = document.createElement('aside');
      panel.className = 'cap-nav';
      panel.id = 'capNavigator';
      panel.hidden = true;
      panel.setAttribute('aria-label', 'Annotation overview');

      const head = document.createElement('header');
      head.className = 'cap-nav__head';
      head.innerHTML = `
        <div class="cap-nav__title">
          <span class="cap-nav__eyebrow">Annotations</span>
          <span class="cap-nav__count" id="capNavTotal">0</span>
        </div>
      `;

      const controls = document.createElement('div');
      controls.className = 'cap-nav__controls';
      const prev = document.createElement('button');
      prev.type = 'button';
      prev.className = 'cap-icon-btn';
      prev.title = 'Previous annotation (⌥←)';
      prev.setAttribute('aria-label', 'Previous annotation');
      prev.textContent = '‹';
      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'cap-icon-btn';
      next.title = 'Next annotation (⌥→)';
      next.setAttribute('aria-label', 'Next annotation');
      next.textContent = '›';
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'cap-icon-btn';
      close.title = 'Close (Esc)';
      close.setAttribute('aria-label', 'Close annotation overview');
      close.textContent = '✕';
      controls.append(prev, next, close);
      head.appendChild(controls);

      const search = document.createElement('div');
      search.className = 'cap-nav__search';
      search.innerHTML = '<span class="cap-nav__search-glyph" aria-hidden="true">⌕</span>';
      const input = document.createElement('input');
      input.type = 'search';
      input.className = 'cap-nav__input';
      input.placeholder = 'Search notes and text';
      input.setAttribute('aria-label', 'Search annotations');
      search.appendChild(input);

      const filters = document.createElement('div');
      filters.className = 'cap-nav__filters';
      filters.setAttribute('role', 'tablist');
      for (const f of TYPE_FILTERS) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'cap-chip cap-chip--sm' + (f.id === 'all' ? ' is-active' : '');
        chip.dataset.filter = f.id;
        chip.textContent = f.label;
        chip.setAttribute('role', 'tab');
        chip.setAttribute('aria-selected', f.id === 'all' ? 'true' : 'false');
        filters.appendChild(chip);
      }

      const map = document.createElement('div');
      map.className = 'cap-nav__map';
      map.setAttribute('aria-hidden', 'true');

      const viewport = document.createElement('div');
      viewport.className = 'cap-nav__viewport';
      const spacer = document.createElement('div');
      spacer.className = 'cap-nav__spacer';
      const rows = document.createElement('div');
      rows.className = 'cap-nav__rows';
      viewport.append(spacer, rows);

      const empty = document.createElement('div');
      empty.className = 'cap-nav__empty';
      empty.hidden = true;

      const foot = document.createElement('footer');
      foot.className = 'cap-nav__foot';

      panel.append(head, search, filters, map, viewport, empty, foot);
      this.host.appendChild(panel);
      this.el = panel;
      this.rowsEl = rows;
      this.spacerEl = spacer;
      this.viewportEl = viewport;
      this.mapEl = map;
      this.emptyEl = empty;
      this.footEl = foot;
      this.inputEl = input;

      close.addEventListener('click', () => this.close());
      prev.addEventListener('click', () => this.step(-1));
      next.addEventListener('click', () => this.step(1));
      filters.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-filter]');
        if (!chip) return;
        this.setFilter(chip.dataset.filter);
      });
      let inputTimer = null;
      input.addEventListener('input', () => {
        clearTimeout(inputTimer);
        inputTimer = setTimeout(() => this.setQuery(input.value), 120);
      });
      viewport.addEventListener('scroll', () => {
        this._scrollTop = viewport.scrollTop;
        this._scheduleRows();
      });
      panel.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      });

      this.refresh();
      return panel;
    }

    // -----------------------------------------------------------------------
    // State
    // -----------------------------------------------------------------------

    setFilter(id) {
      this.filter = filterById(id).id;
      this.cursor = -1;
      if (this.el) {
        this.el.querySelectorAll('[data-filter]').forEach((chip) => {
          const active = chip.dataset.filter === this.filter;
          chip.classList.toggle('is-active', active);
          chip.setAttribute('aria-selected', active ? 'true' : 'false');
        });
      }
      this.refresh();
    }

    setQuery(value) {
      this.query = String(value || '');
      this.cursor = -1;
      this.refresh();
    }

    refresh() {
      if (typeof document === 'undefined') return this.index;
      const engine = this.engine;
      const annotations = (engine && engine.annotations) || [];
      const registry = engine && engine.layers ? engine.layers : null;
      this.index = buildIndex(annotations, registry, { typeFilter: this.filter, query: this.query });
      this.list = orderedAnnotations(annotations, registry, { typeFilter: this.filter, query: this.query });
      if (this.el) {
        const total = this.el.querySelector('#capNavTotal');
        if (total) total.textContent = formatCount(this.index.total);
        this._renderMap();
        this._renderRows(true);
        this._renderEmpty();
        if (this.footEl) {
          const recognised = this.index.hasRecognisedText;
          const note = this.query
            ? `${this.index.pageCount} page${this.index.pageCount === 1 ? '' : 's'} match`
            : `${this.index.pageCount} annotated page${this.index.pageCount === 1 ? '' : 's'}`;
          const hint = this.query && !recognised ? ' · handwriting search needs recognised text' : '';
          this.footEl.textContent = note + hint;
        }
      }
      return this.index;
    }

    _renderMap() {
      if (!this.mapEl) return;
      const engine = this.engine;
      const total = (engine && engine.annotations && engine.annotations.length) || 0;
      const pagesWithMarks = new Set(this.index.pages.map((p) => p.page));
      const documentPages = engine && engine.pageEls ? engine.pageEls.length : 0;
      const pageTotal = Math.max(1, Math.min(400, documentPages || (engine && engine.pageTotal) || this.index.maxPage || 1));
      this.mapEl.replaceChildren();
      for (let i = 1; i <= pageTotal; i++) {
        const tick = document.createElement('button');
        tick.type = 'button';
        tick.className = 'cap-nav__tick' + (pagesWithMarks.has(i) ? ' is-marked' : '');
        tick.dataset.page = String(i);
        tick.title = pagesWithMarks.has(i)
          ? `Page ${i}: ${this.index.pages.find((p) => p.page === i).count} annotation(s)`
          : `Page ${i}`;
        tick.setAttribute('aria-label', tick.title);
        tick.addEventListener('click', () => this.onJump(i));
        this.mapEl.appendChild(tick);
      }
      this.mapEl.title = `${pagesWithMarks.size} of ${pageTotal} pages annotated${total ? '' : ' (none yet)'}`;
    }

    _renderEmpty() {
      if (!this.emptyEl) return;
      if (this.index.total > 0) {
        this.emptyEl.hidden = true;
        this.viewportEl.hidden = false;
        return;
      }
      this.emptyEl.hidden = false;
      this.viewportEl.hidden = true;
      if (this.query) {
        this.emptyEl.textContent = `No annotations match “${this.query}”.`;
      } else if (this.filter !== 'all') {
        this.emptyEl.textContent = 'No annotations of this type yet.';
      } else {
        this.emptyEl.textContent = 'No annotations yet. Open CAP and draw, or press N for a note.';
      }
    }

    // -----------------------------------------------------------------------
    // Windowed rows
    // -----------------------------------------------------------------------

    _scheduleRows() {
      if (this._renderScheduled) return;
      this._renderScheduled = true;
      const run = () => {
        this._renderScheduled = false;
        this._renderRows(false);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else setTimeout(run, 16);
    }

    _renderRows(resetScroll) {
      if (!this.rowsEl) return;
      const pages = this.index.pages;
      const viewportHeight = Math.max(120, this.viewportEl.clientHeight || 320);
      const contentHeight = pages.length * ROW_HEIGHT;
      this.spacerEl.style.height = `${contentHeight}px`;

      if (resetScroll) this.viewportEl.scrollTop = Math.min(this._scrollTop, Math.max(0, contentHeight - viewportHeight));
      const scrollTop = this.viewportEl.scrollTop;
      const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
      const end = Math.min(pages.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);

      const fragment = document.createDocumentFragment();
      for (let i = start; i < end; i++) {
        const entry = pages[i];
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'cap-nav__row';
        row.style.top = `${i * ROW_HEIGHT}px`;
        row.style.height = `${ROW_HEIGHT}px`;
        row.dataset.page = String(entry.page);

        const num = document.createElement('span');
        num.className = 'cap-nav__page';
        num.textContent = String(entry.page);

        const main = document.createElement('span');
        main.className = 'cap-nav__main';
        const title = document.createElement('span');
        title.className = 'cap-nav__row-title';
        title.textContent = entry.snippet || describeTypes(entry.types);
        const meta = document.createElement('span');
        meta.className = 'cap-nav__row-meta';
        meta.textContent = describeTypes(entry.types);
        main.append(title, meta);

        const badge = document.createElement('span');
        badge.className = 'cap-nav__badge';
        badge.textContent = formatCount(entry.count);

        row.append(num, main, badge);
        row.addEventListener('click', () => this.onJump(entry.page));
        fragment.appendChild(row);
      }
      this.rowsEl.replaceChildren(fragment);
    }

    // -----------------------------------------------------------------------
    // Stepping / lifecycle
    // -----------------------------------------------------------------------

    step(direction) {
      const anchor = this.currentAnchor ? this.currentAnchor() : null;
      const target = stepTarget(this.list, this.cursor, direction, anchor);
      if (target < 0) return false;
      this.cursor = target;
      const annotation = this.list[target];
      this.onJump(annotation.page, annotation);
      if (this.el) this._highlight(annotation.page);
      return true;
    }

    _highlight(page) {
      if (!this.rowsEl) return;
      this.rowsEl.querySelectorAll('.cap-nav__row').forEach((row) => {
        row.classList.toggle('is-current', Number(row.dataset.page) === page);
      });
      const row = this.rowsEl.querySelector(`.cap-nav__row[data-page="${page}"]`);
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    }

    open() {
      this.mount();
      if (!this.el) return;
      this.isOpen = true;
      this.el.hidden = false;
      this.refresh();
      if (this.inputEl) this.inputEl.focus({ preventScroll: true });
    }

    close() {
      this.isOpen = false;
      if (this.el) this.el.hidden = true;
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }

    destroy() {
      if (this.el && this.el.parentElement) this.el.parentElement.removeChild(this.el);
      this.el = null;
      this.rowsEl = null;
      this.isOpen = false;
    }
  }

  function describeTypes(types) {
    const names = Object.keys(types || {});
    if (!names.length) return 'Annotations';
    const label = {
      freehand: 'ink',
      highlight: 'highlight',
      underline: 'underline',
      shape: 'shape',
      arrow: 'arrow',
      connector: 'connector',
      sticky: 'note',
      text: 'text',
      ai: 'AI'
    };
    return names
      .sort((a, b) => types[b] - types[a])
      .slice(0, 3)
      .map((n) => `${types[n]} ${label[n] || n}`)
      .join(' · ');
  }

  const api = {
    TYPE_FILTERS,
    filterById,
    searchableText,
    hasRecognisedText,
    buildIndex,
    orderedAnnotations,
    stepTarget,
    formatCount,
    Navigator,
    create(options) {
      return new Navigator(options);
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.CAPNavigator = api;
})();
