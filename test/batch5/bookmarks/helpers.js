/* ============================================================================
   Test adapter for Batch 5 / feature 48 (Advanced Bookmarks & Navigation).

   The implementation is built by a parallel "core" agent against
   docs/batch5/CONTRACT.md. At authoring time main/batch5/bookmarks/** does not
   exist yet, so this adapter:

     1. requires the feature module DYNAMICALLY, inside try/catch, with a single
        clear error when it has not landed (node:test reports a normal failure
        rather than aborting the whole file);
     2. supplies a real, functional in-memory SQLite handle on plain `node`.
        better-sqlite3 is compiled against Electron's Node ABI on this machine,
        so plain `node --test` cannot load it; node:sqlite DatabaseSync is used
        as the portable fallback. Under Electron/npm test the native module wins.
     3. resolves service methods from an ordered list of canonical names then
        regex aliases, because CONTRACT §2/§5 locks only the module shape and
        the `list`/`upsert`/`navigate` ops — internal verb names are not pinned.
        A missing verb throws and names the methods that ARE available, so no
        assertion can pass vacuously.

   Nothing here requires Electron. No implementation file is touched.
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const TEST_DIR = __dirname;
const ROOT = path.resolve(TEST_DIR, '..', '..', '..');
const MODULE_DIR = path.join(ROOT, 'main', 'batch5', 'bookmarks');
const MODULE_PATH = path.join(MODULE_DIR, 'index.js');
const CONTRACT_PATH = path.join(ROOT, 'main', 'batch5', 'contract.js');

/* ------------------------------------------------------------------ paths */

function modulePath() {
  return process.env.B5_BOOKMARKS_MODULE
    ? path.resolve(process.env.B5_BOOKMARKS_MODULE)
    : MODULE_PATH;
}

/* ----------------------------------------------------------------- loading */

function loadContract() {
  try {
    return require(CONTRACT_PATH);
  } catch (err) {
    throw new Error(
      `[bookmarks] shared contract ${CONTRACT_PATH} could not be loaded: ${err.message}`
    );
  }
}

/**
 * Dynamic require. The file is checked first so a MODULE_NOT_FOUND raised by a
 * *dependency* of an existing module is never mistaken for "not built yet".
 */
function loadModule() {
  const target = modulePath();
  if (!fs.existsSync(target)) {
    throw new Error(
      '[bookmarks] IMPLEMENTATION NOT PRESENT YET — expected ' + target +
      '. The core agent is building main/batch5/bookmarks/** concurrently; ' +
      'this failure is expected until that module lands. Set B5_BOOKMARKS_MODULE ' +
      'to test a contract-compliant module at another path.'
    );
  }
  try {
    return require(target); // dynamic require, never at file top level
  } catch (err) {
    throw new Error(
      `[bookmarks] module at ${target} exists but failed to load: ${err.message}`
    );
  }
}

/** True when the real module is on disk (useful for reporting, not for gating). */
function implementationPresent() {
  return fs.existsSync(modulePath());
}

/* ----------------------------------------------------------------- fake DB */

/** DDL copied verbatim from main/store.js:122-129 (the legacy, untouched table). */
const LEGACY_DDL = [
  'CREATE TABLE IF NOT EXISTS books (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);',
  'CREATE TABLE IF NOT EXISTS bookmarks (',
  '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,',
  '  page INTEGER NOT NULL,',
  '  label TEXT,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\'))',
  ');',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_bookmarks_book_page ON bookmarks(book_id, page);'
].join('\n');

/**
 * Attach a SQL log + better-sqlite3 compatibility shims to a DatabaseSync.
 * Node rows have a null prototype; normalise them so deepEqual works.
 */
function decorate(db, sqlLog) {
  const exec0 = db.exec.bind(db);
  db.exec = function (sql) { sqlLog.push(String(sql)); return exec0(sql); };
  const prepare0 = db.prepare.bind(db);
  db.prepare = function (sql) {
    sqlLog.push(String(sql));
    const stmt = prepare0(sql);
    const all0 = stmt.all ? stmt.all.bind(stmt) : null;
    const get0 = stmt.get ? stmt.get.bind(stmt) : null;
    if (all0) stmt.all = function () { return all0.apply(stmt, arguments).map(function (r) { return Object.assign({}, r); }); };
    if (get0) stmt.get = function () { const r = get0.apply(stmt, arguments); return r == null ? r : Object.assign({}, r); };
    return stmt;
  };
  if (typeof db.pragma !== 'function') {
    db.pragma = function (text) { return exec0('PRAGMA ' + String(text)); };
  }
  if (typeof db.transaction !== 'function') {
    db.transaction = function (fn) {
      return function () {
        const args = arguments;
        let result;
        try {
          exec0('BEGIN');
          result = fn.apply(this, args);
          exec0('COMMIT');
        } catch (err) {
          try { exec0('ROLLBACK'); } catch (_) { /* already rolled back */ }
          throw err;
        }
        return result;
      };
    };
  }
  return db;
}

