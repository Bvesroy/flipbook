/* ============================================================================
   test/batch5/split-view/helpers.js

   Shared, NON-test helpers for the feature-42 (split-view) suite.

   Two layers live here, kept deliberately distinct:

   1. A CONTRACT MODEL — pure functions that encode the split-view semantics
      asserted by this suite. The binding contract (docs/batch5/CONTRACT.md)
      fixes the vocabulary (horizontal/vertical, four sync modes, N panes,
      `b5_split_layout`, the two IPC ops) but is silent on exact ratio floors
      and proportional rounding. Every such choice is marked ASSUMED below and
      in REPORT.md. The model is an executable specification, not a claim that
      the core implementation already exists.

   2. AN ADAPTIVE LOADER — dynamic `require` with try/catch, so this suite runs
      before the concurrently-implemented main/batch5/split-view/** lands and
      starts exercising it the moment it does. Absence is reported as a skip,
      never as a silent pass.

   No Electron, no DOM, no user DB.
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const CORE_DIR = path.join(ROOT, 'main', 'batch5', 'split-view');
const CORE_INDEX = path.join(CORE_DIR, 'index.js');

// ---------------------------------------------------------------------------
// Contract constants
// ---------------------------------------------------------------------------

/** ASSUMED: contract §9 says "adjustable ratio" but sets no floor.
 *  0.1 keeps every pane at least 10% of the split axis for N = 2..4. */
const MIN_RATIO = 0.1;

/** Binding: contract §9 "horizontal/vertical". */
const ORIENTATIONS = Object.freeze(['horizontal', 'vertical']);

/** Binding: task brief for this lane; contract §5 names only :state/:setLayout. */
const SYNC_MODES = Object.freeze(['independent', 'synchronized', 'proportional', 'manual']);

/** Binding: renderer/tabs/document-pane.js:331 and test/pageturn-contract.test.js:27. */
const PAGE_TURN_SPEEDS = Object.freeze({ slow: 900, normal: 500, quick: 360, instant: 160 });

/** Binding: renderer/tabs/document-pane.js:318 and journal/schema.js:39. */
const VIEW_MODES = Object.freeze(['book', 'single', 'double', 'scroll', 'grid']);

/** Binding: renderer/tabs/document-pane.js:369 and pageturn-contract.test.js:77. */
const SHOW_COVER = false;

const LAYOUT_TABLE = 'b5_split_layout';
const IPC_PREFIX = 'batch5:split-view:';
const REQUIRED_OPS = Object.freeze([`${IPC_PREFIX}state`, `${IPC_PREFIX}setLayout`]);

// ---------------------------------------------------------------------------
// Small validation / math primitives (mirror the coordinator helper contract)
// ---------------------------------------------------------------------------

function invalid(message) {
  const e = new Error(String(message));
  e.code = 'EINVAL';
  return e;
}

function isPlainNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function requireInt(value, label, min = 0) {
  if (!isPlainNumber(value) || !Number.isInteger(value) || value < min) {
    throw invalid(`${label} must be an integer >= ${min}`);
  }
  return value;
}

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

function close(a, b, eps = 1e-9) {
  return Math.abs(a - b) <= eps;
}

function closeArray(actual, expected, eps = 1e-9) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  return actual.every((v, i) => typeof v === 'number' && close(v, expected[i], eps));
}

// ---------------------------------------------------------------------------
// 1. Ratio clamping for N panes
// ---------------------------------------------------------------------------

/** ASSUMED rounding/normalisation rule: clamp each weight into
 *  [MIN_RATIO, 1 - (N-1) * MIN_RATIO], then renormalise to sum 1.
 *  A wrong-length or wholly non-finite vector falls back to equal weights. */
function clampRatios(ratios, paneCount) {
  const n = requireInt(paneCount, 'paneCount', 1);
  if (!Array.isArray(ratios) || ratios.length !== n) {
    return Array.from({ length: n }, () => 1 / n);
  }
  const hi = 1 - (n - 1) * MIN_RATIO;
  if (hi < MIN_RATIO) throw invalid('paneCount too large for MIN_RATIO');
  // A non-finite element makes the whole vector untrustworthy; fall back to
  // equal weights rather than silently biasing toward the valid elements.
  if (ratios.some((r) => typeof r !== 'number' || !Number.isFinite(r))) {
    return Array.from({ length: n }, () => 1 / n);
  }
  const clamped = ratios.map((r) => {
    const num = typeof r === 'number' && Number.isFinite(r) ? r : 1 / n;
    return clamp(num, MIN_RATIO, hi);
  });
  const sum = clamped.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(sum) || sum <= 0) return Array.from({ length: n }, () => 1 / n);
  return clamped.map((r) => r / sum);
}

/** Divider d sits between panes d and d+1. Its new fraction is bounded so both
 *  neighbours retain at least MIN_RATIO of the split axis; the pair sum is kept. */
