/**
 * renderer/annotate/notes.js
 *
 * Phase 2 sticky notes: the DOM surface for `type: 'sticky'` annotations.
 *
 * The notes are not a second store. Every visual property is projected from the
 * single annotation record owned by AnnotationEngine and persisted through the
 * Phase 1 sidecar, so a note cannot drift from what is saved. This class is the
 * projection and the interaction layer, nothing else:
 *
 *   - one memoised element per note id (no innerHTML rebuild on every edit)
 *   - text editing with a debounced write-back and one history entry per focus
 *   - pointer drag, eight-handle resize, lock
 *   - collapse-to-dot as a transform/opacity transition on the *same* element
 *   - a portal menu for colour, duplicate, collapse, lock, hide and delete
 *
 * Collapse never mutates geometry, text or colour: the dot is the note's card
 * scaled to nothing, so expanding is exact by construction and cannot ever
 * create a duplicate note.
 *
 * Public surface (Phase 3 integration):
 *   window.CAPNotes / window.StickyNotes -> { StickyNotesLayer, StickyLayer, ... }
 *   new StickyNotesLayer(engine)
 *     attach()            bind to engine.stickyEls
 *     sync(pages?)        reconcile DOM for all pages, or the listed 1-based pages
 *     beginEdit(id) / focus(id)
 *     reveal(id), flash(id), commitActiveEdit(), openOverview(), destroy()
 */
