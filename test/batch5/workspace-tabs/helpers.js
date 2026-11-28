/* ============================================================================
   Test adapter for Batch 5 / feature 41 (workspace-tabs).

   Purpose
   -------
   The feature implementation is built by a parallel "core" agent against
   docs/batch5/CONTRACT.md. At authoring time `main/batch5/workspace-tabs/`
   does not exist yet. These helpers therefore:

     1. require the feature module DYNAMICALLY, inside a try/catch, and throw
        a single clear error when it has not landed (so node:test reports a
        normal test failure instead of aborting the whole file);
     2. provide a :memory: better-sqlite3 handle when the native module is
        loadable, and a faithful DDL-capturing in-memory shim otherwise
        (better-sqlite3 is compiled against Electron's Node ABI, so plain
        `node --test` cannot load it on this machine);
     3. resolve service methods by CANDIDATE NAME PATTERNS, because CONTRACT
        §2/§5 locks only the module shape and the `list` / `openAt` ops — the
        internal service verb names are not specified. If no candidate exists
        the failure names the methods that ARE available.

   No test file requires Electron. No implementation file is touched.
   ========================================================================== */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const TEST_DIR = __dirname;
const ROOT = path.resolve(TEST_DIR, '..', '..', '..');
const MODULE_DIR = path.join(ROOT, 'main', 'batch5', 'workspace-tabs');
const MODULE_PATH = path.join(MODULE_DIR, 'index.js');
const CONTRACT_PATH = path.join(ROOT, 'main', 'batch5', 'contract.js');

/* ------------------------------------------------------------------ loading */

function loadContract() {
  try {
    return require(CONTRACT_PATH);
  } catch (err) {
    throw new Error(
      `[workspace-tabs] shared contract ${CONTRACT_PATH} could not be loaded: ${err.message}`
    );
  }
}

function loadModule() {
  if (!fs.existsSync(MODULE_PATH)) {
    throw new Error(
      '[workspace-tabs] IMPLEMENTATION NOT PRESENT YET — expected ' + MODULE_PATH +
      '. The core agent is building main/batch5/workspace-tabs/** concurrently; ' +
      'this failure is expected until that module lands.'
    );
  }
  try {
    return require(MODULE_PATH); // dynamic require; never at file top level
  } catch (err) {
    throw new Error(
      `[workspace-tabs] module at ${MODULE_PATH} exists but failed to load: ${err.message}`
    );
  }
}

/* ----------------------------------------------------------------- fake DB  */

function makeShim(sqlLog, tables) {
  function record(sql) {
    const text = String(sql);
    sqlLog.push(text);
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`\[]?([A-Za-z0-9_]+)["'`\]]?/gi;
    let m;
    while ((m = re.exec(text))) tables.add(m[1]);
  }
  function statement(sql) {
    record(sql);
    return {
      run() { return { changes: 0, lastInsertRowid: 0 }; },
      get() { return undefined; },
      all() { return []; },
      iterate() { return []; }
    };
  }
  return {
    exec(sql) {
      String(sql).split(';').forEach(function (part) { if (part.trim()) record(part); });
      return undefined;
    },
    prepare: statement,
    pragma() { return []; },
    transaction(fn) { return function () { return fn.apply(this, arguments); }; },
    defaultSafeIntegers() { return this; },
    close() {}
  };
}

/**
 * Return a :memory: DB handle plus an SQL log and table-name view.
 * kind === 'real' when better-sqlite3 loads under the current runtime;
 * otherwise kind === 'shim' (DDL-capturing, no external dependency).
 */
function createDb() {
  const sqlLog = [];
  const tables = new Set(['books']); // model a pre-existing table
  let db;
  let kind;
  try {
    const Database = require('better-sqlite3');
    db = new Database(':memory:');
    kind = 'real';
    const exec0 = db.exec.bind(db);
    db.exec = function (sql) { sqlLog.push(String(sql)); return exec0(sql); };
    const prepare0 = db.prepare.bind(db);
    db.prepare = function (sql) { sqlLog.push(String(sql)); return prepare0(sql); };
    // Seed the pre-existing table so an ALTER/DROP attempt is detectable.
    try {
      exec0("CREATE TABLE books (id INTEGER PRIMARY KEY AUTOINCREMENT)");
      // Tabs reference books by id. Seed enough rows that FK enforcement does
      // not reject a 200-tab stress test; these are fixtures, not app data.
      exec0('BEGIN');
      for (let i = 1; i <= 600; i++) exec0('INSERT INTO books (id) VALUES (' + i + ')');
      exec0('COMMIT');
    } catch (_) {}
  } catch (_) {
    kind = 'shim';
    db = makeShim(sqlLog, tables);
  }
  return {
    db: db,
    kind: kind,
    sqlLog: sqlLog,
    tableNames: function () {
      if (kind === 'real') {
        try {
          return db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(function (r) { return r.name; });
        } catch (_) { /* fall through */ }
      }
      return Array.from(tables);
    },
    close: function () { try { db.close(); } catch (_) {} }
  };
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
    log: o.log || { info: function () {}, warn: function () {}, error: function () {}, debug: function () {} }
  };
  const service = await mod.createService(ctx);
  assert.ok(service && typeof service === 'object', 'createService(ctx) must return a service object');
  return { ctx: ctx, service: service };
}

