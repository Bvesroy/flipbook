/* ============================================================================
   test/batch5/handwriting/helpers.js

   Shared, dependency-free helpers for the Feature 49 (handwriting) suite.
   NOT a test file: node --test test/batch5/handwriting/*.test.js ignores it.

   The core module (main/batch5/handwriting/**) is written by another agent in
   the same swarm. Every require is therefore defensive: a missing module is
   reported as a skip; a module that exists but throws on require is reported
   as a hard failure (a real syntax/runtime defect must never hide as a skip).
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const FEATURE_DIR = path.join(ROOT, 'main', 'batch5', 'handwriting');
const INDEX_PATH = path.join(FEATURE_DIR, 'index.js');
const SHARED_CONTRACT_PATH = path.join(ROOT, 'main', 'batch5', 'contract.js');

function walk(dir, out) {
  out = out || [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile() && p.endsWith('.js')) out.push(p);
  }
  return out.sort();
}

/** Naive comment stripper: enough for "no PDF mutation API in code" scans.
 *  The [^:] guard keeps https:// from being mistaken for a line comment. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

function sourceText() {
  return walk(FEATURE_DIR)
    .map((f) => '/* ' + path.basename(f) + ' */\n' + fs.readFileSync(f, 'utf8'))
    .join('\n');
}

const cache = { modules: null, errors: [] };

/** Dynamic, try/catch require of every .js file in the feature directory. */
function modules() {
  if (cache.modules) return cache.modules;
  const out = [];
  for (const file of walk(FEATURE_DIR)) {
    try {
      out.push({ file: path.relative(FEATURE_DIR, file), exports: require(file) });
    } catch (err) {
      cache.errors.push({ file: path.relative(FEATURE_DIR, file), error: err });
    }
  }
  cache.modules = out;
  return out;
}

function loadErrors() {
  modules();
  return cache.errors.slice();
}

/** Returns null only when index.js does not exist yet. Throws a real error
 *  when it exists but cannot be required. */
function featureModule() {
  if (!fs.existsSync(INDEX_PATH)) return null;
  const bad = cache.errors.find((e) => e.file === 'index.js');
  if (bad) throw bad.error;
  const hit = modules().find((m) => m.file === 'index.js');
  return hit ? hit.exports : null;
}

function allExports() {
  const out = [];
  for (const m of modules()) {
    if (!m.exports || (typeof m.exports !== 'object' && typeof m.exports !== 'function')) continue;
    for (const [name, value] of Object.entries(m.exports)) {
      out.push({ from: m.file, name, value });
    }
  }
  return out;
}

/** Locate an export by candidate names first, then by shape. */
function findExport(candidates, predicate) {
  const entries = allExports();
  for (const name of candidates) {
    const hit = entries.find((e) => e.name === name && predicate(e.value));
    if (hit) return hit;
  }
  return entries.find((e) => predicate(e.value)) || null;
}

function method(obj, names) {
  if (!obj || typeof obj !== 'object') return null;
  for (const name of names) {
    if (typeof obj[name] === 'function') return { name, fn: obj[name].bind(obj) };
  }
  return null;
}

function values(obj, acc) {
  acc = acc || [];
  if (obj == null) return acc;
  if (typeof obj !== 'object') {
    acc.push(obj);
    return acc;
  }
  if (Array.isArray(obj)) {
    for (const v of obj) values(v, acc);
    return acc;
  }
  for (const v of Object.values(obj)) values(v, acc);
  return acc;
}

function hasValue(obj, needle) {
  return values(obj).some((v) => v === needle);
}

function strings(obj, acc) {
  acc = acc || [];
  if (obj == null) return acc;
  if (typeof obj === 'string') {
    acc.push(obj);
    return acc;
  }
  if (typeof obj !== 'object') return acc;
  if (Array.isArray(obj)) {
    for (const v of obj) strings(v, acc);
    return acc;
  }
  for (const v of Object.values(obj)) strings(v, acc);
  return acc;
}

const FONT_FILE_RE = /\.(?:ttf|otf|woff2?|eot|svg)(?:$|[^a-z])/i;
const PDF_MUTATION_PATTERNS = [
  /\brequire\s*\(\s*['"]pdf-lib['"]\s*\)/i,
  /\bPDFDocument\b/,
  /\bdrawText\s*\(/,
  /\bembedFont\s*\(/,
  /\bsaveAs\s*\(/,
  /\bwriteFileSync\s*\(/,
  /\bcreateWriteStream\s*\(/,
  /\bfs\s*\.\s*writeFile/
];

function freshDb() {
  // Harness fix (environment, not behaviour): the checked-in better-sqlite3
  // binary is compiled for NODE_MODULE_VERSION 125 while plain `node` here is
  // v26 (module version 147), so require('better-sqlite3') throws
  // ERR_DLOPEN_FAILED before any test can run. Node's built-in synchronous
  // SQLite driver implements the exec/prepare/run/get/all/close surface the
  // Batch 5 core actually uses, so use it as the in-memory fixture instead.
  // The assertions still exercise the real SQL schema and real persistence.
  let db;
  try {
    const Database = require('better-sqlite3');
    db = new Database(':memory:');
  } catch (err) {
    if (err && err.code !== 'ERR_DLOPEN_FAILED' && !/NODE_MODULE_VERSION/.test(String(err && err.message))) throw err;
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(':memory:');
    if (typeof db.pragma !== 'function') {
      db.pragma = function (spec) { return db.exec('PRAGMA ' + String(spec).replace(/^PRAGMA\s+/i, '')); };
    }
  }
  // Some feature services declare book_id REFERENCES books(id); SQLite does
  // not enforce FK by default, but seed the table so either mode behaves.
  db.exec("CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL DEFAULT (datetime('now')))");
  for (let i = 1; i <= 600; i++) {
    try { db.prepare('INSERT OR IGNORE INTO books (id) VALUES (?)').run(i); } catch (_) { break; }
  }
  return db;
}

function makeCtx(db) {
  return {
    db,
    app: null,
    settings: {},
    ai: null,
    log() {}
  };
}

/** Require the feature or skip this test while the core agent is still
 *  writing it. Syntax/runtime errors propagate instead of skipping. */
function requireFeature(t) {
  const feature = featureModule();
  if (!feature) {
    t.skip('main/batch5/handwriting/index.js not present yet (core agent building concurrently)');
    return null;
  }
  return feature;
}

module.exports = {
  ROOT,
  FEATURE_DIR,
  INDEX_PATH,
  SHARED_CONTRACT_PATH,
  walk,
  stripComments,
  sourceText,
  modules,
  loadErrors,
  featureModule,
  allExports,
  findExport,
  method,
  values,
  hasValue,
  strings,
  FONT_FILE_RE,
  PDF_MUTATION_PATTERNS,
  freshDb,
  makeCtx,
  requireFeature
};