/**
 * Return {db, kind, sqlLog, tableNames, close}.
 * kind === 'native' under Electron; kind === 'node-sqlite' on plain node.
 * A DDL-capturing shim is the last resort if neither SQLite binding exists.
 */
function createDb(options) {
  const o = options || {};
  const sqlLog = [];

  // Prefer the real native module when the runtime ABI matches (npm test).
  try {
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    decorate(db, sqlLog);
    db.exec('PRAGMA foreign_keys = ON');
    if (o.legacy !== false) db.exec(LEGACY_DDL);
    return finish(db, 'native', sqlLog);
  } catch (_) { /* fall through — ABI mismatch is expected under plain node */ }

  // Portable functional fallback: Node 22+/26 built-in sqlite.
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = decorate(new DatabaseSync(':memory:'), sqlLog);
    db.exec('PRAGMA foreign_keys = ON');
    if (o.legacy !== false) db.exec(LEGACY_DDL);
    return finish(db, 'node-sqlite', sqlLog);
  } catch (_) { /* fall through to the DDL shim */ }

  // Last resort: record DDL only. Behavioural tests will report this loudly.
  const tables = new Set();
  const shim = {
    exec(sql) {
      String(sql).split(';').forEach(function (part) {
        if (!part.trim()) return;
        sqlLog.push(part);
        const m = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`\[]?([A-Za-z0-9_]+)["'`\]]?/gi.exec(part);
        if (m) tables.add(m[1]);
      });
    },
    prepare(sql) {
      sqlLog.push(String(sql));
      return { run() { return { changes: 0, lastInsertRowid: 0 }; }, get() { return undefined; }, all() { return []; }, iterate() { return []; } };
    },
    pragma() { return []; },
    transaction(fn) { return function () { return fn.apply(this, arguments); }; },
    close() {}
  };
  shim.exec(LEGACY_DDL);
  return finish(shim, 'shim', sqlLog, tables);
}

function finish(db, kind, sqlLog, knownTables) {
  function tableNames() {
    if (kind !== 'shim') {
      try {
        return db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(function (r) { return r.name; }).sort();
      } catch (_) { /* fall through */ }
    }
    return Array.from(knownTables || []).sort();
  }
  function legacyRows() {
    if (kind === 'shim') return [];
    return db.prepare('SELECT * FROM bookmarks ORDER BY id ASC').all().map(function (r) { return Object.assign({}, r); });
  }
  function legacySchema() {
    if (kind === 'shim') return null;
    return db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name IN ('bookmarks','idx_bookmarks_book_page') ORDER BY name").all()
      .map(function (r) { return Object.assign({}, r); });
  }
  return {
    db: db,
    kind: kind,
    sqlLog: sqlLog,
    tableNames: tableNames,
    legacyRows: legacyRows,
    legacySchema: legacySchema,
    close: function () { try { db.close(); } catch (_) {} }
  };
}

/** File-backed DB for the restart/persistence test. */
function createFileDb(prefix) {
  const file = path.join(os.tmpdir(), `b5-bookmarks-${process.pid}-${prefix || 'x'}-${Date.now()}.sqlite`);
  const { DatabaseSync } = require('node:sqlite');
  const sqlLog = [];
  const db = decorate(new DatabaseSync(file), sqlLog);
  db.exec(LEGACY_DDL);
  return { file: file, db: db, kind: 'node-sqlite', sqlLog: sqlLog, path: file, close: function () { try { db.close(); } catch (_) {} } };
}

function reopenFileDb(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = decorate(new DatabaseSync(file), []);
  return { file: file, db: db, kind: 'node-sqlite', close: function () { try { db.close(); } catch (_) {} } };
}

/* ----------------------------------------------------------------- settings */

function makeSettings(values) {
  const map = new Map(Object.entries(values || {}));
  return {
    get: function (k, d) { return map.has(k) ? map.get(k) : d; },
    set: function (k, v) { map.set(k, v); return this; },
    has: function (k) { return map.has(k); },
    getAll: function () { return Object.fromEntries(map); }
  };
}

async function makeService(mod, overrides) {
  const o = overrides || {};
  const ctx = {
    db: o.db,
    app: o.app || { getPath: function () { return ROOT; }, on: function () {}, whenReady: function () { return Promise.resolve(); } },
    settings: o.settings || makeSettings(o.settingsValues),
    ai: o.ai || {},
    log: o.log || { info: function () {}, warn: function () {}, error: function () {}, debug: function () {} },
    now: o.now || function () { return new Date().toISOString(); }
  };
  const service = await mod.createService(ctx);
  assert.ok(service && typeof service === 'object', 'createService(ctx) must return a service object');
  return { ctx: ctx, service: service };
}

