/* ============================================================================
   test/batch5/reading-trails/helpers.js

   Test adapter for Batch 5 / feature 50 (Research Reading Trails & Knowledge
   Navigation). EXCLUSIVE WRITE SCOPE: test/batch5/reading-trails/** only.

   Design constraints
   ------------------
   * The core implementation (main/batch5/reading-trails/**) is being built by
     another agent concurrently. Every require of feature code is DYNAMIC and
     inside try/catch. Absence is reported as an explicit skip, never as a
     silent pass, and becomes live assertions as soon as the module lands.
   * plain `node --test` cannot load better-sqlite3 on this machine (the native
     addon is compiled against the Electron Node ABI — verified:
     ERR_DLOPEN_FAILED). Node v26's built-in `node:sqlite` DatabaseSync is used
     instead, with small better-sqlite3 compatibility shims (`pragma`,
     `transaction`). No Electron, no user DB.
   * docs/batch5/CONTRACT.md pins the module shape, the b5_ table prefix, and
     exactly three trail IPC ops (:list / :upsert / :graph). It does NOT pin
     internal service verb names, payload field names, suggestion semantics,
     or integration payload keys. Every such choice below is marked ASSUMED,
     is tolerant of common synonyms, and is recorded in REPORT.md as a gap.
   * The adapter deliberately keeps the feature under test as the only source
     of truth: no production file is monkeypatched, stubbed, or edited.
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const CORE_DIR = path.join(ROOT, 'main', 'batch5', 'reading-trails');
const CORE_INDEX = path.join(CORE_DIR, 'index.js');
const CONTRACT_PATH = path.join(ROOT, 'main', 'batch5', 'contract.js');
const IPC_PREFIX = 'batch5:reading-trails:';

/* -------------------------------------------------------------------------- */
/* Loading: dynamic require with try/catch                                    */
/* -------------------------------------------------------------------------- */

function loadContract() {
  try {
    return require(CONTRACT_PATH);
  } catch (err) {
    throw new Error('[reading-trails] shared contract.js could not be loaded: ' + err.message);
  }
}

function loadCore() {
  const result = { mod: null, error: null, missing: false, pure: [], loadErrors: {} };
  if (!fs.existsSync(CORE_INDEX)) {
    result.missing = true;
    result.error = new Error(
      '[reading-trails] IMPLEMENTATION NOT PRESENT — expected ' + CORE_INDEX +
      '. The core agent is building main/batch5/reading-trails/** concurrently.'
    );
    result.loadErrors['index.js'] = result.error.message;
  } else {
    try {
      const mod = require(CORE_INDEX); // dynamic, never at file top level
      if (mod && typeof mod === 'object') result.mod = mod;
      else result.error = new Error('[reading-trails] index.js did not export an object');
    } catch (err) {
      result.error = err;
    }
  }

  // A core agent may put DAG logic in a pure submodule. Discover it without
  // assuming filenames, so graph/cycle tests can exercise it when present.
  if (fs.existsSync(CORE_DIR)) {
    let names = [];
    try { names = fs.readdirSync(CORE_DIR).filter((n) => n.endsWith('.js')); } catch (_) { /* ignore */ }
    for (const name of names) {
      const full = path.join(CORE_DIR, name);
      if (full === CORE_INDEX) continue;
      try {
        const m = require(full);
        if (m && typeof m === 'object' && !Array.isArray(m)) result.pure.push({ name, mod: m });
      } catch (err) {
        if (err && err.code !== 'MODULE_NOT_FOUND') result.loadErrors[name] = String(err.message || err);
      }
    }
  }
  return result;
}

const CORE = loadCore();
/** True only when the index module is loadable. Pure submodules alone are not
 *  enough to claim the contract surface exists. */
function coreReady() {
  return !!(CORE.mod && typeof CORE.mod.createService === 'function' &&
    typeof CORE.mod.registerIpc === 'function' && typeof CORE.mod.migrate === 'function');
}