async function fresh(mod, overrides) {
  const o = overrides || {};
  const box = o.box || createDb();
  const built = await makeService(mod, Object.assign({}, o, { db: box.db }));
  return { box: box, ctx: built.ctx, service: built.service };
}

/* ----------------------------------------------------- method resolution   */

function methodNames(service) {
  return Object.keys(service || {}).filter(function (k) { return typeof service[k] === 'function'; });
}

function asRegexes(patterns) {
  const list = Array.isArray(patterns) ? patterns : [patterns];
  return list.map(function (p) { return p instanceof RegExp ? p : new RegExp(p, 'i'); });
}

function findMethod(service, patterns, label) {
  const names = methodNames(service);
  const regexes = asRegexes(patterns);
  for (const re of regexes) {
    const hit = names.find(function (n) { return re.test(n); });
    if (hit) return service[hit].bind(service);
  }
  throw new Error(
    `[workspace-tabs] service is missing a ${label} method (tried ${regexes.map(String).join(' | ')}). ` +
    `Available methods: ${names.join(', ') || '(none)'}`
  );
}

function findMethodOrNull(service, patterns) {
  const names = methodNames(service);
  for (const re of asRegexes(patterns)) {
    const hit = names.find(function (n) { return re.test(n); });
    if (hit) return service[hit].bind(service);
  }
  return null;
}

async function call(service, patterns, args, label) {
  const fn = findMethod(service, patterns, label || 'operation');
  return await fn(args);
}

/** Call but capture thrown errors (guard paths may throw instead of returning). */
async function attempt(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (error) { return { ok: false, error: error }; }
}

/* -------------------------------------------------------- result adaptation */

function unwrap(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (value.ok === true && 'data' in value) return value.data;
    if ('data' in value && Object.keys(value).length <= 3) return value.data;
    if ('tabs' in value && Array.isArray(value.tabs)) return value.tabs;
  }
  return value;
}

function asTabs(value) {
  const v = unwrap(value);
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') {
    for (const key of ['tabs', 'items', 'list', 'results']) {
      if (Array.isArray(v[key])) return v[key];
    }
  }
  return null;
}

function assertTabs(value, label) {
  const tabs = asTabs(value);
  assert.ok(tabs, `${label}: expected an array of tabs (or {tabs:[...]}), got ${JSON.stringify(value)}`);
  return tabs;
}

function tabId(tab) {
  if (tab == null) return null;
  if (typeof tab !== 'object') return tab;
  for (const key of ['id', 'tabId', 'uid', 'key', '_id']) {
    if (tab[key] != null) return tab[key];
  }
  return null;
}

function isSuspended(tab) {
  if (!tab || typeof tab !== 'object') return false;
  return tab.suspended === true || tab.state === 'suspended' || tab.status === 'suspended' ||
    tab.loaded === false || tab.isLoaded === false;
}

/** Superset payload: let the implementation pick whichever field names it uses. */
function restorePayload(snapshot) {
  const serial = JSON.stringify(snapshot);
  const base = (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) ? snapshot : {};
  return Object.assign({}, base, {
    snapshot: snapshot, data: snapshot, state: snapshot, tabs: base.tabs,
    raw: serial, json: serial
  });
}

/* ------------------------------------------------ locked candidate verb sets */

const OP = {
  list: [/^list$/i, /listtabs|gettabs|alltabs/i],
  create: [/createtab|addtab|newtab|opentab|^open$|^add$|^create$/i, /tab/i],
  openAt: [/^openat$/i, /open.*at/i],
  rename: [/rename|settitle|updatetitle/i, /update/i],
  color: [/setcolor|changecolor|color/i],
  pin: [/pin/i],
  group: [/^groupassign$/i, /^assigngroup$/i, /^setgroup$/i, /group.*assign/i, /group/i],
  reorder: [/reorder|movetab|^move$/i, /order/i],
  close: [/closetab|^close$|remove|delete/i],
  closeGroup: [/closegroup|close.*group|group.*close|removegroup/i],
  closeAll: [/closeall|clearall|removeall|close.*tabs/i],
  snapshot: [/^snapshot$/i, /^saveSnapshot$/i, /serialize|dump|persist|export|save/i],
  restore: [/restore|hydrate|import|load/i],
  activate: [/^activate$/i, /^touch$/i, /^focus$/i, /^access$/i],
  recent: [/recent|history|lastused/i]
};

module.exports = {
  ROOT: ROOT,
  MODULE_PATH: MODULE_PATH,
  loadContract: loadContract,
  loadModule: loadModule,
  createDb: createDb,
  makeSettings: makeSettings,
  makeService: makeService,
  fresh: fresh,
  methodNames: methodNames,
  findMethod: findMethod,
  findMethodOrNull: findMethodOrNull,
  call: call,
  attempt: attempt,
  unwrap: unwrap,
  asTabs: asTabs,
  assertTabs: assertTabs,
  tabId: tabId,
  isSuspended: isSuspended,
  restorePayload: restorePayload,
  OP: OP
};
