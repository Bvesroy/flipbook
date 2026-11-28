/* ============================================================================
   Batch 5 / split-view — pure layout model (Node CommonJS, no I/O, no DOM).

   This is the main-process twin of renderer/split-model.js. It deliberately
   keeps the same public math (clampSizes, resize, normalizeProgress,
   pageFromProgress, syncTarget, createLayout, ...) so the backend state the
   service persists and the layout the renderer draws cannot disagree. It adds
   only additive fields the renderer tolerates: per-pane `bookId` binding and a
   `maxPanes` option that makes the four-pane ceiling a parameter rather than a
   hard-coded branch.

   Nothing in this file imports Electron, better-sqlite3, the DOM, or any
   feature other than the coordinator-owned contract helpers.
   ========================================================================== */
'use strict';

const contract = require('../contract.js');

const VERSION = 1;
const MIN_RATIO = 0.12;
const MAX_PANES = 4;
const DEFAULT_PANES = 2;

const PRESETS = Object.freeze({
  equal: Object.freeze({ label: '50 / 50', sizes: Object.freeze([0.5, 0.5]) }),
  '60-40': Object.freeze({ label: '60 / 40', sizes: Object.freeze([0.6, 0.4]) }),
  '40-60': Object.freeze({ label: '40 / 60', sizes: Object.freeze([0.4, 0.6]) }),
  '70-30': Object.freeze({ label: '70 / 30', sizes: Object.freeze([0.7, 0.3]) }),
  '30-70': Object.freeze({ label: '30 / 70', sizes: Object.freeze([0.3, 0.7]) })
});

const SYNC_MODES = Object.freeze(['independent', 'synchronized', 'proportional', 'manual']);
const ORIENTATIONS = Object.freeze(['vertical', 'horizontal']);

const ZOOM_MIN = 40;
const ZOOM_MAX = 400;

function isNum(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function maxPanesFrom(opts) {
  const raw = opts && opts.maxPanes;
  const n = isNum(raw) ? Math.trunc(raw) : MAX_PANES;
  return clamp(n, 1, 64); // extensible ceiling; the product default stays at 4
}

function normTabId(value) {
  return contract.asString(value, 'tabId', 200);
}

function normBookId(value) {
  const id = contract.asId(value, 'bookId');
  return id == null ? null : id;
}

/* --------------------------------------------------------------- ratios --- */

/**
 * Make any list of proportions a usable split: non-negative, each entry at
 * least MIN_RATIO (unless more panes than 1/MIN_RATIO force a smaller floor),
 * summing to exactly 1 after rounding to the precision a CSS grid can express.
 * Every mutation path goes through here.
 */
function clampSizes(sizes, minRatio) {
  const min = isNum(minRatio) ? clamp(minRatio, 0, 1) : MIN_RATIO;
  const list = Array.isArray(sizes) ? sizes.filter(isNum).map((n) => Math.max(0, n)) : [];
  if (!list.length) return [0.5, 0.5];

  const count = list.length;
  const floor = Math.min(min, 1 / count);
  let total = list.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return new Array(count).fill(1 / count);

  let out = list.map((n) => n / total);
  for (let pass = 0; pass < 2; pass++) {
    const under = out.map((n) => n < floor);
    const locked = under.filter(Boolean).length;
    if (!locked) break;
    const freeTotal = out.reduce((a, n) => (n < floor ? a : a + n), 0);
    const target = 1 - floor * locked;
    if (freeTotal > 0 && target > 0) {
      out = out.map((n, i) => (under[i] ? floor : (n / freeTotal) * target));
    } else {
      out = new Array(count).fill(1 / count);
    }
  }

  total = out.reduce((a, b) => a + b, 0);
  out = out.map((n) => Math.round((n / total) * 1e6) / 1e6);
  const drift = 1 - out.reduce((a, b) => a + b, 0);
  out[out.length - 1] = Math.round((out[out.length - 1] + drift) * 1e6) / 1e6;
  return out;
}

/** Move the divider after `index` by `delta` (positive grows the left/top pane). */
function resize(sizes, index, delta, minRatio) {
  const out = clampSizes(sizes, minRatio).slice();
  if (!Number.isInteger(index) || index < 0 || index >= out.length - 1) return out;
  const min = isNum(minRatio) ? clamp(minRatio, 0, 1) : MIN_RATIO;
  const floor = Math.min(min, 1 / out.length);
  const pair = out[index] + out[index + 1];
  const d = isNum(delta) ? delta : 0;
  const nextLeft = clamp(out[index] + d, floor, Math.max(floor, pair - floor));
  out[index] = nextLeft;
  out[index + 1] = pair - nextLeft;
  return clampSizes(out, minRatio);
}

/* -------------------------------------------------------------- progress --- */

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
 * Resolve a follower's scroll/page target from a source position.
 *   independent  -> null (no coupling at all)
 *   synchronized -> same page number, clamped to the follower's length
 *   proportional -> same reading progress, page count independent
 *   manual       -> reader-pinned progress, clamped 0..1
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
  if (mode !== 'synchronized') return null;
  const page = Math.max(1, Math.round(Number(source.page) || 1));
  return { kind: 'page', value: clamp(page, 1, Math.max(1, Math.round(Number(followerTotal) || page))) };
}