/** Call from a test that needs the complete contract surface. Returns false
 *  after registering an explicit skip reason; the test must then `return`. */
function requireCore(t) {
  if (coreReady()) return true;
  t.skip('core module not available: ' + (CORE.error ? CORE.error.message : 'incomplete index exports'));
  return false;
}

/* -------------------------------------------------------------------------- */
/* SQLite fixture (node:sqlite; better-sqlite3 ABI-incompatible with node)    */
/* -------------------------------------------------------------------------- */

function compatDb(db) {
  const sqlLog = [];
  Object.defineProperty(db, '_sqlLog', { value: sqlLog, enumerable: false, configurable: true });
  const exec0 = db.exec.bind(db);
  db.exec = function (sql) { sqlLog.push(String(sql)); return exec0(sql); };
  const prepare0 = db.prepare.bind(db);
  db.prepare = function (sql) { sqlLog.push(String(sql)); return prepare0(sql); };
  if (typeof db.pragma !== 'function') {
    db.pragma = function (spec) {
      return db.exec('PRAGMA ' + String(spec).replace(/^PRAGMA\s+/i, ''));
    };
  }
  if (typeof db.transaction !== 'function') {
    db.transaction = function (fn) {
      return function () {
        db.exec('BEGIN');
        try {
          const value = fn.apply(this, arguments);
          db.exec('COMMIT');
          return value;
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
          throw err;
        }
      };
    };
  }
  return db;
}

function openSqlite(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = compatDb(new DatabaseSync(file));
  db.exec(`
    CREATE TABLE IF NOT EXISTS books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      author TEXT,
      path TEXT,
      page_count INTEGER NOT NULL DEFAULT 100
    )
  `);
  return db;
}

function seedBooks(db) {
  const stmt = db.prepare('INSERT INTO books (id, title, author, path, page_count) VALUES (?, ?, ?, ?, ?)');
  stmt.run(1, 'Foundations of Physics', 'A. Author', '/books/physics.pdf', 400);
  stmt.run(2, 'Quantum Field Theory', 'B. Author', '/books/qft.pdf', 300);
  stmt.run(3, 'Research Methods', 'C. Author', '/books/methods.pdf', 250);
}

function createDb() {
  const db = openSqlite(':memory:');
  seedBooks(db);
  return db;
}

function tempDbPath() {
  return path.join(os.tmpdir(), 'b5-reading-trails-' + process.pid + '-' + crypto.randomUUID() + '.sqlite');
}

/* -------------------------------------------------------------------------- */
/* Service + IPC construction                                                 */
/* -------------------------------------------------------------------------- */

function makeSettings(values) {
  const map = new Map(Object.entries(values || {}));
  return {
    get(k, d) { return map.has(k) ? map.get(k) : d; },
    set(k, v) { map.set(k, v); return this; },
    has(k) { return map.has(k); },
    getAll() { return Object.fromEntries(map); }
  };
}

function makeLog() {
  const events = [];
  return {
    events,
    info(...a) { events.push(['info', ...a]); },
    warn(...a) { events.push(['warn', ...a]); },
    error(...a) { events.push(['error', ...a]); },
    debug(...a) { events.push(['debug', ...a]); }
  };
}

function makeIpc() {
  const handlers = new Map();
  const registrations = [];
  const broadcasts = [];
  const ipcMain = {
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error('duplicate ipcMain.handle for ' + channel);
      registrations.push(channel);
      handlers.set(channel, fn);
    },
    removeHandler(channel) { handlers.delete(channel); }
  };
  return {
    ipcMain,
    handlers,
    registrations,
    broadcasts,
    broadcast(channel, payload) { broadcasts.push({ channel, payload }); }
  };
}

