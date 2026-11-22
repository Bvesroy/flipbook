/**
 * renderer/annotate/handwriting-layer.js
 *
 * Feature 1: the floating handwriting text surface.
 *
 * Like the sticky-note layer, this is a *projection*, not a second store. Every
 * object lives in the engine's single annotation array as
 * `type: 'handwriting'` and is persisted through the same per-book sidecar, so
 * a handwriting note cannot drift from what is saved.
 *
 * What this file owns:
 *
 *   - one memoised DOM element per object (no rebuild on unrelated renders);
 *   - typography projected from `data` (font, size, weight, colour, tracking,
 *     leading, alignment, rendering mode, ink texture);
 *   - a live text editor that keeps up with typing (the editor's own text is
 *     shown while focused; the ornamented projection returns on blur);
 *   - drag, eight-handle resize, free rotation and position locking;
 *   - deterministic "natural handwriting" ornaments (seeded, so re-opening a
 *     document never moves a glyph);
 *   - a context menu for duplicate / lock / mode / delete.
 *
 * Coordinates are the annotation's own normalized page coordinates. Nothing
 * here reads or writes screen coordinates, which is why zoom, scrolling, window
 * resize and split view all keep the ink where the author put it.
 */
(() => {
  'use strict';

  const M = (typeof window !== 'undefined' && window.AnnotationModel) ||
    (typeof require === 'function' ? require('./model.js') : null);
  const R = (typeof window !== 'undefined' && window.AnnotationRenderer) ||
    (typeof require === 'function' ? require('./renderer.js') : null);
  const HF = (typeof window !== 'undefined' && window.HandwritingFonts) ||
    (typeof require === 'function' ? require('./handwriting-fonts.js') : null);

  const EDIT_DEBOUNCE_MS = 380;
  const MIN_BOX_PX = 44;

  function prefersReducedMotion() {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function geometryKey(o) {
    return [
      o.x.toFixed(6),
      o.y.toFixed(6),
      o.width.toFixed(6),
      o.height.toFixed(6),
      Number(o.rotation || 0).toFixed(2)
    ].join(':');
  }

  function styleKey(o) {
    const d = o.data || {};
    return [
      d.fontSlug,
      d.fontSize,
      d.weight,
      d.lineSpacing,
      d.letterSpacing,
      d.align,
      d.mode,
      d.variation,
      d.inkTexture ? 1 : 0,
      d.seed,
      o.color,
      o.opacity
    ].join('|');
  }

  class HandwritingLayer {
    constructor(engine, options = {}) {
      this.engine = engine;
      this.portal = options.portal || document.body;
      this.map = new Map(); // id -> record
      this.activeId = null;
      this.textTimer = null;
      this.drag = null;
      this.menuEl = null;
      this.menuId = null;
      this.pendingRenderFrame = null;
      this.fontListenerBound = false;

      this._onDocPointerDown = (e) => {
        if (!this.menuEl) return;
        if (this.menuEl.contains(e.target)) return;
        if (e.target.closest && e.target.closest('.hw__menu-btn')) return;
        this.closeMenu();
      };
      this._onDocKeyDown = (e) => {
        if (e.key !== 'Escape') return;
        if (this.menuEl) {
          this.closeMenu();
          e.stopPropagation();
          return;
        }
        if (this.activeId) {
          const rec = this.map.get(this.activeId);
          if (rec) rec.text.blur();
          this.activeId = null;
        }
      };
      this._onViewportChange = () => this.closeMenu();

      document.addEventListener('pointerdown', this._onDocPointerDown, true);
      document.addEventListener('keydown', this._onDocKeyDown, true);
      window.addEventListener('resize', this._onViewportChange, { passive: true });

      // A face that finishes loading must repaint its objects: the first paint
      // happened in the fallback cursor while the TTF was still parsing.
      if (typeof document !== 'undefined' && document.fonts && typeof document.fonts.addEventListener === 'function') {
        this._onFontsDone = () => this.repaintAll();
        document.fonts.addEventListener('loadingdone', this._onFontsDone);
        this.fontListenerBound = true;
      }
    }

    // -----------------------------------------------------------------------
    // Projection
    // -----------------------------------------------------------------------

    /** Diff the DOM against the annotation array. Safe to call on every render. */
    sync() {
      const engine = this.engine;
      if (!engine || !engine.hwEls) return;

      const alive = new Set();
      for (let pageIndex = 0; pageIndex < engine.pageEls.length; pageIndex++) {
        const holder = engine.hwEls[pageIndex];
        if (!holder) continue;
        const pageNum = pageIndex + 1;
        const items = engine.annotations
          .filter((a) => a.type === 'handwriting' && a.page === pageNum)
          .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));

        const visible = this._layerVisible() && !engine.hwHidden;
        holder.hidden = !visible;
        holder.classList.toggle('is-hidden', !visible);

        items.forEach((obj, index) => {
          alive.add(obj.id);
          let rec = this.map.get(obj.id);
          if (!rec) {
            rec = this._createElement(obj, holder);
            this.map.set(obj.id, rec);
          }
          if (rec.el.parentNode !== holder) holder.appendChild(rec.el);
          this._updateElement(rec, obj, index);
        });
      }

      for (const [id, rec] of this.map) {
        if (alive.has(id)) continue;
        if (this.activeId === id) this.activeId = null;
        rec.el.remove();
        this.map.delete(id);
      }
    }

    _layerVisible() {
      const engine = this.engine;
      if (!engine) return false;
      if (engine.annotationsVisible === false) return false;
      return engine.handwritingVisible !== false;
    }

    /** Repaint ornaments after a font face resolved. */
    repaintAll() {
      for (const [id, rec] of this.map) {
        const obj = this.engine.annotations.find((a) => a.id === id);
        if (obj) {
          // `style` is what _updateElement actually diffs against; clearing it
          // forces a re-measure, which is the whole point of a font repaint —
          // until the TTF is parsed, wrapping used the fallback face's advances.
          rec.style = null;
          rec.styleKey = null;
          this._updateElement(rec, obj, 0);
        }
      }
    }

    _createElement() {
      const el = document.createElement('div');
      el.className = 'hw';
      el.setAttribute('role', 'group');
      el.innerHTML = `
        <div class="hw__ink" aria-hidden="true"></div>
        <textarea class="hw__editor" spellcheck="true" aria-label="Handwriting text"></textarea>
        <button class="hw__menu-btn" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Handwriting actions">
          <span aria-hidden="true">···</span>
        </button>
        <span class="hw__frame" aria-hidden="true"></span>
        <span class="hw__rotate" data-rotate aria-label="Rotate"></span>
        <span class="hw__handle" data-handle="nw"></span>
        <span class="hw__handle" data-handle="n"></span>
        <span class="hw__handle" data-handle="ne"></span>
        <span class="hw__handle" data-handle="e"></span>
        <span class="hw__handle" data-handle="se"></span>
        <span class="hw__handle" data-handle="s"></span>
        <span class="hw__handle" data-handle="sw"></span>
        <span class="hw__handle" data-handle="w"></span>
      `;

      const rec = {
        el,
        ink: el.querySelector('.hw__ink'),
        text: el.querySelector('.hw__editor'),
        menuBtn: el.querySelector('.hw__menu-btn'),
        rotate: el.querySelector('.hw__rotate'),
        handles: Array.from(el.querySelectorAll('.hw__handle')),
        frame: el.querySelector('.hw__frame'),
        geometry: null,
        style: null,
        selected: null,
        locked: null,
        editing: null,
        id: null,
        textValue: null
      };

      // The object must never page-flip the book or reach the drawing canvas.
      const swallow = (e) => e.stopPropagation();
      el.addEventListener('pointerdown', swallow);
      el.addEventListener('click', swallow);
      el.addEventListener('dblclick', swallow);

      el.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.hw__handle') || e.target.closest('.hw__rotate')) return;
        if (e.target.closest('.hw__menu-btn')) return;
        if (e.target === rec.text) return;
        this._beginDrag(rec, e);
      });

      el.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.beginEdit(rec.id);
      });

      rec.menuBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._toggleMenu(rec, e);
      });

      rec.handles.forEach((h) => {
        h.addEventListener('pointerdown', (e) => this._beginResize(rec, h.dataset.handle, e));
      });
      rec.rotate.addEventListener('pointerdown', (e) => this._beginRotate(rec, e));

      rec.text.addEventListener('focus', () => this._beginEdit(rec));
      rec.text.addEventListener('input', () => this._queueText(rec));
      rec.text.addEventListener('blur', () => {
        // Flush the pending keystrokes, then close the session: one undo entry
        // covers the whole time the caret was in this box, not one per key.
        this._flushText(rec);
        this.commitActiveEdit();
        if (this.activeId === rec.id) this.activeId = null;
        rec.el.classList.remove('is-editing');
        rec.text.setAttribute('aria-hidden', 'true');
        this._renderInk(rec, true);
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

      return rec;
    }

    _object(rec) {
      return rec && this.engine.annotations.find((a) => a.id === rec.id) || null;
    }

    _updateElement(rec, obj, index) {
      const engine = this.engine;
      const el = rec.el;
      rec.id = obj.id;
      el.dataset.hwId = obj.id;

      const gk = geometryKey(obj);
      if (rec.geometry !== gk) {
        rec.geometry = gk;
        const page = engine.pageEls[obj.page - 1];
        const pageH = page ? page.getBoundingClientRect().height : 0;
        el.style.left = `${obj.x * 100}%`;
        el.style.top = `${obj.y * 100}%`;
        el.style.width = `${obj.width * 100}%`;
        el.style.height = `${obj.height * 100}%`;
        el.style.transform = `rotate(${Number(obj.rotation) || 0}deg)`;
        // The whole typography system is page-relative: one number drives the
        // font size, leading and tracking at every zoom level and pane width.
        if (pageH > 0) {
          el.style.setProperty('--hw-scale', String(M.hwScaleForPixels(pageH)));
        }
      }

      const sk = styleKey(obj);
      const tk = obj.data.text || '';
      if (rec.style !== sk) {
        rec.style = sk;
        rec.textKey = tk;
        this._applyStyle(rec, obj);
        // A style change is authoritative: switching exact/natural, or picking
        // a new hand, must rebuild the projection even while the editor is open.
        this._renderInk(rec, true);
      } else if (rec.textKey !== tk) {
        // Text changed from outside the editor (API, undo, picker). While the
        // caret is in the box the textarea is the live view, so the projection
        // is left alone until the session commits — no per-keystroke span churn.
        rec.textKey = tk;
        this._renderInk(rec, false);
      }

      if (rec.textValue !== (obj.data.text || '') && document.activeElement !== rec.text) {
        rec.textValue = obj.data.text || '';
        rec.text.value = rec.textValue;
      }

      const selected = engine.selectedIds.has(obj.id);
      if (rec.selected !== selected) {
        rec.selected = selected;
        el.classList.toggle('is-selected', selected);
      }
      if (rec.locked !== obj.locked) {
        rec.locked = obj.locked;
        el.classList.toggle('is-locked', Boolean(obj.locked));
        rec.text.readOnly = false;
        rec.text.title = obj.locked ? 'Text stays editable while the position is locked' : '';
      }

      const showChrome = selected && !obj.locked;
      rec.handles.forEach((h) => { h.hidden = !showChrome; });
      rec.rotate.hidden = !showChrome;

      el.style.zIndex = String(30 + index);
      el.setAttribute('aria-label', `Handwriting text, page ${obj.page}`);
      el.classList.toggle('is-empty', M.hwIsEmpty(obj));
    }

    /** Typography -> CSS custom properties. One place, no inline font strings. */
    _applyStyle(rec, obj) {
      const d = obj.data || {};
      const style = rec.el.style;
      const family = HF ? HF.cssFamily(d.fontSlug) : `FB Hand ${d.fontSlug}`;
      const fallback = d.fontFamily ? `, "${d.fontFamily}"` : '';
      style.setProperty('--hw-font', `"${family}"${fallback}, "Bradley Hand", cursive`);
      style.setProperty('--hw-size', String(Number(d.fontSize) || M.HW_DEFAULTS.fontSize));
      style.setProperty('--hw-weight', String(Number(d.weight) || 400));
      style.setProperty('--hw-line', String(Number(d.lineSpacing) || 1.32));
      style.setProperty('--hw-track', `${Number(d.letterSpacing) || 0}em`);
      style.setProperty('--hw-color', obj.color || M.HW_DEFAULTS.color);
      style.setProperty('--hw-opacity', String(obj.opacity == null ? 1 : obj.opacity));
      style.setProperty('--hw-align', d.align || 'left');
      rec.el.dataset.mode = d.mode === 'exact' ? 'exact' : 'natural';
      rec.el.dataset.ink = d.inkTexture ? 'textured' : 'flat';
    }

    /**
     * Paint the ornamented layer. In natural mode every glyph carries its own
     * seeded transform; in exact mode the text is plain typesetting.
     */
    _renderInk(rec, force) {
      const obj = this._object(rec);
      if (!obj) return;
      const d = obj.data || {};
      const ink = rec.ink;
      if (!force && rec.el.classList.contains('is-editing')) return;

      const page = this.engine.pageEls[obj.page - 1];
      const pageRect = page ? page.getBoundingClientRect() : null;
      const pageH = pageRect && pageRect.height > 0 ? pageRect.height : M.HW_REFERENCE_PAGE_HEIGHT;
      const pageW = pageRect && pageRect.width > 0 ? pageRect.width : pageH * 0.72;
      const scale = M.hwScaleForPixels(pageH);
      const fontSizePx = M.hwFontPixels(d.fontSize, pageH);

      // Wrapping needs the font's real advances. Off-screen measurement is done
      // once per style change and cached in the record.
      if (!rec.measureCtx) {
        const canvas = document.createElement('canvas');
        rec.measureCtx = canvas.getContext('2d');
      }
      const mctx = rec.measureCtx;
      const family = HF ? HF.cssFamily(d.fontSlug) : `FB Hand ${d.fontSlug}`;
      mctx.font = `${Number(d.weight) || 400} ${fontSizePx}px "${family}"${d.fontFamily ? `, "${d.fontFamily}"` : ''}, cursive`;
      if ('letterSpacing' in mctx) mctx.letterSpacing = `${(Number(d.letterSpacing) || 0) * scale}px`;
      const measure = (t) => mctx.measureText(t).width;

      const boxW = Math.max(1, obj.width * pageW);
      const lines = M.hwWrapText(d.text, Math.max(1, boxW), measure);

      if (d.mode === 'exact') {
        ink.replaceChildren();
        for (let li = 0; li < lines.length; li++) {
          const lineEl = document.createElement('div');
          lineEl.className = 'hw__line';
          lineEl.textContent = lines[li] || '\u00a0';
          ink.appendChild(lineEl);
        }
        rec.el.dataset.lines = String(lines.length);
        return;
      }

      // Natural mode.
      const frag = document.createDocumentFragment();
      for (let li = 0; li < lines.length; li++) {
        const lineEl = document.createElement('div');
        lineEl.className = 'hw__line';
        const lineVar = M.hwLineVariation(d.seed, li, d.variation);
        if (lineVar.dy || lineVar.rotateDeg) {
          lineEl.style.transform =
            `translateY(${(lineVar.dy * fontSizePx).toFixed(3)}px) rotate(${lineVar.rotateDeg.toFixed(3)}deg)`;
        }
        const line = lines[li];
        for (let ci = 0; ci < line.length; ci++) {
          const ch = line[ci];
          const span = document.createElement('span');
          span.className = 'hw__ch';
          span.textContent = ch === ' ' ? '\u00a0' : ch;
          const v = M.hwVariation(d.seed, ci, li, d.variation);
          if (v.dx || v.dy || v.rotateDeg || v.scale !== 1) {
            span.style.transformOrigin = '0 78%';
            span.style.transform =
              `translate(${(v.dx * fontSizePx).toFixed(3)}px, ${(v.dy * fontSizePx).toFixed(3)}px) ` +
              `rotate(${v.rotateDeg.toFixed(3)}deg) scale(${v.scale.toFixed(4)})`;
          }
          if (d.inkTexture) {
            const jitter = Math.abs(M.hwUnit(d.seed, (li * 100003 + ci) * 5 + 17));
            span.style.opacity = (0.78 + jitter * 0.22).toFixed(3);
          }
          lineEl.appendChild(span);
        }
        frag.appendChild(lineEl);
      }
      ink.replaceChildren(frag);
      rec.el.dataset.lines = String(lines.length);
    }

    // -----------------------------------------------------------------------
    // Editing
    // -----------------------------------------------------------------------

    beginEdit(id, options = {}) {
      const rec = this.map.get(id);
      const obj = this._object(rec);
      if (!rec || !obj) return false;

      // Open the history session here rather than waiting for the focus event:
      // programmatic entry (creation, double click, context menu) must produce
      // exactly one undo entry too, and a window that never delivers focus to
      // the textarea would otherwise silently lose the edit.
      this.activeId = rec.id;
      this.editSnapshot = JSON.parse(JSON.stringify(obj));

      this.engine.selectObject(id);
      rec.el.classList.add('is-editing');
      rec.text.removeAttribute('aria-hidden');
      rec.text.value = obj.data.text || '';
      rec.textValue = rec.text.value;
      this._applyStyle(rec, obj);
      rec.text.focus({ preventScroll: true });

      if (options.selectAll) rec.text.select();
      else {
        const end = rec.text.value.length;
        try {
          rec.text.setSelectionRange(end, end);
        } catch (_) {}
      }
      return true;
    }

    _beginEdit(rec) {
      this.activeId = rec.id;
      this.engine.selectObject(rec.id);
      const obj = this._object(rec);
      this.editSnapshot = obj ? JSON.parse(JSON.stringify(obj)) : null;
      rec.el.classList.add('is-editing');
      rec.text.removeAttribute('aria-hidden');
    }

    _queueText(rec) {
      this.activeId = rec.id;
      rec.textValue = rec.text.value;
      clearTimeout(this.textTimer);
      this.textTimer = setTimeout(() => this._flushText(rec), EDIT_DEBOUNCE_MS);
    }

    _flushText(rec) {
      clearTimeout(this.textTimer);
      this.textTimer = null;
      const obj = this._object(rec);
      if (!obj) return;
      const text = rec.text.value;
      if ((obj.data.text || '') === text) return;
      this.engine.updateHandwriting(obj.id, { text }, { history: false, silent: false });
      rec.style = null;
      this._renderInk(rec, true);
    }

    commitActiveEdit() {
      if (this.textTimer) {
        const rec = this.map.get(this.activeId);
        if (rec) this._flushText(rec);
      }
      if (!this.activeId) return;
      const rec = this.map.get(this.activeId);
      const obj = this._object(rec);
      if (obj && this.editSnapshot && this.editSnapshot.data.text !== obj.data.text) {
        this.engine.pushHandwritingHistory(obj.id, this.editSnapshot, JSON.parse(JSON.stringify(obj)));
        this.engine._markDirty();
      }
      this.editSnapshot = null;

      // Close the editor even when no blur event reached us — a click on the
      // page commits the session, and leaving a caret in a box the user has
      // already left behind would swallow their next keystrokes.
      if (rec) {
        this.activeId = null;
        rec.el.classList.remove('is-editing');
        rec.text.setAttribute('aria-hidden', 'true');
        this._renderInk(rec, true);
      }
    }

    // -----------------------------------------------------------------------
    // Drag / resize / rotate
    // -----------------------------------------------------------------------

    _pageRect(obj) {
      const pageEl = this.engine.pageEls[obj.page - 1];
      return pageEl ? pageEl.getBoundingClientRect() : null;
    }

    _beginDrag(rec, e) {
      if (e.button !== undefined && e.button !== 0) return;
      const obj = this._object(rec);
      if (!obj) return;
      if (obj.locked) {
        this.engine.selectObject(obj.id);
        return;
      }
      const rect = this._pageRect(obj);
      if (!rect || rect.width < 2) return;

      this.commitActiveEdit();
      this.engine.selectObject(obj.id);

      this.drag = {
        kind: 'move',
        id: obj.id,
        startX: e.clientX,
        startY: e.clientY,
        rect,
        snapshot: JSON.parse(JSON.stringify(obj)),
        moved: false
      };
      rec.el.classList.add('is-dragging');
      e.preventDefault();
      e.stopPropagation();
      this._bindDrag();
      document.body.classList.add('hw-dragging');
    }

    _beginResize(rec, handle, e) {
      if (e.button !== undefined && e.button !== 0) return;
      const obj = this._object(rec);
      if (!obj || obj.locked) return;
      const rect = this._pageRect(obj);
      if (!rect || rect.width < 2) return;

      this.commitActiveEdit();
      this.engine.selectObject(obj.id);
      this.drag = {
        kind: 'resize',
        handle,
        id: obj.id,
        startX: e.clientX,
        startY: e.clientY,
        rect,
        snapshot: JSON.parse(JSON.stringify(obj)),
        moved: false
      };
      rec.el.classList.add('is-resizing');
      e.preventDefault();
      e.stopPropagation();
      this._bindDrag();
      document.body.classList.add('hw-dragging');
    }

    _beginRotate(rec, e) {
      if (e.button !== undefined && e.button !== 0) return;
      const obj = this._object(rec);
      if (!obj || obj.locked) return;
      const rect = this._pageRect(obj);
      if (!rect) return;

      this.commitActiveEdit();
      this.engine.selectObject(obj.id);
      const cx = rect.left + (obj.x + obj.width / 2) * rect.width;
      const cy = rect.top + (obj.y + obj.height / 2) * rect.height;
      this.drag = {
        kind: 'rotate',
        id: obj.id,
        cx,
        cy,
        startAngle: Math.atan2(e.clientY - cy, e.clientX - cx),
        startRotation: Number(obj.rotation) || 0,
        snapshot: JSON.parse(JSON.stringify(obj)),
        shift: Boolean(e.shiftKey),
        moved: false
      };
      rec.el.classList.add('is-rotating');
      e.preventDefault();
      e.stopPropagation();
      this._bindDrag();
      document.body.classList.add('hw-dragging');
    }

    _bindDrag() {
      const onMove = (ev) => this._dragMove(ev);
      const onUp = (ev) => this._dragEnd(ev);
      this._dragListeners = { onMove, onUp };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    }

    _teardownDrag() {
      const l = this._dragListeners;
      if (l) {
        window.removeEventListener('pointermove', l.onMove);
        window.removeEventListener('pointerup', l.onUp);
        window.removeEventListener('pointercancel', l.onUp);
      }
      this._dragListeners = null;
    }

    _dragMove(e) {
      const d = this.drag;
      if (!d) return;
      const rec = this.map.get(d.id);
      const obj = this._object(rec);
      if (!rec || !obj) return;

      if (d.kind === 'rotate') {
        const angle = Math.atan2(e.clientY - d.cy, e.clientX - d.cx);
        let deg = d.startRotation + ((angle - d.startAngle) * 180) / Math.PI;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        deg = ((deg % 360) + 360) % 360;
        obj.rotation = Math.round(deg * 100) / 100;
        if (Math.abs(obj.rotation - (d.snapshot.rotation || 0)) > 0.01) d.moved = true;
        rec.el.style.transform = `rotate(${obj.rotation}deg)`;
        rec.geometry = geometryKey(obj);
        return;
      }

      const dx = (e.clientX - d.startX) / d.rect.width;
      const dy = (e.clientY - d.startY) / d.rect.height;
      const s = d.snapshot;

      if (d.kind === 'move') {
        if (Math.abs(dx) > 0.0015 || Math.abs(dy) > 0.0015) d.moved = true;
        const box = M.clampHwGeometry(s.x + dx, s.y + dy, s.width, s.height);
        obj.x = box.x;
        obj.y = box.y;
        rec.el.style.left = `${box.x * 100}%`;
        rec.el.style.top = `${box.y * 100}%`;
        rec.geometry = geometryKey(obj);
        return;
      }

      // resize
      const minW = Math.min(0.4, MIN_BOX_PX / d.rect.width);
      const minH = Math.min(0.4, MIN_BOX_PX / d.rect.height);
      let left = s.x;
      let top = s.y;
      let right = s.x + s.width;
      let bottom = s.y + s.height;

      if (d.handle.includes('w')) left = Math.min(s.x + dx, right - minW);
      if (d.handle.includes('e')) right = Math.max(s.x + s.width + dx, left + minW);
      if (d.handle.includes('n')) top = Math.min(s.y + dy, bottom - minH);
      if (d.handle.includes('s')) bottom = Math.max(s.y + s.height + dy, top + minH);

      const box = M.clampHwGeometry(left, top, right - left, bottom - top);
      if (
        Math.abs(box.x - s.x) > 0.0005 || Math.abs(box.width - s.width) > 0.0005 ||
        Math.abs(box.y - s.y) > 0.0005 || Math.abs(box.height - s.height) > 0.0005
      ) {
        d.moved = true;
      }
      obj.x = box.x;
      obj.y = box.y;
      obj.width = box.width;
      obj.height = box.height;
      rec.el.style.left = `${box.x * 100}%`;
      rec.el.style.top = `${box.y * 100}%`;
      rec.el.style.width = `${box.width * 100}%`;
      rec.el.style.height = `${box.height * 100}%`;
      rec.geometry = geometryKey(obj);
      // A width change rewraps; a height change only clips. Font size is never
      // touched, so resizing the box cannot silently restyle the note.
      rec.style = null;
      this._renderInk(rec, true);
    }

    _dragEnd() {
      const d = this.drag;
      this.drag = null;
      this._teardownDrag();
      document.body.classList.remove('hw-dragging');
      if (!d) return;
      const rec = this.map.get(d.id);
      if (rec) {
        rec.el.classList.remove('is-dragging', 'is-resizing', 'is-rotating');
      }
      const obj = this._object(rec);
      if (obj && d.moved) {
        this.engine.pushHandwritingHistory(obj.id, d.snapshot, JSON.parse(JSON.stringify(obj)));
        this.engine._markDirty();
      }
    }

    // -----------------------------------------------------------------------
    // Context menu
    // -----------------------------------------------------------------------

    _toggleMenu(rec, e) {
      if (this.menuEl && this.menuId === rec.id) {
        this.closeMenu();
        return;
      }
      this.closeMenu();
      this.commitActiveEdit();
      const obj = this._object(rec);
      if (!obj) return;

      const live = () => this.engine.annotations.find((a) => a.id === rec.id) || obj;
      const menu = document.createElement('div');
      menu.className = 'hw-menu';
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', 'Handwriting actions');
      menu.innerHTML = `
        <button class="hw-menu__item" type="button" role="menuitem" data-act="edit">Edit text</button>
        <button class="hw-menu__item" type="button" role="menuitem" data-act="font">Change font…</button>
        <button class="hw-menu__item" type="button" role="menuitem" data-act="mode">
          ${obj.data.mode === 'natural' ? 'Switch to exact typography' : 'Switch to natural handwriting'}
        </button>
        <button class="hw-menu__item" type="button" role="menuitem" data-act="duplicate">Duplicate</button>
        <button class="hw-menu__item" type="button" role="menuitem" data-act="lock">
          ${obj.locked ? 'Unlock position' : 'Lock position'}
        </button>
        <div class="hw-menu__sep" role="separator"></div>
        <button class="hw-menu__item hw-menu__item--danger" type="button" role="menuitem" data-act="delete">Delete</button>
      `;

      this.portal.appendChild(menu);
      this.menuEl = menu;
      this.menuId = rec.id;
      rec.menuBtn.setAttribute('aria-expanded', 'true');

      const anchor = (e && e.clientX ? { x: e.clientX, y: e.clientY } : rec.menuBtn.getBoundingClientRect());
      const mw = menu.offsetWidth || 220;
      const mh = menu.offsetHeight || 240;
      const left = Math.min(Math.max(8, anchor.x - mw / 2), Math.max(8, window.innerWidth - mw - 8));
      const top = anchor.y + mh + 8 > window.innerHeight
        ? Math.max(8, anchor.y - mh - 8)
        : anchor.y + 8;
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;

      menu.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      menu.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const item = ev.target.closest('[data-act]');
        if (!item) return;
        const act = item.dataset.act;
        this.closeMenu();
        if (act === 'edit') this.beginEdit(rec.id, { selectAll: false });
        else if (act === 'font') this.engine.openFontPicker(rec.id);
        else if (act === 'mode') {
          this.engine.updateHandwriting(rec.id, { mode: live().data.mode === 'natural' ? 'exact' : 'natural' });
        } else if (act === 'duplicate') this.engine.duplicateHandwriting(rec.id);
        else if (act === 'lock') this.engine.updateHandwriting(rec.id, { locked: !live().locked });
        else if (act === 'delete') this.engine.deleteHandwriting(rec.id);
      });

      requestAnimationFrame(() => {
        const first = menu.querySelector('[data-act]');
        if (first) first.focus({ preventScroll: true });
      });
    }

    closeMenu() {
      if (!this.menuEl) return;
      const id = this.menuId;
      this.menuEl.remove();
      this.menuEl = null;
      this.menuId = null;
      const rec = id ? this.map.get(id) : null;
      if (rec) rec.menuBtn.setAttribute('aria-expanded', 'false');
    }

    // -----------------------------------------------------------------------
    // Feedback / lifecycle
    // -----------------------------------------------------------------------

    reveal(id) {
      const rec = this.map.get(id);
      if (!rec || typeof rec.el.scrollIntoView !== 'function') return;
      try {
        rec.el.scrollIntoView({
          block: 'center',
          inline: 'center',
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        });
      } catch (_) {
        rec.el.scrollIntoView();
      }
    }

    destroy() {
      clearTimeout(this.textTimer);
      this.textTimer = null;
      this.closeMenu();
      this._teardownDrag();
      document.removeEventListener('pointerdown', this._onDocPointerDown, true);
      document.removeEventListener('keydown', this._onDocKeyDown, true);
      window.removeEventListener('resize', this._onViewportChange);
      if (this.fontListenerBound && document.fonts) {
        document.fonts.removeEventListener('loadingdone', this._onFontsDone);
      }
      for (const rec of this.map.values()) rec.el.remove();
      this.map.clear();
      this.activeId = null;
      this.editSnapshot = null;
      document.body.classList.remove('hw-dragging');
    }
  }

  const api = { HandwritingLayer };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.HandwritingLayer = api;
  }
})();