(() => {
  'use strict';

  const M = (typeof window !== 'undefined' && window.AnnotationModel) ||
    (typeof require === 'function' ? require('./model.js') : null);

  const TEXT_DEBOUNCE_MS = 400;
  const FLASH_MS = 1100;
  const MENU_MARGIN = 10;

  // The palette is defined once in model.js; these aliases keep Phase 3's
  // documented surface (NOTE_COLORS / DEFAULT_NOTE / clampGeometry / nextColor)
  // available from this module without a second definition.
  const NOTE_COLORS = M ? M.NOTE_COLORS : [];
  const DEFAULT_NOTE = Object.freeze({
    width: M ? M.NOTE_DEFAULTS.width : 0.26,
    height: M ? M.NOTE_DEFAULTS.height : 0.2,
    color: M ? M.NOTE_COLORS[0].value : '#faf3e3'
  });

  function clampGeometry(x, y, width, height) {
    return M
      ? M.clampNoteGeometry(x, y, width, height)
      : { x: Math.max(0, Math.min(1, Number(x) || 0)), y: Math.max(0, Math.min(1, Number(y) || 0)), width: width || 0.2, height: height || 0.15 };
  }

  function nextColor(color) {
    if (!NOTE_COLORS.length) return color;
    const idx = NOTE_COLORS.findIndex((c) => c.value === color);
    return NOTE_COLORS[(idx + 1) % NOTE_COLORS.length].value;
  }

  function prefersReducedMotion() {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function geometryKey(note) {
    return `${note.x.toFixed(6)}:${note.y.toFixed(6)}:${note.width.toFixed(6)}:${note.height.toFixed(6)}`;
  }

  function formatStamp(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      });
    } catch (_) {
      return '';
    }
  }

  /** Load the stylesheet once, even if index.html's <link> is missing. */
  function ensureStylesheet() {
    if (typeof document === 'undefined') return;
    if (document.querySelector('link[data-sticky-notes-style]')) return;
    const existing = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .some((l) => /annotate\/notes\.css(\?|$)/.test(l.getAttribute('href') || ''));
    if (existing) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'annotate/notes.css';
    link.dataset.stickyNotesStyle = '1';
    document.head.appendChild(link);
  }

  class StickyNotesLayer {
    constructor(engine, options = {}) {
      ensureStylesheet();
      this.engine = engine;
      this.portal = options.portal || document.body;
      this.map = new Map(); // id -> state record
      this.panel = null;
      this.activeId = null;
      this.editSnapshot = null;
      this.textTimer = null;
      this.menuEl = null;
      this.menuNoteId = null;
      this.drag = null;
      this.toolbarEl = null;
      this.toolbarControls = null;
      this.scroller = (typeof document !== 'undefined' && document.querySelector('.reader__body, .pane__scroll')) || null;

      this._onDocumentPointerDown = (e) => {
        if (!this.menuEl) return;
        if (this.menuEl.contains(e.target)) return;
        const anchor = e.target.closest && e.target.closest('.sn__menu-btn');
        if (anchor) return;
        this.closeMenu();
      };
      this._onDocumentKeyDown = (e) => {
        if (e.key !== 'Escape') return;
        if (this.menuEl) {
          this.closeMenu();
          e.stopPropagation();
          return;
        }
        if (this.activeId) {
          this.commitActiveEdit();
          const rec = this.map.get(this.activeId);
          if (rec) rec.text.blur();
          this.activeId = null;
        }
      };
      this._onViewportChange = () => this.closeMenu();
      this._onOverviewRequest = () => this.openOverview();

      document.addEventListener('pointerdown', this._onDocumentPointerDown, true);
      document.addEventListener('keydown', this._onDocumentKeyDown, true);
      document.addEventListener('flipbook:sticky-overview', this._onOverviewRequest);
      window.addEventListener('resize', this._onViewportChange, { passive: true });
      if (this.scroller) this.scroller.addEventListener('scroll', this._onViewportChange, { passive: true });

      // The CAP toolbar is created lazily when the reader opens it, which can
      // be long after this layer attaches. Watch for it instead of polling.
      if (typeof MutationObserver === 'function') {
        this._toolbarObserver = new MutationObserver(() => {
          if (document.getElementById('capToolbar')) this._ensureToolbar();
        });
        this._toolbarObserver.observe(document.documentElement, { childList: true, subtree: true });
      }

      this.attach();
      this._ensureToolbar();
    }

    // -----------------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------------

    /** Bind to the engine's current page holders. Safe to call repeatedly. */
    attach() {
      this._ensureToolbar();
      this.sync();
    }

    /** Build (or refresh) the injected CAP toolbar controls. */
    _ensureToolbar() {
      if (typeof document === 'undefined') return;
      const toolbar = document.getElementById('capToolbar');
      if (!toolbar) return;
      this.toolbarEl = toolbar;

      // Make the Phase 1 placeholder honest.
      const stickyBtn = toolbar.querySelector('[data-tool="sticky"]');
      if (stickyBtn) {
        stickyBtn.title = 'Sticky Note (N)';
        stickyBtn.setAttribute('aria-label', 'Sticky Note');
        const name = stickyBtn.querySelector('.cap-tool-name');
        if (name) name.textContent = 'Note';
        // Phase 1 shipped the sticky tool as a "soon" placeholder; it is live.
        stickyBtn.querySelector('.cap-tool-btn__soon')?.remove();
      }

      if (this.toolbarControls && toolbar.contains(this.toolbarControls)) {
        this._syncToolbar();
        return;
      }

      // Split view has one CAP toolbar and one note layer per pane. A single
      // control set is shared; it always acts on the focused pane's engine.
      const existing = toolbar.querySelector('.sn-tools');
      if (existing) {
        this.toolbarControls = existing;
        this._syncToolbar();
        return;
      }

      const host = toolbar.querySelector('.cap-toolbar__subbar') || toolbar.querySelector('.cap-toolbar__body');
      if (!host) return;

      const tools = document.createElement('div');
      tools.className = 'sn-tools';
      tools.innerHTML = `
        <button class="sn-tool" type="button" data-sn-act="overview" title="Sticky notes overview" aria-label="Sticky notes overview">
          <span class="sn-tool__glyph" aria-hidden="true">▤</span>
          <span>Notes</span>
          <span class="sn-tool__count" data-sn-count>0</span>
        </button>
        <button class="sn-tool" type="button" data-sn-act="notes-visible" title="Show or hide sticky notes" aria-label="Show or hide sticky notes">
          <span class="sn-tool__glyph" data-sn-eye aria-hidden="true">◉</span>
        </button>
        <button class="sn-tool" type="button" data-sn-act="all-visible" title="Show or hide all annotations" aria-label="Show or hide all annotations">
          <span class="sn-tool__glyph" data-sn-master aria-hidden="true">◎</span>
        </button>
      `;
      tools.addEventListener('pointerdown', (e) => e.stopPropagation());
      tools.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-sn-act]');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        const act = btn.dataset.snAct;
        const engine = this._activeEngine();
        if (act === 'overview') {
          if (engine && engine.notes) engine.notes.openOverview();
        } else if (act === 'notes-visible') {
          engine.setNotesVisible(!engine.notesVisible);
        } else if (act === 'all-visible') {
          engine.setAnnotationsVisible(!engine.annotationsVisible);
        }
        this._syncToolbar();
      });

      host.appendChild(tools);
      this.toolbarControls = tools;
      this._syncToolbar();
    }

    /** The engine the toolbar is currently bound to (focused pane). */
    _activeEngine() {
      if (typeof window !== 'undefined' && window.Annotations && window.Annotations.engine) {
        return window.Annotations.engine;
      }
      return this.engine;
    }

    _syncToolbar() {
      if (!this.toolbarControls) return;
      const engine = this._activeEngine();
      if (!engine || !engine.annotations) return;
      const notes = engine.annotations.filter((a) => a.type === 'sticky');
      const count = this.toolbarControls.querySelector('[data-sn-count]');
      if (count) count.textContent = String(notes.length);
      const eye = this.toolbarControls.querySelector('[data-sn-eye]');
      if (eye) eye.textContent = engine.notesVisible === false ? '◌' : '◉';
      const master = this.toolbarControls.querySelector('[data-sn-master]');
      if (master) master.textContent = engine.annotationsVisible === false ? '◌' : '◎';
      this.toolbarControls.querySelector('[data-sn-act="notes-visible"]')?.classList
        .toggle('is-off', engine.notesVisible === false);
      this.toolbarControls.querySelector('[data-sn-act="all-visible"]')?.classList
        .toggle('is-off', engine.annotationsVisible === false);
    }

    // -----------------------------------------------------------------------
    // Projection
    // -----------------------------------------------------------------------

    /**
     * Diff the DOM against the annotation list. Safe to call on every render.
     * `pages` optionally limits the reconciliation to those 1-based pages.
     */
    sync(pages) {
      const engine = this.engine;
      if (!engine || !engine.stickyEls) return;

      const wanted = pages == null
        ? null
        : new Set((Array.isArray(pages) ? pages : [pages]).map((n) => Number(n)));

      // Index once: O(annotations + pages) rather than a filter per page.
      const byPage = new Map();
      for (const a of engine.annotations) {
        if (a.type !== 'sticky') continue;
        if (!byPage.has(a.page)) byPage.set(a.page, []);
        byPage.get(a.page).push(a);
      }

      const alive = new Set();
      const visible = this._layerVisible();
      const pageNumByIdx = engine.pageNumByIdx || [];

      for (let pageIndex = 0; pageIndex < engine.pageEls.length; pageIndex++) {
        const pageNum = pageNumByIdx[pageIndex] != null ? pageNumByIdx[pageIndex] : pageIndex + 1;
        if (wanted && !wanted.has(pageNum)) continue;
        const holder = engine.stickyEls[pageIndex];
        if (!holder) continue;

        holder.hidden = !visible;
        holder.classList.toggle('is-hidden', !visible);

        const pageNotes = byPage.get(pageNum) || [];
        pageNotes.forEach((note, index) => {
          alive.add(note.id);
          let rec = this.map.get(note.id);
          if (!rec) {
            rec = this._createElement(note, holder);
            this.map.set(note.id, rec);
          }
          if (rec.el.parentNode !== holder) holder.appendChild(rec.el);
          this._updateElement(rec, note, index);
        });
      }

      if (wanted) {
        // Remove only notes on the pages being reconciled.
        for (const [id, rec] of this.map) {
          if (alive.has(id)) continue;
          const notePage = Number(rec.el.dataset.page);
          if (!wanted.has(notePage)) continue;
          this._dropRecord(id, rec);
        }
      } else {
        for (const [id, rec] of this.map) {
          if (alive.has(id)) continue;
          this._dropRecord(id, rec);
        }
        this._dropEmptyHolders();
      }

      this._syncToolbar();
      // The toolbar may be created after the engine attaches (annotate.js owns
      // that order); retry a bounded number of times, never on every sync.
      if (!this.toolbarControls && (this._toolbarTries || 0) < 8) {
        this._toolbarTries = (this._toolbarTries || 0) + 1;
        setTimeout(() => this._ensureToolbar(), 60 * this._toolbarTries);
      }
    }

    _dropRecord(id, rec) {
      if (this.activeId === id) this.activeId = null;
      rec.el.remove();
      this.map.delete(id);
    }

    _layerVisible() {
      return this.engine.annotationsVisible !== false && this.engine.notesVisible !== false;
    }

    _createElement(note, holder) {
      const el = document.createElement('div');
      el.className = 'sn';
      el.dataset.noteId = note.id;
      el.dataset.page = String(note.page);
      el.setAttribute('role', 'group');
      el.innerHTML = `
        <div class="sn__card">
          <div class="sn__head" data-drag>
            <span class="sn__grip" aria-hidden="true"></span>
            <button class="sn__menu-btn" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Note actions">
              <span aria-hidden="true">···</span>
            </button>
          </div>
          <textarea class="sn__text" rows="3" spellcheck="true" placeholder="Write a note…" aria-label="Sticky note text"></textarea>
          <div class="sn__foot">
            <span class="sn__stamp"></span>
            <span class="sn__lock" hidden>Locked</span>
          </div>
        </div>
        <button class="sn__dot" type="button" aria-label="Expand note"></button>
        <span class="sn__handle" data-handle="nw" hidden></span>
        <span class="sn__handle" data-handle="n" hidden></span>
        <span class="sn__handle" data-handle="ne" hidden></span>
        <span class="sn__handle" data-handle="e" hidden></span>
        <span class="sn__handle" data-handle="se" hidden></span>
        <span class="sn__handle" data-handle="s" hidden></span>
        <span class="sn__handle" data-handle="sw" hidden></span>
        <span class="sn__handle" data-handle="w" hidden></span>
      `;

      const rec = {
        el,
        card: el.querySelector('.sn__card'),
        head: el.querySelector('.sn__head'),
        text: el.querySelector('.sn__text'),
        stamp: el.querySelector('.sn__stamp'),
        lock: el.querySelector('.sn__lock'),
        menuBtn: el.querySelector('.sn__menu-btn'),
        dot: el.querySelector('.sn__dot'),
        handles: Array.from(el.querySelectorAll('.sn__handle')),
        paletteId: null,
        collapsed: null,
        hidden: null,
        locked: null,
        selected: null,
        geometry: null,
        stampValue: null
      };

      // Card interactions must not page-flip or reach the drawing canvas.
      const swallow = (e) => e.stopPropagation();
      el.addEventListener('pointerdown', swallow);
      el.addEventListener('click', swallow);
      el.addEventListener('dblclick', swallow);

      rec.head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.sn__menu-btn')) return;
        this._beginDrag(note.id, rec, e);
      });

      rec.menuBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleMenu(note.id, rec);
      });

      rec.dot.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._mutate(note.id, { collapsed: false });
        this.flash(note.id);
      });

      rec.handles.forEach((h) => {
        h.addEventListener('pointerdown', (e) => this._beginResize(note.id, rec, h.dataset.handle, e));
      });

      rec.text.addEventListener('focus', () => this._beginEdit(note.id));
      rec.text.addEventListener('input', () => this._queueText(note.id));
      rec.text.addEventListener('blur', () => {
        this.commitActiveEdit();
        if (this.activeId === note.id) this.activeId = null;
      });
      rec.text.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          rec.text.blur();
        }
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          rec.text.blur();
        }
      });
      rec.text.addEventListener('pointerdown', (e) => e.stopPropagation());

      holder.appendChild(el);
      return rec;
    }

    _updateElement(rec, note, index) {
      const engine = this.engine;
      const el = rec.el;

      if (rec.geometry !== geometryKey(note)) {
        rec.geometry = geometryKey(note);
        el.style.left = `${note.x * 100}%`;
        el.style.top = `${note.y * 100}%`;
        el.style.width = `${note.width * 100}%`;
        el.style.height = `${note.height * 100}%`;
      }

      const palette = M.noteColor(note.color || (note.data && note.data.color));
      // The CAP palette also paints hand-picked annotation colours onto a
      // selection; a sticky note is stationery, so any non-palette colour is
      // projected onto the closest paper tone and written back canonically.
      if (note.color !== palette.value) {
        note.color = palette.value;
        note.data = note.data || {};
        note.data.color = palette.value;
        note.data.paletteId = palette.id;
        if (this.engine._markDirty) this.engine._markDirty();
      }
      if (rec.paletteId !== palette.id) {
        rec.paletteId = palette.id;
        el.style.setProperty('--sn-bg', palette.value);
        el.style.setProperty('--sn-ink', palette.ink);
      }

      if (rec.collapsed !== note.collapsed) {
        rec.collapsed = note.collapsed;
        el.classList.toggle('is-collapsed', Boolean(note.collapsed));
        rec.dot.setAttribute('aria-expanded', String(!note.collapsed));
        rec.dot.title = note.collapsed ? 'Expand note' : 'Collapse note';
      }

      if (rec.hidden !== note.hidden) {
        rec.hidden = note.hidden;
        el.classList.toggle('is-hidden', Boolean(note.hidden));
      }

      if (rec.locked !== note.locked) {
        rec.locked = note.locked;
        el.classList.toggle('is-locked', Boolean(note.locked));
        rec.head.title = note.locked ? 'Position locked' : 'Drag to move';
        rec.head.classList.toggle('is-locked', Boolean(note.locked));
        rec.lock.hidden = !note.locked;
      }

      const selected = engine.selectedIds ? engine.selectedIds.has(note.id) : false;
      if (rec.selected !== selected) {
        rec.selected = selected;
        el.classList.toggle('is-selected', selected);
      }
      rec.handles.forEach((h) => {
        h.hidden = !selected || Boolean(note.locked);
      });

      const text = (note.data && note.data.text) || '';
      if (rec.text.value !== text && document.activeElement !== rec.text) {
        rec.text.value = text;
      }
      rec.text.classList.toggle('is-locked', Boolean(note.locked));

      el.style.zIndex = String(20 + index);

      const stampValue = note.updatedAt || note.createdAt || 0;
      if (rec.stampValue !== stampValue) {
        rec.stampValue = stampValue;
        rec.stamp.textContent = stampValue ? `Edited ${formatStamp(stampValue)}` : '';
      }
      el.setAttribute('aria-label', `Sticky note, page ${note.page}${note.collapsed ? ', collapsed' : ''}`);
    }

    _dropEmptyHolders() {
      // Holders are owned by the engine; nothing to remove here. Kept as a
      // named step so Phase 3's virtualised sync can hook it.
    }

    _note(id) {
      return this.engine.annotations.find((a) => a.type === 'sticky' && a.id === id) || null;
    }

    // -----------------------------------------------------------------------
    // Mutation (one path)
    // -----------------------------------------------------------------------

    _mutate(id, patch, options) {
      if (this.engine.updateStickyNote) {
        return this.engine.updateStickyNote(id, patch, options);
      }
      // Phase 3 fallback: patchObject + alias hooks, never a direct write.
      const note = this._note(id);
      if (!note) return null;
      if (this.engine.patchObject) this.engine.patchObject(id, patch, options);
      if (patch.color != null && this.engine.setNoteColor) this.engine.setNoteColor(id, patch.color);
      if (patch.collapsed != null && this.engine.setNoteCollapsed) this.engine.setNoteCollapsed(id, patch.collapsed);
      if (patch.locked != null && this.engine.setNoteLocked) this.engine.setNoteLocked(id, patch.locked);
      if ('text' in patch && this.engine.noteTextChanged) this.engine.noteTextChanged(id, patch.text);
      this.sync();
      return note;
    }

    _delete(id) {
      if (this.engine.deleteStickyNote) return this.engine.deleteStickyNote(id);
      if (this.engine.deleteObject) return this.engine.deleteObject(id);
      return false;
    }

    _duplicate(id) {
      if (this.engine.duplicateStickyNote) return this.engine.duplicateStickyNote(id);
      if (this.engine.duplicateObject) return this.engine.duplicateObject(id);
      return null;
    }

    // -----------------------------------------------------------------------
    // Editing
    // -----------------------------------------------------------------------

    attachEditing() {
      this._ensureToolbar();
    }

    beginEdit(id, options = {}) {
      const rec = this.map.get(id);
      const note = this._note(id);
      if (!rec || !note) return false;

      if (note.collapsed) {
        this._mutate(id, { collapsed: false });
        this.sync();
      }

      this._select(id);
      rec.text.focus({ preventScroll: true });
      if (options.selectAll) rec.text.select();
      else {
        const end = rec.text.value.length;
        try {
          rec.text.setSelectionRange(end, end);
        } catch (_) {}
      }
      this._revealInScroller(rec.el);
      return true;
    }

    /** Phase 3 integration name. */
    focus(id, options) {
      return this.beginEdit(id, options);
    }

    _select(id) {
      if (this.engine.selectObject) this.engine.selectObject(id);
      else if (this.engine.selectedIds) {
        this.engine.selectedIds.clear();
        this.engine.selectedIds.add(id);
      }
      this.sync();
    }

    _beginEdit(id) {
      this.activeId = id;
      this._select(id);
      const note = this._note(id);
      this.editSnapshot = note ? JSON.parse(JSON.stringify(note)) : null;
    }

    _queueText(id) {
      this.activeId = id;
      clearTimeout(this.textTimer);
      this.textTimer = setTimeout(() => this._flushText(id), TEXT_DEBOUNCE_MS);
    }

    /** Write the textarea contents into the model (no history entry). */
    _flushText(id) {
      clearTimeout(this.textTimer);
      this.textTimer = null;
      const rec = this.map.get(id);
      if (!rec) return;
      const note = this._note(id);
      if (!note) return;
      const text = rec.text.value;
      if (((note.data && note.data.text) || '') === text) return;
      this._mutate(id, { text }, { history: false });
    }

    commitActiveEdit() {
      // A blur can arrive before the 400ms debounce fires; the pending text
      // must reach the model before the history snapshot is taken.
      if (this.textTimer && this.activeId) this._flushText(this.activeId);
      clearTimeout(this.textTimer);
      this.textTimer = null;
      if (!this.activeId) return;
      const id = this.activeId;
      const rec = this.map.get(id);
      const note = this._note(id);
      if (rec && note && this.editSnapshot) {
        const before = this.editSnapshot;
        const after = JSON.parse(JSON.stringify(note));
        if (((before.data && before.data.text) || '') !== ((after.data && after.data.text) || '')) {
          if (this.engine.pushNoteHistory) this.engine.pushNoteHistory(id, before, after);
          if (this.engine._markDirty) this.engine._markDirty();
        }
      }
      this.editSnapshot = null;
    }

    // -----------------------------------------------------------------------
    // Drag & resize
    // -----------------------------------------------------------------------

    _pageRect(note) {
      const pageEl = this.engine.pageEls[note.page - 1];
      return pageEl ? pageEl.getBoundingClientRect() : null;
    }

    _beginDrag(id, rec, e) {
      if (e.button !== undefined && e.button !== 0) return;
      const note = this._note(id);
      if (!note) return;
      if (note.locked) {
        this._select(id);
        return;
      }
      const rect = this._pageRect(note);
      if (!rect || rect.width < 1) return;

      this.commitActiveEdit();
      this._select(id);

      this.drag = {
        kind: 'move',
        id,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        rect,
        snapshot: JSON.parse(JSON.stringify(note)),
        moved: false
      };

      try {
        rec.el.setPointerCapture?.(e.pointerId);
      } catch (_) {}
      rec.el.classList.add('is-dragging');
      e.preventDefault();
      e.stopPropagation();

      const onMove = (ev) => this._dragMove(ev);
      const onUp = () => this._dragEnd();
      this._dragListeners = { onMove, onUp };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      document.body.classList.add('sn-dragging');
    }

    _dragMove(e) {
      const d = this.drag;
      if (!d) return;
      const rec = this.map.get(d.id);
      if (!rec) return;
      const dx = (e.clientX - d.startX) / d.rect.width;
      const dy = (e.clientY - d.startY) / d.rect.height;
      if (Math.abs(dx) > 0.0015 || Math.abs(dy) > 0.0015) d.moved = true;

      const note = this._note(d.id);
      if (!note) return;
      const box = clampGeometry(d.snapshot.x + dx, d.snapshot.y + dy, d.snapshot.width, d.snapshot.height);
      note.x = box.x;
      note.y = box.y;
      rec.el.style.left = `${box.x * 100}%`;
      rec.el.style.top = `${box.y * 100}%`;
      rec.geometry = geometryKey(note);
    }

    _dragEnd() {
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      const rec = this.map.get(d.id);
      if (rec) rec.el.classList.remove('is-dragging');
      const note = this._note(d.id);
      if (note && d.moved) {
        const after = JSON.parse(JSON.stringify(note));
        if (this.engine.pushNoteHistory) this.engine.pushNoteHistory(d.id, d.snapshot, after);
        if (this.engine._markDirty) this.engine._markDirty();
        if (this.engine.renderPage) this.engine.renderPage(note.page - 1);
      }
      this._teardownDragListeners();
      document.body.classList.remove('sn-dragging');
    }

    _teardownDragListeners() {
      const l = this._dragListeners;
      if (!l) return;
      window.removeEventListener('pointermove', l.onMove);
      window.removeEventListener('pointerup', l.onUp);
      window.removeEventListener('pointercancel', l.onUp);
      this._dragListeners = null;
    }

    _beginResize(id, rec, handle, e) {
      if (e.button !== undefined && e.button !== 0) return;
      const note = this._note(id);
      if (!note || note.locked) return;
      const rect = this._pageRect(note);
      if (!rect || rect.width < 1) return;

      this.commitActiveEdit();
      this._select(id);

      this.drag = {
        kind: 'resize',
        id,
        handle,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        rect,
        snapshot: JSON.parse(JSON.stringify(note)),
        moved: false
      };
      rec.el.classList.add('is-resizing');
      e.preventDefault();
      e.stopPropagation();
      const onMove = (ev) => this._resizeMove(ev);
      const onUp = () => this._resizeEnd();
      this._dragListeners = { onMove, onUp };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      document.body.classList.add('sn-dragging');
    }

    _resizeMove(e) {
      const d = this.drag;
      if (!d || d.kind !== 'resize') return;
      const rec = this.map.get(d.id);
      const note = this._note(d.id);
      if (!rec || !note) return;

      const dx = (e.clientX - d.startX) / d.rect.width;
      const dy = (e.clientY - d.startY) / d.rect.height;
      const s = d.snapshot;
      const minW = Math.min(0.5, 132 / d.rect.width);
      const minH = Math.min(0.5, 92 / d.rect.height);

      let left = s.x;
      let top = s.y;
      let right = s.x + s.width;
      let bottom = s.y + s.height;

      if (d.handle.includes('w')) left = Math.min(s.x + dx, right - minW);
      if (d.handle.includes('e')) right = Math.max(s.x + s.width + dx, left + minW);
      if (d.handle.includes('n')) top = Math.min(s.y + dy, bottom - minH);
      if (d.handle.includes('s')) bottom = Math.max(s.y + s.height + dy, top + minH);

      const box = clampGeometry(left, top, right - left, bottom - top);
      if (Math.abs(box.x - s.x) > 0.0005 || Math.abs(box.width - s.width) > 0.0005 ||
          Math.abs(box.y - s.y) > 0.0005 || Math.abs(box.height - s.height) > 0.0005) {
        d.moved = true;
      }

      note.x = box.x;
      note.y = box.y;
      note.width = box.width;
      note.height = box.height;

      rec.el.style.left = `${box.x * 100}%`;
      rec.el.style.top = `${box.y * 100}%`;
      rec.el.style.width = `${box.width * 100}%`;
      rec.el.style.height = `${box.height * 100}%`;
      rec.geometry = geometryKey(note);
    }

    _resizeEnd() {
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      const rec = this.map.get(d.id);
      if (rec) rec.el.classList.remove('is-resizing');
      const note = this._note(d.id);
      if (note && d.moved) {
        const after = JSON.parse(JSON.stringify(note));
        if (this.engine.pushNoteHistory) this.engine.pushNoteHistory(d.id, d.snapshot, after);
        if (this.engine._markDirty) this.engine._markDirty();
        if (this.engine.renderPage) this.engine.renderPage(note.page - 1);
      }
      this._teardownDragListeners();
      document.body.classList.remove('sn-dragging');
    }

    // -----------------------------------------------------------------------
    // Action menu
    // -----------------------------------------------------------------------

    _toggleMenu(id, rec) {
      if (this.menuEl && this.menuNoteId === id) {
        this.closeMenu();
        return;
      }
      this.closeMenu();
      this.commitActiveEdit();

      const note = this._note(id);
      if (!note) return;
      const live = () => this._note(id) || note;

      const menu = document.createElement('div');
      menu.className = 'sn-menu';
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', 'Note actions');
      menu.innerHTML = `
        <div class="sn-menu__section" role="group" aria-label="Note colour">
          ${NOTE_COLORS.map((c) => `
            <button class="sn-menu__color${M.noteColor(note.color).id === c.id ? ' is-active' : ''}"
              type="button" role="menuitemradio" aria-checked="${M.noteColor(note.color).id === c.id}"
              data-color="${c.value}" style="--swatch:${c.value}" title="${c.label}"
              aria-label="${c.label}"></button>
          `).join('')}
        </div>
        <div class="sn-menu__sep" role="separator"></div>
        <button class="sn-menu__item" type="button" role="menuitem" data-act="duplicate">Duplicate</button>
        <button class="sn-menu__item" type="button" role="menuitem" data-act="collapse">
          ${note.collapsed ? 'Expand note' : 'Collapse to dot'}
        </button>
        <button class="sn-menu__item" type="button" role="menuitem" data-act="lock">
          ${note.locked ? 'Unlock position' : 'Lock position'}
        </button>
        <button class="sn-menu__item" type="button" role="menuitem" data-act="hide">Hide note</button>
        <div class="sn-menu__sep" role="separator"></div>
        <button class="sn-menu__item sn-menu__item--danger" type="button" role="menuitem" data-act="delete">Delete note</button>
      `;

      this.portal.appendChild(menu);
      this.menuEl = menu;
      this.menuNoteId = id;
      rec.menuBtn.setAttribute('aria-expanded', 'true');

      const rect = rec.menuBtn.getBoundingClientRect();
      const mw = menu.offsetWidth || 208;
      const mh = menu.offsetHeight || 260;
      const left = Math.min(
        Math.max(MENU_MARGIN, rect.right - mw),
        Math.max(MENU_MARGIN, window.innerWidth - mw - MENU_MARGIN)
      );
      const below = rect.bottom + 6;
      const top = below + mh > window.innerHeight - MENU_MARGIN
        ? Math.max(MENU_MARGIN, rect.top - mh - 6)
        : below;
      menu.style.left = `${left}px`;
      menu.style.top = `${Math.max(MENU_MARGIN, top)}px`;

      menu.addEventListener('pointerdown', (e) => e.stopPropagation());
      menu.addEventListener('click', (e) => {
        e.stopPropagation();
        const colorBtn = e.target.closest('[data-color]');
        if (colorBtn) {
          this._mutate(id, { color: colorBtn.dataset.color });
          menu.querySelectorAll('.sn-menu__color').forEach((b) => {
            const on = b === colorBtn;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-checked', String(on));
          });
          return;
        }
        const item = e.target.closest('[data-act]');
        if (!item) return;
        const act = item.dataset.act;
        if (act === 'delete') {
          this.closeMenu();
          this._delete(id);
          return;
        }
        if (act === 'duplicate') {
          this.closeMenu();
          const copy = this._duplicate(id);
          if (copy) this.flash(copy.id);
          return;
        }
        if (act === 'collapse') {
          this.closeMenu();
          const nowCollapsed = !live().collapsed;
          this._mutate(id, { collapsed: nowCollapsed });
          if (!nowCollapsed) this.flash(id);
          return;
        }
        if (act === 'lock') {
          this.closeMenu();
          this._mutate(id, { locked: !live().locked });
          return;
        }
        if (act === 'hide') {
          this.closeMenu();
          if (this.engine.setNoteHidden) this.engine.setNoteHidden(id, true);
          else this._mutate(id, { hidden: true });
        }
      });

      requestAnimationFrame(() => {
        const first = menu.querySelector('.sn-menu__color.is-active') || menu.querySelector('[data-act]');
        if (first) first.focus({ preventScroll: true });
      });
    }

    closeMenu() {
      if (!this.menuEl) return;
      const id = this.menuNoteId;
      this.menuEl.remove();
      this.menuEl = null;
      this.menuNoteId = null;
      const rec = id ? this.map.get(id) : null;
      if (rec) rec.menuBtn.setAttribute('aria-expanded', 'false');
    }

    // -----------------------------------------------------------------------
    // Feedback & navigation
    // -----------------------------------------------------------------------

    flash(id) {
      const rec = this.map.get(id);
      if (!rec) return;
      rec.el.classList.remove('is-flashing');
      void rec.el.offsetWidth; // restart the animation on repeat
      rec.el.classList.add('is-flashing');
      setTimeout(() => rec.el.classList.remove('is-flashing'), FLASH_MS);
    }

    reveal(id) {
      const rec = this.map.get(id);
      const note = this._note(id);
      if (!rec || !note) return;
      if (note.collapsed) this._mutate(id, { collapsed: false });
      this._revealInScroller(rec.el);
      this.flash(id);
    }

    _revealInScroller(el) {
      if (!el || typeof el.scrollIntoView !== 'function') return;
      try {
        el.scrollIntoView({
          block: 'center',
          inline: 'center',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        });
      } catch (_) {
        el.scrollIntoView();
      }
    }

    // -----------------------------------------------------------------------
    // Overview panel (lazy; owns its own lifecycle)
    // -----------------------------------------------------------------------

    openOverview() {
      if (this.panel) {
        this.panel.toggle();
        this._syncToolbar();
        return this.panel;
      }
      if (typeof window === 'undefined') return null;

      if (window.StickyNotesPanel) {
        this._mountPanel();
        return this.panel;
      }

      // The panel is a separate module; load it on first use so the feature
      // works even when index.html's script list has not been updated.
      if (!this._panelLoading) {
        this._panelLoading = new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'annotate/notes-panel.js';
          script.onload = () => resolve(true);
          script.onerror = () => reject(new Error('Could not load the sticky notes overview'));
          document.body.appendChild(script);
        });
      }
      this._panelLoading
        .then(() => {
          this._mountPanel();
        })
        .catch((err) => console.warn(err.message));
      this._syncToolbar();
      return null;
    }

    _mountPanel() {
      if (this.panel || !window.StickyNotesPanel) return;
      this.panel = new window.StickyNotesPanel.StickyNotesPanel(this.engine, {
        host: document.getElementById('reader') || document.body
      });
      this.panel.open();
    }

    destroy() {
      clearTimeout(this.textTimer);
      this.textTimer = null;
      this.closeMenu();
      this._teardownDragListeners();
      if (this.panel) {
        this.panel.destroy();
        this.panel = null;
      }
      document.removeEventListener('pointerdown', this._onDocumentPointerDown, true);
      document.removeEventListener('keydown', this._onDocumentKeyDown, true);
      document.removeEventListener('flipbook:sticky-overview', this._onOverviewRequest);
      window.removeEventListener('resize', this._onViewportChange);
      if (this.scroller) this.scroller.removeEventListener('scroll', this._onViewportChange);
      if (this._toolbarObserver) {
        this._toolbarObserver.disconnect();
        this._toolbarObserver = null;
      }
      // The toolbar controls are shared by every pane's note layer and owned by
      // the toolbar itself; detaching one pane must not remove them.
      this.toolbarControls = null;
      for (const rec of this.map.values()) rec.el.remove();
      this.map.clear();
      this.activeId = null;
      this.editSnapshot = null;
      document.body.classList.remove('sn-dragging');
    }
  }

  const api = {
    StickyNotesLayer,
    StickyLayer: StickyNotesLayer,
    NOTE_COLORS,
    DEFAULT_NOTE,
    clampGeometry,
    nextColor,
    formatStamp
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.StickyNotes = api;
    window.CAPNotes = api;
  }
})();