async function makeService(mod, overrides) {
  const o = overrides || {};
  const db = o.db || createDb();
  if (o.migrate !== false && typeof mod.migrate === 'function') mod.migrate(db);
  const ctx = {
    db,
    app: o.app || { getPath() { return ROOT; }, on() {}, whenReady() { return Promise.resolve(); } },
    settings: o.settings || makeSettings(o.settingsValues),
    ai: o.ai || {
      ask() { return Promise.resolve({ citations: [], answer: '' }); },
      research() { return Promise.resolve({ questions: [] }); }
    },
    log: o.log || makeLog()
  };
  const service = await mod.createService(ctx);
  assert.ok(service && typeof service === 'object',
    'createService(ctx) must return a plain service object');
  return { db, ctx, service };
}

async function fresh(overrides) {
  const mod = CORE.mod;
  const box = await makeService(mod, overrides || {});
  const ipc = makeIpc();
  if (typeof mod.registerIpc === 'function') {
    mod.registerIpc({ ipcMain: ipc.ipcMain, service: box.service, broadcast: ipc.broadcast });
  }
  return Object.assign(box, { ipc });
}

/* -------------------------------------------------------------------------- */
/* Capability discovery (contract pins only :list / :upsert / :graph)         */
/* -------------------------------------------------------------------------- */

const CAP = {
  list:    { ipc: [/^list$/i],                         fn: [/^list(trails)?$/i, /gettrails/i, /alltrails/i] },
  get:     { ipc: [/^get$/i, /^byid$/i],                fn: [/^gettrail$/i, /^findtrail$/i, /^readtrail$/i] },
  upsert:  { ipc: [/^upsert$/i, /^save$/i, /^create$/i], fn: [/^upsert(trail)?$/i, /^(create|save|add)(trail)?$/i, /^puttrail$/i] },
  graph:   { ipc: [/^graph$/i],                         fn: [/^graph$/i, /^getgraph$/i, /^buildgraph$/i, /^trailgraph$/i] },
  addNode: { ipc: [/add.*node/i, /add.*step/i],         fn: [/add.*(node|step)/i, /append.*(node|step)/i] },
  reorder: { ipc: [/reorder/i, /move.*node/i],          fn: [/reorder/i, /^move(node|step|trail)?$/i, /setorder/i] },
  complete:{ ipc: [/complete/i, /markdone/i],           fn: [/complete/i, /markdone/i, /setdone/i] },
  note:    { ipc: [/note/i],                            fn: [/note/i, /annotate/i] },
  suggest: { ipc: [/suggest/i],                         fn: [/suggest/i, /propose/i] },
  confirm: { ipc: [/confirm/i, /accept/i],              fn: [/confirm/i, /accept/i] },
  path:    { ipc: [/path$/i, /saveas/i],                fn: [/path/i, /course/i] },
  course:  { ipc: [/course/i],                          fn: [/course/i] },
  export:  { ipc: [/^export/i],                         fn: [/^export/i, /serialize/i] },
  import:  { ipc: [/^import/i],                         fn: [/^import/i, /deserialize/i] },
  integrate:{ ipc: [/integrat/i, /knowledge/i, /researchlab/i], fn: [/integrat/i, /knowledge/i, /researchlab/i] }
};

function fnTable(box) {
  const out = [];
  const seen = new Set();
  function add(obj, where) {
    if (!obj || typeof obj !== 'object') return;
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] !== 'function' || seen.has(obj[key])) continue;
      seen.add(obj[key]);
      out.push({ name: key, fn: obj[key].bind(obj), where });
    }
  }
  add(box.service, 'service');
  for (const m of CORE.pure) add(m.mod, m.name);
  return out;
}

function findChannel(box, cap) {
  const patterns = CAP[cap] ? CAP[cap].ipc : [];
  for (const re of patterns) {
    const hit = Array.from(box.ipc.handlers.keys()).find((c) => c.startsWith(IPC_PREFIX) && re.test(c.slice(IPC_PREFIX.length)));
    if (hit) return hit;
  }
  return null;
}