/* ---------------------------------------------------------------- layout --- */

function emptyPane(tabId, bookId) {
  return { tabId: normTabId(tabId), bookId: normBookId(bookId) };
}

function createLayout(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const ceiling = maxPanesFrom(o);
  const count = clamp(Math.round(Number(o.count) || DEFAULT_PANES), 1, ceiling);
  const panes = Array.from({ length: count }, (_, i) => {
    const binding = Array.isArray(o.bindings) ? o.bindings[i] : null;
    if (binding && typeof binding === 'object') return emptyPane(binding.tabId, binding.bookId);
    return emptyPane(Array.isArray(o.tabIds) ? o.tabIds[i] : null);
  });
  return {
    version: VERSION,
    orientation: ORIENTATIONS.includes(o.orientation) ? o.orientation : 'vertical',
    sizes: clampSizes(Array.isArray(o.sizes) ? o.sizes : new Array(count).fill(1 / count)),
    panes,
    active: clamp(Math.round(Number(o.active) || 0), 0, count - 1),
    maximized: null,
    savedSizes: null,
    sync: SYNC_MODES.includes(o.sync) ? o.sync : 'independent',
    manualProgress: isNum(o.manualProgress) ? clamp(o.manualProgress, 0, 1) : 0.5
  };
}

/** Coerce untrusted/laid-out state into a safe, versioned layout. */
function validateLayout(layout, opts) {
  if (!layout || typeof layout !== 'object') return null;
  const ceiling = maxPanesFrom(opts);
  let panes = Array.isArray(layout.panes) ? layout.panes.slice(0, ceiling) : [];
  if (!panes.length) return null;
  panes = panes.map((p) =>
    p && typeof p === 'object' ? emptyPane(p.tabId, p.bookId) : emptyPane()
  );

  // One document may occupy only one pane: a second copy would mean a second
  // pdf.js document, which is exactly what split view must never create.
  const seenTabs = new Set();
  const seenBooks = new Set();
  panes = panes.map((p) => {
    const dupTab = p.tabId && seenTabs.has(p.tabId);
    const dupBook = p.bookId != null && seenBooks.has(p.bookId);
    if (dupTab || dupBook) return emptyPane();
    if (p.tabId) seenTabs.add(p.tabId);
    if (p.bookId != null) seenBooks.add(p.bookId);
    return p;
  });

  const active = clamp(Math.round(Number(layout.active) || 0), 0, panes.length - 1);
  return {
    version: VERSION,
    orientation: ORIENTATIONS.includes(layout.orientation) ? layout.orientation : 'vertical',
    sizes: clampSizes(layout.sizes, MIN_RATIO).slice(0, panes.length),
    panes,
    active,
    maximized: isNum(layout.maximized) && layout.maximized >= 0 && layout.maximized < panes.length
      ? Math.trunc(layout.maximized)
      : null,
    savedSizes: Array.isArray(layout.savedSizes) ? clampSizes(layout.savedSizes) : null,
    sync: SYNC_MODES.includes(layout.sync) ? layout.sync : 'independent',
    manualProgress: isNum(layout.manualProgress) ? clamp(layout.manualProgress, 0, 1) : 0.5
  };
}