function resizeDivider(ratios, dividerIndex, fraction) {
  const safe = clampRatios(ratios, Array.isArray(ratios) ? ratios.length : 0);
  const n = safe.length;
  requireInt(dividerIndex, 'dividerIndex', 0);
  if (dividerIndex > n - 2) throw invalid('dividerIndex out of range');
  if (!isPlainNumber(fraction)) throw invalid('fraction must be a finite number');
  const pairSum = safe[dividerIndex] + safe[dividerIndex + 1];
  const t = clamp(fraction, MIN_RATIO, pairSum - MIN_RATIO);
  const next = safe.slice();
  next[dividerIndex] = t;
  next[dividerIndex + 1] = pairSum - t;
  return next;
}

/** ASSUMED: switching axis preserves panes, weights, links and sync mode. */
function switchOrientation(layout, orientation) {
  if (!ORIENTATIONS.includes(orientation)) throw invalid('orientation must be horizontal or vertical');
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw invalid('layout must be an object');
  return Object.assign({}, layout, { orientation });
}

// ---------------------------------------------------------------------------
// 2. Sync target resolution / linked navigation
// ---------------------------------------------------------------------------

function linkedGroup(links, sourceIndex, paneCount) {
  if (!Array.isArray(links)) return Array.from({ length: paneCount }, (_, i) => i);
  const group = links.find((g) => Array.isArray(g) && g.includes(sourceIndex));
  return group ? group.slice().sort((a, b) => a - b) : [sourceIndex];
}

/** Resolve which panes move, and to which page, when `sourceIndex` turns to
 *  `page`. Always returns an entry for the source itself.
 *
 *  - independent : source only
 *  - manual      : source only (no automatic targets)
 *  - synchronized: same ABSOLUTE page in every pane of the group, clamped
 *  - proportional: same FRACTION of each book, rounded to nearest page
 */
function resolveSyncTargets({ panes, sourceIndex, mode, page, links = null }) {
  if (!Array.isArray(panes) || panes.length === 0) throw invalid('panes must be a non-empty array');
  requireInt(sourceIndex, 'sourceIndex', 0);
  if (sourceIndex >= panes.length) throw invalid('sourceIndex out of range');
  if (!SYNC_MODES.includes(mode)) throw invalid('unknown sync mode');
  const source = panes[sourceIndex];
  if (!source || !isPlainNumber(source.pageCount) || source.pageCount < 1) {
    throw invalid('source pageCount must be >= 1');
  }
  if (!Number.isInteger(page) || page < 1 || page > source.pageCount) {
    throw invalid('page out of source range');
  }

  const automatic = mode === 'synchronized' || mode === 'proportional';
  const indices = automatic ? linkedGroup(links, sourceIndex, panes.length) : [sourceIndex];

  return indices.map((index) => {
    const target = panes[index];
    if (!target || !isPlainNumber(target.pageCount) || target.pageCount < 1) {
      throw invalid(`pane ${index} has an invalid pageCount`);
    }
    let resolved = page;
    if (mode === 'proportional') {
      resolved = Math.round((page / source.pageCount) * target.pageCount);
    }
    return { index, page: clamp(resolved, 1, target.pageCount) };
  });
}

function applySync(panes, updates) {
  if (!Array.isArray(panes)) throw invalid('panes must be an array');
  if (!Array.isArray(updates)) throw invalid('updates must be an array');
  return panes.map((pane, index) => {
    const update = updates.find((u) => u && u.index === index);
    return update ? Object.assign({}, pane, { page: update.page }) : Object.assign({}, pane);
  });
}

// ---------------------------------------------------------------------------
// 3. Drag-assignment validation
// ---------------------------------------------------------------------------

function normalizeBookId(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) throw invalid('bookId must be a non-negative integer');
  return n;
}

/** ASSUMED: dropping tab `bookId` on `paneIndex` moves it from `fromIndex`
 *  (when supplied) and leaves every other pane untouched. Dropping onto the
 *  pane that already holds it is a benign no-op. */
function dragAssign({ panes, paneIndex, bookId, fromIndex = null }) {
  if (!Array.isArray(panes) || panes.length === 0) throw invalid('panes must be a non-empty array');
  requireInt(paneIndex, 'paneIndex', 0);
  if (paneIndex >= panes.length) throw invalid('paneIndex out of range');
  if (fromIndex !== null && fromIndex !== undefined) {
    requireInt(fromIndex, 'fromIndex', 0);
    if (fromIndex >= panes.length) throw invalid('fromIndex out of range');
  }
  const id = normalizeBookId(bookId);
  if (id === null) throw invalid('bookId is required');

  const next = panes.map((p) => Object.assign({}, p));
  let movedFrom = null;
  if (fromIndex !== null && fromIndex !== undefined && fromIndex !== paneIndex) {
    movedFrom = next[fromIndex].bookId === id ? fromIndex : null;
    if (movedFrom !== null) next[fromIndex].bookId = null;
  }
  next[paneIndex].bookId = id;
  return { panes: next, movedFrom };
}

// ---------------------------------------------------------------------------
// 4. :memory: SQLite layout store (model side of the round-trip)
// ---------------------------------------------------------------------------

