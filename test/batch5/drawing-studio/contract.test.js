/* ============================================================================
   Feature 43 — locked-contract tests (CONTRACT.md §2, §5, §7, §8).
   node:test + node:assert/strict only. No Electron in this process: the one
   test that genuinely needs the native sqlite binding runs it in a child.
   ========================================================================== */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const h = require('./helpers');

const DB_SEED = 0x43db51;
const DB_COUNT = 24;
let dbResult = null;

function db() {
  if (!dbResult) dbResult = h.runDbChild(DB_SEED, DB_COUNT);
  return dbResult;
}

/** Skip while the parallel core agent has not landed index.js. */
function dbReady(t) {
  const r = db();
  if (!r.ok && /not present|no working .* shape found|Electron binary not found/.test(r.error || '')) {
    t.skip('core main/batch5/drawing-studio/index.js not available yet: ' + r.error);
    return false;
  }
  assert.ok(r.ok, 'Electron :memory: DB child failed: ' + JSON.stringify(r));
  return true;
}

// ---------------------------------------------------------------------------
// 1. Module surface (contract §2)
// ---------------------------------------------------------------------------

test('surface: index.js exports the exact contract shape and nothing is I/O at load', (t) => {
  const core = h.loadCore();
  if (!core.index) {
    t.skip('main/batch5/drawing-studio/index.js not present yet: ' + core.indexError);
    return;
  }
  const api = core.index;
  assert.equal(api.name, 'drawing-studio', 'feature key must be drawing-studio');
  assert.equal(api.version, 1, 'feature version must be 1');
  assert.equal(typeof api.migrate, 'function', 'migrate(db) must be a function');
  assert.equal(typeof api.createService, 'function', 'createService(ctx) must be a function');
  assert.equal(typeof api.registerIpc, 'function', 'registerIpc({...}) must be a function');
});

// ---------------------------------------------------------------------------
// 2. Preservation: pre-existing exports are never mutated (contract §7(d))
// ---------------------------------------------------------------------------

test('preservation: loading and using the feature does not mutate shared contract exports', (t) => {
  const shared = require(h.SHARED_CONTRACT);
  const before = {
    keys: Object.keys(shared).slice().sort(),
    features: Array.from(shared.FEATURES),
    refs: Object.keys(shared).map((k) => [k, shared[k]])
  };

  const core = h.loadCore();
  if (!core.index) {
    t.skip('main/batch5/drawing-studio/index.js not present yet: ' + core.indexError);
    return;
  }
  // Exercise the module surface that is safe without a DB.
  assert.equal(core.index.name, 'drawing-studio');
  h.getFn(core, ['normalizeRect', 'normalizeBBox']) || null;

  assert.deepEqual(Object.keys(shared).slice().sort(), before.keys, 'no shared export may be added or removed');
  assert.deepEqual(Array.from(shared.FEATURES), before.features, 'FEATURES must be byte-identical after feature load');
  for (const [key, ref] of before.refs) {
    assert.equal(shared[key], ref, `shared export ${key} must keep the same reference`);
  }
});

// ---------------------------------------------------------------------------
// 3. IPC namespace (contract §2 registerIpc)
// ---------------------------------------------------------------------------

test('ipc: only batch5:drawing-studio:* channels are registered, without duplicates', (t) => {
  const core = h.loadCore();
  if (!core.index || typeof core.index.registerIpc !== 'function') {
    t.skip('main/batch5/drawing-studio/index.js not present yet: ' + core.indexError);
    return;
  }
  const channels = [];
  const seen = new Set();
  const ipcMain = {
    handle(channel) {
      assert.ok(!seen.has(channel), `duplicate ipcMain.handle for ${channel}`);
      seen.add(channel);
      channels.push(channel);
    }
  };
  h.tryRequire(path.join(h.CORE_DIR, 'index.js'));
  core.index.registerIpc({
    ipcMain,
    service: core.service || {},
    broadcast() {}
  });
  assert.ok(channels.length > 0, 'registerIpc must register at least the three CRUD channels');
  for (const ch of channels) {
    assert.match(ch, /^batch5:drawing-studio:[a-zA-Z0-9_]+$/, `unexpected channel ${ch}`);
  }
  for (const required of ['list', 'upsert', 'remove']) {
    assert.ok(channels.includes('batch5:drawing-studio:' + required), `missing required op ${required}`);
  }
});

// ---------------------------------------------------------------------------
// 4. :memory: SQLite persistence round-trip (contract §7(c), §8, feature 43 A12)
// ---------------------------------------------------------------------------

