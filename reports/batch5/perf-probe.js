#!/usr/bin/env node
/* ============================================================================
   Batch 5 cross-cutting performance probe (read-only, plain Node, no Electron).

   What it does
   ------------
   Measures pure-model operations at the five scale points Batch 5 must survive:
     1. 1000 logical tabs                (feature 41, workspace-tabs/model.js)
     2. 4-pane layout state              (feature 42, split-view model)
     3. 10k vector annotations           (feature 43, drawing-studio/core.js)
     4. 10k sticky notes                 (feature 44, sticky-notes model)
     5. 1000-step DAG reading trail      (feature 50, reading-trails model)

   Module discovery is dynamic: for each scenario a list of candidate pure-model
   paths is tried. A module that does not exist on disk is reported as `pending`
   (a parallel swarm may still be writing it). A module that exists but exposes
   no recognised pure-model entry point is reported as `present-unmeasured`.
   Where a module is pending, a clearly labelled `reference-inline` workload
   exercises the same data SHAPE with plain objects. That number is a cost floor
   for the shape, NOT a measurement of the unlanded feature.

   Read-only guarantees
   --------------------
   - No writes of any kind (no fs.writeFile, no SQLite, no IPC).
   - No Electron, no DOM, no network, no user database.
   - Only `require` of pure CommonJS/UMD model files under this repository.

   Run:  node reports/batch5/perf-probe.js
   (with clean heap deltas: node --expose-gc reports/batch5/perf-probe.js)
   ============================================================================ */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const N_TABS = 1000;
const N_PANES = 4;
const N_ANNOTATIONS = 10000;
const N_NOTES = 10000;
const N_TRAIL_STEPS = 1000;

const lines = [];
function say(s) { lines.push(String(s)); process.stdout.write(String(s) + '\n'); }

// ---------------------------------------------------------------- utilities --

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function msNow() {
  return Number(process.hrtime.bigint()) / 1e6;
}

/** Measure one synchronous operation. GC (when available) is OUTSIDE the window. */
function measure(label, source, fn) {
  if (global.gc) global.gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const rssBefore = process.memoryUsage().rss;
  const t0 = process.hrtime.bigint();
  let detail = null;
  let error = null;
  try {
    detail = fn();
  } catch (err) {
    error = String((err && err.message) || err);
  }
  const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const usage = process.memoryUsage();
  const rec = {
    case: label,
    source,
    status: error ? 'ERROR' : 'measured',
    wallMs: Math.round(wallMs * 1000) / 1000,
    heapDeltaMB: Math.round((usage.heapUsed - heapBefore) / 1048576 * 1000) / 1000,
    rssDeltaMB: Math.round((usage.rss - rssBefore) / 1048576 * 1000) / 1000,
    detail: detail || undefined,
    error: error || undefined
  };
  say(fmt(rec));
  return rec;
}

function fmt(r) {
  const parts = [
    `  ${r.case}`,
    `source=${r.source}`,
    `status=${r.status}`,
    `wall=${r.wallMs}ms`,
    `heapΔ=${r.heapDeltaMB}MB`,
    `rssΔ=${r.rssDeltaMB}MB`
  ];
  if (r.detail) parts.push(`detail=${JSON.stringify(r.detail)}`);
  if (r.error) parts.push(`error=${JSON.stringify(r.error)}`);
  return parts.join('  ');
}

function pending(label, candidates) {
  say(`  ${label}  source=pending  status=pending  missing=${JSON.stringify(candidates)}`);
}

/** Try a candidate path. Distinguish absent file from a broken module. */
function load(candidates) {
  for (const rel of candidates) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      return { ok: true, rel, module: require(abs) };
    } catch (err) {
      return { ok: false, rel, error: String((err && err.message) || err).split('\n')[0] };
    }
  }
  return { ok: false, pending: true };
}