function paneOfTab(layout, tabId) {
  if (!layout || !tabId || !Array.isArray(layout.panes)) return -1;
  return layout.panes.findIndex((p) => p && p.tabId === tabId);
}

function paneOfBook(layout, bookId) {
  if (!layout || bookId == null || !Array.isArray(layout.panes)) return -1;
  return layout.panes.findIndex((p) => p && p.bookId != null && p.bookId === bookId);
}

function emptyPaneIndex(layout) {
  if (!layout || !Array.isArray(layout.panes)) return -1;
  return layout.panes.findIndex((p) => !p || (!p.tabId && p.bookId == null));
}

/** Put a document in a pane; moving it clears the old pane instead of copying. */
function assignDocument(layout, index, binding, opts) {
  const next = validateLayout(layout, opts);
  if (!next || !Number.isInteger(index) || index < 0 || index >= next.panes.length) return layout;
  const tabId = normTabId(binding && binding.tabId);
  const bookId = normBookId(binding && binding.bookId);
  if (tabId) {
    const existing = paneOfTab(next, tabId);
    if (existing >= 0 && existing !== index) next.panes[existing] = emptyPane();
  }
  if (bookId != null) {
    const existingBook = paneOfBook(next, bookId);
    if (existingBook >= 0 && existingBook !== index) next.panes[existingBook] = emptyPane();
  }
  next.panes[index] = emptyPane(tabId, bookId);
  return next;
}

/** Fill the first empty pane, or focus the pane already showing the document. */
function fillEmptyPane(layout, binding, opts) {
  const next = validateLayout(layout, opts);
  if (!next) return layout;
  const tabId = normTabId(binding && binding.tabId);
  const existing = tabId ? paneOfTab(next, tabId) : -1;
  if (existing >= 0) {
    next.active = existing;
    return next;
  }
  const empty = emptyPaneIndex(next);
  if (empty >= 0) return assignDocument(next, empty, binding, opts);
  return next;
}

function growthPlan(layout, edge, opts) {
  const wants = edge === 'top' || edge === 'bottom' ? 'horizontal' : 'vertical';
  return {
    orientation: wants,
    addPane: Array.isArray(layout && layout.panes) && layout.panes.length < maxPanesFrom(opts)
  };
}

