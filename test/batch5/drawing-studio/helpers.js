/* ============================================================================
   test/batch5/drawing-studio/helpers.js
   Shared deterministic generators + defensive module discovery for the
   Feature 43 property/contract suites. NOT a test file: node --test only
   collects *.test.js, so this module is loaded by the suites below.

   No Electron, no external libs. All randomness is seeded and reproducible.
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../../..');
const CORE_DIR = path.join(REPO, 'main', 'batch5', 'drawing-studio');
const CORE_INDEX = path.join(CORE_DIR, 'index.js');
const SHARED_CONTRACT = path.join(REPO, 'main', 'batch5', 'contract.js');
const ELECTRON = path.join(
  REPO, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron'
);

// ---------------------------------------------------------------------------
// 1. Deterministic PRNG and generators
// ---------------------------------------------------------------------------

/** mulberry32 — small, fast, deterministic. Same seed => same stream. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rnd, arr) {
  return arr[Math.floor(rnd() * arr.length) % arr.length];
}

function int(rnd, min, max) {
  return min + Math.floor(rnd() * (max - min + 1));
}

/** Round to 6 decimals — the repo's documented page-coordinate precision. */
function q6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function unit(rnd) {
  return q6(rnd());
}

function point(rnd) {
  return { x: unit(rnd), y: unit(rnd) };
}

/** A bbox that is always inside the unit page: x+w <= 1, y+h <= 1. */
function bbox(rnd) {
  const x = q6(rnd() * 0.6);
  const y = q6(rnd() * 0.6);
  return {
    x,
    y,
    w: q6(Math.min(0.4, 1 - x) * rnd()),
    h: q6(Math.min(0.4, 1 - y) * rnd())
  };
}

const KINDS = Object.freeze([
  'stroke', 'arrow', 'line', 'circle', 'ellipse', 'rect',
  'polygon', 'text', 'sticky', 'measure'
]);
const STROKE_TOOLS = Object.freeze(['pen', 'pencil', 'highlighter', 'freehand']);
const LAYERS = Object.freeze(['ink', 'shape', 'connector', 'note', 'text', 'ai']);

function style(rnd) {
  return {
    color: '#' + int(rnd, 0, 0xffffff).toString(16).padStart(6, '0'),
    fillColor: rnd() < 0.2 ? 'transparent' : '#' + int(rnd, 0, 0xffffff).toString(16).padStart(6, '0'),
    opacity: q6(rnd()),
    strokeWidth: q6(rnd() * 0.02),
    strokeCap: pick(rnd, ['round', 'butt', 'square']),
    strokeJoin: pick(rnd, ['round', 'miter', 'bevel']),
    dashArray: rnd() < 0.3 ? [q6(rnd() * 0.02), q6(rnd() * 0.02)] : []
  };
}

function dataFor(rnd, kind) {
  const p1 = point(rnd);
  const p2 = point(rnd);
  switch (kind) {
    case 'stroke': {
      const n = int(rnd, 1, 12);
      const pts = [];
      for (let i = 0; i < n; i++) pts.push([unit(rnd), unit(rnd), q6(rnd()), q6(rnd() * 1e6)]);
      return { tool: pick(rnd, STROKE_TOOLS), points: pts };
    }
    case 'arrow':
      return {
        start: p1, end: p2, head: pick(rnd, ['none', 'small', 'medium', 'large']),
        curved: rnd() < 0.5, dashed: rnd() < 0.5
      };
    case 'line':
      return { start: p1, end: p2, dashed: rnd() < 0.5 };
    case 'circle':
      return { constrained: true };
    case 'ellipse':
      return { rotationDeg: q6(rnd() * 360) };
    case 'rect':
      return { cornerRadius: q6(rnd() * 0.05) };
    case 'polygon':
      return {
        points: [point(rnd), point(rnd), point(rnd), point(rnd)],
        closed: rnd() < 0.7
      };
    case 'text':
      return {
        text: 'sample-' + int(rnd, 0, 9999), fontFamily: 'serif',
        fontSize: q6(0.01 + rnd() * 0.05), weight: pick(rnd, [400, 500, 700]),
        align: pick(rnd, ['left', 'center', 'right']), rotationDeg: q6(rnd() * 360)
      };
    case 'sticky':
      return { text: 'note-' + int(rnd, 0, 9999), paletteId: 'yellow', fontSize: q6(0.01 + rnd() * 0.05) };
    case 'measure':
      return { start: p1, end: p2, unit: pick(rnd, ['px', 'pt', 'mm', 'cm', 'in']), scale: q6(1 + rnd() * 3) };
    default:
      return {};
  }
}

