// renderer/annotate.js — Flipbook CAP Drawing & Diagram Annotation Engine
//
// The bridge between the PDF viewer and the annotation core
// (renderer/annotate/{model,renderer,engine,toolbar}.js).
//
// Responsibilities, and nothing else:
//   * one AnnotationEngine per reader pane, so split view can hold two
//     documents at once and neither bleeds into the other;
//   * load/save of the per-book sidecar through window.flipbook.annotations;
//   * debounced, serialised persistence with a per-book write queue;
//   * the public window.Annotations surface the reader, the menus and the
//     keyboard use.
//
// Every coordinate the engine stores is normalized page space, so nothing here
// ever sees a pixel value.
(() => {
  'use strict';

  const SCHEMA_VERSION = 2;
  const SAVE_DEBOUNCE_MS = 450;

  /** paneIndex -> { engine, bookId, pageEls, dirty, saveTimer } */
  const panes = new Map();
  /** bookId -> promise chain, so two panes on one book cannot interleave. */
  const saveQueues = new Map();

  let focusedPane = 0;
  let toolbar = null;
  let toolbarHost = null;

  // ---------------------------------------------------------------------------
  // Per-pane records
  // ---------------------------------------------------------------------------

  function createEngine(paneIndex) {
    const engine = new window.AnnotationEngine.AnnotationEngine({
      onDirty: () => markDirty(paneIndex),
      onSelectionChange: () => undefined,
      onToolChange: (tool) => {
        if (window.Annotations && typeof window.Annotations.onToolChange === 'function') {
          window.Annotations.onToolChange(tool);
        }
      },
      onRequestClose: () => {
        const record = panes.get(focusedPane);
        if (record && record.engine) record.engine.setTool('select');
      },
      onHistoryChange: (state) => {
        if (window.Annotations && typeof window.Annotations.onHistoryChange === 'function') {
          window.Annotations.onHistoryChange(state);
        }
      }
    });
    return engine;
  }

  function recordFor(paneIndex) {
    let record = panes.get(paneIndex);
    if (!record) {
      record = { engine: createEngine(paneIndex), bookId: null, pageEls: [], dirty: false, saveTimer: null, controller: null };
      panes.set(paneIndex, record);
      mountLayerStudio(record, paneIndex);
    }
    return record;
  }

  /**
   * The layer panel and the annotation overview are optional modules. They are
   * mounted per pane so a split view can manage each document separately, and
   * they are simply absent when their script was not loaded.
   */
  function mountLayerStudio(record, paneIndex) {
    const studio = window.CAPPhase3;
    if (!studio || typeof studio.mount !== 'function') return;
    try {
      record.controller = studio.mount(record.engine, {
        paneIndex,
        host: document.getElementById('reader') || document.body,
        isActive: () => paneIndex === focusedPane && Boolean(toolbar && toolbar.isOpen),
        onJump: (page) => {
          if (!window.Reader) return;
          if (typeof window.Reader.focusPane === 'function' && window.Reader.focusedPane !== paneIndex) {
            window.Reader.focusPane(paneIndex);
          }
          if (typeof window.Reader.goToPageNumber === 'function') window.Reader.goToPageNumber(page);
        },
        anchor: () => ({ page: (record.engine.activePage >= 0 ? record.engine.activePage : 0) + 1, y: 0 }),
        onLayerChange: () => markDirty(paneIndex)
      });
    } catch (err) {
      console.warn('Layer studio unavailable:', err);
      record.controller = null;
    }
  }

  function unmountLayerStudio(record) {
    if (!record || !record.controller) return;
    try {
      if (typeof record.controller.destroy === 'function') record.controller.destroy();
    } catch (_) {
      /* teardown must never take the reader down with it */
    }
    record.controller = null;
  }

  function focusedRecord() {
    return panes.get(focusedPane) || null;
  }

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------

  /** Serialises every write to the same book behind the previous one. */
  function enqueueSave(bookId, payload) {
    const key = String(bookId);
    const previous = saveQueues.get(key) || Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        if (!window.flipbook?.annotations?.save) return;
        await window.flipbook.annotations.save(bookId, payload);
      });
    saveQueues.set(key, next);
    return next;
  }

  function envelopeFor(record) {
    return {
      schemaVersion: SCHEMA_VERSION,
      documentId: record.bookId,
      annotations: record.engine.annotations,
      layers: record.engine.layerState
    };
  }

  function markDirty(paneIndex) {
    const record = panes.get(paneIndex);
    if (!record || record.bookId == null) return;
    record.dirty = true;
    if (window.TabManager && window.TabManager.markUnsaved) {
      window.TabManager.markUnsaved(record.bookId, true);
    }
    clearTimeout(record.saveTimer);
    record.saveTimer = setTimeout(() => {
      void flushPane(paneIndex, { announce: true });
    }, SAVE_DEBOUNCE_MS);
  }

  async function flushPane(paneIndex, options = {}) {
    const record = panes.get(paneIndex);
    if (!record || !record.dirty || record.bookId == null) return true;
    record.dirty = false;
    clearTimeout(record.saveTimer);
    record.saveTimer = null;

    try {
      await enqueueSave(record.bookId, envelopeFor(record));
      if (window.TabManager && window.TabManager.markUnsaved) {
        window.TabManager.markUnsaved(record.bookId, false);
      }
      if (options.announce && typeof window.showToast === 'function') {
        window.showToast('Annotations saved');
      }
      return true;
    } catch (err) {
      record.dirty = true;
      if (window.TabManager && window.TabManager.markUnsaved) {
        window.TabManager.markUnsaved(record.bookId, true);
      }
      if (typeof window.showToast === 'function') window.showToast('Could not save annotations');
      console.error('Failed to save annotations:', err);
      return false;
    }
  }

  async function flushAll() {
    const results = [];
    for (const paneIndex of panes.keys()) results.push(await flushPane(paneIndex));
    return results.every(Boolean);
  }

  function unwrap(payload) {
    if (Array.isArray(payload)) return { annotations: payload, layers: null };
    if (payload && typeof payload === 'object') {
      return {
        annotations: Array.isArray(payload.annotations) ? payload.annotations : [],
        layers: payload.layers && typeof payload.layers === 'object' ? payload.layers : null
      };
    }
    return { annotations: [], layers: null };
  }

  function applyLayers(engine, layers) {
    if (!layers) return;
    for (const [id, state] of Object.entries(layers)) {
      const target = engine.layerState[id];
      if (!target || !state || typeof state !== 'object') continue;
      if ('visible' in state) target.visible = Boolean(state.visible);
      if ('locked' in state) target.locked = Boolean(state.locked);
      if ('order' in state) target.order = Number(state.order) || target.order;
    }
  }

  // ---------------------------------------------------------------------------
  // Toolbar
  // ---------------------------------------------------------------------------

  function ensureToolbar() {
    if (!window.CapToolbar) return null;
    if (!toolbar) {
      toolbarHost = document.getElementById('reader') || document.body;
      toolbar = new window.CapToolbar.CapToolbar(focusedEngine(), toolbarHost);
    }
    return toolbar;
  }

  function focusedEngine() {
    const record = focusedRecord();
    if (record) return record.engine;
    // The toolbar must exist before any document is open; give it a detached
    // engine rather than a null one so its controls are never dead.
    const scratch = createEngine(-1);
    panes.set(-1, { engine: scratch, bookId: null, pageEls: [], dirty: false, saveTimer: null });
    return scratch;
  }

  /** Points the single toolbar at whichever pane has focus. */
  function bindToolbarToFocus() {
    if (!toolbar) return;
    const record = focusedRecord();
    if (!record) return;
    if (toolbar.engine === record.engine) return;
    toolbar.engine = record.engine;
    if (typeof toolbar.setEngine === 'function') toolbar.setEngine(record.engine);
    if (toolbar.isOpen) record.engine.setActive(true);
  }

  // ---------------------------------------------------------------------------
  // Public surface
  // ---------------------------------------------------------------------------

  const Annotations = {
    get engine() {
      // The toolbar can be opened before any document is: fall back to the
      // detached scratch engine so every caller always gets an engine object.
      const record = focusedRecord() || panes.get(-1) || null;
      return record ? record.engine : null;
    },

    get toolbar() {
      return toolbar;
    },

    get focusedPane() {
      return focusedPane;
    },

    /** Optional hooks the reader can install to mirror tool/history state. */
    onToolChange: null,
    onHistoryChange: null,

    // ---- lifecycle ---------------------------------------------------------

    openPane(paneIndex, bookId, pageEls) {
      if (bookId == null) return null;
      const index = Number.isInteger(paneIndex) ? paneIndex : 0;
      zoomedIndex = index;
      const record = recordFor(index);
      const sameDocument = String(record.bookId) === String(bookId);
      const samePages = record.engine.pageEls === pageEls;

      if (sameDocument && samePages && record.engine.bookId != null) {
        record.engine.align();
        return record;
      }

      void flushPane(index);
      record.bookId = bookId;
      record.pageEls = pageEls || [];
      record.dirty = false;

      const attach = (saved) => {
        const { annotations, layers } = unwrap(saved);
        applyLayers(record.engine, layers);
        record.engine.attach(bookId, record.pageEls, annotations);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => record.engine.align());
        });
      };

      if (window.flipbook?.annotations?.load) {
        window.flipbook.annotations
          .load(bookId)
          .then(attach)
          .catch((err) => {
            console.warn('Could not load annotations:', err);
            attach([]);
          });
      } else {
        attach([]);
      }
      return record;
    },

    /** Backwards-compatible single-pane open. */
    open(bookId, pageEls) {
      return Annotations.openPane(focusedPane, bookId, pageEls);
    },

    focusPane(paneIndex) {
      const index = Number.isInteger(paneIndex) ? paneIndex : focusedPane;
      if (index === focusedPane) {
        bindToolbarToFocus();
        return;
      }
      const previous = panes.get(focusedPane);
      if (previous && previous.engine) previous.engine.setActive(false);
      focusedPane = index;
      bindToolbarToFocus();
      const record = panes.get(index);
      if (record) record.engine.align();
    },

    closePane(paneIndex) {
      const index = Number.isInteger(paneIndex) ? paneIndex : focusedPane;
      const record = panes.get(index);
      if (!record) return;
      void flushPane(index);
      unmountLayerStudio(record);
      record.engine.detach();
      record.bookId = null;
      record.pageEls = [];
      record.dirty = false;
      if (index === focusedPane && toolbar) toolbar.close();
    },

    closeAll() {
      for (const index of Array.from(panes.keys())) {
        if (index === -1) continue;
        Annotations.closePane(index);
      }
      if (toolbar) toolbar.close();
    },

    align() {
      for (const record of panes.values()) {
        if (record.bookId != null) record.engine.align();
      }
    },

    // ---- tools -------------------------------------------------------------

    setMode(mode) {
      const tb = ensureToolbar();
      if (!mode) {
        if (tb) tb.close();
        return;
      }
      const toolMap = {
        highlight: 'highlighter',
        underline: 'pen',
        freehand: 'pen',
        draw: 'pen',
        sticky: 'sticky',
        text: 'text',
        select: 'select'
      };
      const engine = focusedEngine();
      engine.setActive(true);
      if (tb) {
        tb.open();
        tb.setTool(toolMap[mode] || mode);
      } else {
        engine.setTool(toolMap[mode] || mode);
      }
    },

    toggleCap() {
      const tb = ensureToolbar();
      const engine = focusedEngine();
      if (!tb) {
        const armed = !engine.active;
        engine.setActive(armed);
        engine.setTool(armed ? engine.tool || 'pen' : 'select');
        return armed;
      }
      if (tb.isOpen) {
        tb.close();
        engine.setActive(false);
      } else {
        engine.setActive(true);
        tb.open();
      }
      return tb.isOpen;
    },

    setTool(tool) {
      const tb = ensureToolbar();
      const engine = focusedEngine();
      engine.setActive(true);
      if (tb) {
        tb.open();
        tb.setTool(tool);
      } else {
        engine.setTool(tool);
      }
    },

    // ---- object operations -------------------------------------------------

    undo() {
      const engine = focusedEngine();
      return engine.undo();
    },

    redo() {
      const engine = focusedEngine();
      return engine.redo();
    },

    deleteSelected() {
      return focusedEngine().deleteSelected();
    },

    duplicateSelected() {
      return focusedEngine().duplicateSelected();
    },

    lockSelected() {
      return focusedEngine().toggleLockSelected();
    },

    selectAll() {
      return focusedEngine().selectAll();
    },

    // ---- handwriting (Feature 1) -------------------------------------------

    /** Arm the ✍ tool. With a pane focused, this also opens CAP on it. */
    handwriting() {
      this.setTool('handwriting');
      return true;
    },

    /** Place a handwriting object at a normalized page point (0..1, 0..1). */
    write(page, x, y, overrides) {
      const engine = focusedEngine();
      return engine.createHandwritingAt(page, x, y, overrides || {});
    },

    fonts() {
      return window.HandwritingFonts ? window.HandwritingFonts.catalog() : null;
    },

    fontPicker() {
      return focusedEngine().openFontPicker();
    },

    getHandwriting(id) {
      return focusedEngine().getHandwriting(id);
    },

    /**
     * Flatten the focused book's annotations into a copy of its PDF. The main
     * process owns the save dialog and the pdf-lib work; this side only has to
     * hand over the envelope and report what came back.
     */
    async exportPdf() {
      const record = focusedRecord();
      if (!record || record.bookId == null) return { ok: false, error: 'Open a document first.' };
      if (!window.flipbook || !window.flipbook.annotations || !window.flipbook.annotations.exportPdf) {
        return { ok: false, error: 'Export is not available in this build.' };
      }
      const list = focusedEngine().annotations.map((a) => JSON.parse(JSON.stringify(a)));
      try {
        return await window.flipbook.annotations.exportPdf(record.bookId, list);
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    },

    updateHandwriting(id, patch, options) {
      return focusedEngine().updateHandwriting(id, patch, options);
    },

    // ---- reading-mode entry points ----------------------------------------

    exit() {
      if (toolbar) toolbar.close();
      const engine = focusedEngine();
      engine.setActive(false);
      engine.setTool('select');
      void flushAll();
    },

    close() {
      void flushAll();
      if (toolbar) toolbar.close();
      const record = focusedRecord();
      if (record) record.engine.detach();
      if (record) {
        record.bookId = null;
        record.pageEls = [];
        record.dirty = false;
      }
    },

    // ---- persistence -------------------------------------------------------

    flush: flushAll,

    isDirty() {
      for (const record of panes.values()) if (record.dirty) return true;
      return false;
    },

    serialize() {
      const record = focusedRecord();
      return record ? envelopeFor(record) : { schemaVersion: SCHEMA_VERSION, annotations: [] };
    }
  };

  // The focused pane is also the one the reader zooms, so track it once here.
  let zoomedIndex = 0;

  // A page hide cannot await an async IPC round-trip, but firing it still beats
  // losing a stroke that was made inside the debounce window.
  const flushNow = () => {
    for (const record of panes.values()) {
      if (!record.dirty || record.bookId == null) continue;
      clearTimeout(record.saveTimer);
      record.saveTimer = null;
      try {
        if (window.flipbook?.annotations?.save) {
          window.flipbook.annotations.save(record.bookId, envelopeFor(record));
          record.dirty = false;
        }
      } catch (_) {
        /* nothing further can be done during teardown */
      }
    }
  };
  window.addEventListener('pagehide', flushNow);
  window.addEventListener('beforeunload', flushNow);

  window.Annotations = Annotations;
})();