async function fresh(mod, overrides) {
  const o = overrides || {};
  const box = o.box || createDb(o.dbOptions);
  const built = await makeService(mod, Object.assign({}, o, { db: box.db }));
  return { box: box, ctx: built.ctx, service: built.service };
}

/* ----------------------------------------------------- method resolution   */

function methodNames(service) {
  return Object.keys(service || {}).filter(function (k) { return typeof service[k] === 'function'; });
}

/** Canonical names first, then regex aliases. Never regex-match a partial word. */
function findMethod(service, op, label) {
  const names = methodNames(service);
  const canon = CANON[op] || [];
  for (const name of canon) {
    if (typeof service[name] === 'function') return service[name].bind(service);
  }
  const patterns = (ALIAS[op] || []).map(function (p) { return p instanceof RegExp ? p : new RegExp('^' + p + '$', 'i'); });
  for (const re of patterns) {
    const hit = names.find(function (n) { return re.test(n); });
    if (hit) return service[hit].bind(service);
  }
  throw new Error(
    `[bookmarks] service is missing a ${label || op} method (canonical: ${canon.join(', ') || '(none)'}). ` +
    `Available methods: ${names.join(', ') || '(none)'}`
  );
}

function findMethodOrNull(service, op) {
  try { return findMethod(service, op); } catch (_) { return null; }
}

async function call(service, op, args, label) {
  const fn = findMethod(service, op, label);
  return await fn(args);
}

/** Call but capture thrown errors (invalid-input paths may throw or return). */
async function attempt(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (error) { return { ok: false, error: error }; }
}

/* -------------------------------------------------------- result adaptation */

function unwrap(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (value.ok === true && 'data' in value) return value.data;
    if ('data' in value && Object.keys(value).length <= 3) return value.data;
    if ('items' in value && Array.isArray(value.items)) return value.items;
    if ('bookmarks' in value && Array.isArray(value.bookmarks)) return value.bookmarks;
    if ('folders' in value && Array.isArray(value.folders)) return value.folders;
  }
  return value;
}

function asArray(value, key) {
  const v = unwrap(value);
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object' && Array.isArray(v[key])) return v[key];
  return null;
}

function assertArray(value, label, key) {
  const arr = asArray(value, key);
  assert.ok(arr, `${label}: expected an array (or {${key}:[...]}), got ${JSON.stringify(value)}`);
  return arr;
}

function idOf(row) {
  if (row == null) return null;
  if (typeof row !== 'object') return row;
  for (const key of ['id', 'bookmarkId', 'uid', 'key', '_id']) {
    if (row[key] != null) return row[key];
  }
  return null;
}

function sameId(a, b) { return String(a) === String(b); }

function field(row, names) {
  if (!row || typeof row !== 'object') return undefined;
  for (const key of names) {
    if (row[key] != null) return row[key];
  }
  return undefined;
}

function kindOf(row) { return field(row, ['kind', 'type']); }
function titleOf(row) { return field(row, ['title', 'name', 'label']); }
function colorOf(row) { return field(row, ['color', 'colour']); }
function folderIdOf(row) { return field(row, ['folderId', 'folder_id', 'parentId', 'parent_id']); }
function tagsOf(row) {
  const raw = field(row, ['tags', 'tagList']);
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') { try { const p = JSON.parse(raw); return Array.isArray(p) ? p.map(String) : [raw]; } catch (_) { return [raw]; } }
  return [];
}
function noteOf(row) { return field(row, ['note', 'notes', 'text', 'comment']); }
function refOf(row) {
  const direct = field(row, ['ref', 'location', 'sourceRef', 'position']);
  if (direct && typeof direct === 'object') return direct;
  return row && typeof row === 'object' ? row : {};
}
function bookIdOf(row) { return field(refOf(row), ['bookId', 'book_id', 'documentId', 'document_id']); }
function pageOf(row) { return field(refOf(row), ['page', 'pageNumber']); }

/** Tolerant superset payload: the implementation can pick its own field names. */
function bookmarkInput(o) {
  const base = {
    id: o.id,
    kind: o.kind || 'page',
    type: o.kind || 'page',
    title: o.title,
    name: o.title,
    label: o.title,
    color: o.color,
    folderId: o.folderId,
    folder_id: o.folderId,
    tags: o.tags,
    note: o.note,
    text: o.note,
    bookId: o.bookId,
    book_id: o.bookId,
    page: o.page,
    chapter: o.chapter,
    section: o.section,
    quote: o.quote,
    rect: o.rect
  };
  base.ref = {
    bookId: o.bookId, book_id: o.bookId, page: o.page,
    chapter: o.chapter, section: o.section, quote: o.quote, rect: o.rect
  };
  base.location = base.ref;
  base.sourceRef = base.ref;
  return base;
}