/**
 * A valid b5_drawing record per docs/batch5/drawing-studio/README.md §8.
 * `id` is omitted so it can be used directly as an upsert payload.
 */
function makeRecord(rnd, overrides) {
  const kind = (overrides && overrides.kind) || pick(rnd, KINDS);
  const rec = {
    book_id: 1,
    page: int(rnd, 1, 40),
    kind,
    bbox: bbox(rnd),
    group_id: null,
    locked: false,
    hidden: false,
    z_index: int(rnd, 0, 100),
    layer_id: pick(rnd, LAYERS),
    style: style(rnd),
    data: dataFor(rnd, kind)
  };
  return Object.assign(rec, overrides || {});
}

function makeRecords(rnd, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(makeRecord(rnd));
  return out;
}

/** Projection used for DB round-trip comparison: ignore server-generated fields. */
function canonicalRecord(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  return {
    book_id: rec.book_id == null ? rec.bookId : rec.book_id,
    page: rec.page,
    kind: rec.kind,
    bbox: rec.bbox,
    group_id: rec.group_id == null ? rec.groupId : rec.group_id,
    locked: !!rec.locked,
    hidden: !!rec.hidden,
    z_index: rec.z_index == null ? rec.zIndex : rec.z_index,
    layer_id: rec.layer_id == null ? rec.layerId : rec.layer_id,
    style: rec.style,
    data: rec.data
  };
}

function sortedCanonical(list) {
  return list.map(canonicalRecord).sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b))
  );
}

// ---------------------------------------------------------------------------
// 2. Defensive core-module discovery
// ---------------------------------------------------------------------------

function norm(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function walkJs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkJs(full));
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/**
 * Inject a minimal better-sqlite3 facade when the native binding is built for
 * another ABI (plain node vs Electron). This lets pure validation/geometry
 * tests still load a core module that has a top-level require('better-sqlite3').
 * The facade deliberately throws on real DB use; persistence tests run in the
 * Electron child instead, where the native binding loads correctly.
 */
function installSqliteFacadeIfNeeded() {
  let usable = false;
  try {
    const Database = require('better-sqlite3');
    usable = typeof Database === 'function';
  } catch (_) {
    usable = false;
  }
  if (usable) return false;
  const stubPath = require.resolve('better-sqlite3');
  class FacadeDatabase {
    constructor() {
      throw new Error(
        'better-sqlite3 native binding unavailable in this runtime; ' +
        'persistence tests must run via the Electron child process'
      );
    }
  }
  require.cache[stubPath] = {
    id: stubPath, filename: stubPath, loaded: true, exports: FacadeDatabase,
    children: [], paths: []
  };
  return true;
}

let cachedCore = null;

/**
 * Load the concurrently-written core module without assuming it exists yet.
 * Every require is wrapped: a missing module, a parse error, or an ABI error is
 * recorded rather than thrown, so partially-built trees stay informative.
 */
function loadCore() {
  if (cachedCore) return cachedCore;
  installSqliteFacadeIfNeeded();

  const indexResult = tryRequire(CORE_INDEX);
  const modules = [];
  const registry = new Map();

  if (indexResult.mod) modules.push({ file: CORE_INDEX, exports: indexResult.mod });
  for (const file of walkJs(CORE_DIR)) {
    if (file === CORE_INDEX) continue;
    const r = tryRequire(file);
    if (r.mod) modules.push({ file, exports: r.mod });
  }

  function register(value, dotted) {
    if (typeof value === 'function') {
      const full = norm(dotted);
      const short = norm(String(dotted).split('.').pop());
      if (!registry.has(full)) registry.set(full, { fn: value, path: dotted });
      if (!registry.has(short)) registry.set(short, { fn: value, path: dotted });
    }
  }

  function scan(value, prefix, depth) {
    if (!value || typeof value !== 'object' || depth > 3) return;
    for (const key of Object.keys(value)) {
      let child;
      try { child = value[key]; } catch (_) { continue; }
      register(child, prefix ? prefix + '.' + key : key);
      if (child && typeof child === 'object') scan(child, prefix ? prefix + '.' + key : key, depth + 1);
    }
  }

  for (const m of modules) scan(m.exports, '', 0);

  const service = indexResult.mod && typeof indexResult.mod.createService === 'function'
    ? safeCreateService(indexResult.mod)
    : null;

  cachedCore = {
    present: modules.length > 0,
    index: indexResult.mod,
    indexError: indexResult.error ? String(indexResult.error && indexResult.error.message) : null,
    modules,
    registry,
    service,
    errors: indexResult.error ? [String(indexResult.error.message)] : []
  };
  return cachedCore;
}

