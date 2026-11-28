/* ============================================================================
   Batch 5 / feature 48 — module surface, preservation, migrate, IPC, legacy.

   Contract: docs/batch5/CONTRACT.md §2, §7; main/batch5/contract.js.
   Run: node --test test/batch5/bookmarks/module.test.js
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

function stableExportSnapshot(c) {
  const out = {};
  for (const key of Object.keys(c).sort()) {
    const v = c[key];
    if (typeof v === 'function') out[key] = 'fn:' + v.name;
    else if (v && typeof v === 'object') out[key] = JSON.stringify(v);
    else out[key] = v;
  }
  return out;
}

/* ------------------------------------------------ always-runnable baseline */

test('baseline: shared batch5 contract exports the helpers the feature must reuse', function () {
  const c = h.loadContract();
  for (const key of ['ok', 'fail', 'asId', 'asString', 'asJson', 'clamp', 'uid', 'now', 'parsePageRef', 'FEATURES']) {
    assert.ok(key in c, `contract.js must export ${key}`);
    assert.equal(typeof c[key], key === 'FEATURES' ? 'object' : 'function', `${key} has the expected type`);
  }
  assert.equal(c.PREFIX, 'batch5:');
  assert.ok(c.FEATURES.includes('bookmarks'), 'FEATURES must include bookmarks');
  assert.equal(c.channel('bookmarks', 'list'), 'batch5:bookmarks:list', 'channel helper must produce the §5 op');
  assert.equal(c.channel('bookmarks', 'upsert'), 'batch5:bookmarks:upsert');
  assert.equal(c.channel('bookmarks', 'navigate'), 'batch5:bookmarks:navigate');
});

test('baseline: parsePageRef keeps normalized 0..1 coordinates and clamps out-of-range values', function () {
  const c = h.loadContract();
  const ref = c.parsePageRef({ bookId: 7, page: 3, rect: { x: 0.2, y: 0.2, w: 0.9, h: 0.9 }, quote: 'q' });
  assert.equal(ref.bookId, 7);
  assert.equal(ref.page, 3);
  assert.deepEqual(ref.rect, { x: 0.2, y: 0.2, w: 0.8, h: 0.8 }, 'rect must be clamped inside the page');
  assert.equal(ref.quote, 'q');
  const bad = c.parsePageRef({ bookId: -1, page: -5, rect: { x: 2, y: -1, w: 5, h: 5 } });
  assert.equal(bad.bookId, null, 'negative bookId rejected');
  assert.equal(bad.page, 1, 'page floored at 1');
  assert.equal(bad.rect, null, 'out-of-range rect dropped rather than stored as pixels');
});

/* ------------------------------------------------------- §2 locked surface */

test('§2 module exports exactly the required shape', function () {
  const mod = h.loadModule();
  assert.equal(mod.name, 'bookmarks', 'module.name');
  assert.equal(mod.version, 1, 'module.version');
  assert.equal(typeof mod.migrate, 'function', 'migrate(db)');
  assert.equal(typeof mod.createService, 'function', 'createService(ctx)');
  assert.equal(typeof mod.registerIpc, 'function', 'registerIpc({ipcMain,service,broadcast})');
});

test('§7(d) preservation: loading the feature does not mutate pre-existing exports', function () {
  const c = h.loadContract();
  const before = stableExportSnapshot(c);
  const frozenBefore = Object.isFrozen(c.FEATURES);

  h.loadModule(); // dynamic require — clear failure if not landed yet

  const after = stableExportSnapshot(c);
  assert.deepEqual(after, before, 'shared contract exports changed after requiring the feature');
  assert.equal(Object.isFrozen(c.FEATURES), frozenBefore, 'FEATURES freeze state changed');
  assert.ok(Object.isFrozen(c.FEATURES), 'contract FEATURES must remain frozen');
  assert.equal(c.FEATURES.length, 10, 'FEATURES must still enumerate all ten batch-5 features');
});

/* ------------------------------------------------------------ §2 migrate */