function makeDb() {
  let db;
  try {
    const Database = require('better-sqlite3');
    db = new Database(':memory:');
  } catch (_) {
    // Plain Node cannot load the Electron-ABI native binding. Node's built-in
    // sqlite implements the same prepare/get/all/run/exec surface used here.
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(':memory:');
    if (typeof db.pragma !== 'function') db.pragma = (sql) => db.exec('PRAGMA ' + sql);
  }
  // A minimal parent so the contract's `book_id REFERENCES books(id)` is real.
  db.exec('CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT);');
  for (let i = 1; i <= 600; i++) {
    try { db.prepare('INSERT OR IGNORE INTO books (id) VALUES (?)').run(i); } catch (_) { break; }
  }
  return db;
}

function makeCtx(db) {
  return {
    db,
    app: {},
    settings: { get() { return null; }, set() {} },
    ai: null,
    log: { info() {}, warn() {}, error() {}, debug() {} }
  };
}

/** Reference implementation of the `b5_split_layout` shape required by §2. */
function createOracleStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${LAYOUT_TABLE} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT,
    data TEXT NOT NULL DEFAULT '{}'
  )`);
  return {
    save(layout) {
      if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw invalid('layout must be an object');
      const id = layout.id == null ? null : requireInt(layout.id, 'id', 1);
      const data = JSON.stringify(layout);
      if (id !== null) {
        db.prepare(`UPDATE ${LAYOUT_TABLE} SET data = ?, updated_at = datetime('now') WHERE id = ?`).run(data, id);
        return id;
      }
      const info = db.prepare(
        `INSERT INTO ${LAYOUT_TABLE} (book_id, data, updated_at) VALUES (?, ?, datetime('now'))`
      ).run(layout.bookId == null ? null : normalizeBookId(layout.bookId), data);
      return Number(info.lastInsertRowid);
    },
    load(id) {
      requireInt(id, 'id', 1);
      const row = db.prepare(`SELECT data FROM ${LAYOUT_TABLE} WHERE id = ?`).get(id);
      if (!row) return null;
      try { return JSON.parse(row.data); } catch (_) { return null; }
    },
    count() {
      return db.prepare(`SELECT COUNT(*) AS n FROM ${LAYOUT_TABLE}`).get().n;
    }
  };
}

// ---------------------------------------------------------------------------
// 5. Adaptive loader for the concurrently-implemented core module
// ---------------------------------------------------------------------------

let _coreLoad = null;
function loadCore() {
  if (_coreLoad) return _coreLoad;
  try {
    const mod = require(CORE_INDEX);
    _coreLoad = { module: mod && typeof mod === 'object' ? mod : null, error: null, path: CORE_INDEX };
  } catch (e) {
    _coreLoad = { module: null, error: e, path: CORE_INDEX };
  }
  return _coreLoad;
}

/** Walk main/batch5/split-view/** and dynamically require every .js file.
 *  Contract §2 forbids require-time I/O, so this is safe; failures are recorded. */
function collectCoreSurface() {
  const files = [];
  if (fs.existsSync(CORE_DIR)) {
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
      }
    };
    walk(CORE_DIR);
  }
  const exportsByFile = [];
  const errors = [];
  for (const file of files) {
    try {
      const mod = require(file);
      exportsByFile.push({ file, mod });
    } catch (e) {
      errors.push({ file, error: e });
    }
  }
  return { files, exportsByFile, errors };
}

/** Find an exported function by any of the supplied name regexes.
 *  Returns { fn, file, key } or null — never throws on absent surface. */
function findCoreFn(patterns) {
  const rules = patterns.map((p) => (p instanceof RegExp ? p : new RegExp(`^${p}$`, 'i')));
  const matches = (name) => rules.some((r) => r.test(name));
  const { exportsByFile } = collectCoreSurface();
  for (const { file, mod } of exportsByFile) {
    if (typeof mod === 'function' && matches('default')) return { fn: mod, file, key: 'module.exports' };
    if (!mod || typeof mod !== 'object') continue;
    for (const key of Object.keys(mod)) {
      if (typeof mod[key] === 'function' && matches(key)) return { fn: mod[key], file, key };
    }
  }
  return null;
}

function skipIfNoCore(t, label = 'core module') {
  const loaded = loadCore();
  if (!loaded.module) {
    const reason = loaded.error ? `${loaded.error.code || 'ERROR'}: ${loaded.error.message}` : 'not found';
    t.skip(`${label} not available yet (${reason}) — see REPORT.md gaps`);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  ROOT,
  CORE_DIR,
  CORE_INDEX,
  MIN_RATIO,
  ORIENTATIONS,
  SYNC_MODES,
  PAGE_TURN_SPEEDS,
  VIEW_MODES,
  SHOW_COVER,
  LAYOUT_TABLE,
  IPC_PREFIX,
  REQUIRED_OPS,
  invalid,
  isPlainNumber,
  requireInt,
  clamp,
  close,
  closeArray,
  clampRatios,
  resizeDivider,
  switchOrientation,
  linkedGroup,
  resolveSyncTargets,
  applySync,
  normalizeBookId,
  dragAssign,
  makeDb,
  makeCtx,
  createOracleStore,
  loadCore,
  collectCoreSurface,
  findCoreFn,
  skipIfNoCore
};