/** Pick the first exported function whose name matches one of `names`. */
function pickFn(module, names) {
  for (const name of names) {
    if (module && typeof module[name] === 'function') return { name, fn: module[name] };
  }
  return null;
}

function header() {
  say('=== FlipBook Batch 5 — read-only performance probe ===');
  say(`at=${new Date().toISOString()}  node=${process.version}  platform=${process.platform}/${process.arch}`);
  say(`root=${ROOT}  gcForced=${Boolean(global.gc)}  (no Electron, no DB, no writes)`);
  say('Scale: 1000 tabs | 4 panes | 10000 annotations | 10000 notes | 1000 DAG steps');
  say('');
}

// ------------------------------------------------------- 1. 1000 tabs --------

function caseTabs() {
  say('[1] 1000 logical tabs — feature 41');
  const candidates = ['main/batch5/workspace-tabs/model.js', 'renderer/batch5/workspace-tabs/core.js'];
  const loaded = load(candidates);
  if (!loaded.ok) {
    if (loaded.pending) pending('workspace-tabs pure model', candidates);
    else say(`  workspace-tabs pure model  source=${loaded.rel}  status=error  error=${JSON.stringify(loaded.error)}`);
    // Reference floor: plain-object workspace with the same shape (id/bookId/view/status).
    measure('reference-inline: 1000 tab objects + LRU suspend sweep', 'reference-inline', () => {
      const rand = lcg(41);
      const tabs = [];
      for (let i = 0; i < N_TABS; i++) {
        tabs.push({
          id: `t${i}`, bookId: i % 250, title: `Tab ${i}`, status: 'loading',
          lastActiveAt: i, pinned: i % 97 === 0,
          view: { page: 1 + (i % 50), zoom: 100 }, location: { page: 1 + (i % 50) }
        });
      }
      const loadedTabs = tabs.filter((t) => t.status === 'loading');
      const excess = loadedTabs.length - 8;
      loadedTabs.filter((t) => t.id !== tabs[N_TABS - 1].id && !t.pinned)
        .sort((a, b) => a.lastActiveAt - b.lastActiveAt)
        .slice(0, Math.max(0, excess))
        .forEach((t) => { t.status = 'suspended'; });
      const json = JSON.stringify(tabs);
      return { tabs: tabs.length, suspended: tabs.filter((t) => t.status === 'suspended').length, bytes: json.length };
    });
    say('');
    return;
  }

  const M = loaded.module;
  say(`  module=${loaded.rel}`);
  const need = ['createWorkspace', 'addTab', 'toStorage', 'hydrate', 'applyBudget', 'setBudget', 'activateTab'];
  const missing = need.filter((n) => typeof M[n] !== 'function');
  if (missing.length) {
    say(`  status=present-unmeasured  missingExports=${JSON.stringify(missing)}`);
    say('');
    return;
  }

  let ws = null;
  measure('build 1000 tabs (addTab)', loaded.rel, () => {
    ws = M.createWorkspace();
    for (let i = 0; i < N_TABS; i++) {
      M.addTab(ws, { bookId: i % 250, title: `Tab ${i}`, view: { page: 1 + (i % 50) } });
    }
    return { tabs: ws.tabs.length };
  });
  measure('stats(ws)', loaded.rel, () => M.stats(ws));
  measure('setBudget maxActive=8 + activateTab(middle) → LRU suspend', loaded.rel, () => {
    M.setBudget(ws, { maxActive: 8, enabled: true });
    const target = ws.tabs[Math.floor(N_TABS / 2)].id;
    M.activateTab(ws, target);
    return { suspended: ws.tabs.filter((t) => t.status === 'suspended').length, activeId: ws.activeTabId === target };
  });
  measure('toStorage → hydrate (crash-recovery round trip)', loaded.rel, () => {
    const saved = M.toStorage(ws);
    const restored = M.hydrate(saved);
    return { bytes: JSON.stringify(saved).length, tabs: restored.tabs.length };
  });
  if (typeof M.saveSnapshot === 'function' && typeof M.restoreSnapshot === 'function') {
    measure('saveSnapshot + restoreSnapshot (1000 tabs)', loaded.rel, () => {
      const snap = M.saveSnapshot(ws, 'perf-probe');
      const out = M.restoreSnapshot(ws, snap.id);
      return { snapshots: M.listSnapshots ? M.listSnapshots().length : null, tabs: out && out.tabs };
    });
  }
  if (typeof M.closeTabs === 'function') {
    measure('closeTabs(force) 200 tabs', loaded.rel, () => {
      const ids = ws.tabs.slice(0, 200).map((t) => t.id);
      const out = M.closeTabs(ws, ids, { force: true });
      return { closed: out.tabs ? out.tabs.length : null, remaining: ws.tabs.length };
    });
  }
  say('');
}