function findFunctions(box, cap) {
  const patterns = CAP[cap] ? CAP[cap].fn : [];
  const fns = fnTable(box);
  const hits = [];
  for (const re of patterns) {
    for (const entry of fns) {
      if (re.test(entry.name) && !hits.includes(entry)) hits.push(entry);
    }
  }
  return hits;
}

function fakeEvent() {
  return { sender: { id: 1 }, senderId: 1, frameId: 0, returnValue: undefined };
}

function unwrap(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (value.ok === true && 'data' in value) return value.data;
    if (value.error && 'data' in value && Object.keys(value).length <= 3) return value.data;
  }
  return value;
}

/**
 * Invoke a capability through an IPC handler when one exists, otherwise
 * through a discovered service/pure function. `args` may be an object or an
 * array; arity >= 2 gets (id, payload) which matches the repo's existing
 * ipc/service conventions.
 */
function combinedPayload(args) {
  if (!Array.isArray(args)) return args;
  if (args.length === 0) return undefined;
  if (args.length === 1) return args[0];
  const base = (args[0] && typeof args[0] === 'object') ? Object.assign({}, args[0]) : {};
  if (args[0] != null && typeof args[0] !== 'object') {
    base.id = args[0];
    base.trailId = args[0];
  }
  for (let i = 1; i < args.length; i += 1) {
    const extra = args[i];
    if (Array.isArray(extra)) {
      base.ids = extra;
      base.order = extra;
      base.nodeIds = extra;
      base.idsInOrder = extra;
    } else if (extra && typeof extra === 'object') {
      Object.assign(base, extra);
      base.patch = extra;
    } else if (extra != null) {
      base.value = extra;
    }
  }
  return base;
}

async function callCap(box, cap, args, options) {
  const opts = options || {};
  const channel = findChannel(box, cap);
  if (channel && !opts.serviceOnly) {
    const handler = box.ipc.handlers.get(channel);
    const payload = combinedPayload(args);
    const value = handler.length >= 2
      ? await handler(fakeEvent(), payload)
      : await handler(payload);
    return { ok: true, via: channel, value: unwrap(value) };
  }
  const hits = findFunctions(box, cap);
  if (!hits.length) {
    const names = fnTable(box).map((e) => e.where + ':' + e.name).join(', ') || '(none)';
    return { ok: false, via: null, error: new Error('no ' + cap + ' function; available: ' + names) };
  }
  const errors = [];
  for (const hit of hits) {
    try {
      let value;
      if (hit.fn.length >= 2 && Array.isArray(args) && args.length >= 2) {
        value = await hit.fn(args[0], args[1]);
      } else {
        value = await hit.fn(Array.isArray(args) ? combinedPayload(args) : args);
      }
      return { ok: true, via: hit.where + ':' + hit.name, value: unwrap(value) };
    } catch (err) {
      errors.push(hit.where + ':' + hit.name + ' -> ' + err.message);
    }
  }
  return { ok: false, via: null, error: new Error(cap + ' failed: ' + errors.join(' | ')) };
}

async function attempt(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (error) { return { ok: false, error }; }
}

/** An operation "rejected" when it threw, returned a false-ish envelope, or
 *  returned an object carrying an explicit error field. */
function isRejection(res) {
  if (!res.ok) return true;
  const v = res.value;
  if (v === false || v == null) return true;
  if (typeof v === 'object' && !Array.isArray(v)) {
    if (v.ok === false) return true;
    if (typeof v.error === 'string' && v.error) return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Shape-tolerant readers                                                     */
/* -------------------------------------------------------------------------- */

function arrayField(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    if (Array.isArray(obj[key])) return obj[key];
  }
  return null;
}

function trailsOf(value) {
  const v = unwrap(value);
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') {
    for (const key of ['trails', 'items', 'list', 'results', 'data']) {
      if (Array.isArray(v[key])) return v[key];
    }
    // A single trail returned from `get`/`upsert`.
    if (nodesOf(v)) return [v];
  }
  return null;
}