test('§2 migrate(db): idempotent, CREATE TABLE IF NOT EXISTS only, b5_ prefix', function () {
  const mod = h.loadModule();
  const box = h.createDb();
  try {
    assert.doesNotThrow(function () { mod.migrate(box.db); }, 'first migrate(db) must not throw');
    assert.doesNotThrow(function () { mod.migrate(box.db); }, 'second migrate(db) must be idempotent');

    const sql = box.sqlLog.join('\n');
    assert.ok(sql.trim().length > 0, 'migrate must execute at least one SQL statement');
    assert.match(sql, /\bCREATE\s+TABLE\b/i, 'migrate must create tables');
    assert.match(sql, /\bIF\s+NOT\s+EXISTS\b/i, 'CREATE TABLE must use IF NOT EXISTS');
    assert.doesNotMatch(sql, /\bALTER\s+TABLE\b/i, 'migrate must not ALTER any table');
    assert.doesNotMatch(sql, /\bDROP\s+TABLE\b/i, 'migrate must not DROP any table');
    assert.doesNotMatch(sql, /\bDELETE\s+FROM\b/i, 'migrate is CREATE-only');

    const created = Array.from(sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`\[]?([A-Za-z0-9_]+)["'`\]]?/gi))
      .map(function (m) { return m[1]; });
    assert.ok(created.length > 0, 'could not find created table names');
    for (const table of created) {
      // `books`/`bookmarks` are the pre-existing FK parent and legacy table
      // seeded by the harness fixture, not created by Batch 5 migration.
      if (table === 'books' || table === 'bookmarks') continue;
      assert.match(table, /^b5_/, `table ${table} must be b5_ prefixed and namespaced`);
    }
    assert.ok(created.some(function (t) { return /^b5_bookmark/.test(t); }), 'expected a b5_bookmark* table for bookmarks');

    const eachCreate = sql.split(/CREATE\s+TABLE/i).slice(1)
      .filter(function (ddl) { return /b5_bookmark/i.test(ddl.slice(0, 120)); });
    for (const ddl of eachCreate) {
      assert.match(ddl, /id\s+INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT/i, 'every table needs id INTEGER PRIMARY KEY AUTOINCREMENT');
      assert.match(ddl, /created_at\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s*\(\s*datetime\('now'\)\s*\)/i, 'every table needs created_at default');
      assert.match(ddl, /updated_at\s+TEXT/i, 'every table needs updated_at TEXT');
    }
  } finally {
    box.close();
  }
});

test('§0 legacy preservation: the pre-existing bookmarks table and its rows are untouched', function () {
  const mod = h.loadModule();
  const box = h.createDb();
  try {
    // Seed a real legacy row before migrate runs.
    box.db.prepare('INSERT INTO books (name) VALUES (?)').run('Legacy Book');
    box.db.prepare('INSERT INTO bookmarks (book_id, page, label) VALUES (?, ?, ?)').run(1, 12, 'legacy marker');
    const schemaBefore = JSON.stringify(box.legacySchema());
    const rowsBefore = JSON.stringify(box.legacyRows());
    assert.match(rowsBefore, /legacy marker/, 'fixture sanity: legacy row was seeded');

    mod.migrate(box.db);
    assert.equal(JSON.stringify(box.legacySchema()), schemaBefore, 'migrate must not change the legacy bookmarks schema or its unique index');
    assert.equal(JSON.stringify(box.legacyRows()), rowsBefore, 'migrate must not delete or rewrite legacy bookmark rows');

    const sql = box.sqlLog.join('\n');
    assert.doesNotMatch(sql, /\b(?:ALTER|DROP)\s+TABLE\s+["'`\[]?bookmarks\b/i, 'no ALTER/DROP of the legacy bookmarks table');
    assert.doesNotMatch(sql, /\b(?:ALTER|DROP)\s+INDEX\s+["'`\[]?idx_bookmarks_book_page\b/i, 'no ALTER/DROP of its unique index');
  } finally {
    box.close();
  }
});

/* ------------------------------------------------------------ §2 registerIpc */

test('§2 registerIpc: only batch5:bookmarks:* channels; list/upsert/navigate registered once', async function () {
  const mod = h.loadModule();
  const built = await h.fresh(mod);
  const channels = [];
  const handlers = new Map();
  const ipcMain = {
    handle: function (channel, fn) {
      assert.ok(!handlers.has(channel), `duplicate ipcMain.handle registration for ${channel}`);
      channels.push(channel);
      handlers.set(channel, fn);
    }
  };
  mod.registerIpc({ ipcMain: ipcMain, service: built.service, broadcast: function () {} });

  assert.ok(channels.length > 0, 'registerIpc must register at least one channel');
  for (const channel of channels) {
    assert.match(channel, /^batch5:bookmarks:/, `channel ${channel} breaks the required prefix`);
  }
  for (const op of ['list', 'upsert', 'navigate']) {
    assert.ok(channels.includes(`batch5:bookmarks:${op}`), `§5 op ${op} must be registered`);
  }
  for (const [channel, fn] of handlers) {
    assert.equal(typeof fn, 'function', `${channel} must map to a handler function`);
  }
  built.box.close();
});