// ------------------------------------------------------ 2. 4-pane layout -----

function casePanes() {
  say('[2] 4-pane layout state — feature 42');
  const candidates = [
    'main/batch5/split-view/model.js', 'main/batch5/split-view/layout.js',
    'renderer/batch5/split-view/core.js'
  ];
  const loaded = load(candidates);
  const fn = loaded.ok ? pickFn(loaded.module, ['setLayout', 'normalizeLayout', 'normalize', 'createLayout', 'createState']) : null;
  if (!fn) {
    if (loaded.pending) pending('split-view pure model', candidates);
    else if (!loaded.ok) say(`  split-view pure model  source=${loaded.rel}  status=error  error=${JSON.stringify(loaded.error)}`);
    else say(`  split-view pure model  source=${loaded.rel}  status=present-unmeasured  recognizedEntryPoint=none`);
    measure('reference-inline: 4-pane layout normalize ×1000', 'reference-inline', () => {
      let last = null;
      for (let n = 0; n < 1000; n++) {
        const panes = [];
        for (let p = 0; p < N_PANES; p++) {
          const ratio = Math.min(1, Math.max(0, (p + 1) / N_PANES));
          panes.push({
            id: `p${p}`, bookId: (n + p) % 250, page: 1 + ((n + p) % 100),
            x: p / N_PANES, y: 0, w: 1 / N_PANES, h: 1,
            visible: true, active: p === (n % N_PANES), ratio
          });
        }
        const sum = panes.reduce((s, p) => s + p.ratio, 0);
        panes.forEach((p) => { p.ratio = Math.round(p.ratio / sum * 1000) / 1000; });
        last = { panes, activePane: panes.findIndex((p) => p.active) };
      }
      return { panes: last.panes.length, activePane: last.activePane };
    });
    say('');
    return;
  }

  const layout = {
    orientation: 'horizontal', ratios: [0.25, 0.25, 0.25, 0.25], activePane: 1,
    panes: Array.from({ length: N_PANES }, (_, i) => ({
      id: `p${i}`, bookId: i + 1, page: 1 + i, rect: { x: i / N_PANES, y: 0, w: 1 / N_PANES, h: 1 }
    }))
  };
  measure(`4-pane ${fn.name} ×1000`, loaded.rel, () => {
    let last = null;
    for (let i = 0; i < 1000; i++) last = fn.fn(layout, i % N_PANES);
    return { panes: layout.panes.length, returned: last != null };
  });
  say('');
}

// ------------------------------------------- 3. 10k vector annotations -------