/** Drag a tab onto left/right/top/bottom of the split. */
function splitWithTab(layout, binding, edge, opts) {
  let next = validateLayout(layout, opts) || createLayout(opts);
  const tabId = normTabId(binding && binding.tabId);
  const bookId = normBookId(binding && binding.bookId);
  const already = tabId ? paneOfTab(next, tabId) : -1;

  if (already >= 0) {
    const atStart = edge === 'left' || edge === 'top';
    const target = atStart ? 0 : next.panes.length - 1;
    if (target !== already) {
      const displaced = next.panes[target];
      next = assignDocument(next, target, { tabId, bookId }, opts);
      if (displaced && (displaced.tabId || displaced.bookId != null)) {
        next = assignDocument(next, already, displaced, opts);
      }
    }
    next.active = target;
    return next;
  }

  const plan = growthPlan(next, edge, opts);
  const empty = emptyPaneIndex(next);
  if (empty >= 0) {
    next.orientation = plan.orientation;
    next = assignDocument(next, empty, { tabId, bookId }, opts);
    next.active = empty;
    return next;
  }
  if (!plan.addPane) {
    const target = edge === 'left' || edge === 'top' ? 0 : next.panes.length - 1;
    next = assignDocument(next, target, { tabId, bookId }, opts);
    next.active = target;
    return next;
  }

  const atStart = edge === 'left' || edge === 'top';
  const index = atStart ? 0 : next.panes.length;
  const previous = next.sizes.slice();
  const share = clamp(previous[atStart ? 0 : previous.length - 1] * 0.5, MIN_RATIO, 0.5);
  next.panes.splice(index, 0, emptyPane(tabId, bookId));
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

/** Add a pane at the end, keeping the ratio invariant. */
function addPane(layout, binding, opts) {
  const next = validateLayout(layout, opts);
  if (!next || next.panes.length >= maxPanesFrom(opts)) return layout;
  const at = next.panes.length;
  next.panes.push(emptyPane(binding && binding.tabId, binding && binding.bookId));
  next.sizes = clampSizes([...next.sizes.map((s) => s * 0.75), 0.25]);
  next.maximized = null;
  next.savedSizes = null;
  next.active = at;
  return next;
}

function swapPanes(layout, opts) {
  const next = validateLayout(layout, opts);
  if (!next || next.panes.length < 2) return layout;
  next.panes.reverse();
  next.sizes.reverse();
  next.active = next.panes.length - 1 - next.active;
  if (next.maximized != null) next.maximized = next.panes.length - 1 - next.maximized;
  return next;
}

function maximize(layout, index, opts) {
  const next = validateLayout(layout, opts);
  if (!next || !Number.isInteger(index) || index < 0 || index >= next.panes.length) return layout;
  if (next.maximized === index) return next;
  next.savedSizes = next.maximized == null ? next.sizes.slice() : next.savedSizes;
  next.maximized = index;
  next.active = index;
  return next;
}

function restoreMaximize(layout, opts) {
  const next = validateLayout(layout, opts);
  if (!next || next.maximized == null) return layout;
  next.maximized = null;
  if (next.savedSizes && next.savedSizes.length === next.panes.length) next.sizes = next.savedSizes;
  next.savedSizes = null;
  return next;
}

function toggleMaximize(layout, index, opts) {
  const next = validateLayout(layout, opts);
  if (!next) return layout;
  return next.maximized === index ? restoreMaximize(next, opts) : maximize(next, index, opts);
}

/** Closing a pane does not close the document behind it. */
function closePane(layout, index, opts) {
  const next = validateLayout(layout, opts);
  if (!next || next.panes.length <= 1) return layout;
  if (!Number.isInteger(index) || index < 0 || index >= next.panes.length) return layout;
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

function removeDocument(layout, tabId, opts) {
  const next = validateLayout(layout, opts);
  if (!next) return layout;
  next.panes = next.panes.map((p) => (tabId && p.tabId === tabId ? emptyPane() : p));
  return next;
}

function setOrientation(layout, orientation, opts) {
  const next = validateLayout(layout, opts);
  if (!next || !ORIENTATIONS.includes(orientation)) return layout;
  next.orientation = orientation;
  return next;
}

function setSyncMode(layout, mode, opts) {
  const next = validateLayout(layout, opts);
  if (!next || !SYNC_MODES.includes(mode)) return layout;
  next.sync = mode;
  return next;
}

function setManualProgress(layout, progress, opts) {
  const next = validateLayout(layout, opts);
  if (!next || !isNum(progress)) return layout;
  next.manualProgress = clamp(progress, 0, 1);
  return next;
}

function setActive(layout, index, opts) {
  const next = validateLayout(layout, opts);
  if (!next || !Number.isInteger(index) || index < 0 || index >= next.panes.length) return layout;
  next.active = index;
  return next;
}

function setRatio(layout, sizes, opts) {
  const next = validateLayout(layout, opts);
  if (!next || !Array.isArray(sizes)) return layout;
  const list = sizes.filter(isNum);
  if (list.length !== next.panes.length) return layout;
  next.sizes = clampSizes(list);
  next.maximized = null;
  next.savedSizes = null;
  return next;
}

function presetSizes(key, count) {
  const preset = PRESETS[key];
  if (!preset || !Number.isInteger(count) || count < 2) return null;
  if (count === 2) return preset.sizes.slice();
  const rest = count - 2;
  const spare = Math.max(MIN_RATIO, (1 - preset.sizes[0] - preset.sizes[1]) / rest);
  return clampSizes([preset.sizes[0], preset.sizes[1], ...new Array(rest).fill(spare)]);
}

function setPreset(layout, key, opts) {
  const next = validateLayout(layout, opts);
  const sizes = presetSizes(key, next ? next.panes.length : 0);
  if (!next || !sizes) return layout;
  next.sizes = sizes;
  next.maximized = null;
  next.savedSizes = null;
  return next;
}

/* ----------------------------------------------------------- pane state --- */

function normalizePaneState(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    page: Math.max(1, Math.round(contract.clamp(src.page, 1, 1000000, 1))),
    total: Math.max(1, Math.round(contract.clamp(src.total == null ? src.pageCount : src.total, 1, 1000000, 1))),
    zoom: Math.round(contract.clamp(src.zoom, ZOOM_MIN, ZOOM_MAX, 100)),
    scroll: contract.clamp(src.scroll, 0, 1, 0)
  };
}

function applyPaneState(paneStates, index, patch, opts) {
  const ceiling = maxPanesFrom(opts);
  const out = {};
  for (const [key, value] of Object.entries(paneStates && typeof paneStates === 'object' ? paneStates : {})) {
    const i = Number(key);
    if (Number.isInteger(i) && i >= 0 && i < ceiling) out[String(i)] = normalizePaneState(value);
  }
  if (!Number.isInteger(index) || index < 0 || index >= ceiling) return out;
  const previous = out[String(index)] || normalizePaneState(null);
  out[String(index)] = normalizePaneState(Object.assign({}, previous, patch && typeof patch === 'object' ? patch : {}));
  return out;
}

/**
 * Compute where every *other* pane should land for the active sync mode.
 * `source` may be `{page,total}` or `{progress,total}`; targets are returned as
 * plain `{index,kind,value,page}` records so the caller can hand them to the
 * renderer without further math.
 */
function scrollTargets(layout, paneStates, sourceIndex, source, opts) {
  const next = validateLayout(layout, opts);
  if (!next || !Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= next.panes.length) {
    return { progress: null, targets: [] };
  }
  const states = paneStates && typeof paneStates === 'object' ? paneStates : {};
  const srcState = normalizePaneState(states[String(sourceIndex)]);
  const src = source && typeof source === 'object'
    ? Object.assign({}, srcState, source)
    : srcState;
  const progress = isNum(src.progress) ? clamp(src.progress, 0, 1) : normalizeProgress(src.page, src.total);
  const targets = [];
  for (let i = 0; i < next.panes.length; i++) {
    if (i === sourceIndex) continue;
    const follower = normalizePaneState(states[String(i)]);
    const target = syncTarget(next.sync, Object.assign({}, src, { progress }), follower.total, next.manualProgress);
    if (!target) continue;
    targets.push({
      index: i,
      kind: target.kind,
      value: target.value,
      page: target.kind === 'page' ? target.value : pageFromProgress(target.value, follower.total)
    });
  }
  return { progress, targets };
}

/* ---------------------------------------------------------- persistence --- */

function serialize(state, opts) {
  if (!state || typeof state !== 'object') return null;
  const layout = validateLayout(state.layout, opts);
  if (!layout) return null;
  const ceiling = maxPanesFrom(opts);
  const paneStates = {};
  for (const [key, value] of Object.entries(state.paneStates || {})) {
    const i = Number(key);
    if (!Number.isInteger(i) || i < 0 || i >= ceiling || !value) continue;
    paneStates[String(i)] = normalizePaneState(value);
  }
  return { version: VERSION, layout, paneStates };
}

function deserialize(raw, opts) {
  const state = serialize(raw, opts);
  return state ? { layout: state.layout, paneStates: state.paneStates } : null;
}

module.exports = {
  VERSION,
  MIN_RATIO,
  MAX_PANES,
  DEFAULT_PANES,
  PRESETS,
  SYNC_MODES,
  SYNC_LABELS: Object.freeze({
    independent: 'Independent scrolling',
    synchronized: 'Synchronized page',
    proportional: 'Proportional progress',
    manual: 'Manual pin'
  }),
  ORIENTATIONS,
  ZOOM_MIN,
  ZOOM_MAX,
  isNum,
  clamp,
  maxPanesFrom,
  clampSizes,
  resize,
  normalizeProgress,
  pageFromProgress,
  nextSyncMode,
  syncTarget,
  emptyPane,
  createLayout,
  validateLayout,
  paneOfTab,
  paneOfBook,
  emptyPaneIndex,
  assignDocument,
  fillEmptyPane,
  growthPlan,
  splitWithTab,
  addPane,
  swapPanes,
  maximize,
  restoreMaximize,
  toggleMaximize,
  closePane,
  removeDocument,
  setOrientation,
  setSyncMode,
  setManualProgress,
  setActive,
  setRatio,
  presetSizes,
  setPreset,
  normalizePaneState,
  applyPaneState,
  scrollTargets,
  serialize,
  deserialize
};
