/* ============================================================================
   Batch 5 / feature 41 — module surface, preservation, migrate, IPC.
   Contract: docs/batch5/CONTRACT.md §2, §7; main/batch5/contract.js.
   Run: node --test test/batch5/workspace-tabs/module.test.js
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

test('baseline: shared batch5 contract exports the helpers the feature must reuse', function () {
  const c = h.loadContract();
  for (const key of ['ok', 'fail', 'asId', 'asString', 'asJson', 'clamp', 'uid', 'now', 'parsePageRef', 'FEATURES']) {
    assert.ok(key in c, `contract.js must export ${key}`);
    assert.equal(typeof c[key], key === 'FEATURES' ? 'object' : 'function', `${key} has the expected type`);
  }
  assert.equal(c.PREFIX, 'batch5:');
  assert.ok(c.FEATURES.includes('workspace-tabs'), 'FEATURES must include workspace-tabs');
});

test('§2 module exports exactly the required shape', function () {
  const mod = h.loadModule();
  assert.equal(mod.name, 'workspace-tabs', 'module.name');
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

test('§2 migrate(db): idempotent on :memory: DB, CREATE TABLE IF NOT EXISTS only, b5_ prefix', function () {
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
      assert.match(table, /^b5_/, `table ${table} must be b5_ prefixed and namespaced`);
    }
    assert.ok(created.some(function (t) { return /^b5_tab/.test(t); }), 'expected a b5_tab* table for workspace-tabs');

    const eachCreate = sql.split(/CREATE\s+TABLE/i).slice(1);
    for (const ddl of eachCreate) {
      assert.match(ddl, /id\s+INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT/i, 'every table needs id INTEGER PRIMARY KEY AUTOINCREMENT');
      assert.match(ddl, /created_at\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s*\(\s*datetime\('now'\)\s*\)/i, 'every table needs created_at default');
      assert.match(ddl, /updated_at\s+TEXT/i, 'every table needs updated_at TEXT');
    }

    assert.doesNotMatch(sql, /\b(?:ALTER|DROP)\s+TABLE\s+["'`\[]?books\b/i, 'pre-existing books table must be untouched');
  } finally {
    box.close();
  }
});

test('§2 registerIpc: only batch5:workspace-tabs:* channels; list + openAt registered once', async function () {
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
    assert.match(channel, /^batch5:workspace-tabs:/, `channel ${channel} breaks the required prefix`);
  }
  assert.ok(channels.includes('batch5:workspace-tabs:list'), '§5 op list must be registered');
  assert.ok(channels.includes('batch5:workspace-tabs:openAt'), '§5 op openAt must be registered');
  for (const [channel, fn] of handlers) {
    assert.equal(typeof fn, 'function', `${channel} must map to a handler function`);
  }
});