function caseAnnotations() {
  say('[3] 10k vector annotations — feature 43');
  const candidates = ['renderer/batch5/drawing-studio/core.js', 'main/batch5/drawing-studio/model.js'];
  const loaded = load(candidates);
  if (!loaded.ok) {
    if (loaded.pending) pending('drawing-studio pure core', candidates);
    else say(`  drawing-studio pure core  source=${loaded.rel}  status=error  error=${JSON.stringify(loaded.error)}`);
    say('');
    return;
  }
  const C = loaded.module;
  const need = ['makeRecord', 'normalizeAll', 'sortForRender', 'hitTest', 'defaultLayers', 'createHistory'];
  const missing = need.filter((n) => typeof C[n] !== 'function');
  if (missing.length) {
    say(`  status=present-unmeasured  missingExports=${JSON.stringify(missing)}`);
    say('');
    return;
  }
  say(`  module=${loaded.rel}`);
  const rand = lcg(43);
  const raw = [];
  const types = ['pen', 'freehand', 'line', 'rectangle', 'circle', 'text', 'sticky'];
  measure('build 10000 makeRecord(...)', loaded.rel, () => {
    for (let i = 0; i < N_ANNOTATIONS; i++) {
      const type = types[i % types.length];
      const data = (type === 'pen' || type === 'freehand')
        ? { points: Array.from({ length: 12 }, (_, k) => [rand(), rand(), 0.5, 0]) }
        : { a: { x: rand(), y: rand() }, b: { x: rand(), y: rand() }, text: `a${i}` };
      raw.push(C.makeRecord({ id: `a${i}`, type, bookId: 1, page: 1 + (i % 100), data, zIndex: i }));
    }
    return { count: raw.length };
  });
  let items = null;
  measure('normalizeAll(10000, bookId=1)', loaded.rel, () => {
    items = C.normalizeAll(raw, 1);
    return { count: items.length };
  });
  const layers = C.defaultLayers();
  measure('sortForRender(10000) — incremental render ordering', loaded.rel, () => {
    const sorted = C.sortForRender(items, layers);
    return { count: sorted.length, firstLayer: sorted.length ? sorted[0].layerId : null };
  });
  measure('hitTest ×500 over 10000 annotations', loaded.rel, () => {
    let hits = 0;
    for (let i = 0; i < 500; i++) {
      const a = items[(i * 37) % items.length];
      if (C.hitTest(a, a.x + a.width / 2, a.y + a.height / 2, { tolerance: 0.01 })) hits++;
    }
    return { hits, tests: 500 };
  });
  measure('createHistory.push(10000-item document) — undo cost', loaded.rel, () => {
    const history = C.createHistory(20);
    const pushed = history.push({ items: [] }, { items });
    return { pushed, undoDepth: history.depth().undo };
  });
  say('');
}

// --------------------------------------------------- 4. 10k notes ------------

function caseNotes() {
  say('[4] 10k sticky notes — feature 44');
  const candidates = [
    'main/batch5/sticky-notes/model.js', 'main/batch5/sticky-notes/index.js',
    'renderer/batch5/sticky-notes/core.js'
  ];
  const loaded = load(candidates);
  const fn = loaded.ok ? pickFn(loaded.module, ['normalizeNote', 'normalizeAll', 'upsert', 'normalize']) : null;
  if (!fn) {
    if (loaded.pending) pending('sticky-notes pure model', candidates);
    else if (!loaded.ok) say(`  sticky-notes pure model  source=${loaded.rel}  status=error  error=${JSON.stringify(loaded.error)}`);
    else say(`  sticky-notes pure model  source=${loaded.rel}  status=present-unmeasured  recognizedEntryPoint=none`);
    measure('reference-inline: 10000 notes + tag filter ×20', 'reference-inline', () => {
      const rand = lcg(44);
      const tones = ['butter', 'mint', 'sky', 'lilac', 'peach', 'rose'];
      const notes = [];
      for (let i = 0; i < N_NOTES; i++) {
        notes.push({
          id: `n${i}`, bookId: i % 250, page: 1 + (i % 100),
          text: `note ${i} ${'word '.repeat(8)}`, tone: tones[i % tones.length],
          tags: [`tag${i % 40}`, i % 3 === 0 ? 'research' : 'private'],
          x: rand(), y: rand(), w: 0.1, h: 0.08, class: i % 5 === 0 ? 'ai' : 'user'
        });
      }
      let matched = 0;
      for (let pass = 0; pass < 20; pass++) {
        matched = notes.filter((n) => n.tags.includes('research') && n.bookId === (pass % 250)).length;
      }
      return { notes: notes.length, matched };
    });
    say('');
    return;
  }
  measure(`${N_NOTES} × ${fn.name}`, loaded.rel, () => {
    const rand = lcg(44);
    const raw = [];
    for (let i = 0; i < N_NOTES; i++) {
      raw.push({
        id: `n${i}`, bookId: i % 250, page: 1 + (i % 100), text: `note ${i}`,
        x: rand(), y: rand(), w: 0.1, h: 0.08
      });
    }
    let last = null;
    for (const n of raw) last = fn.fn(n);
    return { count: raw.length, returned: last != null };
  });
  say('');
}

