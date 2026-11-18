/* ============================================================================
   Split-view layout model — the pure half of the workspace.

   Nothing here touches the DOM. Every rule that decides *how much* of the
   window each panel owns, *which* document sits where, and *what a synchronized
   scroll means* lives in this file so it can be reasoned about and tested
   without an Electron window.

   The model is deliberately pane-count agnostic. Two panels are what the
   workspace ships; `MAX_PANES` is 4 so the same structure already describes the
   three- and four-panel research layouts without a second code path.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SplitModel = api;
})(typeof window !== 'undefined' ? window : null, () => {
  'use strict';

  const VERSION = 1;

  // A panel narrower than this cannot show a page and its controls at once.
  // 12% of the window at 1440px is ~173px, which is the floor where a readable
  // page still fits at fit-width.
  const MIN_RATIO = 0.12;
  const MAX_PANES = 4;
  const DEFAULT_PANES = 2;

  // The five required layouts, expressed as the split they produce.
  const PRESETS = {
    equal: { label: '50 / 50', sizes: [0.5, 0.5] },
    '60-40': { label: '60 / 40', sizes: [0.6, 0.4] },
    '40-60': { label: '40 / 60', sizes: [0.4, 0.6] },
    '70-30': { label: '70 / 30', sizes: [0.7, 0.3] },
    '30-70': { label: '30 / 70', sizes: [0.3, 0.7] }
  };

  const SYNC_MODES = ['independent', 'synchronized', 'proportional', 'manual'];
  const SYNC_LABELS = {
    independent: 'Independent scrolling',
    synchronized: 'Synchronized page',
    proportional: 'Proportional progress',
    manual: 'Manual pin'
  };

  const ORIENTATIONS = ['vertical', 'horizontal'];

  function isNum(n) {
    return typeof n === 'number' && Number.isFinite(n);
  }

  function clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }

  /**
   * Make any list of proportions a usable split.
   *
   * Every edit path (preset, divider drag, pane close, restore from storage)
   * funnels through here, so no code path can produce a panel that collapsed to
   * zero or a row that adds up to 1.4.
   */
  function clampSizes(sizes, minRatio = MIN_RATIO) {
    const list = Array.isArray(sizes) ? sizes.filter(isNum).map((n) => Math.max(0, n)) : [];
    if (!list.length) return [0.5, 0.5];

    const count = list.length;
    // A minimum per panel has to leave room for the others.
    const floor = Math.min(minRatio, 1 / count);

    let total = list.reduce((a, b) => a + b, 0);
    if (!(total > 0)) return new Array(count).fill(1 / count);

    let out = list.map((n) => n / total);

    // Push values under the floor back up to it, then renormalise the free
    // remainder across the panels that still have room. Two passes is enough:
    // the floor is <= 1/count so the remainder can always absorb it.
    for (let pass = 0; pass < 2; pass++) {
      const under = out.map((n) => n < floor);
      const locked = under.filter(Boolean).length;
      if (!locked) break;
      const freeTotal = out.reduce((a, n) => a + (n < floor ? 0 : n), 0);
      const target = 1 - floor * locked;
      if (freeTotal > 0 && target > 0) {
        out = out.map((n, i) => (under[i] ? floor : (n / freeTotal) * target));
      } else {
        out = new Array(count).fill(1 / count);
      }
    }

    // Absorb floating-point drift into the last panel so the grid never leaves
    // a hairline gap at the right edge. Rounded to the precision a CSS grid
    // template can actually express, so 0.7 + 0.3 reads as exactly 1.
    total = out.reduce((a, b) => a + b, 0);
    out = out.map((n) => Math.round((n / total) * 1e6) / 1e6);
    const drift = 1 - out.reduce((a, b) => a + b, 0);
    out[out.length - 1] = Math.round((out[out.length - 1] + drift) * 1e6) / 1e6;
    return out;
  }

  /**
   * Move the divider that sits after `index` by `delta` (fraction of the whole
   * window, positive = grow the left/top panel).
   */
  function resize(sizes, index, delta, minRatio = MIN_RATIO) {
    const out = clampSizes(sizes, minRatio).slice();
    if (index < 0 || index >= out.length - 1) return out;
    const floor = Math.min(minRatio, 1 / out.length);
    const pair = out[index] + out[index + 1];
    const nextLeft = clamp(out[index] + delta, floor, pair - floor);
    out[index] = nextLeft;
    out[index + 1] = pair - nextLeft;
    return clampSizes(out, minRatio);
  }

  // ----------------------------- page progress -----------------------------

  /**
   * Position in a document as 0..1, independent of page count.
   *
   * A 40-page paper on page 20 and a 400-page book on page 200 are both
   * "halfway" — that is the only comparison that stays honest when the two
   * documents are not the same length.
   */
  function normalizeProgress(page, total) {
    const n = Math.max(1, Math.round(Number(page) || 1));
    const t = Math.max(1, Math.round(Number(total) || 1));
    const idx = clamp(n - 1, 0, t - 1);
    if (t === 1) return 0;
    return idx / (t - 1);
  }

  function pageFromProgress(progress, total) {
    const t = Math.max(1, Math.round(Number(total) || 1));
    const p = clamp(Number(progress) || 0, 0, 1);
    if (t === 1) return 1;
    return clamp(Math.round(p * (t - 1)) + 1, 1, t);
  }

  function nextSyncMode(mode) {
    const i = SYNC_MODES.indexOf(mode);
    return SYNC_MODES[(i + 1) % SYNC_MODES.length];
  }

  /**
   * Resolve where a follower panel should land for a given sync mode.
   *
   * `synchronized` is page-locked: it asks for the same page number and clamps
   * when the follower is shorter. `proportional` is progress-locked, so pages
   * are *not* assumed to be equivalent. Both return null for `independent`,
   * and `manual` returns the pinned progress the reader chose.
   */
  function syncTarget(mode, source, followerTotal, manualProgress) {
    if (!source || mode === 'independent') return null;
    if (mode === 'manual') {
      if (!isNum(manualProgress) || manualProgress < 0) return null;
      return { kind: 'progress', value: clamp(manualProgress, 0, 1) };
    }
    if (mode === 'proportional') {
      const progress = isNum(source.progress)
        ? source.progress
        : normalizeProgress(source.page, source.total);
      return { kind: 'progress', value: clamp(progress, 0, 1) };
    }
    // synchronized
    const page = Math.max(1, Math.round(Number(source.page) || 1));
    return { kind: 'page', value: clamp(page, 1, Math.max(1, followerTotal || page)) };
  }

  // ------------------------------- layout ----------------------------------

  function emptyPane(tabId = null) {
    return { tabId: tabId || null };
  }

  function createLayout(opts = {}) {
    const count = clamp(Math.round(opts.count || DEFAULT_PANES), 1, MAX_PANES);
    const panes = Array.from({ length: count }, (_, i) =>
      emptyPane(Array.isArray(opts.tabIds) ? opts.tabIds[i] : null)
    );
    return {
      version: VERSION,
      orientation: ORIENTATIONS.includes(opts.orientation) ? opts.orientation : 'vertical',
      sizes: clampSizes(opts.sizes || new Array(count).fill(1 / count)),
      panes,
      active: clamp(Math.round(opts.active || 0), 0, count - 1),
      maximized: null,
      savedSizes: null,
      sync: SYNC_MODES.includes(opts.sync) ? opts.sync : 'independent',
      manualProgress: 0.5
    };
  }

  function validateLayout(layout) {
    if (!layout || typeof layout !== 'object') return null;
    let panes = Array.isArray(layout.panes) ? layout.panes.slice(0, MAX_PANES) : [];
    if (!panes.length) return null;
    panes = panes.map((p) => emptyPane(p && typeof p === 'object' ? p.tabId : null));
    // The same document must not occupy two panels: a second copy would carry a
    // second pdf.js document, which is exactly the rendering duplication the
    // workspace is not allowed to create.
    const seen = new Set();
    panes = panes.map((p) => {
      if (!p.tabId) return p;
      if (seen.has(p.tabId)) return emptyPane();
      seen.add(p.tabId);
      return p;
    });
    const active = clamp(Math.round(layout.active || 0), 0, panes.length - 1);
    return {
      version: VERSION,
      orientation: ORIENTATIONS.includes(layout.orientation) ? layout.orientation : 'vertical',
      sizes: clampSizes(layout.sizes, MIN_RATIO).slice(0, panes.length),
      panes,
      active,
      maximized: isNum(layout.maximized) && layout.maximized >= 0 && layout.maximized < panes.length ? layout.maximized : null,
      savedSizes: Array.isArray(layout.savedSizes) ? clampSizes(layout.savedSizes) : null,
      sync: SYNC_MODES.includes(layout.sync) ? layout.sync : 'independent',
      manualProgress: isNum(layout.manualProgress) ? clamp(layout.manualProgress, 0, 1) : 0.5
    };
  }

  function paneOfTab(layout, tabId) {
    if (!layout || !tabId) return -1;
    return layout.panes.findIndex((p) => p.tabId === tabId);
  }

  function emptyPaneIndex(layout) {
    return layout.panes.findIndex((p) => !p.tabId);
  }

  /** Put a document in a specific panel, without ever duplicating it. */
  function assignDocument(layout, index, tabId) {
    const next = validateLayout(layout);
    if (!next || index < 0 || index >= next.panes.length) return layout;
    if (tabId) {
      // Moving a document out of its old panel leaves that panel empty rather
      // than holding a stale pointer to a document it no longer shows.
      const existing = paneOfTab(next, tabId);
      if (existing >= 0 && existing !== index) next.panes[existing] = emptyPane();
    }
    next.panes[index] = emptyPane(tabId);
    return next;
  }

  /** Fill the first empty panel; used when a tab is opened into a split. */
  function fillEmptyPane(layout, tabId) {
    const next = validateLayout(layout);
    if (!next) return layout;
    if (paneOfTab(next, tabId) >= 0) {
      next.active = paneOfTab(next, tabId);
      return next;
    }
    const empty = emptyPaneIndex(next);
    if (empty >= 0) return assignDocument(next, empty, tabId);
    return next;
  }

  function growthPlan(layout, edge) {
    // Left/right imply a vertical split, top/bottom a horizontal one. When the
    // existing split already runs the other way the plan asks for a rebuild
    // rather than silently pretending a horizontal split is vertical.
    const wants = edge === 'top' || edge === 'bottom' ? 'horizontal' : 'vertical';
    return { orientation: wants, addPane: layout.panes.length < MAX_PANES };
  }

  /**
   * Split a document into the layout from a drag edge.
   *
   * `edge` is where the tab was dropped: left/right/top/bottom. The dropped
   * document takes that side and everything already there is pushed over.
   */
  function splitWithTab(layout, tabId, edge) {
    let next = validateLayout(layout) || createLayout();
    const already = paneOfTab(next, tabId);
    if (already >= 0) {
      // The tab is already on screen. Dropping it on an edge is a *move*, not a
      // second copy: the document takes the edge panel and whatever was there
      // takes the slot it left.
      const atStart = edge === 'left' || edge === 'top';
      const target = atStart ? 0 : next.panes.length - 1;
      if (target !== already) {
        const displaced = next.panes[target].tabId;
        next = assignDocument(next, target, tabId);
        if (displaced) next = assignDocument(next, already, displaced);
      }
      next.active = target;
      return next;
    }

    const plan = growthPlan(next, edge);
    const empty = emptyPaneIndex(next);

    if (empty >= 0) {
      next.orientation = plan.orientation;
      next = assignDocument(next, empty, tabId);
      next.active = empty;
      return next;
    }

    if (!plan.addPane) {
      // At the pane ceiling the only honest outcome is a replacement on the
      // side the reader dropped onto.
      const target = edge === 'left' || edge === 'top' ? 0 : next.panes.length - 1;
      next = assignDocument(next, target, tabId);
      next.active = target;
      return next;
    }

    const atStart = edge === 'left' || edge === 'top';
    const index = atStart ? 0 : next.panes.length;
    const previous = next.sizes.slice();
    const share = Math.min(0.5, Math.max(MIN_RATIO, previous[atStart ? 0 : previous.length - 1] * 0.5));

    next.panes.splice(index, 0, emptyPane(tabId));
    if (atStart) {
      next.sizes = clampSizes([share, ...previous.map((s) => s * (1 - share))]);
      next.active = 0;
    } else {
      next.sizes = clampSizes([...previous.map((s) => s * (1 - share)), share]);
      next.active = next.panes.length - 1;
    }
    next.orientation = plan.orientation;
    next.maximized = null;
    next.savedSizes = null;
    return next;
  }

  /** Reverse panel order, which swaps left/right and top/bottom in one move. */
  function swapPanes(layout) {
    const next = validateLayout(layout);
    if (!next || next.panes.length < 2) return layout;
    next.panes.reverse();
    next.sizes.reverse();
    next.active = next.panes.length - 1 - next.active;
    return next;
  }

  function maximize(layout, index) {
    const next = validateLayout(layout);
    if (!next || index < 0 || index >= next.panes.length) return layout;
    if (next.maximized === index) return next;
    next.savedSizes = next.maximized == null ? next.sizes.slice() : next.savedSizes;
    next.maximized = index;
    next.active = index;
    return next;
  }

  function restoreMaximize(layout) {
    const next = validateLayout(layout);
    if (!next || next.maximized == null) return layout;
    next.maximized = null;
    if (next.savedSizes && next.savedSizes.length === next.panes.length) next.sizes = next.savedSizes;
    next.savedSizes = null;
    return next;
  }

  function toggleMaximize(layout, index) {
    const next = validateLayout(layout);
    if (!next) return layout;
    return next.maximized === index ? restoreMaximize(next) : maximize(next, index);
  }

  /**
   * Close one panel. The document it held stays open as a tab — closing a panel
   * is not closing a document, which is what lets a reader leave split view
   * without losing either side's state.
   */
  function closePane(layout, index) {
    const next = validateLayout(layout);
    if (!next || next.panes.length <= 1) return layout;
    if (index < 0 || index >= next.panes.length) return layout;
    const sizes = next.sizes.slice();
    sizes.splice(index, 1);
    next.panes.splice(index, 1);
    next.sizes = clampSizes(sizes);
    next.maximized = next.maximized === index ? null : next.maximized;
    if (next.maximized != null && next.maximized > index) next.maximized -= 1;
    next.savedSizes = null;
    next.active = clamp(index >= next.panes.length ? next.panes.length - 1 : index, 0, next.panes.length - 1);
    return next;
  }

  /** Remove a document entirely (tab closed): its panel becomes a placeholder. */
  function removeDocument(layout, tabId) {
    const next = validateLayout(layout);
    if (!next) return layout;
    next.panes = next.panes.map((p) => (p.tabId === tabId ? emptyPane() : p));
    return next;
  }

  function setOrientation(layout, orientation) {
    const next = validateLayout(layout);
    if (!next || !ORIENTATIONS.includes(orientation)) return layout;
    next.orientation = orientation;
    return next;
  }

  function setSyncMode(layout, mode) {
    const next = validateLayout(layout);
    if (!next || !SYNC_MODES.includes(mode)) return layout;
    next.sync = mode;
    return next;
  }

  function setPreset(layout, key) {
    const next = validateLayout(layout);
    const preset = PRESETS[key];
    if (!next || !preset || next.panes.length < 2) return layout;
    // A preset describes two panels; with more, the remaining panels keep their
    // share of the leftover space.
    if (next.panes.length === 2) {
      next.sizes = preset.sizes.slice();
    } else {
      const rest = next.panes.length - 2;
      const spare = 1 - 0.6;
      next.sizes = clampSizes([preset.sizes[0], preset.sizes[1], ...new Array(rest).fill(spare / rest)]);
    }
    next.maximized = null;
    next.savedSizes = null;
    return next;
  }

  // ----------------------------- persistence -------------------------------

  /**
   * The serialized workspace is a small, versioned value. Bad or older shapes
   * degrade to "no saved workspace" instead of throwing on boot.
   */
  function serialize(state) {
    if (!state || !state.layout) return null;
    const layout = validateLayout(state.layout);
    if (!layout) return null;
    const tabs = (state.tabs || [])
      .filter((t) => t && t.bookId != null)
      .slice(0, 12)
      .map((t) => ({ bookId: t.bookId, title: t.title || '' }));
    const paneStates = {};
    for (const [bookId, s] of Object.entries(state.paneStates || {})) {
      if (!s) continue;
      paneStates[bookId] = {
        page: Math.max(1, Math.round(Number(s.page) || 1)),
        zoom: clamp(Math.round(Number(s.zoom) || 100), 40, 400),
        scroll: clamp(Number(s.scroll) || 0, 0, 1),
        query: typeof s.query === 'string' ? s.query.slice(0, 200) : ''
      };
    }
    return {
      version: VERSION,
      open: !!state.open,
      layout,
      tabs,
      paneStates
    };
  }

  function deserialize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.version !== VERSION) return null;
    const layout = validateLayout(raw.layout);
    if (!layout) return null;
    const tabs = Array.isArray(raw.tabs)
      ? raw.tabs
          .filter((t) => t && t.bookId != null)
          .slice(0, 12)
          .map((t) => ({ id: String(t.bookId), bookId: t.bookId, title: t.title || '' }))
      : [];
    const paneStates = {};
    if (raw.paneStates && typeof raw.paneStates === 'object') {
      for (const [bookId, s] of Object.entries(raw.paneStates)) {
        if (!s) continue;
        paneStates[bookId] = {
          page: Math.max(1, Math.round(Number(s.page) || 1)),
          zoom: clamp(Math.round(Number(s.zoom) || 100), 40, 400),
          scroll: clamp(Number(s.scroll) || 0, 0, 1),
          query: typeof s.query === 'string' ? s.query.slice(0, 200) : ''
        };
      }
    }
    // Drop panel references to tabs that no longer exist.
    const known = new Set(tabs.map((t) => t.id));
    layout.panes = layout.panes.map((p) => (p.tabId && !known.has(p.tabId) ? emptyPane() : p));
    // And drop tabs that no panel shows only if the layout is already full;
    // otherwise they stay open as tabs, which is what a reader expects.
    return { open: !!raw.open, layout, tabs, paneStates };
  }

  return {
    VERSION,
    MIN_RATIO,
    MAX_PANES,
    DEFAULT_PANES,
    PRESETS,
    SYNC_MODES,
    SYNC_LABELS,
    ORIENTATIONS,
    clampSizes,
    resize,
    normalizeProgress,
    pageFromProgress,
    nextSyncMode,
    syncTarget,
    createLayout,
    validateLayout,
    paneOfTab,
    emptyPaneIndex,
    assignDocument,
    fillEmptyPane,
    splitWithTab,
    growthPlan,
    swapPanes,
    maximize,
    restoreMaximize,
    toggleMaximize,
    closePane,
    removeDocument,
    setOrientation,
    setSyncMode,
    setPreset,
    serialize,
    deserialize
  };
});