test('persistence: random records round-trip through an in-memory SQLite DB without coordinate drift', (t) => {
  if (!dbReady(t)) return;
  const r = db();
  assert.equal(r.listed.length, DB_COUNT, 'list() must return every inserted record');
  assert.equal(r.saved.length, DB_COUNT, 'every upsert must return a saved record');

  const expected = h.sortedCanonical(r.expected);
  const actual = h.sortedCanonical(r.listed);
  assert.deepEqual(actual, expected,
    'book_id/page/kind/bbox/group_id/locked/hidden/z_index/layer_id/style/data must survive JSON+SQLite unchanged');

  // Explicit coordinate-drift guard: every bbox number is compared as stored.
  for (let i = 0; i < expected.length; i++) {
    for (const key of ['x', 'y', 'w', 'h']) {
      assert.ok(Number.isFinite(actual[i].bbox[key]), `bbox.${key} must stay finite`);
      assert.equal(actual[i].bbox[key], expected[i].bbox[key], `bbox.${key} must not drift through persistence`);
    }
    assert.ok(actual[i].bbox.x >= 0 && actual[i].bbox.x <= 1, 'bbox.x must stay in [0,1]');
    assert.ok(actual[i].bbox.y >= 0 && actual[i].bbox.y <= 1, 'bbox.y must stay in [0,1]');
    assert.ok(actual[i].bbox.w >= 0 && actual[i].bbox.h >= 0, 'bbox extents must stay non-negative');
  }
  assert.equal(r.upsertVariant, 0, 'payload {record} must be supported per the op reference');
  assert.equal(r.listVariant, 0, 'payload {bookId} must be supported per the op reference');
  assert.equal(r.removeVariant, 0, 'payload {id} must be supported per the op reference');
});

test('migrate: calling migrate twice produces an identical b5_ schema', (t) => {
  if (!dbReady(t)) return;
  const r = db();
  assert.deepEqual(r.schemaAfter, r.schemaBefore, 'migrate(db) must be idempotent');
  assert.ok(r.schemaBefore.length > 0, 'migrate must create at least one b5_ table');
  for (const row of r.schemaBefore) {
    assert.match(row.name, /^b5_/, 'new tables must use the b5_ prefix');
    assert.match(row.sql, /CREATE TABLE IF NOT EXISTS/i, 'migration must be CREATE TABLE IF NOT EXISTS');
    assert.doesNotMatch(row.sql, /\bALTER\b/i, 'migration must never ALTER a pre-existing table');
  }
});

test('eraser/remove: only the targeted ids are deleted; the rest are byte-identical', (t) => {
  if (!dbReady(t)) return;
  const r = db();
  const before = new Map(r.listed.map((rec) => [rec.id, h.canonicalRecord(rec)]));
  const targets = new Set(r.targetIds);
  assert.ok(targets.size > 0, 'test must erase at least one id');

  for (const id of targets) {
    const res = r.removeResults[r.targetIds.indexOf(id)];
    assert.ok(res && res.id === id, 'remove must report the targeted id');
  }
  assert.equal(r.afterRemove.length, r.listed.length - targets.size, 'exactly the targeted ids must be removed');
  for (const rec of r.afterRemove) {
    assert.ok(!targets.has(rec.id), 'no erased id may survive');
    assert.deepEqual(h.canonicalRecord(rec), before.get(rec.id), 'an untargeted record must be byte-identical');
  }
});

test('invalid input: unknown kind, NaN/Infinity coords, bad opacity/hex and missing kind are rejected', (t) => {
  if (!dbReady(t)) return;
  const r = db();
  for (const [name, outcome] of Object.entries(r.invalid || {})) {
    assert.equal(outcome.rejected, true, `${name} must be rejected by upsert (got ${outcome.message})`);
  }
});

test('group/ungroup: when exposed as an op it is an involution on record content', (t) => {
  if (!dbReady(t)) return;
  const r = db();
  const g = r.groupRoundTrip;
  if (!g || !g.available) {
    t.skip('core does not expose group/ungroup service ops (may be renderer-local)');
    return;
  }
  if (g.error) assert.fail('group/ungroup op threw: ' + g.error);
  assert.equal(g.sharedGroupId, true, 'group() must assign one shared group_id to all selected ids');
  assert.deepEqual(g.after, g.before,
    'ungroup(group(x)) must restore records byte-for-byte apart from group_id');
});

// ---------------------------------------------------------------------------
// 5. Seed record for cross-file reproducibility
// ---------------------------------------------------------------------------

test('generator: seeded records are deterministic and valid across the whole union', () => {
  const a = h.makeRecords(h.mulberry32(DB_SEED), DB_COUNT);
  const b = h.makeRecords(h.mulberry32(DB_SEED), DB_COUNT);
  assert.deepEqual(a, b, 'the same seed must produce identical records');
  for (const rec of a) {
    assert.ok(h.KINDS.includes(rec.kind), 'generator must only emit union kinds');
    assert.ok(rec.bbox.x >= 0 && rec.bbox.x <= 1 && rec.bbox.y >= 0 && rec.bbox.y <= 1);
    assert.ok(rec.bbox.w >= 0 && rec.bbox.h >= 0);
    assert.ok(rec.bbox.x + rec.bbox.w <= 1 + 1e-9, 'generated bbox must fit the unit page');
    assert.ok(rec.style.opacity >= 0 && rec.style.opacity <= 1, 'generated opacity must be valid');
    assert.match(rec.style.color, /^#[0-9a-f]{6}$/i, 'generated color must be a hex triplet');
  }
  assert.equal(new Set(a.map((r) => r.kind)).size >= 5, true, 'generator should span the union');
});