// -------------------------------------------- 5. 1000-step DAG trail ---------

function caseTrail() {
  say('[5] 1000-step DAG reading trail — feature 50');
  const candidates = [
    'main/batch5/reading-trails/model.js', 'main/batch5/reading-trails/graph.js',
    'renderer/batch5/reading-trails/core.js'
  ];
  const loaded = load(candidates);
  const fn = loaded.ok ? pickFn(loaded.module, ['graph', 'normalizeGraph', 'validateDag', 'topoSort', 'normalize']) : null;
  if (!fn) {
    if (loaded.pending) pending('reading-trails pure model', candidates);
    else if (!loaded.ok) say(`  reading-trails pure model  source=${loaded.rel}  status=error  error=${JSON.stringify(loaded.error)}`);
    else say(`  reading-trails pure model  source=${loaded.rel}  status=present-unmeasured  recognizedEntryPoint=none`);
    measure('reference-inline: 1000-node DAG, cycle check + topo order ×10', 'reference-inline', () => {
      const rand = lcg(50);
      const nodes = [];
      for (let i = 0; i < N_TRAIL_STEPS; i++) {
        const parents = [];
        if (i > 0) parents.push(Math.floor(rand() * i));
        if (i > 2 && i % 7 === 0) parents.push(Math.floor(rand() * i));
        nodes.push({ id: `s${i}`, bookId: i % 25, page: 1 + (i % 100), parents, note: `step ${i}` });
      }
      let order = [];
      for (let pass = 0; pass < 10; pass++) {
        const index = new Map(nodes.map((n) => [n.id, n]));
        const state = new Map();
        order = [];
        let acyclic = true;
        function visit(n) {
          if (state.get(n.id) === 2) return;
          if (state.get(n.id) === 1) { acyclic = false; return; }
          state.set(n.id, 1);
          for (const p of n.parents) {
            const parent = index.get(`s${p}`);
            if (parent) visit(parent);
          }
          state.set(n.id, 2);
          order.push(n.id);
        }
        for (const n of nodes) visit(n);
        if (!acyclic) throw new Error('reference DAG unexpectedly cyclic');
      }
      return { nodes: nodes.length, topoLength: order.length };
    });
    say('');
    return;
  }
  const nodes = [];
  for (let i = 0; i < N_TRAIL_STEPS; i++) {
    nodes.push({
      id: `s${i}`, bookId: i % 25, page: 1 + (i % 100),
      parents: i > 0 ? [`s${i - 1}`] : [], note: `step ${i}`
    });
  }
  measure(`graph() over ${N_TRAIL_STEPS} steps ×10`, loaded.rel, () => {
    let last = null;
    for (let i = 0; i < 10; i++) last = fn.fn({ nodes, edges: nodes.flatMap((n) => n.parents.map((p) => ({ from: p, to: n.id }))) });
    return { nodes: nodes.length, returned: last != null };
  });
  say('');
}

// ------------------------------------------------------------------- main ----

header();
caseTabs();
casePanes();
caseAnnotations();
caseNotes();
caseTrail();
say('=== end ===');
