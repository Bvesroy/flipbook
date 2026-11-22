/**
 * renderer/annotate/engine.js
 *
 * Interactive state engine for the Flipbook CAP Drawing & Diagram Engine.
 *
 * Handles pointer events, live drawing, shape creation, transformations
 * (move, resize, rotate), intelligent connector snapping, eraser, text editing,
 * multi-selection, and undo/redo operations.
 */
(() => {
  'use strict';

  const M = (typeof window !== 'undefined' && window.AnnotationModel) ||
    (typeof require === 'function' ? require('./model.js') : null);
  const R = (typeof window !== 'undefined' && window.AnnotationRenderer) ||
    (typeof require === 'function' ? require('./renderer.js') : null);

  const DPR = Math.max(1, Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1));

  class AnnotationEngine {
    constructor(options = {}) {
      this.bookId = null;
      this.pageEls = [];
      this.overlays = [];
      this.stickyEls = [];
      this.annotations = [];
      this.selectedIds = new Set();
      this.history = new M.HistoryManager(80, (state) => {
        if (this.onHistoryChange) this.onHistoryChange(state);
      });

      // Active tool & appearance
      this.tool = 'pen'; // pen | pencil | fineliner | marker | highlighter | arrow_straight | ... | select
      this.color = '#007aff';
      this.fillColor = 'transparent';
      this.strokeWidth = 2.5;
      this.opacity = 1.0;
      this.headSize = 12; // arrowhead length in px at an 800px-wide page
      this.dashPattern = []; // [] = solid

      // `active` means the CAP studio owns the page surface. While it is
      // false the overlay is transparent to the pointer and the engine never
      // consumes a keystroke, so reading and page turns behave normally.
      this.active = false;

      // Per-document layer state. Visibility/lock are presentation, never data.
      this.layerState = {
        ink: { visible: true, locked: false, order: 0 },
        shape: { visible: true, locked: false, order: 1 },
        connector: { visible: true, locked: false, order: 2 },
        note: { visible: true, locked: false, order: 3 },
        text: { visible: true, locked: false, order: 4 },
        ai: { visible: true, locked: false, order: 5 }
      };

      // pageEls index -> PDF page number, and the set of pages whose overlay
      // canvas is currently sized and painted. Pages outside the window keep
      // their element but release their bitmap.
      this.pageNumByIdx = [];
      this.resident = new Set();

      // In-flight interaction state
      this.activePage = -1;
      this.dragState = null; // 'drawing' | 'creating_shape' | 'creating_arrow' | 'creating_connector' | 'moving' | 'resizing' | 'rotating' | 'editing_curve' | 'marquee' | 'erasing'
      this.currentStroke = null;
      this.shapePreview = null;
      this.transformOrigin = null;
      this.activeHandle = null;
      this.marquee = null;

      // Callbacks
      this.onDirty = options.onDirty || null;
      this.onSelectionChange = options.onSelectionChange || null;
      this.onNotesChanged = options.onNotesChanged || null;
      this.onToolChange = options.onToolChange || null;
      this.onNavigate = options.onNavigate || null;
      this.onHistoryChange = options.onHistoryChange || null;
      this.onRequestClose = options.onRequestClose || null;

      // Sticky notes (Phase 2): one manager owns the DOM projection, the
      // annotation array remains the only store.
      this.notes = null;
      this.annotationsVisible = true;
      this.notesVisible = true;

      // Handwriting text (Feature 1): the floating text surface. Same rule as
      // notes — a projection over the single annotation array, plus the font
      // picker that drives its typography.
      this.hw = null;
      this.hwEls = [];
      this.handwritingVisible = true;
      this.fontPicker = null;
      this.hwPickerSnapshot = null;

      // Bound event listeners
      this._boundKeyDown = this._handleKeyDown.bind(this);
      window.addEventListener('keydown', this._boundKeyDown);
    }

    // -------------------------------------------------------------------------
    // Lifecycle & Page Binding
    // -------------------------------------------------------------------------

    attach(bookId, pageElements, savedAnnotations = []) {
      this.detach();
      this.bookId = bookId;
      this.pageEls = pageElements || [];
      this.annotations = Array.isArray(savedAnnotations)
        ? savedAnnotations.map((a) => M.normalizeAnnotation(a, this.bookId)).filter(Boolean)
        : [];
      this.selectedIds.clear();
      this.history.clear();
      this.pageNumByIdx = this.pageEls.map((page, i) => {
        const declared = Number(page && page.dataset ? page.dataset.page : NaN);
        return Number.isFinite(declared) && declared > 0 ? declared : i + 1;
      });
      this.resident = new Set();

      this.pageEls.forEach((page, i) => {
        // Overlay Canvas
        const cvs = document.createElement('canvas');
        cvs.className = 'an-overlay';
        page.appendChild(cvs);
        this.overlays.push(cvs);

        // Sticky notes layer
        const stickyHolder = document.createElement('div');
        stickyHolder.className = 'an-sticky-layer';
        page.appendChild(stickyHolder);
        this.stickyEls.push(stickyHolder);

        // Handwriting text layer (Feature 1)
        const hwHolder = document.createElement('div');
        hwHolder.className = 'an-hw-layer';
        page.appendChild(hwHolder);
        this.hwEls.push(hwHolder);

        // Event listeners
        const downHandler = (e) => this._onPointerDown(e, i);
        const moveHandler = (e) => this._onPointerMove(e, i);
        const upHandler = (e) => this._onPointerUp(e, i);
        const cancelHandler = (e) => this._onPointerCancel(e, i);

        cvs.addEventListener('pointerdown', downHandler);
        cvs.addEventListener('pointermove', moveHandler);
        cvs.addEventListener('pointerup', upHandler);
        cvs.addEventListener('pointercancel', cancelHandler);

        // While the studio is armed the canvas owns the gesture: the flipbook
        // must never turn a page underneath a stroke. While it is not armed
        // the canvas is pointer-events:none, so these never fire.
        cvs.addEventListener('pointerdown', (e) => {
          if (this.active) e.stopPropagation();
        });
        cvs.addEventListener('click', (e) => {
          if (this.active) e.stopPropagation();
        });
        cvs.addEventListener('dblclick', (e) => this._onDoubleClick(e, i));
        cvs.addEventListener('contextmenu', (e) => {
          if (this.active) e.stopPropagation();
        });
      });

      this._applyArming();
      this.align();

      // The sticky layer is a projection of the annotation array; construct it
      // once the page holders exist, and only when the module is present.
      if (typeof window !== 'undefined' && window.StickyNotes) {
        this.notes = new window.StickyNotes.StickyNotesLayer(this);
      }
      this.renderStickies();

      if (typeof window !== 'undefined' && window.HandwritingLayer) {
        this.hw = new window.HandwritingLayer.HandwritingLayer(this);
      }
      this.renderHandwriting();
    }

    detach() {
      clearTimeout(this._penIdleTimer);
      this._sawPen = false;
      if (this.notes) {
        this.notes.destroy();
        this.notes = null;
      }
      if (this.hw) {
        this.hw.destroy();
        this.hw = null;
      }
      if (this.fontPicker) {
        this.fontPicker.destroy();
        this.fontPicker = null;
      }
      for (const cvs of this.overlays) {
        if (cvs && cvs.parentNode) cvs.parentNode.removeChild(cvs);
      }
      for (const holder of this.stickyEls) {
        if (holder && holder.parentNode) holder.parentNode.removeChild(holder);
      }
      for (const holder of this.hwEls) {
        if (holder && holder.parentNode) holder.parentNode.removeChild(holder);
      }
      this.overlays = [];
      this.stickyEls = [];
      this.hwEls = [];
      this.pageEls = [];
      this.bookId = null;
      this.annotations = [];
      this.selectedIds.clear();
      this.history.clear();
      this.dragState = null;
    }

    destroy() {
      this.detach();
      window.removeEventListener('keydown', this._boundKeyDown);
    }

    align() {
      // Only pages near the viewport keep a sized, painted canvas. A 1000-page
      // book therefore holds a handful of bitmaps, not a thousand.
      const count = this.pageEls.length;
      if (count === 0) {
        this.renderStickies();
        return;
      }

      const viewportH = (typeof window !== 'undefined' && window.innerHeight) || 900;
      const keep = new Set();
      // Read every box first: one layout pass, then the writes.
      const boxes = new Array(count);
      for (let i = 0; i < count; i++) {
        const page = this.pageEls[i];
        boxes[i] = page && page.getBoundingClientRect ? page.getBoundingClientRect() : null;
        const box = boxes[i];
        if (!box || box.width < 1 || box.height < 1) continue;
        if (box.bottom >= -viewportH * 0.5 && box.top <= viewportH * 1.5) keep.add(i);
      }

      if (keep.size === 0 && count > 0) {
        const fallback = this.activePage >= 0 ? this.activePage : 0;
        keep.add(Math.min(count - 1, Math.max(0, fallback)));
      }

      for (let i = 0; i < count; i++) {
        if (keep.has(i)) continue;
        this._releaseOverlay(i);
      }
      for (const i of keep) this.sizeOverlay(i, boxes[i]);

      this.resident = keep;
      this.renderAll();
    }

    /** Frees the bitmap of an off-screen page but keeps the element in place. */
    _releaseOverlay(i) {
      const cvs = this.overlays[i];
      if (!cvs) return;
      if (cvs.width > 1 || cvs.height > 1) {
        cvs.width = 1;
        cvs.height = 1;
      }
    }

    /** Page numbers whose overlay is currently live. */
    visiblePages() {
      return Array.from(this.resident)
        .map((i) => this.pageNumByIdx[i])
        .filter((n) => Number.isFinite(n))
        .sort((a, b) => a - b);
    }

    sizeOverlay(i, preMeasured) {
      const page = this.pageEls[i];
      const cvs = this.overlays[i];
      if (!page || !cvs) return;
      const r = preMeasured || page.getBoundingClientRect();
      if (!r || r.width < 1 || r.height < 1) return;
      const targetW = Math.round(r.width * DPR);
      const targetH = Math.round(r.height * DPR);
      if (cvs.width !== targetW || cvs.height !== targetH) {
        cvs.width = targetW;
        cvs.height = targetH;
      }
    }

    renderPage(i, options = {}) {
      const cvs = this.overlays[i];
      if (!cvs) return;
      if (cvs.width <= 1 || cvs.height <= 1) {
        // Off-screen pages paint on the next align(), not now.
        if (!this.resident.has(i) && this.resident.size > 0) return;
      }

      const pageNum = this.pageNumByIdx[i] != null ? this.pageNumByIdx[i] : i + 1;
      const onPage = this.annotations.filter((a) => a.page === pageNum);

      if (!this.annotationsVisible) {
        const ctx = cvs.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, cvs.width, cvs.height);
        return;
      }

      const painterList = M.sortForRender(onPage, this.layerState);
      const selected = painterList.filter((a) => this.selectedIds.has(a.id));
      const allShapes = painterList.filter((a) => a.type === 'shape');

      const isCurrentPage = this.activePage === i;
      const showAnchors = isCurrentPage && (this.dragState === 'creating_connector' || this.tool === 'connector');
      const marquee = isCurrentPage && this.dragState === 'marquee' ? this.marquee : null;
      const activePoint = this.transformOrigin?.current;

      let listToRender = painterList;
      if (isCurrentPage && this.shapePreview) listToRender = painterList.concat([this.shapePreview]);

      R.renderPageAnnotations(cvs, listToRender, {
        selected,
        marquee,
        showAnchors,
        allShapes,
        activePoint,
        groupBox: selected.length > 1 ? M.groupBounds(selected) : null
      });
    }

    renderAll() {
      for (let i = 0; i < this.pageEls.length; i++) {
        if (this.resident.size > 0 && !this.resident.has(i)) continue;
        this.renderPage(i);
      }
      this.renderStickies();
      this.renderHandwriting();
    }

    /** Project the handwriting objects onto their pages. Cheap when idle: the
     *  layer diffs the DOM and only touches records whose style or geometry
     *  actually changed. */
    renderHandwriting() {
      if (this.hw) this.hw.sync();
    }

    /** Re-renders only the overlay that owns a page number. */
    invalidatePage(pageNum) {
      for (let i = 0; i < this.pageNumByIdx.length; i++) {
        if (this.pageNumByIdx[i] === pageNum) {
          this.renderPage(i);
          return;
        }
      }
    }

    renderStickies() {
      if (this.notes) {
        this.notes.sync();
        return;
      }

      // Fallback for environments without the Phase 2 module (e.g. a test
      // harness that only loads the Phase 1 files): show read-only pins, never
      // a second editable surface.
      for (let i = 0; i < this.pageEls.length; i++) {
        const holder = this.stickyEls[i];
        if (!holder) continue;
        holder.innerHTML = '';
        const pageNum = i + 1;

        for (const a of this.annotations) {
          if (a.type !== 'sticky' || a.page !== pageNum) continue;
          const pin = document.createElement('button');
          pin.className = 'an-sticky' + (this.selectedIds.has(a.id) ? ' is-selected' : '');
          pin.style.left = `${a.x * 100}%`;
          pin.style.top = `${a.y * 100}%`;
          pin.style.background = a.color || '#faf3e3';
          pin.textContent = '📌';
          pin.title = (a.data && a.data.text) || 'Sticky note';
          pin.addEventListener('click', (e) => {
            e.stopPropagation();
            this.selectObject(a.id);
          });
          holder.appendChild(pin);
        }
      }
    }

    // -------------------------------------------------------------------------
    // Selection Management
    // -------------------------------------------------------------------------

    selectObject(id, multi = false) {
      if (!multi) this.selectedIds.clear();
      if (id) this.selectedIds.add(id);
      this._notifySelection();
      this.renderAll();
    }

    toggleSelect(id) {
      if (this.selectedIds.has(id)) this.selectedIds.delete(id);
      else this.selectedIds.add(id);
      this._notifySelection();
      this.renderAll();
    }

    clearSelection() {
      if (this.selectedIds.size === 0) return;
      this.selectedIds.clear();
      this._notifySelection();
      this.renderAll();
    }

    selectAll(pageNumber) {
      const targetPage = pageNumber || (this.activePage >= 0 ? this.activePage + 1 : 1);
      this.selectedIds.clear();
      for (const a of this.annotations) {
        if (a.page === targetPage) this.selectedIds.add(a.id);
      }
      this._notifySelection();
      this.renderAll();
    }

    getSelectedObjects() {
      return this.annotations.filter((a) => this.selectedIds.has(a.id));
    }

    _notifySelection() {
      if (this.onSelectionChange) {
        this.onSelectionChange(this.getSelectedObjects());
      }
    }

    // -------------------------------------------------------------------------
    // Tool & Mode Configuration
    // -------------------------------------------------------------------------

    setTool(tool) {
      this.tool = tool || 'select';
      if (this.tool !== 'select') this.clearSelection();
      this._applyArming();
      if (this.onToolChange) this.onToolChange(this.tool);
    }

    /**
     * Arms or disarms the page surface. While armed a pointer press draws
     * instead of turning the page; while disarmed the overlay is invisible to
     * the pointer and the engine ignores every keystroke.
     */
    setActive(active) {
      const next = Boolean(active);
      if (this.active === next) return this.active;
      this.active = next;
      if (!next) {
        this.dragState = null;
        this.currentStroke = null;
        this.shapePreview = null;
        this.transformOrigin = null;
        this.marquee = null;
        this.clearSelection();
      }
      this._applyArming();
      this.renderAll();
      return this.active;
    }

    _applyArming() {
      for (const cvs of this.overlays) {
        if (!cvs) continue;
        cvs.classList.toggle('is-armed', this.active && this.annotationsVisible);
        for (const cls of Array.from(cvs.classList)) {
          if (cls.startsWith('an-cursor-')) cvs.classList.remove(cls);
        }
        cvs.classList.add('an-cursor-' + (this.tool || 'select'));
      }
    }

    setArrowHeadSize(size) {
      this.headSize = M.clamp(Number(size) || 12, 4, 32);
      const selected = this.getSelectedObjects().filter((a) => !a.locked && a.type === 'arrow');
      if (selected.length === 0) return this.headSize;
      const before = selected.map((a) => ({ id: a.id, headSize: a.data?.headSize }));
      selected.forEach((a) => {
        a.data = a.data || {};
        a.data.headSize = this.headSize;
        a.updatedAt = Date.now();
      });
      this._commitPatch(before, selected, 'headSize');
      return this.headSize;
    }

    setDashPattern(pattern) {
      this.dashPattern = Array.isArray(pattern) ? pattern.slice() : [];
      const selected = this.getSelectedObjects().filter((a) => !a.locked);
      if (selected.length === 0) return this.dashPattern;
      const before = selected.map((a) => ({ id: a.id, dashArray: a.dashArray }));
      selected.forEach((a) => {
        a.dashArray = this.dashPattern.slice();
        a.updatedAt = Date.now();
      });
      this._commitPatch(before, selected, 'dashArray');
      return this.dashPattern;
    }

    // -------------------------------------------------------------------------
    // Lookup helpers
    // -------------------------------------------------------------------------

    getObject(id) {
      return this.annotations.find((a) => a.id === id) || null;
    }

    getPageObjects(pageNumber) {
      const page = Number(pageNumber);
      return M.sortForRender(
        this.annotations.filter((a) => a.page === page),
        this.layerState
      );
    }

    _pageRect(i) {
      const page = this.pageEls[i];
      return page && page.getBoundingClientRect ? page.getBoundingClientRect() : null;
    }

    /** pageHeight / pageWidth, so screen angles and tolerances stay circular. */
    _pageAspect(i) {
      const r = this._pageRect(i);
      if (!r || !r.width) return 1.4;
      return r.height / r.width;
    }

    /** Pointer capture is best-effort: a synthetic or stale id must not throw. */
    _capturePointer(cvs, pointerId) {
      if (!cvs || typeof cvs.setPointerCapture !== 'function') return;
      try {
        cvs.setPointerCapture(pointerId);
      } catch (_) {
        /* the pointer was already released, or the event was synthesised */
      }
    }

    _indexForPage(pageNumber) {
      const idx = this.pageNumByIdx.indexOf(Number(pageNumber));
      return idx >= 0 ? idx : Number(pageNumber) - 1;
    }

    // -------------------------------------------------------------------------
    // Layer state (Phase 3 operates on this; the engine only honours it)
    // -------------------------------------------------------------------------

    setLayerVisible(layerId, visible, options = {}) {
      const layer = this.layerState[layerId];
      if (!layer) return false;
      const before = layer.visible !== false;
      const after = Boolean(visible);
      if (before === after) return false;
      layer.visible = after;
      // A layer toggle is an undoable document action, not a transient view
      // preference: hiding a layer and undoing it must restore the toggle.
      if (options.history !== false) {
        this.history.push({
          undo: () => {
            layer.visible = before;
            this.renderAll();
            this._markDirty();
          },
          redo: () => {
            layer.visible = after;
            this.renderAll();
            this._markDirty();
          }
        });
      }
      this.renderAll();
      this._markDirty();
      return true;
    }

    setLayerLocked(layerId, locked, options = {}) {
      const layer = this.layerState[layerId];
      if (!layer) return false;
      const before = layer.locked === true;
      const after = Boolean(locked);
      if (before === after) return false;
      layer.locked = after;
      if (options.history !== false) {
        this.history.push({
          undo: () => {
            layer.locked = before;
            this.renderAll();
            this._markDirty();
          },
          redo: () => {
            layer.locked = after;
            this.renderAll();
            this._markDirty();
          }
        });
      }
      // A lock that leaves the object selected leaves an editable-looking
      // selection that refuses every gesture; drop those objects.
      if (after) {
        for (const a of this.getSelectedObjects()) {
          if (a.layerId === layerId) this.selectedIds.delete(a.id);
        }
        this._notifySelection();
      }
      return true;
    }

    setLayerReorder(layerId, index) {
      if (!this.layerState[layerId]) return false;
      // Rebuild the whole order as a permutation so two layers never share a
      // rank, which would make the render sort unstable.
      const ids = Object.keys(this.layerState).sort((a, b) => {
        const ao = Number.isFinite(this.layerState[a].order) ? this.layerState[a].order : 0;
        const bo = Number.isFinite(this.layerState[b].order) ? this.layerState[b].order : 0;
        return ao - bo;
      });
      const from = ids.indexOf(layerId);
      if (from < 0) return false;
      const before = ids.slice();
      ids.splice(from, 1);
      ids.splice(M.clamp(Math.round(Number(index)) || 0, 0, ids.length), 0, layerId);
      if (before.every((id, i) => id === ids[i])) return false;

      const apply = (order) => {
        order.forEach((id, i) => {
          this.layerState[id].order = i;
        });
        this.renderAll();
        this._markDirty();
      };
      apply(ids);
      this.history.push({
        undo: () => apply(before),
        redo: () => apply(ids)
      });
      return true;
    }

    isObjectLocked(a) {
      if (!a) return true;
      if (a.locked) return true;
      const layer = this.layerState[a.layerId];
      return Boolean(layer && layer.locked);
    }

    // -------------------------------------------------------------------------
    // Stacking order
    // -------------------------------------------------------------------------

    _restack(ids, place) {
      const objects = ids.map((id) => this.getObject(id)).filter(Boolean);
      if (objects.length === 0) return false;
      const before = objects.map((a) => ({ id: a.id, zIndex: a.zIndex }));
      const pageGroups = new Map();
      for (const a of objects) {
        if (!pageGroups.has(a.page)) pageGroups.set(a.page, []);
        pageGroups.get(a.page).push(a);
      }
      for (const [page, group] of pageGroups) {
        const siblings = this.annotations.filter((a) => a.page === page);
        let lo = Infinity;
        let hi = -Infinity;
        for (const a of siblings) {
          const z = a.zIndex || 0;
          if (z < lo) lo = z;
          if (z > hi) hi = z;
        }
        if (!Number.isFinite(lo)) {
          lo = 0;
          hi = 0;
        }
        for (const a of group) {
          if (place === 'front') a.zIndex = ++hi;
          else if (place === 'back') a.zIndex = --lo;
          else if (place === 'forward') a.zIndex = (a.zIndex || 0) + 1;
          else a.zIndex = (a.zIndex || 0) - 1;
          a.updatedAt = Date.now();
        }
      }
      this._commitPatch(before, objects, 'zIndex');
      return true;
    }

    bringForward() {
      return this._restack(Array.from(this.selectedIds), 'forward');
    }

    sendBackward() {
      return this._restack(Array.from(this.selectedIds), 'backward');
    }

    bringToFront() {
      return this._restack(Array.from(this.selectedIds), 'front');
    }

    sendToBack() {
      return this._restack(Array.from(this.selectedIds), 'back');
    }

    // -------------------------------------------------------------------------
    // Grouping
    // -------------------------------------------------------------------------

    setGroup(ids, groupId) {
      const list = (ids || []).map((id) => this.getObject(id)).filter(Boolean);
      if (list.length < 2) return null;
      const gid = groupId || M.genId('grp_');
      const before = list.map((a) => ({ id: a.id, groupId: a.groupId }));
      list.forEach((a) => {
        a.groupId = gid;
        a.updatedAt = Date.now();
      });
      this._commitPatch(before, list, 'groupId');
      return gid;
    }

    ungroup(ids) {
      const targets = ids && ids.length ? ids.map((id) => this.getObject(id)).filter(Boolean) : this.getSelectedObjects();
      const grouped = targets.filter((a) => a.groupId);
      if (grouped.length === 0) return false;
      const before = grouped.map((a) => ({ id: a.id, groupId: a.groupId }));
      grouped.forEach((a) => {
        a.groupId = null;
        a.updatedAt = Date.now();
      });
      this._commitPatch(before, grouped, 'groupId');
      return true;
    }

    /** Expands a selection so a grouped object drags its siblings with it. */
    _expandSelection(ids) {
      const out = new Set(ids);
      const groupIds = new Set();
      for (const id of ids) {
        const a = this.getObject(id);
        if (a && a.groupId) groupIds.add(a.groupId);
      }
      if (groupIds.size === 0) return out;
      for (const a of this.annotations) {
        if (a.groupId && groupIds.has(a.groupId)) out.add(a.id);
      }
      return out;
    }

    // -------------------------------------------------------------------------
    // Generic object mutation paths (Phase 3 calls these)
    // -------------------------------------------------------------------------

    addObject(anno, options = {}) {
      if (!anno) return null;
      if (options.select !== false) this.selectObject(anno.id);
      return this._commitAdd(anno);
    }

    deleteObject(id) {
      const target = this.getObject(id);
      if (!target || this.isObjectLocked(target)) return false;
      const previous = new Set(this.selectedIds);
      this.selectedIds = new Set([id]);
      const ok = this.deleteSelected();
      this.selectedIds = previous;
      this._notifySelection();
      return ok;
    }

    duplicateObject(id) {
      const target = this.getObject(id);
      if (!target) return null;
      const previous = new Set(this.selectedIds);
      this.selectedIds = new Set([id]);
      this.duplicateSelected();
      const created = this.getSelectedObjects();
      this.selectedIds = previous;
      this._notifySelection();
      return created.length ? created[created.length - 1] : null;
    }

    /**
     * Single coalesced mutation path: one history entry per call unless the
     * caller passes the same `coalesceKey` twice in a row (typing, dragging a
     * note), which merges into the previous entry instead of stacking.
     */
    patchObject(id, patch, options = {}) {
      const a = this.getObject(id);
      if (!a || !patch) return null;
      const before = options.snapshot
        ? JSON.parse(JSON.stringify(options.snapshot))
        : JSON.parse(JSON.stringify(a));
      const now = Date.now();

      if ('x' in patch || 'y' in patch || 'width' in patch || 'height' in patch) {
        const box = M.normalizeBBox(
          'x' in patch ? patch.x : a.x,
          'y' in patch ? patch.y : a.y,
          'width' in patch ? patch.width : a.width,
          'height' in patch ? patch.height : a.height
        );
        const prevBox = { x: a.x, y: a.y, width: a.width, height: a.height };
        if (a.type === 'freehand' || a.type === 'arrow') M.scaleObjectGeometry(a, prevBox, box);
        a.x = box.x;
        a.y = box.y;
        a.width = box.width;
        a.height = box.height;
      }
      for (const key of ['color', 'fillColor', 'opacity', 'strokeWidth', 'rotation', 'locked', 'visible', 'hidden', 'collapsed', 'zIndex', 'layerId', 'groupId', 'dashArray']) {
        if (key in patch) a[key] = patch[key];
      }
      if (patch.data && typeof patch.data === 'object') {
        a.data = Object.assign({}, a.data, patch.data);
      }
      if ('shapeKind' in patch) {
        a.data = a.data || {};
        a.data.shapeKind = patch.shapeKind;
      }
      a.updatedAt = now;

      if (options.history !== false) {
        const after = JSON.parse(JSON.stringify(a));
        const coalesceKey = options.coalesceKey || null;
        if (coalesceKey && this._coalesceKey === coalesceKey) {
          const last = this.history.undoStack[this.history.undoStack.length - 1];
          if (last && last.__after) {
            last.__after = after;
            this.history._changed();
          }
        } else {
          this._coalesceKey = coalesceKey;
          this._pushSnapshotHistory([before], [after]);
        }
      }

      this.renderPage(this._indexForPage(a.page));
      this.renderStickies();
      if (options.markDirty !== false) this._markDirty();
      this._notifySelection();
      return a;
    }

    /**
     * Records a change already made in place, given the pre-change values.
     * `field` is only used to keep the call sites readable.
     */
    _commitPatch(beforeList, currentObjects, field) {
      const before = beforeList.map((entry) => {
        const clone = JSON.parse(JSON.stringify(this.getObject(entry.id) || {}));
        Object.assign(clone, entry);
        return clone;
      });
      const after = currentObjects.map((a) => JSON.parse(JSON.stringify(a)));
      this._pushSnapshotHistory(before, after);
      this.renderAll();
      this._markDirty();
      return field;
    }

    _pushSnapshotHistory(before, after) {
      if (!before || before.length === 0) return;
      const restore = (snapshots) => {
        for (const snap of snapshots) {
          if (!snap || !snap.id) continue;
          const idx = this.annotations.findIndex((x) => x.id === snap.id);
          if (idx >= 0) this.annotations[idx] = JSON.parse(JSON.stringify(snap));
        }
      };
      const command = {
        undo: () => {
          restore(before);
          this._coalesceKey = null;
          this.renderAll();
          this._markDirty();
        },
        redo: () => {
          restore(after);
          this._coalesceKey = null;
          this.renderAll();
          this._markDirty();
        }
      };
      command.__after = after;
      this.history.push(command);
      this.renderAll();
      this._markDirty();
    }

    setColor(color) {
      this.color = color;
      const selected = this.getSelectedObjects().filter((a) => !a.locked);
      if (selected.length > 0) {
        const prevColors = selected.map((a) => ({ id: a.id, color: a.color }));
        selected.forEach((a) => { a.color = color; a.updatedAt = Date.now(); });
        this.history.push({
          undo: () => {
            prevColors.forEach((p) => {
              const obj = this.annotations.find((x) => x.id === p.id);
              if (obj) obj.color = p.color;
            });
            this.renderAll();
            this._markDirty();
          },
          redo: () => {
            selected.forEach((a) => { a.color = color; });
            this.renderAll();
            this._markDirty();
          }
        });
        this._markDirty();
        this.renderAll();
      }
    }

    setFillColor(fillColor) {
      this.fillColor = fillColor;
      const selected = this.getSelectedObjects().filter((a) => !a.locked && a.type === 'shape');
      if (selected.length > 0) {
        const prevFills = selected.map((a) => ({ id: a.id, fillColor: a.fillColor }));
        selected.forEach((a) => { a.fillColor = fillColor; a.updatedAt = Date.now(); });
        this.history.push({
          undo: () => {
            prevFills.forEach((p) => {
              const obj = this.annotations.find((x) => x.id === p.id);
              if (obj) obj.fillColor = p.fillColor;
            });
            this.renderAll();
            this._markDirty();
          },
          redo: () => {
            selected.forEach((a) => { a.fillColor = fillColor; });
            this.renderAll();
            this._markDirty();
          }
        });
        this._markDirty();
        this.renderAll();
      }
    }

    setStrokeWidth(width) {
      this.strokeWidth = Math.max(1, Math.min(32, Number(width) || 2.5));
      const selected = this.getSelectedObjects().filter((a) => !a.locked);
      if (selected.length > 0) {
        const prevWidths = selected.map((a) => ({ id: a.id, strokeWidth: a.strokeWidth }));
        selected.forEach((a) => { a.strokeWidth = this.strokeWidth; a.updatedAt = Date.now(); });
        this.history.push({
          undo: () => {
            prevWidths.forEach((p) => {
              const obj = this.annotations.find((x) => x.id === p.id);
              if (obj) obj.strokeWidth = p.strokeWidth;
            });
            this.renderAll();
            this._markDirty();
          },
          redo: () => {
            selected.forEach((a) => { a.strokeWidth = this.strokeWidth; });
            this.renderAll();
            this._markDirty();
          }
        });
        this._markDirty();
        this.renderAll();
      }
    }

    setOpacity(opacity) {
      this.opacity = M.clamp(Number(opacity) || 1.0, 0.05, 1.0);
      const selected = this.getSelectedObjects().filter((a) => !a.locked);
      if (selected.length > 0) {
        const prevOpacities = selected.map((a) => ({ id: a.id, opacity: a.opacity }));
        selected.forEach((a) => { a.opacity = this.opacity; a.updatedAt = Date.now(); });
        this.history.push({
          undo: () => {
            prevOpacities.forEach((p) => {
              const obj = this.annotations.find((x) => x.id === p.id);
              if (obj) obj.opacity = p.opacity;
            });
            this.renderAll();
            this._markDirty();
          },
          redo: () => {
            selected.forEach((a) => { a.opacity = this.opacity; });
            this.renderAll();
            this._markDirty();
          }
        });
        this._markDirty();
        this.renderAll();
      }
    }

    _updateCursor() {
      this._applyArming();
    }

    // -------------------------------------------------------------------------
    // Pointer Event Handlers
    // -------------------------------------------------------------------------

    _onPointerDown(e, pageIndex) {
      if (!this.active || !this.tool) return;
      const cvs = this.overlays[pageIndex];
      const page = this.pageEls[pageIndex];
      if (!cvs || !page) return;

      // Right-click and modifier-clicks belong to the context menu and the OS.
      if (e.button != null && e.button !== 0) return;

      // Palm rejection: once a pen has been seen, ignore finger contact.
      if (e.pointerType === 'touch' && this._sawPen) return;
      if (e.pointerType === 'pen') this._sawPen = true;

      // Guarantee canvas overlay is accurately sized to page
      this.sizeOverlay(pageIndex);

      // A click on the page ends any note or handwriting editing session before
      // the tool acts.
      if (this.notes && this.notes.commitActiveEdit) this.notes.commitActiveEdit();
      if (this.hw && this.hw.commitActiveEdit) this.hw.commitActiveEdit();

      const rect = page.getBoundingClientRect();
      const pos = M.toPagePos(e.clientX, e.clientY, rect);
      this.activePage = pageIndex;
      const pageNum = this.pageNumByIdx[pageIndex] != null ? this.pageNumByIdx[pageIndex] : pageIndex + 1;

      // Handle Eraser
      if (this.tool === 'eraser') {
        this.dragState = 'erasing';
        this._eraseAt(pos.x, pos.y, pageNum);
        this._capturePointer(cvs, e.pointerId);
        e.preventDefault();
        return;
      }

      // Handle Selection tool
      if (this.tool === 'select') {
        this._handleSelectPointerDown(e, pos, pageIndex);
        this._capturePointer(cvs, e.pointerId);
        e.preventDefault();
        return;
      }

      // Handle Text tool
      if (this.tool === 'text') {
        this._createTextAnnotation(pos.x, pos.y, pageNum, pageIndex);
        e.preventDefault();
        return;
      }

      // Handle Handwriting Text tool (Feature 1). One click places an editable
      // handwriting box at that page point and puts the caret inside it.
      if (this.tool === 'handwriting') {
        this.createHandwritingAt(pageNum, pos.x, pos.y);
        e.preventDefault();
        return;
      }

      // Handle Sticky Note tool
      if (this.tool === 'sticky') {
        this._createStickyAnnotation(pos.x, pos.y, pageNum);
        e.preventDefault();
        return;
      }

      // Handle Freehand Drawing tools (pen, pencil, fineliner, marker, highlighter)
      if (['pen', 'pencil', 'fineliner', 'marker', 'highlighter'].includes(this.tool)) {
        this.dragState = 'drawing';
        const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
        this.currentStroke = {
          points: [[pos.x, pos.y, pressure, Date.now()]],
          page: pageIndex + 1,
          toolType: this.tool,
          color: this.color,
          strokeWidth: this.strokeWidth,
          opacity: this.opacity
        };
        this._capturePointer(cvs, e.pointerId);
        e.preventDefault();
        return;
      }

      // Handle Shape tools
      if (['rectangle', 'square', 'circle', 'ellipse', 'rounded_rect', 'polygon', 'line'].includes(this.tool)) {
        this.dragState = 'creating_shape';
        this.transformOrigin = { start: pos, current: pos };
        this._capturePointer(cvs, e.pointerId);
        e.preventDefault();
        return;
      }

      // Handle Arrow tools
      if (['arrow_straight', 'arrow_curved', 'arrow_double', 'arrow_elbow', 'arrow_dashed'].includes(this.tool)) {
        this.dragState = 'creating_arrow';
        this.transformOrigin = { start: pos, current: pos };
        this._capturePointer(cvs, e.pointerId);
        e.preventDefault();
        return;
      }

      // Handle Connector tool
      if (this.tool === 'connector') {
        this.dragState = 'creating_connector';
        // Check if starting near a shape anchor
        const pageShapes = this.annotations.filter((a) => a.page === pageNum && a.type === 'shape');
        let fromShapeId = null;
        let fromAnchor = null;
        let startPoint = pos;

        for (const s of pageShapes) {
          const anchor = M.findClosestAnchor(s, pos.x, pos.y, 0.05);
          if (anchor) {
            fromShapeId = s.id;
            fromAnchor = anchor.name;
            startPoint = anchor.point;
            break;
          }
        }

        this.transformOrigin = {
          start: startPoint,
          current: pos,
          fromShapeId,
          fromAnchor
        };
        this._capturePointer(cvs, e.pointerId);
        e.preventDefault();
      }
    }

    _onPointerMove(e, pageIndex) {
      if (this.dragState == null || this.activePage !== pageIndex) return;
      const page = this.pageEls[pageIndex];
      const cvs = this.overlays[pageIndex];
      if (!page || !cvs) return;

      const rect = page.getBoundingClientRect();
      const pos = M.toPagePos(e.clientX, e.clientY, rect);
      const pageNum = this.pageNumByIdx[pageIndex] != null ? this.pageNumByIdx[pageIndex] : pageIndex + 1;

      // Eraser: rub out whatever the pointer passes over, not just what the
      // initial click landed on.
      if (this.dragState === 'erasing') {
        this._eraseAt(pos.x, pos.y, pageNum);
        return;
      }

      // Freehand drawing: capture sub-frame coalesced points if available
      if (this.dragState === 'drawing' && this.currentStroke) {
        const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
        const events = (coalesced && coalesced.length > 0) ? coalesced : [e];
        for (const ev of events) {
          const subPos = M.toPagePos(ev.clientX, ev.clientY, rect);
          const press = ev.pressure > 0 && ev.pressure !== 0.5 ? ev.pressure : 0.5;
          const pts = this.currentStroke.points;
          const tail = pts[pts.length - 1];
          // Drop duplicate samples: they add no shape and cost a segment each.
          if (tail && Math.abs(tail[0] - subPos.x) < 1e-5 && Math.abs(tail[1] - subPos.y) < 1e-5) continue;
          pts.push([subPos.x, subPos.y, press, Date.now()]);
        }
        // Incremental blit: extend the stroke without repainting the page
        this._drawLiveFreehand(cvs);
        return;
      }

      // Creating Shape
      if (this.dragState === 'creating_shape') {
        this.transformOrigin.current = pos;
        const start = this.transformOrigin.start;
        let w = pos.x - start.x;
        let h = pos.y - start.y;

        // Shift key: constrain to square or 1:1 circle
        if (e.shiftKey || this.tool === 'square' || this.tool === 'circle') {
          const side = Math.max(Math.abs(w), Math.abs(h));
          w = w >= 0 ? side : -side;
          h = h >= 0 ? side : -side;
        }

        const normX = w >= 0 ? start.x : start.x + w;
        const normY = h >= 0 ? start.y : start.y + h;
        const absW = Math.abs(w);
        const absH = Math.abs(h);

        this.shapePreview = M.createAnnotation({
          type: 'shape',
          documentId: this.bookId,
          page: pageNum,
          x: normX,
          y: normY,
          width: absW,
          height: absH,
          color: this.color,
          fillColor: this.fillColor,
          strokeWidth: this.strokeWidth,
          opacity: this.opacity,
          dashArray: this.dashPattern.slice(),
          data: {
            shapeKind: this.tool === 'square' ? 'square' :
                       this.tool === 'circle' ? 'circle' :
                       this.tool === 'ellipse' ? 'ellipse' :
                       this.tool === 'rounded_rect' ? 'rounded_rect' :
                       this.tool === 'polygon' ? 'polygon' :
                       this.tool === 'line' ? 'line' : 'rectangle'
          }
        });
        this.renderPage(pageIndex);
        return;
      }

      // Creating Arrow
      if (this.dragState === 'creating_arrow') {
        this.transformOrigin.current = pos;
        const start = this.transformOrigin.start;
        const end = pos;
        const kind = this.tool.replace('arrow_', '');

        const arrowData = {
          arrowKind: kind,
          arrowStart: start,
          arrowEnd: end,
          doubleHeaded: kind === 'double'
        };

        if (kind === 'curved') {
          // Default control point: perpendicular offset
          const midX = (start.x + end.x) / 2;
          const midY = (start.y + end.y) / 2;
          const dx = end.x - start.x;
          const dy = end.y - start.y;
          arrowData.controlPoint = {
            x: M.clamp(midX - dy * 0.25, 0, 1),
            y: M.clamp(midY + dx * 0.25, 0, 1)
          };
        }

        this.shapePreview = M.createAnnotation({
          type: 'arrow',
          documentId: this.bookId,
          page: pageNum,
          x: Math.min(start.x, end.x),
          y: Math.min(start.y, end.y),
          width: Math.abs(end.x - start.x),
          height: Math.abs(end.y - start.y),
          color: this.color,
          strokeWidth: this.strokeWidth,
          opacity: this.opacity,
          data: Object.assign({ headSize: this.headSize }, arrowData)
        });
        this.renderPage(pageIndex);
        return;
      }

      // Creating Connector
      if (this.dragState === 'creating_connector') {
        this.transformOrigin.current = pos;
        const start = this.transformOrigin.start;
        const pageShapes = this.annotations.filter((a) => a.page === pageNum && a.type === 'shape');
        let toShapeId = null;
        let toAnchor = null;
        let endPoint = pos;

        for (const s of pageShapes) {
          if (s.id === this.transformOrigin.fromShapeId) continue;
          const anchor = M.findClosestAnchor(s, pos.x, pos.y, 0.05);
          if (anchor) {
            toShapeId = s.id;
            toAnchor = anchor.name;
            endPoint = anchor.point;
            break;
          }
        }

        this.shapePreview = M.createAnnotation({
          type: 'connector',
          documentId: this.bookId,
          page: pageNum,
          x: Math.min(start.x, endPoint.x),
          y: Math.min(start.y, endPoint.y),
          width: Math.abs(endPoint.x - start.x),
          height: Math.abs(endPoint.y - start.y),
          color: this.color,
          strokeWidth: this.strokeWidth,
          opacity: this.opacity,
          data: {
            arrowStart: start,
            arrowEnd: endPoint,
            fromShapeId: this.transformOrigin.fromShapeId,
            fromAnchor: this.transformOrigin.fromAnchor,
            toShapeId,
            toAnchor,
            headSize: this.headSize
          }
        });
        this.renderPage(pageIndex);
        return;
      }

      // Moving Selected Objects
      if (this.dragState === 'moving' && this.transformOrigin) {
        const dx = pos.x - this.transformOrigin.current.x;
        const dy = pos.y - this.transformOrigin.current.y;
        this.transformOrigin.current = pos;

        for (const a of this.getSelectedObjects()) {
          if (this.isObjectLocked(a)) continue;
          M.translateObjectGeometry(a, dx, dy);
          // Keep the bbox truthful after a clamped move at a page edge.
          if (a.type === 'freehand') Object.assign(a, M.computeBoundsFromPoints(a.data.points));
        }
        this.renderPage(pageIndex);
        return;
      }

      // Resizing Selected Object(s)
      if (this.dragState === 'resizing' && this.transformOrigin && this.activeHandle) {
        this._handleResizeMove(pos, e.shiftKey);
        this.renderPage(pageIndex);
        return;
      }

      // Rotating Selected Object
      if (this.dragState === 'rotating' && this.transformOrigin) {
        const obj = this.getSelectedObjects()[0];
        if (obj && !this.isObjectLocked(obj)) {
          const cx = obj.x + obj.width / 2;
          const cy = obj.y + obj.height / 2;
          const aspect = this._pageAspect(pageIndex);
          const angleRad = Math.atan2((pos.y - cy) * aspect, pos.x - cx);
          let deg = (angleRad * 180) / Math.PI + 90;
          if (e.shiftKey) deg = Math.round(deg / 15) * 15; // 15 degree step snap
          obj.rotation = deg;
        }
        this.renderPage(pageIndex);
        return;
      }

      // Dragging an arrow or connector endpoint
      if (this.dragState === 'editing_endpoint' && this.transformOrigin) {
        const obj = this.getSelectedObjects()[0];
        if (obj && obj.data && !this.isObjectLocked(obj)) {
          const which = this.activeHandle === 'start' ? 'start' : 'end';
          const key = which === 'start' ? 'arrowStart' : 'arrowEnd';
          obj.data[key] = { x: M.roundCoord(pos.x), y: M.roundCoord(pos.y) };
          // An end that the user has moved is no longer bound to a shape.
          if (which === 'start') {
            obj.data.fromShapeId = null;
            obj.data.fromAnchor = null;
          } else {
            obj.data.toShapeId = null;
            obj.data.toAnchor = null;
          }
          const a = obj.data.arrowStart;
          const b = obj.data.arrowEnd;
          if (a && b) {
            const box = M.computeBoundsFromPoints([[a.x, a.y], [b.x, b.y]]);
            obj.x = box.x;
            obj.y = box.y;
            obj.width = box.width;
            obj.height = box.height;
          }
          obj.updatedAt = Date.now();
        }
        this.renderPage(pageIndex);
        return;
      }

      // Editing Curved Arrow Control Point
      if (this.dragState === 'editing_curve' && this.transformOrigin) {
        const obj = this.getSelectedObjects()[0];
        if (obj && obj.type === 'arrow' && obj.data?.controlPoint) {
          obj.data.controlPoint.x = pos.x;
          obj.data.controlPoint.y = pos.y;
        }
        this.renderPage(pageIndex);
        return;
      }

      // Marquee Selection Drag
      if (this.dragState === 'marquee' && this.marquee) {
        this.marquee.x1 = pos.x;
        this.marquee.y1 = pos.y;
        this.renderPage(pageIndex);
      }
    }

    _onPointerUp(e, pageIndex) {
      const cvs = this.overlays[pageIndex];
      if (cvs && cvs.releasePointerCapture) {
        try { cvs.releasePointerCapture(e.pointerId); } catch (_) {}
      }

      if (this.dragState === 'drawing' && this.currentStroke) {
        const points = this.currentStroke.points;
        if (points.length === 1) {
          const p = points[0];
          points.push([p[0] + 0.0008, p[1] + 0.0008, p[2], p[3]]);
        }
        if (points.length >= 2) {
          // The bounding box is derived, never guessed: selection, dragging,
          // resizing and hit-testing all read it, and a zero box would make the
          // stroke untouchable.
          const box = M.computeBoundsFromPoints(points);
          const pageNum = this.pageNumByIdx[pageIndex] != null ? this.pageNumByIdx[pageIndex] : pageIndex + 1;
          const strokeAnno = M.createAnnotation({
            type: 'freehand',
            documentId: this.bookId,
            page: pageNum,
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            color: this.currentStroke.color,
            strokeWidth: this.currentStroke.strokeWidth,
            opacity: this.currentStroke.opacity,
            toolType: this.currentStroke.toolType,
            dashArray: this.dashPattern.slice(),
            zIndex: M.nextZIndex(this.annotations, pageNum),
            data: {
              points,
              toolType: this.currentStroke.toolType,
              pressureUsed: points.some((pt) => pt[2] != null && Math.abs(pt[2] - 0.5) > 0.01)
            }
          });
          this._commitAdd(strokeAnno);
        }
        this.currentStroke = null;
      } else if ((this.dragState === 'creating_shape' || this.dragState === 'creating_arrow' || this.dragState === 'creating_connector') && this.shapePreview) {
        const created = this.shapePreview;
        this.shapePreview = null;
        const grew = created.width > 0.004 || created.height > 0.004;
        const dragged = created.type !== 'connector' || created.data?.arrowStart;
        if (grew && dragged) {
          created.zIndex = M.nextZIndex(this.annotations, created.page);
          this._commitAdd(created);
          this.selectObject(created.id);
        }
      } else if (this.dragState === 'marquee' && this.marquee) {
        this._finalizeMarquee(this.pageNumByIdx[pageIndex] != null ? this.pageNumByIdx[pageIndex] : pageIndex + 1);
        this.marquee = null;
      } else if (['moving', 'resizing', 'rotating', 'editing_curve', 'editing_endpoint'].includes(this.dragState)) {
        this._finalizeTransform();
      }

      this.dragState = null;
      this.transformOrigin = null;
      this.activeHandle = null;

      // Palm rejection is temporary: after a couple of seconds without the
      // stylus, finger input is accepted again. Without this reset a single
      // pen stroke would disable touch drawing for the whole session.
      if (e && e.pointerType === 'pen') {
        clearTimeout(this._penIdleTimer);
        this._penIdleTimer = setTimeout(() => {
          this._sawPen = false;
        }, 2000);
      }

      this.renderAll();
    }

    _onPointerCancel(e, pageIndex) {
      this.dragState = null;
      this.currentStroke = null;
      this.shapePreview = null;
      this.transformOrigin = null;
      this.marquee = null;
      this.renderAll();
    }

    // -------------------------------------------------------------------------
    // Selection, Hit-Testing & Transforms
    // -------------------------------------------------------------------------

    _handleSelectPointerDown(e, pos, pageIndex) {
      const pageNum = this.pageNumByIdx[pageIndex] != null ? this.pageNumByIdx[pageIndex] : pageIndex + 1;
      const aspect = this._pageAspect(pageIndex);
      const tol = this._pointerTolerance(pageIndex);
      const shapesById = this._shapesById(pageNum);
      const hitOpts = { shapesById, aspect };
      const selected = this.getSelectedObjects().filter((a) => a.page === pageNum);

      // Transform handles win over everything: they sit on the edge of the
      // object and would otherwise be shadowed by it.
      if (selected.length > 0) {
        const box = selected.length === 1
          ? { x: selected[0].x, y: selected[0].y, width: selected[0].width, height: selected[0].height }
          : M.groupBounds(selected);
        const hnd = this._hitTestHandles(box, pos, pageIndex, selected.length === 1 ? selected[0] : null);
        if (hnd) {
          if (hnd === 'rotate') this.dragState = 'rotating';
          else if (hnd === 'curve') this.dragState = 'editing_curve';
          else if (hnd === 'start' || hnd === 'end') {
            this.dragState = 'editing_endpoint';
            this.activeHandle = hnd;
          } else {
            this.dragState = 'resizing';
            this.activeHandle = hnd;
          }
          this.transformOrigin = {
            start: pos,
            current: pos,
            pageIndex,
            box: M.groupBounds(selected),
            before: selected.map((s) => JSON.parse(JSON.stringify(s)))
          };
          return;
        }
      }

      // Dragging an already-selected object moves the whole selection.
      for (const a of selected) {
        if (M.hitTestAnnotation(a, pos.x, pos.y, tol, hitOpts)) {
          this._beginMove(pos, pageIndex);
          return;
        }
      }

      // Otherwise pick the topmost object under the pointer, back to front.
      const pageObjects = M.sortForRender(
        this.annotations.filter((a) => a.page === pageNum),
        this.layerState
      );
      for (let i = pageObjects.length - 1; i >= 0; i--) {
        const a = pageObjects[i];
        if (this.isObjectLocked(a)) continue;
        if (!M.hitTestAnnotation(a, pos.x, pos.y, tol, hitOpts)) continue;
        if (e.shiftKey) {
          this.toggleSelect(a.id);
        } else {
          this.selectObject(a.id);
          // A grouped object drags its siblings with it.
          for (const id of this._expandSelection(new Set([a.id]))) this.selectedIds.add(id);
          this._notifySelection();
        }
        this._beginMove(pos, pageIndex);
        return;
      }

      // Empty space: clear, then rubber-band.
      if (!e.shiftKey) this.clearSelection();
      this.dragState = 'marquee';
      this.marquee = { x0: pos.x, y0: pos.y, x1: pos.x, y1: pos.y };
    }

    _beginMove(pos, pageIndex) {
      const moving = this.getSelectedObjects();
      this.dragState = 'moving';
      this.transformOrigin = {
        start: pos,
        current: pos,
        pageIndex,
        box: M.groupBounds(moving),
        before: moving.map((s) => JSON.parse(JSON.stringify(s)))
      };
    }

    /** One CSS pixel of slop, expressed in page units. */
    _pointerTolerance(pageIndex, px = 10) {
      const r = this._pageRect(pageIndex);
      if (!r || !r.width) return 0.018;
      return Math.max(0.004, px / r.width);
    }

    _shapesById(pageNum) {
      const map = new Map();
      for (const a of this.annotations) {
        if (a.type === 'shape' && a.page === pageNum) map.set(a.id, a);
      }
      return map;
    }

    /**
     * Handle positions in page space. The rotation stem is a fixed number of
     * screen pixels, so it must be converted per page instead of using a
     * hard-coded normalized constant that changes meaning at every zoom level.
     */
    _hitTestHandles(box, pos, pageIndex, singleObject) {
      const r = this._pageRect(pageIndex);
      const tolX = this._pointerTolerance(pageIndex, 11);
      const tolY = r && r.height ? Math.max(0.004, 11 / r.height) : tolX;

      // Chrome is drawn inside the object's rotation, so the pointer has to be
      // taken into the same frame before it is compared with a handle.
      let px = pos.x;
      let py = pos.y;
      const rotation = singleObject ? singleObject.rotation || 0 : 0;
      if (rotation) {
        const cx = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        const rad = (-rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const dx = pos.x - cx;
        const dy = pos.y - cy;
        px = cx + cos * dx - sin * dy;
        py = cy + sin * dx + cos * dy;
      }

      const within = (hx, hy) => {
        const dx = (px - hx) / tolX;
        const dy = (py - hy) / tolY;
        return dx * dx + dy * dy <= 1;
      };

      const x = box.x, y = box.y, w = box.width, h = box.height;
      const rotOffsetY = r && r.height ? 26 / r.height : 0.032;

      if (within(x + w / 2, y - rotOffsetY)) return 'rotate';

      if (singleObject && singleObject.type === 'arrow' && singleObject.data?.arrowKind === 'curved' && singleObject.data.controlPoint) {
        if (within(singleObject.data.controlPoint.x, singleObject.data.controlPoint.y)) return 'curve';
      }

      // Arrow and connector ends are directly draggable: an endpoint that can
      // only be changed by redrawing the whole object is not editable.
      if (singleObject && (singleObject.type === 'arrow' || singleObject.type === 'connector')) {
        const startPoint = singleObject.data?.arrowStart;
        const endPoint = singleObject.data?.arrowEnd;
        if (startPoint && within(startPoint.x, startPoint.y)) return 'start';
        if (endPoint && within(endPoint.x, endPoint.y)) return 'end';
      }

      const handles = {
        nw: { x, y },
        n: { x: x + w / 2, y },
        ne: { x: x + w, y },
        e: { x: x + w, y: y + h / 2 },
        se: { x: x + w, y: y + h },
        s: { x: x + w / 2, y: y + h },
        sw: { x, y: y + h },
        w: { x, y: y + h / 2 }
      };

      for (const [name, pt] of Object.entries(handles)) {
        if (within(pt.x, pt.y)) return name;
      }
      return null;
    }

    /**
     * Resizes the whole selection: every object is mapped from the pre-drag
     * group box into the new one, and type-specific geometry (points, arrow
     * ends) is rewritten so the ink follows the handles.
     */
    _handleResizeMove(pos, shiftConstrain) {
      const origin = this.transformOrigin;
      if (!origin || !origin.before || !origin.box) return;
      const handle = this.activeHandle;
      const snap = origin.box;
      if (!handle) return;

      let left = snap.x;
      let top = snap.y;
      let right = snap.x + snap.width;
      let bottom = snap.y + snap.height;
      const minSize = 0.006;
      const single = origin.before.length === 1 ? origin.before[0] : null;

      // A rotated single object is resized in its own frame, exactly as its
      // handles are drawn, so dragging a corner does not skew the shape.
      let rx = pos.x;
      let ry = pos.y;
      if (single && single.rotation) {
        const cx = snap.x + snap.width / 2;
        const cy = snap.y + snap.height / 2;
        const rad = (-single.rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const dx = pos.x - cx;
        const dy = pos.y - cy;
        rx = cx + cos * dx - sin * dy;
        ry = cy + sin * dx + cos * dy;
      }

      if (handle.includes('w')) left = Math.min(M.clamp(rx, 0, 1), right - minSize);
      if (handle.includes('e')) right = Math.max(M.clamp(rx, 0, 1), left + minSize);
      if (handle.includes('n')) top = Math.min(M.clamp(ry, 0, 1), bottom - minSize);
      if (handle.includes('s')) bottom = Math.max(M.clamp(ry, 0, 1), top + minSize);

      let newW = right - left;
      let newH = bottom - top;

      const forceSquare = shiftConstrain || (single && (single.data?.shapeKind === 'circle' || single.data?.shapeKind === 'square'));
      if (forceSquare) {
        const sideX = newW;
        const sideY = newH * (snap.width / Math.max(snap.height, 1e-9));
        const side = Math.max(sideX, sideY);
        newW = side;
        newH = side * (snap.height / Math.max(snap.width, 1e-9));
        if (handle.includes('w')) left = right - newW;
        if (handle.includes('n')) top = bottom - newH;
      }

      const target = M.normalizeBBox(left, top, newW, newH);

      for (const before of origin.before) {
        const obj = this.getObject(before.id);
        if (!obj || this.isObjectLocked(obj)) continue;
        const from = { x: before.x, y: before.y, width: before.width, height: before.height };
        const mapped = {
          x: target.x + (before.x - snap.x) * (snap.width > 1e-9 ? target.width / snap.width : 1),
          y: target.y + (before.y - snap.y) * (snap.height > 1e-9 ? target.height / snap.height : 1),
          width: before.width * (snap.width > 1e-9 ? target.width / snap.width : 1),
          height: before.height * (snap.height > 1e-9 ? target.height / snap.height : 1)
        };
        const to = M.normalizeBBox(mapped.x, mapped.y, mapped.width, mapped.height);
        M.scaleObjectGeometry(obj, from, to);
        obj.x = to.x;
        obj.y = to.y;
        obj.width = to.width;
        obj.height = to.height;
        obj.updatedAt = Date.now();
      }
    }

    _finalizeMarquee(pageNum) {
      if (!this.marquee) return;
      const minX = Math.min(this.marquee.x0, this.marquee.x1);
      const maxX = Math.max(this.marquee.x0, this.marquee.x1);
      const minY = Math.min(this.marquee.y0, this.marquee.y1);
      const maxY = Math.max(this.marquee.y0, this.marquee.y1);

      if (maxX - minX < 0.005 && maxY - minY < 0.005) {
        this.clearSelection();
        return;
      }

      // A marquee grabs whatever it fully encloses, honouring layer and lock
      // state exactly like a direct click does.
      for (const a of M.sortForRender(this.annotations.filter((item) => item.page === pageNum), this.layerState)) {
        if (this.isObjectLocked(a)) continue;
        if (a.x >= minX && a.x + a.width <= maxX && a.y >= minY && a.y + a.height <= maxY) {
          this.selectedIds.add(a.id);
        }
      }
      this._notifySelection();
    }

    _finalizeTransform() {
      const origin = this.transformOrigin;
      if (!origin || !Array.isArray(origin.before) || origin.before.length === 0) return;

      const before = origin.before;
      const after = before.map((snap) => {
        const live = this.getObject(snap.id);
        return live ? JSON.parse(JSON.stringify(live)) : JSON.parse(JSON.stringify(snap));
      });

      const changed = after.some((cur, i) => {
        const prev = before[i];
        return (
          Math.abs(cur.x - prev.x) > 1e-6 ||
          Math.abs(cur.y - prev.y) > 1e-6 ||
          Math.abs(cur.width - prev.width) > 1e-6 ||
          Math.abs(cur.height - prev.height) > 1e-6 ||
          Math.abs((cur.rotation || 0) - (prev.rotation || 0)) > 1e-6 ||
          JSON.stringify(cur.data) !== JSON.stringify(prev.data)
        );
      });

      if (!changed) return;
      this._pushSnapshotHistory(before, after);
    }

    // -------------------------------------------------------------------------
    // Incremental Freehand Blit
    // -------------------------------------------------------------------------

    _drawLiveFreehand(cvs) {
      if (!this.currentStroke || !cvs) return;
      const ctx = cvs.getContext('2d');
      const pts = this.currentStroke.points;
      if (pts.length < 2) return;

      const W = cvs.width;
      const H = cvs.height;
      const p1 = pts[pts.length - 2];
      const p2 = pts[pts.length - 1];

      ctx.save();
      ctx.strokeStyle = this.currentStroke.color;
      ctx.lineWidth = Math.max(1, (this.currentStroke.strokeWidth || 2.5) * (W / 800));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = this.currentStroke.opacity != null ? this.currentStroke.opacity : 1.0;

      if (this.currentStroke.toolType === 'highlighter') {
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = Math.max(12, this.currentStroke.strokeWidth * 2.5 * (W / 800));
      }

      ctx.beginPath();
      ctx.moveTo(p1[0] * W, p1[1] * H);
      ctx.lineTo(p2[0] * W, p2[1] * H);
      ctx.stroke();
      ctx.restore();
    }

    // -------------------------------------------------------------------------
    // Eraser Action
    // -------------------------------------------------------------------------

    _eraseAt(normX, normY, pageNum) {
      const shapesById = this._shapesById(pageNum);
      const pageIndex = this._indexForPage(pageNum);
      const tol = this._pointerTolerance(pageIndex, 12);
      const candidates = M.sortForRender(
        this.annotations.filter((a) => a.page === pageNum),
        this.layerState
      );
      let removed = null;
      for (let i = candidates.length - 1; i >= 0; i--) {
        const a = candidates[i];
        if (this.isObjectLocked(a)) continue;
        if (M.hitTestAnnotation(a, normX, normY, tol, { shapesById })) {
          removed = a;
          break;
        }
      }
      if (!removed) return;

      {
        const removedIndex = this.annotations.findIndex((x) => x.id === removed.id);
        const snapshot = JSON.parse(JSON.stringify(removed));
        this.annotations.splice(removedIndex, 1);
        this.selectedIds.delete(removed.id);

        this.history.push({
          undo: () => {
            this.annotations.splice(Math.min(removedIndex, this.annotations.length), 0, snapshot);
            this.renderAll();
            this._markDirty();
          },
          redo: () => {
            const idx = this.annotations.findIndex((x) => x.id === snapshot.id);
            if (idx >= 0) this.annotations.splice(idx, 1);
            this.renderAll();
            this._markDirty();
          }
        });

        this.renderPage(pageIndex);
        this.renderStickies();
        this._markDirty();
      }
    }

    // -------------------------------------------------------------------------
    // Handwriting Text Operations (Feature 1)
    // -------------------------------------------------------------------------

    /** Effective defaults for a new handwriting object: last-used settings. */
    handwritingDefaults() {
      const HF = typeof window !== 'undefined' ? window.HandwritingFonts : null;
      const saved = HF ? HF.settings() : null;
      const base = M.HW_DEFAULTS;
      if (!saved) return Object.assign({}, base);
      const font = HF.bySlug(saved.fontSlug) || HF.defaultFont();
      return {
        fontSlug: saved.fontSlug || base.fontSlug,
        fontFamily: font ? font.family : null,
        fontFile: font ? (HF.fileFor(font, saved.weight) || {}).path || null : null,
        fontSize: saved.fontSize || base.fontSize,
        weight: saved.weight || base.weight,
        color: saved.color || base.color,
        opacity: saved.opacity == null ? base.opacity : saved.opacity,
        lineSpacing: saved.lineSpacing || base.lineSpacing,
        letterSpacing: saved.letterSpacing || 0,
        align: saved.align || base.align,
        mode: saved.mode || base.mode,
        variation: saved.variation == null ? base.variation : saved.variation,
        inkTexture: Boolean(saved.inkTexture)
      };
    }

    /**
     * Place a handwriting object at a normalized page point, select it and put
     * the caret in it. This is the whole creation gesture of the ✍ tool: one
     * click, then typing.
     */
    createHandwritingAt(page, x, y, overrides = {}) {
      const pageNum = Math.max(1, Math.min(parseInt(page, 10) || 1, this.pageEls.length || 1));
      const defaults = Object.assign(this.handwritingDefaults(), overrides || {});
      const width = overrides.width || M.HW_DEFAULTS.width;
      const height = overrides.height || M.HW_DEFAULTS.height;

      const obj = M.createHandwriting({
        documentId: this.bookId,
        page: pageNum,
        x: Math.min(Math.max(0, Number(x) || 0), 1 - width),
        y: Math.min(Math.max(0, Number(y) || 0), 1 - height),
        width,
        height,
        color: defaults.color,
        opacity: defaults.opacity,
        zIndex: M.nextZIndex(this.annotations, pageNum),
        data: {
          text: overrides.text != null ? overrides.text : '',
          fontSlug: defaults.fontSlug,
          fontFamily: defaults.fontFamily,
          fontFile: defaults.fontFile,
          fontSize: defaults.fontSize,
          weight: defaults.weight,
          lineSpacing: defaults.lineSpacing,
          letterSpacing: defaults.letterSpacing,
          align: defaults.align,
          mode: defaults.mode,
          variation: defaults.variation,
          inkTexture: defaults.inkTexture
        }
      });

      this._commitAdd(obj);
      this.activePage = pageNum - 1;
      this.selectObject(obj.id);

      // Creation flow: the object is born in edit mode with the caret in it,
      // and the tool hands back to Select so the next click repositions the
      // text instead of spawning another empty box.
      this.setTool('select');
      if (this.hw) {
        requestAnimationFrame(() => this.hw.beginEdit(obj.id, { selectAll: true }));
      }
      return obj;
    }

    getHandwriting(id) {
      return this.annotations.find((a) => a.type === 'handwriting' && a.id === id) || null;
    }

    getHandwritingObjects() {
      return this.annotations
        .filter((a) => a.type === 'handwriting')
        .slice()
        .sort((a, b) => (a.page !== b.page ? a.page - b.page : a.y - b.y));
    }

    /**
     * Single mutation path for handwriting text, typography and geometry.
     * `history: false` is used by live drags and the picker's live-apply so one
     * gesture produces one undo entry; `snapshot` supplies the pre-edit state.
     */
    updateHandwriting(id, patch, options = {}) {
      const obj = this.getHandwriting(id);
      if (!obj || !patch) return null;
      const before = options.snapshot
        ? JSON.parse(JSON.stringify(options.snapshot))
        : JSON.parse(JSON.stringify(obj));

      obj.data = obj.data || {};
      const d = obj.data;

      if ('text' in patch) d.text = typeof patch.text === 'string' ? patch.text : '';
      if ('fontSlug' in patch) d.fontSlug = patch.fontSlug || d.fontSlug;
      if ('fontFamily' in patch) d.fontFamily = patch.fontFamily || null;
      if ('fontFile' in patch) d.fontFile = patch.fontFile || null;
      if ('fontSize' in patch) {
        d.fontSize = Math.max(4, Math.min(240, Number(patch.fontSize) || d.fontSize));
      }
      if ('weight' in patch) d.weight = Math.max(100, Math.min(900, Number(patch.weight) || d.weight));
      if ('lineSpacing' in patch) {
        d.lineSpacing = Math.max(0.6, Math.min(4, Number(patch.lineSpacing) || d.lineSpacing));
      }
      if ('letterSpacing' in patch) {
        d.letterSpacing = Math.max(-0.2, Math.min(0.6, Number(patch.letterSpacing) || 0));
      }
      if ('align' in patch) d.align = M.hwAlign(patch.align);
      if ('mode' in patch) d.mode = M.hwMode(patch.mode);
      if ('variation' in patch) d.variation = Math.max(0, Math.min(1, Number(patch.variation)));
      if ('inkTexture' in patch) d.inkTexture = Boolean(patch.inkTexture);
      if ('seed' in patch) d.seed = Math.abs(Math.floor(Number(patch.seed) || 0));
      if ('color' in patch) obj.color = patch.color || obj.color;
      if ('opacity' in patch) obj.opacity = Math.max(0, Math.min(1, Number(patch.opacity)));
      if ('rotation' in patch) {
        const deg = Number(patch.rotation) || 0;
        obj.rotation = Math.round((((deg % 360) + 360) % 360) * 100) / 100;
      }
      if ('locked' in patch) obj.locked = Boolean(patch.locked);
      if ('hidden' in patch) obj.hidden = Boolean(patch.hidden);
      if ('zIndex' in patch) obj.zIndex = Number(patch.zIndex) || 0;

      if ('x' in patch || 'y' in patch || 'width' in patch || 'height' in patch) {
        const box = M.clampHwGeometry(
          'x' in patch ? patch.x : obj.x,
          'y' in patch ? patch.y : obj.y,
          'width' in patch ? patch.width : obj.width,
          'height' in patch ? patch.height : obj.height
        );
        obj.x = box.x;
        obj.y = box.y;
        obj.width = box.width;
        obj.height = box.height;
      }

      obj.updatedAt = Date.now();
      this.invalidatePage(obj.page);
      this.renderHandwriting();

      if (options.history !== false) {
        this.pushHandwritingHistory(id, before, obj);
      }
      if (options.markDirty !== false) this._markDirty();
      if (options.silent !== true) this._notifySelection();
      return obj;
    }

    pushHandwritingHistory(id, before, after) {
      if (!before || !after) return;
      const undo = () => {
        this._restoreHandwriting(before);
        this._afterHandwritingHistory(before);
      };
      const redo = () => {
        this._restoreHandwriting(after);
        this._afterHandwritingHistory(after);
      };
      this.history.push({ undo, redo });
    }

    _restoreHandwriting(snapshot) {
      if (!snapshot || !snapshot.id) return;
      const clone = JSON.parse(JSON.stringify(snapshot));
      const idx = this.annotations.findIndex((a) => a.id === clone.id);
      if (idx >= 0) this.annotations[idx] = clone;
      else this.annotations.push(clone);
      if (this.hw) {
        const rec = this.hw.map.get(clone.id);
        if (rec) {
          rec.style = null;
          rec.geometry = null;
        }
      }
    }

    _afterHandwritingHistory(snapshot) {
      if (snapshot && snapshot.page) this.invalidatePage(snapshot.page);
      this.renderHandwriting();
      this._markDirty();
    }

    deleteHandwriting(id) {
      const idx = this.annotations.findIndex((a) => a.type === 'handwriting' && a.id === id);
      if (idx < 0) return false;
      const removed = JSON.parse(JSON.stringify(this.annotations[idx]));
      const at = idx;
      this.annotations.splice(idx, 1);
      this.selectedIds.delete(id);

      this.history.push({
        undo: () => {
          this.annotations.splice(Math.min(at, this.annotations.length), 0, removed);
          this.renderAll();
          this._markDirty();
        },
        redo: () => {
          const i = this.annotations.findIndex((a) => a.id === removed.id);
          if (i >= 0) this.annotations.splice(i, 1);
          this.renderAll();
          this._markDirty();
        }
      });

      this.invalidatePage(removed.page);
      this.renderHandwriting();
      this._notifySelection();
      this._markDirty();
      return true;
    }

    duplicateHandwriting(id) {
      const src = this.getHandwriting(id);
      if (!src) return null;
      const copy = M.duplicateHandwriting(src);
      copy.zIndex = M.nextZIndex(this.annotations, copy.page);
      this._commitAdd(copy);
      this.selectObject(copy.id);
      return copy;
    }

    /** Open the font picker bound to one object (or to the defaults). */
    openFontPicker(id = null) {
      const target = id ? this.getHandwriting(id) : null;
      this.hwPickerSnapshot = target ? JSON.parse(JSON.stringify(target)) : null;
      if (!this.fontPicker) {
        const Picker = typeof window !== 'undefined' ? window.HandwritingFontPicker : null;
        if (!Picker) return null;
        this.fontPicker = new Picker.HandwritingFontPicker(this, {
          onApply: (style, targetId) => {
            if (!targetId) return;
            this.updateHandwriting(targetId, style);
          }
        });
      }
      this.fontPicker.open(id);
      return this.fontPicker;
    }

    closeFontPicker() {
      if (this.fontPicker) this.fontPicker.close();
    }

    /** One undo entry for a whole live-picker session. */
    commitHandwritingStyle(id) {
      const obj = this.getHandwriting(id);
      const before = this.hwPickerSnapshot;
      this.hwPickerSnapshot = null;
      if (!obj || !before || before.id !== id) return;
      const after = JSON.parse(JSON.stringify(obj));
      if (JSON.stringify(before) === JSON.stringify(after)) return;
      this.pushHandwritingHistory(id, before, after);
      this._markDirty();
    }

    /** Show/hide every handwriting object without deleting anything. */
    setHandwritingVisible(visible) {
      this.handwritingVisible = Boolean(visible);
      this.renderHandwriting();
      return this.handwritingVisible;
    }

    /** Restyle every selected handwriting object at once. */
    applyHandwritingStyleToSelection(style) {
      const targets = this.getSelectedObjects().filter((a) => a.type === 'handwriting');
      if (!targets.length) return 0;
      for (const obj of targets) this.updateHandwriting(obj.id, style, { history: false });
      if (targets.length) this._markDirty();
      return targets.length;
    }

    // -------------------------------------------------------------------------
    // Text Annotation Creation & Editing
    // -------------------------------------------------------------------------

    _createTextAnnotation(normX, normY, pageNum, pageIndex) {
      const width = 0.26;
      const anno = M.createAnnotation({
        type: 'text',
        documentId: this.bookId,
        page: pageNum,
        x: M.clamp(normX, 0, 1 - width),
        y: M.clamp(normY, 0, 0.95),
        width,
        height: 0.05,
        color: this.color,
        opacity: this.opacity,
        zIndex: M.nextZIndex(this.annotations, pageNum),
        data: { text: '', fontSize: 16 }
      });
      this._openTextEditor(anno, pageIndex != null ? pageIndex : this._indexForPage(pageNum), { isNew: true });
    }

    /**
     * In-place text editing: a textarea is laid over the exact page-space box
     * the text occupies, so what is typed sits where it will be painted and no
     * modal dialog interrupts the page.
     */
    _openTextEditor(anno, pageIndex, options = {}) {
      if (!anno) return null;
      const page = this.pageEls[pageIndex];
      if (!page) return null;
      if (this._textEditor) this._textEditor.commit();

      const rect = page.getBoundingClientRect();
      const scale = rect.width > 0 ? rect.width / 800 : 1;
      const ta = document.createElement('textarea');
      ta.className = 'an-text-editor';
      ta.value = (anno.data && anno.data.text) || '';
      ta.spellcheck = false;
      ta.setAttribute('aria-label', 'Annotation text');
      Object.assign(ta.style, {
        position: 'absolute',
        left: `${anno.x * 100}%`,
        top: `${anno.y * 100}%`,
        width: `${Math.max(8, anno.width * 100)}%`,
        minHeight: `${Math.max(20, (anno.data?.fontSize || 16) * 1.5 * scale)}px`,
        fontSize: `${Math.max(11, (anno.data?.fontSize || 16) * scale)}px`,
        lineHeight: '1.35',
        color: anno.color || '#1c1c1e',
        background: 'rgba(255,255,255,.82)',
        border: '1px dashed rgba(0,122,255,.9)',
        borderRadius: '4px',
        padding: '2px 4px',
        resize: 'none',
        overflow: 'hidden',
        zIndex: '9',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
      });

      page.appendChild(ta);
      const settle = () => {
        if (!this._textEditor || this._textEditor.el !== ta) return false;
        this._textEditor = null;
        if (ta.parentNode) ta.parentNode.removeChild(ta);
        return true;
      };

      this._textEditor = {
        el: ta,
        commit: () => {
          if (!this._textEditor || this._textEditor.el !== ta) return;
          const text = ta.value;
          const measured = ta.scrollHeight;
          settle();

          if (options.isNew) {
            if (!text.trim()) {
              this.renderPage(pageIndex);
              return;
            }
            anno.data = anno.data || {};
            anno.data.text = text;
            anno.height = Math.min(0.9, Math.max(0.03, measured / Math.max(rect.height, 1)));
            this._commitAdd(anno);
            this.selectObject(anno.id);
            return;
          }

          if (!text.trim()) {
            const previous = new Set(this.selectedIds);
            this.selectedIds = new Set([anno.id]);
            this.deleteSelected();
            this.selectedIds = previous;
            this._notifySelection();
            return;
          }
          if (text === (anno.data?.text || '')) {
            this.renderPage(pageIndex);
            return;
          }
          this.patchObject(
            anno.id,
            { data: { text }, height: Math.min(0.9, Math.max(0.03, measured / Math.max(rect.height, 1))) },
            { coalesceKey: `text:${anno.id}` }
          );
        },
        cancel: () => {
          if (!settle()) return;
          this.renderPage(pageIndex);
        }
      };

      const stop = (ev) => ev.stopPropagation();
      ta.addEventListener('pointerdown', stop);
      ta.addEventListener('mousedown', stop);
      ta.addEventListener('click', stop);
      ta.addEventListener('dblclick', stop);
      ta.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Escape') {
          ev.preventDefault();
          if (this._textEditor) this._textEditor.cancel();
        } else if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
          ev.preventDefault();
          if (this._textEditor) this._textEditor.commit();
        }
      });
      ta.addEventListener('blur', () => {
        if (this._textEditor) this._textEditor.commit();
      });

      const autosize = () => {
        ta.style.height = 'auto';
        ta.style.height = `${ta.scrollHeight}px`;
      };
      ta.addEventListener('input', autosize);

      requestAnimationFrame(() => {
        autosize();
        ta.focus();
        if (options.isNew) ta.setSelectionRange(0, 0);
        else ta.select();
      });
      return ta;
    }

    _createStickyAnnotation(normX, normY, pageNum) {
      const note = M.createStickyNote({
        documentId: this.bookId,
        page: pageNum,
        x: normX,
        y: normY,
        width: M.NOTE_DEFAULTS.width,
        height: M.NOTE_DEFAULTS.height,
        color: this.color
      });

      this._commitAdd(note);
      this.activePage = pageNum - 1;
      this.selectObject(note.id);
      this._notifyNotes();

      // Creation flow: the note is born in editing mode with the caret in it.
      // The sticky tool hands back to Select so the next click moves the note
      // instead of spawning another one.
      this.setTool('select');
      if (this.notes) {
        requestAnimationFrame(() => this.notes.beginEdit(note.id));
      }
      return note;
    }

    _promptEditSticky(anno) {
      if (!anno) return;
      if (this.notes) {
        this.selectObject(anno.id);
        this.notes.beginEdit(anno.id);
      }
    }

    // -------------------------------------------------------------------------
    // Sticky Note Operations (Phase 2)
    // -------------------------------------------------------------------------

    getStickyNotes(page) {
      const all = this.annotations.filter((a) => a.type === 'sticky');
      const filtered = page == null ? all : all.filter((a) => a.page === Number(page));
      return filtered
        .slice()
        .sort((a, b) => (a.page !== b.page ? a.page - b.page : a.y - b.y));
    }

    getStickyNote(id) {
      return this.annotations.find((a) => a.type === 'sticky' && a.id === id) || null;
    }

    createStickyNote(page, x, y) {
      const p = Math.max(1, Math.min(parseInt(page, 10) || 1, this.pageEls.length || 1));
      return this._createStickyAnnotation(Number(x) || 0.1, Number(y) || 0.1, p);
    }

    /**
     * Single mutation path for note text, colour, geometry, flags. `history:
     * false` is used by the typing debounce so one focus session produces one
     * undo entry; an explicit `snapshot` supplies the pre-edit state.
     */
    updateStickyNote(id, patch, options = {}) {
      const note = this.getStickyNote(id);
      if (!note || !patch) return null;
      const before = options.snapshot
        ? JSON.parse(JSON.stringify(options.snapshot))
        : JSON.parse(JSON.stringify(note));

      if ('text' in patch) M.setNoteText(note, patch.text);
      if ('collapsed' in patch) M.setNoteCollapsed(note, patch.collapsed);
      if ('hidden' in patch) M.setNoteHidden(note, patch.hidden);
      if ('locked' in patch) note.locked = Boolean(patch.locked);
      if ('color' in patch) {
        const palette = M.noteColor(patch.color);
        note.color = palette.value;
        note.data = note.data || {};
        note.data.paletteId = palette.id;
      }
      if ('x' in patch || 'y' in patch || 'width' in patch || 'height' in patch) {
        const box = M.clampNoteGeometry(
          'x' in patch ? patch.x : note.x,
          'y' in patch ? patch.y : note.y,
          'width' in patch ? patch.width : note.width,
          'height' in patch ? patch.height : note.height
        );
        note.x = box.x;
        note.y = box.y;
        note.width = box.width;
        note.height = box.height;
      }

      note.updatedAt = Date.now();
      this.renderStickies();
      if (this.selectedIds.has(id)) this.renderPage(note.page - 1);

      if (options.history !== false) {
        this.pushNoteHistory(id, before, note);
      }
      if (options.markDirty !== false) this._markDirty();
      if (options.silent !== true) this._notifyNotes();
      return note;
    }

    pushNoteHistory(id, before, after) {
      if (!before || !after) return;
      const undo = () => {
        this._restoreNote(before);
        this._afterNoteHistory(before);
      };
      const redo = () => {
        this._restoreNote(after);
        this._afterNoteHistory(after);
      };
      this.history.push({ undo, redo });
    }

    _restoreNote(snapshot) {
      if (!snapshot || !snapshot.id) return;
      const clone = JSON.parse(JSON.stringify(snapshot));
      const idx = this.annotations.findIndex((a) => a.id === clone.id);
      if (idx >= 0) this.annotations[idx] = clone;
      else this.annotations.push(clone);
      if (this.notes) this.notes.sync();
    }

    _afterNoteHistory(snapshot) {
      if (snapshot && snapshot.page) this.renderPage(snapshot.page - 1);
      this.renderStickies();
      this._markDirty();
      this._notifyNotes();
    }

    deleteStickyNote(id) {
      const idx = this.annotations.findIndex((a) => a.type === 'sticky' && a.id === id);
      if (idx < 0) return false;
      const removed = JSON.parse(JSON.stringify(this.annotations[idx]));
      const at = idx;
      this.annotations.splice(idx, 1);
      this.selectedIds.delete(id);

      this.history.push({
        undo: () => {
          this.annotations.splice(Math.min(at, this.annotations.length), 0, removed);
          this.renderAll();
          this._markDirty();
          this._notifyNotes();
        },
        redo: () => {
          const i = this.annotations.findIndex((a) => a.id === removed.id);
          if (i >= 0) this.annotations.splice(i, 1);
          this.renderAll();
          this._markDirty();
          this._notifyNotes();
        }
      });

      this.renderPage(removed.page - 1);
      this.renderStickies();
      this._notifySelection();
      this._markDirty();
      this._notifyNotes();
      return true;
    }

    duplicateStickyNote(id) {
      const note = this.getStickyNote(id);
      if (!note) return null;
      const copy = M.duplicateNote(note);
      this._commitAdd(copy);
      this.selectObject(copy.id);
      this._notifyNotes();
      if (this.notes) this.notes.flash(copy.id);
      return copy;
    }

    setNoteHidden(id, hidden) {
      const note = this.getStickyNote(id);
      if (!note) return null;
      return this.updateStickyNote(id, { hidden });
    }

    /** Overview panel navigation: reveal, expand, select, optional page jump. */
    revealStickyNote(id, options = {}) {
      const note = this.getStickyNote(id);
      if (!note) return null;
      if (note.hidden) this.setNoteHidden(id, false);
      if (note.collapsed) this.updateStickyNote(id, { collapsed: false });
      this.activePage = note.page - 1;
      this.selectObject(id);
      this.renderStickies();

      if (options.navigate && this.onNavigate) this.onNavigate(note.page);
      if (this.notes) this.notes.reveal(id);
      return note;
    }

    /** Master annotation visibility: nothing is deleted, only not painted. */
    setAnnotationsVisible(visible) {
      this.annotationsVisible = Boolean(visible);
      this._applyVisibility();
      return this.annotationsVisible;
    }

    setNotesVisible(visible) {
      this.notesVisible = Boolean(visible);
      this._applyVisibility();
      return this.notesVisible;
    }

    toggleAnnotationsVisible() {
      return this.setAnnotationsVisible(!this.annotationsVisible);
    }

    _applyVisibility() {
      for (const cvs of this.overlays) {
        if (!cvs) continue;
        cvs.hidden = !this.annotationsVisible;
        cvs.style.pointerEvents = this.annotationsVisible ? '' : 'none';
      }
      for (const holder of this.stickyEls) {
        if (holder) holder.classList.toggle('is-hidden', !this.notesVisible || !this.annotationsVisible);
      }
      this.renderStickies();
      this._notifyNotes();
    }

    _notifyNotes() {
      if (this.onNotesChanged) this.onNotesChanged(this.getStickyNotes());
    }

    _onDoubleClick(e, pageIndex) {
      if (!this.active) return;
      const page = this.pageEls[pageIndex];
      if (!page) return;
      const rect = page.getBoundingClientRect();
      const pos = M.toPagePos(e.clientX, e.clientY, rect);
      const pageNum = this.pageNumByIdx[pageIndex] != null ? this.pageNumByIdx[pageIndex] : pageIndex + 1;
      const shapesById = this._shapesById(pageNum);
      const tol = this._pointerTolerance(pageIndex);

      const objects = M.sortForRender(this.annotations.filter((a) => a.page === pageNum), this.layerState);
      for (let i = objects.length - 1; i >= 0; i--) {
        const a = objects[i];
        if (this.isObjectLocked(a)) continue;
        if (!M.hitTestAnnotation(a, pos.x, pos.y, tol, { shapesById })) continue;
        if (a.type === 'text') {
          this.selectObject(a.id);
          this._openTextEditor(a, pageIndex, { isNew: false });
          return;
        }
        if (a.type === 'sticky' && this.notes) {
          this.selectObject(a.id);
          if (this.notes.beginEdit) this.notes.beginEdit(a.id);
          else if (this.notes.focus) this.notes.focus(a.id);
          return;
        }
        if (a.type === 'handwriting' && this.hw) {
          this.selectObject(a.id);
          this.hw.beginEdit(a.id);
          return;
        }
        return;
      }
    }

    // -------------------------------------------------------------------------
    // Object Operations: Add, Delete, Duplicate, Lock, Undo, Redo
    // -------------------------------------------------------------------------

    _commitAdd(anno) {
      if (!anno) return null;
      if (!anno.zIndex) anno.zIndex = M.nextZIndex(this.annotations, anno.page);
      if (!anno.layerId) anno.layerId = M.layerForType(anno.type);
      const snapshot = JSON.parse(JSON.stringify(anno));
      this.annotations.push(anno);
      this.history.push({
        undo: () => {
          const idx = this.annotations.findIndex((x) => x.id === anno.id);
          if (idx >= 0) this.annotations.splice(idx, 1);
          this.selectedIds.delete(anno.id);
          this.renderAll();
          this._markDirty();
          this._notifyNotes();
        },
        redo: () => {
          this.annotations.push(JSON.parse(JSON.stringify(snapshot)));
          this.renderAll();
          this._markDirty();
          this._notifyNotes();
        }
      });
      this.renderPage(this._indexForPage(anno.page));
      this.renderStickies();
      this._markDirty();
      this._notifyNotes();
      return anno;
    }

    deleteSelected() {
      const toDelete = this.getSelectedObjects().filter((a) => !this.isObjectLocked(a));
      if (toDelete.length === 0) return false;

      const deletedSnapshots = toDelete.map((a) => ({
        index: this.annotations.indexOf(a),
        item: JSON.parse(JSON.stringify(a))
      }));

      for (const d of deletedSnapshots) {
        const idx = this.annotations.findIndex((x) => x.id === d.item.id);
        if (idx >= 0) this.annotations.splice(idx, 1);
        this.selectedIds.delete(d.item.id);
      }

      this.history.push({
        undo: () => {
          for (const d of deletedSnapshots) {
            this.annotations.splice(d.index, 0, d.item);
          }
          this.renderAll();
          this._markDirty();
        },
        redo: () => {
          for (const d of deletedSnapshots) {
            const idx = this.annotations.findIndex((x) => x.id === d.item.id);
            if (idx >= 0) this.annotations.splice(idx, 1);
          }
          this.renderAll();
          this._markDirty();
        }
      });

      this._notifySelection();
      this.renderAll();
      this._markDirty();
      this._notifyNotes();
      return true;
    }

    duplicateSelected() {
      const selected = this.getSelectedObjects();
      if (selected.length === 0) return [];

      const duplicates = [];
      for (const a of selected) {
        const dup = JSON.parse(JSON.stringify(a));
        dup.id = M.genId('an_');
        dup.locked = false;
        dup.groupId = null;
        dup.zIndex = M.nextZIndex(this.annotations.concat(duplicates), dup.page);
        // Keep the copy on the page: never push an object's box off the edge.
        const dx = Math.min(0.02, Math.max(0, 1 - dup.width - dup.x));
        const dy = Math.min(0.02, Math.max(0, 1 - dup.height - dup.y));
        dup.x = M.clamp(dup.x + dx, 0, 1 - dup.width);
        dup.y = M.clamp(dup.y + dy, 0, 1 - dup.height);
        dup.createdAt = Date.now();
        dup.updatedAt = Date.now();

        if (dup.type === 'freehand' || dup.type === 'arrow') {
          M.translateObjectGeometry(dup, dx, dy);
        } else if (dup.data?.arrowStart) {
          M.translateObjectGeometry(dup, dx, dy);
        }
        // A duplicated handwriting object gets its own variation seed, so two
        // copies never share one hand-drawn rhythm.
        if (dup.type === 'handwriting' && dup.data) {
          dup.data.seed = M.hwSeed();
        }
        duplicates.push(dup);
      }

      this.annotations.push(...duplicates);
      this.selectedIds.clear();
      duplicates.forEach((d) => this.selectedIds.add(d.id));

      this.history.push({
        undo: () => {
          for (const d of duplicates) {
            const idx = this.annotations.findIndex((x) => x.id === d.id);
            if (idx >= 0) this.annotations.splice(idx, 1);
          }
          this.selectedIds.clear();
          this.renderAll();
          this._markDirty();
        },
        redo: () => {
          this.annotations.push(...duplicates);
          this.selectedIds.clear();
          duplicates.forEach((d) => this.selectedIds.add(d.id));
          this.renderAll();
          this._markDirty();
        }
      });

      this._notifySelection();
      this.renderAll();
      this._markDirty();
    }

    toggleLockSelected() {
      const selected = this.getSelectedObjects();
      if (selected.length === 0) return;
      const allLocked = selected.every((a) => a.locked);
      selected.forEach((a) => {
        a.locked = !allLocked;
        a.updatedAt = Date.now();
      });
      this.renderAll();
      this._markDirty();
    }

    undo() {
      if (this.history.undo()) {
        this.renderAll();
        this._markDirty();
        return true;
      }
      return false;
    }

    redo() {
      if (this.history.redo()) {
        this.renderAll();
        this._markDirty();
        return true;
      }
      return false;
    }

    // -------------------------------------------------------------------------
    // Keyboard Shortcuts
    // -------------------------------------------------------------------------

    _handleKeyDown(e) {
      // The engine owns the keyboard only while the studio is armed. Consuming
      // ⌘Z in reading mode would break the rest of the application.
      if (!this.active) return;

      const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
      if (activeTag === 'input' || activeTag === 'textarea' || document.activeElement?.isContentEditable) return;

      const meta = e.metaKey || e.ctrlKey;
      const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';

      if (e.key === 'Escape') {
        e.preventDefault();
        if (this.tool !== 'select') {
          this.setTool('select');
        } else if (this.onRequestClose) {
          this.onRequestClose();
        }
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (this.selectedIds.size > 0) {
          e.preventDefault();
          this.deleteSelected();
        }
        return;
      }

      if (!meta && this.selectedIds.size > 0 && e.key.startsWith('Arrow')) {
        // Arrow keys nudge the selection by 0.2% of the page, or 2% with shift.
        e.preventDefault();
        const step = e.shiftKey ? 0.02 : 0.002;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        const moving = this.getSelectedObjects().filter((a) => !this.isObjectLocked(a));
        const before = moving.map((a) => JSON.parse(JSON.stringify(a)));
        moving.forEach((a) => M.translateObjectGeometry(a, dx, dy));
        this._pushSnapshotHistory(before, moving.map((a) => JSON.parse(JSON.stringify(a))));
        return;
      }

      if (meta && key === 'l') {
        if (this.selectedIds.size > 0) {
          e.preventDefault();
          this.toggleLockSelected();
        }
      } else if (meta && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
      } else if (meta && key === 'y') {
        e.preventDefault();
        this.redo();
      } else if (meta && key === 'a') {
        if (this.tool === 'select') {
          e.preventDefault();
          this.selectAll();
        }
      } else if (meta && key === 'd' && e.altKey) {
        // ⌘D alone belongs to the application menu.
        if (this.selectedIds.size > 0) {
          e.preventDefault();
          this.duplicateSelected();
        }
      } else if (e.key === ']' && this.selectedIds.size > 0) {
        e.preventDefault();
        if (meta) this.bringToFront();
        else this.bringForward();
      } else if (e.key === '[' && this.selectedIds.size > 0) {
        e.preventDefault();
        if (meta) this.sendToBack();
        else this.sendBackward();
      }
    }

    _markDirty() {
      if (this.onDirty) this.onDirty(this.annotations);
    }

    // -------------------------------------------------------------------------
    // Note persistence helpers (used by the toolbar, panel and keyboard)
    // -------------------------------------------------------------------------

    /** Flush an in-flight text edit before saving or switching documents. */
    commitNoteEditing() {
      if (this._textEditor && this._textEditor.el) this._textEditor.commit();
      if (this.notes) {
        if (this.notes.commitActiveEdit) this.notes.commitActiveEdit();
        else if (this.notes.commit) this.notes.commit();
      }
    }

    // Thin aliases so the note layer can drive the engine without reaching
    // into its internals. Each funnels through the same undoable patch path.
    setNoteColor(id, color) {
      return this.updateStickyNote(id, { color });
    }

    setNoteCollapsed(id, collapsed) {
      return this.updateStickyNote(id, { collapsed });
    }

    setNoteLocked(id, locked) {
      return this.updateStickyNote(id, { locked });
    }

    noteTextChanged(id, text) {
      return this.updateStickyNote(id, { text }, { history: false, coalesceKey: `note:${id}` });
    }

    commitNoteText(id) {
      return this.updateStickyNote(id, {}, { history: true });
    }

    noteMoved(id, box) {
      return this.updateStickyNote(id, box || {});
    }

    noteResized(id, box) {
      return this.updateStickyNote(id, box || {});
    }

    clearHistoryForTest() {
      this.history.clear();
    }
  }

  const api = {
    AnnotationEngine
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.AnnotationEngine = api;
  }
})();