function nodesOf(trail) {
  let v = unwrap(trail);
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  if (v.trail && typeof v.trail === 'object') v = v.trail;
  if (v.data && typeof v.data === 'object' && nodesOf(v.data)) v = v.data;
  return arrayField(v, ['nodes', 'steps', 'items', 'entries', 'chapters', 'positions']);
}

function nodeId(node) {
  if (node == null) return null;
  if (typeof node !== 'object') return node;
  for (const key of ['id', 'nodeId', 'stepId', 'key', 'uid', 'slug']) {
    if (node[key] != null) return node[key];
  }
  return null;
}

function keyOf(value) {
  if (value && typeof value === 'object') value = nodeId(value);
  return value == null ? null : String(value);
}

function findNode(trail, id) {
  const nodes = nodesOf(trail) || [];
  const k = keyOf(id);
  return nodes.find((n) => keyOf(n) === k) || null;
}

function trailId(trail) {
  if (!trail || typeof trail !== 'object') return null;
  for (const key of ['id', 'trailId', 'uid', 'key']) {
    if (trail[key] != null) return trail[key];
  }
  return null;
}

function trailTitle(trail) {
  if (!trail || typeof trail !== 'object') return null;
  for (const key of ['title', 'name', 'label']) {
    if (typeof trail[key] === 'string') return trail[key];
  }
  return null;
}

function edgesOf(value) {
  const v = unwrap(value);
  const container = Array.isArray(v) ? { edges: v } : v;
  if (!container || typeof container !== 'object') return [];
  const raw = arrayField(container, ['edges', 'links', 'arcs', 'connections', 'relations']) || [];
  const out = [];
  for (const e of raw) {
    if (!e || typeof e !== 'object') continue;
    const from = e.from != null ? e.from : (e.source != null ? e.source : (e.parent != null ? e.parent : e.a));
    const to = e.to != null ? e.to : (e.target != null ? e.target : (e.child != null ? e.child : e.b));
    if (from != null && to != null) out.push({ from: keyOf(from), to: keyOf(to) });
  }
  // Also derive edges from per-node parent lists when the export omits edges.
  const nodes = nodesOf(container) || nodesOf(container.trail) || [];
  for (const n of nodes) {
    const parents = arrayField(n, ['parents', 'parentIds', 'prereqs', 'requires', 'dependencies', 'prev', 'from']) || [];
    for (const p of parents) {
      const parentKey = keyOf(p);
      if (parentKey != null && !out.some((e) => e.from === parentKey && e.to === keyOf(n))) {
        out.push({ from: parentKey, to: keyOf(n) });
      }
    }
  }
  return out;
}

function graphOf(value) {
  const v = unwrap(value);
  if (!v || typeof v !== 'object') return null;
  if (Array.isArray(v)) return { nodes: [], edges: edgesOf(v), raw: v };
  const source = v.graph && typeof v.graph === 'object' ? v.graph : v;
  const nodes = nodesOf(source) || arrayField(source, ['vertices']) || [];
  return { nodes, edges: edgesOf(source), raw: source };
}

function parentsOf(node, trail) {
  const keys = ['parents', 'parentIds', 'prereqs', 'requires', 'dependencies', 'prev', 'from'];
  const own = (arrayField(node, keys) || []).map(keyOf).filter((k) => k != null);
  const derived = edgesOf(trail).filter((e) => e.to === keyOf(node)).map((e) => e.from);
  return Array.from(new Set(own.concat(derived)));
}

function childrenOf(node, trail) {
  const keys = ['children', 'childIds', 'next', 'successors', 'successorIds'];
  const own = (arrayField(node, keys) || []).map(keyOf).filter((k) => k != null);
  const derived = edgesOf(trail).filter((e) => e.from === keyOf(node)).map((e) => e.to);
  return Array.from(new Set(own.concat(derived)));
}

function doneOf(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.done === true || node.completed === true || node.complete === true || node.isDone === true) return true;
  if (node.done === false || node.completed === false) return false;
  return /^(done|complete|completed|finished)$/i.test(String(node.status || ''));
}