function safeCreateService(index) {
  try {
    // No DB available in the plain-node process; pass a lazy throwing facade so
    // methods that do not touch SQL can still be probed.
    const db = {
      prepare() { throw new Error('DB unavailable in plain node'); },
      exec() { throw new Error('DB unavailable in plain node'); }
    };
    return index.createService({ db, log() {} }) || null;
  } catch (_) {
    return null;
  }
}

function tryRequire(file) {
  try {
    return { mod: require(file), error: null };
  } catch (err) {
    return { mod: null, error: err };
  }
}

/** First exported function matching any of the supplied names/aliases. */
function getFn(core, names) {
  for (const name of names) {
    const hit = core.registry.get(norm(name));
    if (hit) return hit;
  }
  return null;
}

/** Try several call shapes against a discovered function; first non-throw wins. */
function callVariants(fn, variants) {
  const errors = [];
  for (const args of variants) {
    try {
      const value = fn.apply(null, args);
      return { value, args, error: null };
    } catch (err) {
      errors.push(String(err && err.message));
    }
  }
  return { value: undefined, args: null, error: errors.join(' | ') };
}

// ---------------------------------------------------------------------------
// 3. Electron-as-node child (real better-sqlite3 :memory: round-trip)
// ---------------------------------------------------------------------------