function folderInput(o) {
  return {
    id: o.id,
    name: o.name,
    title: o.name,
    parentId: o.parentId,
    parent_id: o.parentId,
    color: o.color
  };
}

/** Update payload that also carries a superset of positional aliases. */
function movePayload(id, parentId) {
  return {
    id: id, folderId: id, folder_id: id,
    parentId: parentId, parent_id: parentId, newParentId: parentId,
    targetId: parentId, to: parentId, dest: parentId
  };
}

/* ------------------------------------------------ locked candidate verb sets */

const CANON = {
  list: ['list', 'listBookmarks', 'getBookmarks', 'all'],
  upsert: ['upsert', 'upsertBookmark', 'addBookmark', 'createBookmark', 'saveBookmark', 'add', 'create', 'save'],
  get: ['get', 'getBookmark', 'findBookmark', 'byId'],
  remove: ['remove', 'removeBookmark', 'deleteBookmark', 'delete'],
  navigate: ['navigate', 'navigateBookmark', 'goTo', 'visit', 'openAt'],
  folders: ['listFolders', 'folders', 'getFolders', 'allFolders'],
  upsertFolder: ['upsertFolder', 'addFolder', 'createFolder', 'saveFolder'],
  moveFolder: ['moveFolder', 'move', 'moveBookmarkFolder'],
  removeFolder: ['removeFolder', 'deleteFolder'],
  search: ['search', 'searchBookmarks', 'find'],
  recent: ['recent', 'recentBookmarks', 'lastUsed'],
  history: ['history', 'visits', 'listHistory', 'getHistory'],
  visit: ['visit', 'recordVisit', 'addVisit', 'touch', 'markVisited'],
  lastPosition: ['lastPosition', 'getLastPosition', 'restoreLastPosition', 'resume', 'getResumePoint'],
  tags: ['tags', 'listTags', 'allTags', 'getTags']
};

const ALIAS = {
  list: [/^list.*bookmark/i, /^get.*bookmark/i],
  upsert: [/^upsert/i, /^(add|create|save).*bookmark/i],
  get: [/^get.*bookmark/i, /^find.*bookmark/i, /^by.?id$/i],
  remove: [/^(remove|delete).*bookmark/i, /^(remove|delete)$/i],
  navigate: [/^navigate/i, /^goto/i, /^open.?at$/i],
  folders: [/^list.*folder/i, /^get.*folder/i, /^folders$/i],
  upsertFolder: [/^upsert.*folder/i, /^(add|create|save).*folder/i],
  moveFolder: [/^move.*folder/i, /^.*folder.*move$/i],
  removeFolder: [/^(remove|delete).*folder/i],
  search: [/^search/i],
  recent: [/^recent/i, /^last.?used$/i],
  history: [/^history/i, /^visits?$/i],
  visit: [/^record.*visit/i, /^add.*visit/i, /^touch$/i, /^visit$/i],
  lastPosition: [/^last.?position/i, /^restore.?last/i, /^resume/i],
  tags: [/^list.*tags?$/i, /^all.?tags?$/i, /^tags?$/i]
};

const KINDS = Object.freeze(['page', 'chapter', 'equation', 'figure', 'reference']);

module.exports = {
  ROOT: ROOT,
  MODULE_DIR: MODULE_DIR,
  MODULE_PATH: MODULE_PATH,
  LEGACY_DDL: LEGACY_DDL,
  KINDS: KINDS,
  loadContract: loadContract,
  loadModule: loadModule,
  modulePath: modulePath,
  implementationPresent: implementationPresent,
  createDb: createDb,
  createFileDb: createFileDb,
  reopenFileDb: reopenFileDb,
  makeSettings: makeSettings,
  makeService: makeService,
  fresh: fresh,
  methodNames: methodNames,
  findMethod: findMethod,
  findMethodOrNull: findMethodOrNull,
  call: call,
  attempt: attempt,
  unwrap: unwrap,
  asArray: asArray,
  assertArray: assertArray,
  idOf: idOf,
  sameId: sameId,
  field: field,
  kindOf: kindOf,
  titleOf: titleOf,
  colorOf: colorOf,
  folderIdOf: folderIdOf,
  tagsOf: tagsOf,
  noteOf: noteOf,
  refOf: refOf,
  bookIdOf: bookIdOf,
  pageOf: pageOf,
  bookmarkInput: bookmarkInput,
  folderInput: folderInput,
  movePayload: movePayload,
  CANON: CANON,
  ALIAS: ALIAS
};