function noteOf(node) {
  if (!node || typeof node !== 'object') return null;
  for (const key of ['note', 'notes', 'comment', 'annotation', 'text']) {
    if (typeof node[key] === 'string') return node[key];
  }
  return null;
}

function suggestionsOf(value) {
  const v = unwrap(value);
  const container = Array.isArray(v) ? { suggestions: v } : v;
  if (!container || typeof container !== 'object') return [];
  return arrayField(container, ['suggestions', 'proposals', 'candidates', 'recommendations']) || [];
}

function statusOf(item) {
  if (!item || typeof item !== 'object') return null;
  if (typeof item.status === 'string') return item.status;
  if (item.confirmed === true) return 'confirmed';
  if (item.tentative === true) return 'tentative';
  if (typeof item.state === 'string') return item.state;
  return null;
}

function isConfirmed(value) {
  const s = String(statusOf(value) || '').toLowerCase();
  return s === 'confirmed' || s === 'accepted' || s === 'committed' || s === 'done';
}

function isTentative(value) {
  const s = String(statusOf(value) || '').toLowerCase();
  return s === 'tentative' || s === 'proposed' || s === 'suggested' || s === 'pending';
}

/** Detect a directed cycle by DFS over normalized edges. */
function hasCycle(edges, nodeKeys) {
  const ids = nodeKeys || Array.from(new Set(edges.flatMap((e) => [e.from, e.to])));
  const adj = new Map(ids.map((id) => [id, []]));
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    if (!adj.has(e.to)) adj.set(e.to, []);
    adj.get(e.from).push(e.to);
  }
  const state = new Map();
  let found = false;
  function visit(id) {
    if (state.get(id) === 1) { found = true; return; }
    if (state.get(id) === 2) return;
    state.set(id, 1);
    for (const next of adj.get(id) || []) visit(next);
    state.set(id, 2);
  }
  for (const id of adj.keys()) {
    if (found) break;
    visit(id);
  }
  return found;
}

/* -------------------------------------------------------------------------- */
/* Fixtures (ASSUMED payload shapes; probed against the implementation)       */
/* -------------------------------------------------------------------------- */

let titleSeq = 0;
function uniqueTitle(prefix) {
  titleSeq += 1;
  return `${prefix || 'Trail'} ${Date.now().toString(36)}-${titleSeq}`;
}

function loc(bookId, page, extra) {
  return Object.assign({
    bookId,
    page,
    chapter: 'Chapter ' + page,
    section: 'Section ' + page + '.1',
    quote: 'Verbatim passage from book ' + bookId + ' page ' + page,
    rect: { x: 0.05, y: 0.1, w: 0.6, h: 0.2 }
  }, extra || {});
}

function linearSpec(title) {
  return {
    title: title || uniqueTitle('Linear'),
    nodes: [
      Object.assign({ id: 'A' }, loc(1, 3), { parents: [], note: 'start', done: true }),
      Object.assign({ id: 'B' }, loc(1, 4), { parents: ['A'], note: 'middle', done: false }),
      Object.assign({ id: 'C' }, loc(2, 7), { parents: ['B'], note: 'end', done: false })
    ]
  };
}

function diamondSpec(title) {
  return {
    title: title || uniqueTitle('Diamond'),
    nodes: [
      Object.assign({ id: 'A' }, loc(1, 3), { parents: [] }),
      Object.assign({ id: 'B' }, loc(1, 9), { parents: ['A'] }),
      Object.assign({ id: 'C' }, loc(2, 4), { parents: ['A'] }),
      Object.assign({ id: 'D' }, loc(3, 12), { parents: ['B', 'C'] })
    ]
  };
}