function runDbChild(seed, count) {
  const helpersPath = path.join(__dirname, 'helpers.js');
  const script = `
    const h = require(${JSON.stringify(helpersPath)});
    try {
      const Database = require('better-sqlite3');
      const core = h.loadCore();
      if (!core.index || typeof core.index.migrate !== 'function') {
        throw new Error('core index.js with migrate() not present');
      }
      if (typeof core.index.createService !== 'function') {
        throw new Error('core index.js with createService() not present');
      }
      const rnd = h.mulberry32(${JSON.stringify(seed)});
      const records = h.makeRecords(rnd, ${JSON.stringify(count)});

      function fresh() {
        const db = new Database(':memory:');
        core.index.migrate(db);
        return { db, svc: core.index.createService({ db, log() {} }) };
      }

      // Probe the upsert payload shape on throwaway DBs so no partial insert
      // can contaminate the measured run.
      const upsertVariants = [
        (r) => ({ record: r }),
        (r) => r,
        (r) => ({ bookId: 1, page: r.page, record: r }),
        (r) => ({ book_id: 1, page: r.page, record: r })
      ];
      let upsertVariant = -1;
      for (let i = 0; i < upsertVariants.length; i++) {
        const t = fresh();
        try {
          t.svc.upsert(upsertVariants[i](records[0]));
          const l = t.svc.list({ bookId: 1 });
          if (Array.isArray(l) && l.length === 1) { upsertVariant = i; break; }
        } catch (_) { /* try next shape */ }
      }
      if (upsertVariant < 0) throw new Error('no working upsert payload shape found');

      const listVariants = [
        () => ({ bookId: 1 }),
        () => ({ book_id: 1 }),
        () => ({}),
        () => undefined
      ];
      const probe = fresh();
      probe.svc.upsert(upsertVariants[upsertVariant](records[0]));
      let listVariant = -1;
      for (let i = 0; i < listVariants.length; i++) {
        try {
          const l = probe.svc.list(listVariants[i]());
          if (Array.isArray(l) && l.length === 1) { listVariant = i; break; }
        } catch (_) { /* try next shape */ }
      }
      if (listVariant < 0) throw new Error('no working list payload shape found');

      // Measured run: migrate twice (idempotency), insert every record.
      const db = new Database(':memory:');
      core.index.migrate(db);
      const schemaBefore = db.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type='table' AND name LIKE 'b5_%' ORDER BY name"
      ).all();
      core.index.migrate(db);
      const schemaAfter = db.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type='table' AND name LIKE 'b5_%' ORDER BY name"
      ).all();
      const svc = core.index.createService({ db, log() {} });
      const saved = records.map((r) => svc.upsert(upsertVariants[upsertVariant](r)));
      const listed = svc.list(listVariants[listVariant]());

      const removeVariants = [
        (id) => ({ id }),
        (id) => id
      ];
      let removeVariant = -1;
      for (let i = 0; i < removeVariants.length; i++) {
        const t = fresh();
        t.svc.upsert(upsertVariants[upsertVariant](records[0]));
        const id = (t.svc.list(listVariants[listVariant]())[0] || {}).id;
        try {
          const res = t.svc.remove(removeVariants[i](id));
          if (t.svc.list(listVariants[listVariant]()).length === 0 && res != null) {
            removeVariant = i; break;
          }
        } catch (_) { /* try next shape */ }
      }
      if (removeVariant < 0) throw new Error('no working remove payload shape found');

      const targetIds = listed.filter((_, i) => i % 3 === 0).map((r) => r.id);
      const removeResults = targetIds.map((id) => svc.remove(removeVariants[removeVariant](id)));
      const afterRemove = svc.list(listVariants[listVariant]());

      // Invalid-input rejection at the service boundary (contract §2: throw on
      // invalid input). Each case is independent; a benign no-op is not enough.
      const base = h.makeRecord(h.mulberry32(777), { kind: 'stroke' });
      const invalidCases = {
        unknownKind: Object.assign({}, base, { kind: 'banana' }),
        nanX: Object.assign({}, base, { bbox: Object.assign({}, base.bbox, { x: NaN }) }),
        nanPoint: Object.assign({}, base, {
          data: { tool: 'pen', points: [[NaN, 0.2, 0.5, 0]] }
        }),
        infiniteY: Object.assign({}, base, { bbox: Object.assign({}, base.bbox, { y: Infinity }) }),
        badOpacity: Object.assign({}, base, {
          style: Object.assign({}, base.style, { opacity: 1.5 })
        }),
        badHex: Object.assign({}, base, {
          style: Object.assign({}, base.style, { color: 'not-a-color' })
        }),
        missingKind: (() => { const c = Object.assign({}, base); delete c.kind; return c; })()
      };
      const invalid = {};
      for (const key of Object.keys(invalidCases)) {
        try {
          svc.upsert(upsertVariants[upsertVariant](invalidCases[key]));
          invalid[key] = { rejected: false };
        } catch (e) {
          invalid[key] = { rejected: true, message: String(e && e.message) };
        }
      }

      // Optional pure helpers: grouping is an involution when exposed by the
      // core. Absence is reported, not fabricated.
      let groupRoundTrip = { available: false };
      if (typeof svc.group === 'function' && typeof svc.ungroup === 'function') {
        try {
          const g = fresh();
          const rs = [0, 1, 2].map(() => g.svc.upsert(
            upsertVariants[upsertVariant](h.makeRecord(h.mulberry32(991), {}))
          ));
          const ids = rs.map((r) => r.id);
          const before = h.sortedCanonical(g.svc.list(listVariants[listVariant]()));
          const gr = g.svc.group({ ids });
          const mid = g.svc.list(listVariants[listVariant]());
          const ug = g.svc.ungroup({ ids });
          const after = h.sortedCanonical(g.svc.list(listVariants[listVariant]()));
          groupRoundTrip = {
            available: true,
            before,
            after,
            groupResult: gr,
            ungroupResult: ug,
            sharedGroupId: mid.length === 3 && mid.every((r) => r.group_id != null && r.group_id === mid[0].group_id)
          };
        } catch (e) {
          groupRoundTrip = { available: true, error: String(e && e.message) };
        }
      }

      process.stdout.write('RESULT ' + JSON.stringify({
        ok: true,
        expected: records,
        saved,
        listed,
        targetIds,
        removeResults,
        afterRemove,
        invalid,
        groupRoundTrip,
        schemaBefore,
        schemaAfter,
        upsertVariant,
        listVariant,
        removeVariant
      }) + '\\n');
    } catch (err) {
      process.stdout.write('RESULT ' + JSON.stringify({
        ok: false, error: String(err && err.message), stack: String(err && err.stack)
      }) + '\\n');
      process.exitCode = 1;
    }
  `;

  if (!fs.existsSync(ELECTRON)) {
    return { ok: false, error: 'Electron binary not found at ' + ELECTRON };
  }
  let stdout;
  try {
    stdout = execFileSync(ELECTRON, ['-e', script], {
      cwd: REPO,
      encoding: 'utf8',
      timeout: 60000,
      env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })
    });
  } catch (err) {
    const text = String((err && err.stdout) || '');
    const line = text.split('\n').filter((l) => l.startsWith('RESULT ')).pop();
    if (line) return JSON.parse(line.slice('RESULT '.length));
    return { ok: false, error: String(err && err.message), stdout: text };
  }
  const line = stdout.split('\n').filter((l) => l.startsWith('RESULT ')).pop();
  if (!line) return { ok: false, error: 'child emitted no RESULT line', stdout };
  return JSON.parse(line.slice('RESULT '.length));
}

module.exports = {
  REPO, CORE_DIR, CORE_INDEX, SHARED_CONTRACT, ELECTRON,
  mulberry32, pick, int, q6, unit, point, bbox,
  KINDS, STROKE_TOOLS, LAYERS,
  style, dataFor, makeRecord, makeRecords, canonicalRecord, sortedCanonical,
  loadCore, getFn, callVariants, tryRequire, norm, walkJs,
  installSqliteFacadeIfNeeded, runDbChild
};
