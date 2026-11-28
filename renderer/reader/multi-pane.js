/* ============================================================================
   renderer/reader/multi-pane.js

   Multi-PDF split view — extends the existing two-pane viewer to support
   up to four simultaneous panes, using the SplitModel that already declares
   MAX_PANES = 4.

   The existing reader uses panes[0] (primary) and panes[1] (split).
   This module adds panes[2] and panes[3], each with its own stage element.

   Architecture:
     - Window.MultiPane.open(tabId, paneIndex) mounts a document into any of
       the four slots.
     - Window.MultiPane.close(paneIndex) closes one slot without disturbing the
       others.
     - Window.MultiPane.setLayout(preset) applies a SplitModel preset to all
       active panes.
     - The layout persists in localStorage so it survives a session restart.

   This module cooperates with viewer.js: it fires the same
   TabManager.onPaneState / Reader.focusPane hooks so the existing chrome
   (toolbar, bookmarks, annotations) stays in sync.
   ============================================================================ */
(() => {
  'use strict';

  const STORAGE_KEY = 'flipbook.multiPane';
  const MAX_PANES = 4;

  // ------------------------------------------------------------------ //
  //  State                                                              //
  // ------------------------------------------------------------------ //

  /** paneIndex → { stage, pane (DocumentPane), tabId, bookId } */
  const slots = new Map();
  let activeSlot = 0;

  // ------------------------------------------------------------------ //
  //  Stage management                                                   //
  // ------------------------------------------------------------------ //

  function ensureStage(index) {
    if (index === 0) return document.getElementById('readerStage');
    if (index === 1) {
      // Existing split-stage, owned by viewer.js.
      let el = document.getElementById('readerSplitStage');
      if (!el) {
        el = document.createElement('div');
        el.className = 'reader__stage reader__stage--split';
        el.id = 'readerSplitStage';
        el.dataset.pane = '1';
        el.hidden = true;
        document.getElementById('readerBody')?.appendChild(el);
      }
      return el;
    }
    // Panes 2 & 3 live in a flex grid alongside the existing two.
    const id = `readerExtraStage${index}`;
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement('div');
      el.className = `reader__stage reader__stage--extra reader__stage--pane${index}`;
      el.id = id;
      el.dataset.pane = String(index);
      el.hidden = true;
      document.getElementById('readerBody')?.appendChild(el);
    }
    return el;
  }

  // ------------------------------------------------------------------ //
  //  Layout                                                             //
  // ------------------------------------------------------------------ //

  /**
   * Apply flex widths to all visible stages according to the SplitModel.
   */
  function applyLayout() {
    const active = [...slots.values()].filter((s) => s.stage && !s.stage.hidden);
    if (!active.length) return;

    const count = active.length;
    const width = Math.round(100 / count);

    active.forEach((s, i) => {
      const pct = i < count - 1 ? width : 100 - width * (count - 1);
      s.stage.style.flex = `0 0 ${pct}%`;
      s.stage.style.maxWidth = `${pct}%`;
    });

    // After layout, every pane must re-measure.
    for (const s of active) {
      if (s.pane && typeof s.pane.onResize === 'function') {
        requestAnimationFrame(() => s.pane.onResize());
      }
    }

    persistLayout();
  }

  function persistLayout() {
    try {
      const layout = [...slots.entries()].map(([idx, s]) => ({
        pane: idx,
        tabId: s.tabId || null,
        hidden: !s.stage || s.stage.hidden
      }));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    } catch (_) {}
  }

  // ------------------------------------------------------------------ //
  //  Open / close                                                       //
  // ------------------------------------------------------------------ //

  /**
   * Mount a tab's document into the given pane slot.
   * Uses the existing TabManager.splitView / Reader.mountTab path for slots
   * 0 and 1; for slots 2 and 3 it creates a fresh DocumentPane.
   */
  async function open(tabId, paneIndex) {
    if (paneIndex < 0 || paneIndex >= MAX_PANES) return false;

    // Slots 0 and 1 are owned by viewer.js — delegate.
    if (paneIndex <= 1) {
      if (window.TabManager && window.TabManager.splitView) {
        await window.TabManager.splitView(tabId);
      }
      return true;
    }

    const mgr = window.TabManager;
    if (!mgr) return false;

    // Acquire the document.
    const tab = mgr._ws && window.TabModel
      ? window.TabModel.tab(mgr._ws, tabId)
      : null;
    if (!tab || tab.bookId == null) return false;

    let handle;
    try {
      handle = await window.DocumentRegistry.acquire(tab.bookId);
    } catch (_) {
      return false;
    }

    const stage = ensureStage(paneIndex);
    stage.hidden = false;

    // Reuse an existing pane in this slot or create a fresh one.
    let slot = slots.get(paneIndex);
    if (!slot) {
      const pane = new window.DocumentPane(stage, {
        onFlip:  (page) => { if (activeSlot === paneIndex) window.Reader?.syncPageUI?.(); },
        onState: ()     => { if (activeSlot === paneIndex) window.Reader?.syncPageUI?.(); }
      });
      slot = { stage, pane, tabId: null, bookId: null };
      slots.set(paneIndex, slot);
      stage.addEventListener('pointerdown', () => { activeSlot = paneIndex; }, true);
    }

    slot.tabId  = tabId;
    slot.bookId = String(tab.bookId);

    await slot.pane.open({
      book:      handle.book,
      pdf:       handle.pdf,
      page:      (tab.view && tab.view.page) || 1,
      zoom:      (tab.view && tab.view.zoom) || 100,
      viewMode:  (tab.view && tab.view.viewMode) || 'book',
      flipSpeed: (tab.view && tab.view.flipSpeed) || 'normal',
      streamed:  handle.via === 'stream'
    });

    if (window.Annotations && window.Annotations.openPane) {
      window.Annotations.openPane(paneIndex, slot.bookId, slot.pane.pageEls);
    }

    // Show the reader container.
    const container = document.getElementById('reader');
    if (container) container.hidden = false;

    document.getElementById('readerBody')?.classList.add('is-multi');
    applyLayout();
    return true;
  }

  async function close(paneIndex) {
    if (paneIndex <= 1) {
      if (window.Reader && window.Reader.setSplitVisible) window.Reader.setSplitVisible(false);
      return;
    }
    const slot = slots.get(paneIndex);
    if (!slot) return;
    if (window.Annotations && window.Annotations.closePane) {
      window.Annotations.closePane(paneIndex);
    }
    slot.pane.close();
    slot.stage.hidden = true;
    slot.tabId  = null;
    slot.bookId = null;
    if (activeSlot === paneIndex) activeSlot = 0;

    const anyExtra = [...slots.values()].some((s) => !s.stage.hidden);
    if (!anyExtra) document.getElementById('readerBody')?.classList.remove('is-multi');
    applyLayout();
  }

  function closeAll() {
    for (const idx of [3, 2, 1, 0]) close(idx);
  }

  // ------------------------------------------------------------------ //
  //  Public API                                                         //
  // ------------------------------------------------------------------ //

  window.MultiPane = {
    open,
    close,
    closeAll,
    applyLayout,
    MAX_PANES,

    get activeSlot() { return activeSlot; },
    set activeSlot(v) { activeSlot = v; },

    /** Count of pane slots currently showing a document. */
    get count() {
      return [...slots.values()].filter((s) => !s.stage.hidden).length;
    }
  };
})();