function fanSpec(title) {
  return {
    title: title || uniqueTitle('Fan'),
    nodes: [
      Object.assign({ id: 'root' }, loc(1, 1), { parents: [] }),
      Object.assign({ id: 'n1' }, loc(1, 2), { parents: ['root'] }),
      Object.assign({ id: 'n2' }, loc(2, 2), { parents: ['root'] }),
      Object.assign({ id: 'n3' }, loc(3, 2), { parents: ['root'] }),
      Object.assign({ id: 'merge' }, loc(3, 9), { parents: ['n1', 'n2', 'n3'] })
    ]
  };
}

function cycleSpec(title) {
  return {
    title: title || uniqueTitle('Cycle'),
    nodes: [
      Object.assign({ id: 'A' }, loc(1, 1), { parents: ['C'] }),
      Object.assign({ id: 'B' }, loc(1, 2), { parents: ['A'] }),
      Object.assign({ id: 'C' }, loc(1, 3), { parents: ['B'] })
    ]
  };
}

function mapEdges(spec) {
  const out = [];
  for (const n of spec.nodes) {
    for (const p of n.parents || []) out.push({ from: p, to: n.id });
  }
  return out;
}

/** ASSUMED: the contract does not pin a trail payload field name. Probe the
 *  common synonyms and keep the first shape the implementation round-trips
 *  with the expected node count. */
const SHAPES = [
  ['nodes', (s) => ({ title: s.title, nodes: s.nodes, edges: mapEdges(s) })],
  ['steps', (s) => ({ title: s.title, steps: s.nodes, edges: mapEdges(s) })],
  ['items', (s) => ({ name: s.title, title: s.title, items: s.nodes, edges: mapEdges(s) })],
  ['nodes-no-edges', (s) => ({ title: s.title, nodes: s.nodes })]
];

async function listTrails(box) {
  const res = await callCap(box, 'list', {});
  if (!res.ok) return { error: res.error, list: null };
  const list = trailsOf(res.value);
  return { error: null, list };
}

async function findTrailByTitle(box, title) {
  const { list, error } = await listTrails(box);
  if (error || !list) return null;
  return list.find((t) => trailTitle(t) === title) || null;
}

/** Create a trail and return the persisted row plus the payload shape used. */
async function createTrail(box, spec) {
  const failures = [];
  for (const [shapeName, build] of SHAPES) {
    const payload = build(spec);
    const res = await callCap(box, 'upsert', payload);
    if (!res.ok) { failures.push(shapeName + ': ' + res.error.message); continue; }
    const trail = await findTrailByTitle(box, spec.title);
    const nodes = trail && nodesOf(trail);
    if (trail && nodes && nodes.length === spec.nodes.length) {
      return { ok: true, trail, title: spec.title, shape: shapeName, via: res.via, result: res.value };
    }
    failures.push(shapeName + ': persisted trail not found with ' + spec.nodes.length + ' nodes');
  }
  return {
    ok: false,
    error: new Error('could not persist trail "' + spec.title + '": ' + failures.join(' | ')),
    failures
  };
}

async function readTrail(box, title) {
  const trail = await findTrailByTitle(box, title);
  assert.ok(trail, 'trail "' + title + '" must be readable after write');
  return trail;
}

module.exports = {
  ROOT, CORE_DIR, CORE_INDEX, CONTRACT_PATH, IPC_PREFIX,
  CORE, coreReady, requireCore, loadContract, loadCore,
  openSqlite, createDb, seedBooks, tempDbPath, makeSettings, makeLog, makeIpc,
  makeService, fresh, CAP, fnTable, findChannel, findFunctions, callCap,
  attempt, isRejection, unwrap, trailsOf, nodesOf, nodeId, keyOf, findNode,
  trailId, trailTitle, edgesOf, graphOf, parentsOf, childrenOf, doneOf, noteOf,
  suggestionsOf, statusOf, isConfirmed, isTentative, hasCycle,
  uniqueTitle, loc, linearSpec, diamondSpec, fanSpec, cycleSpec, mapEdges,
  listTrails, findTrailByTitle, createTrail, readTrail
};
