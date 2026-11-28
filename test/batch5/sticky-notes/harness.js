/* =============================================================================
   Feature 44 (sticky-notes) — test harness.

   The core agent builds main/batch5/sticky-notes/** concurrently with this
   suite. This harness therefore NEVER assumes the implementation is on disk:
   every require goes through try/catch. When a module or a method is absent the
   individual tests are skipped with an explicit reason (never silently pass),
   and they become live assertions the moment the implementation lands.

   No Electron, no better-sqlite3: better-sqlite3 is compiled against the
   Electron Node ABI and cannot be required by plain `node` (verified:
   ERR_DLOPEN_FAILED). We test pure logic and a fake, recording DB handle only.
   ========================================================================== */
'use strict';

const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const MAIN = path.join(ROOT, 'main', 'batch5', 'sticky-notes');

// Coordinator-owned helper — guaranteed present, pure, Node-loadable.
const CONTRACT = require(path.join(ROOT, 'main', 'batch5', 'contract.js'));

function tryRequire(file) {
  try {
    return { mod: require(file), error: null };
  } catch (err) {
    // Swallow MODULE_NOT_FOUND (not built yet) and ERR_DLOPEN_FAILED
    // (native module built for Electron ABI). Surface everything else through
    // the recorded error so a real bug is not hidden.
    return { mod: null, error: err };
  }
}

/* ---- Load the contract entry point ------------------------------------- */
const indexResult = tryRequire(path.join(MAIN, 'index.js'));
const index =
  indexResult.mod && typeof indexResult.mod === 'object' ? indexResult.mod : null;

/* ---- Load any pure sub-modules the core agent may have created ---------- */
const MODULE_CANDIDATES = [
  'model.js', 'core.js', 'notes.js', 'service.js', 'rich-text.js',
  'sanitize.js', 'coordinates.js', 'geometry.js', 'checklist.js', 'tags.js',
  'search.js', 'links.js', 'journal.js', 'ai-guard.js', 'util.js',
  'helpers.js', 'types.js', 'store.js', 'db.js', 'contract.js'
];
const pure = [];
const loadErrors = {};
if (indexResult.error) loadErrors['index.js'] = String(indexResult.error.message || indexResult.error);
for (const name of MODULE_CANDIDATES) {
  const r = tryRequire(path.join(MAIN, name));
  if (r.mod && typeof r.mod === 'object') pure.push({ name, mod: r.mod });
  else if (r.error && r.error.code === 'MODULE_NOT_FOUND') {
    // expected while the tree is partial — not an error worth reporting
  } else if (r.error) {
    loadErrors[name] = String(r.error.message || r.error);
  }
}

/* ---- Fake, recording DB handle ----------------------------------------- */
function makeFakeDb() {
  const calls = [];
  const stmt = {
    run() { return { changes: 1 }; },
    get() { return undefined; },
    all() { return []; },
    finalize() {}
  };
  return {
    _calls: calls,
    exec(sql) { calls.push({ kind: 'exec', sql: String(sql) }); return this; },
    prepare(sql) { calls.push({ kind: 'prepare', sql: String(sql) }); return stmt; },
    pragma() { return []; },
    transaction(fn) { return function (...args) { return fn(...args); }; },
    close() {}
  };
}

const ctx = {
  db: makeFakeDb(),
  app: null,
  settings: { get() { return null; }, set() {} },
  ai: null,
  log: { info() {}, warn() {}, error() {}, debug() {} }
};

let service = null;
let serviceError = null;
if (index && typeof index.createService === 'function') {
  try {
    service = index.createService(ctx);
  } catch (err) {
    serviceError = err;
  }
}

/* ---- Function registry: name -> [{fn, where}] --------------------------- */
const fns = new Map();
function addFns(obj, where) {
  if (!obj || typeof obj !== 'object') return;
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value !== 'function') continue;
    if (!fns.has(key)) fns.set(key, []);
    fns.get(key).push({ fn: value, where });
  }
}
addFns(index, 'index');
addFns(service, 'service');
for (const p of pure) addFns(p.mod, p.name);

/** First function matching any of the supplied alias names. */
function resolve(...names) {
  for (const name of names) {
    const entries = fns.get(name);
    if (entries && entries.length) return { name, where: entries[0].where, fn: entries[0].fn };
  }
  return null;
}

/** Every function matching the alias names, in discovery order. */
function resolveAll(...names) {
  const out = [];
  for (const name of names) {
    const entries = fns.get(name);
    if (entries) for (const e of entries) out.push({ name, where: e.where, fn: e.fn });
  }
  return out;
}

/** Unwrap a permissive {ok:true,data} envelope without breaking raw returns. */
function unwrap(value) {
  if (value && typeof value === 'object' && value.ok === true && Object.prototype.hasOwnProperty.call(value, 'data')) {
    return value.data;
  }
  return value;
}

/**
 * Try an ordered list of [fnOrNull, argsArray] attempts; return the first that
 * does not throw. Keeps tests alive across plausible API shapes.
 */
function firstSuccess(attempts) {
  const errors = [];
  for (const [fn, args] of attempts) {
    if (typeof fn !== 'function') continue;
    try {
      return { value: unwrap(fn(...args)), fn, errors };
    } catch (err) {
      errors.push(err);
    }
  }
  return { value: undefined, fn: null, errors };
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.notes)) return value.notes;
  if (value && Array.isArray(value.items)) return value.items;
  if (value && Array.isArray(value.data)) return value.data;
  return null;
}

const featureMissing = !index && pure.length === 0;
function skipReason(capability) {
  if (featureMissing) return 'main/batch5/sticky-notes/** not present yet (built concurrently)';
  return `capability not exposed: ${capability}`;
}

module.exports = {
  ROOT, MAIN,
  CONTRACT,
  tryRequire,
  index, indexResult,
  pure, loadErrors,
  ctx, makeFakeDb,
  service, serviceError,
  fns, resolve, resolveAll,
  unwrap, firstSuccess, asArray,
  featureMissing, skipReason
};
