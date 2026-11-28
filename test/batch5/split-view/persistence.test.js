/* ============================================================================
   Feature 42 — layout save/restore round-trip through a :memory: SQLite DB,
   idempotency, invalid-input rejection, and (when present) the real core
   module's migrate + state/setLayout surface.
   ========================================================================== */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  LAYOUT_TABLE,
  makeDb,
  makeCtx,
  createOracleStore,
  closeArray,
  loadCore,
  skipIfNoCore
} = require('./helpers');

function sampleLayout() {
  return {
    id: null,
    bookId: 10,
    orientation: 'vertical',
    paneCount: 3,
    ratios: [1 / 3, 1 / 3, 1 / 3],
    syncMode: 'proportional',
    links: [[0, 2]],
    panes: [
      { index: 0, bookId: 10, page: 12 },
      { index: 1, bookId: 20, page: 4 },
      { index: 2, bookId: 30, page: 73 }
    ]
  };
}

function pickMethod(service, names) {
  for (const name of names) if (service && typeof service[name] === 'function') return { name, fn: service[name] };
  return null;
}

function unwrap(value) {
  if (value && typeof value === 'object' && value.ok === true && Object.prototype.hasOwnProperty.call(value, 'data')) {
    return value.data;
  }
  return value;
}

function findLayoutObject(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 4) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findLayoutObject(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (Array.isArray(value.ratios) || Array.isArray(value.panes)) return value;
  for (const key of Object.keys(value)) {
    const found = findLayoutObject(value[key], depth + 1);
    if (found) return found;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Model-side persistence — real better-sqlite3 :memory: DB, real JSON column
// ---------------------------------------------------------------------------

test('b5_split_layout has the contract-required columns', () => {
  const db = makeDb();
  createOracleStore(db);
  const cols = db.prepare(`PRAGMA table_info(${LAYOUT_TABLE})`).all().map((c) => c.name);
  for (const required of ['id', 'created_at', 'updated_at', 'book_id', 'data']) {
    assert.ok(cols.includes(required), `column ${required} present (got ${cols.join(',')})`);
  }
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(LAYOUT_TABLE).sql;
  assert.match(sql, /book_id INTEGER REFERENCES books\(id\) ON DELETE SET NULL/);
  assert.match(sql, /created_at TEXT NOT NULL DEFAULT \(datetime\('now'\)\)/);
});

test('layout save/restore round-trip preserves ratios, links and unequal panes', () => {
  const db = makeDb();
  const store = createOracleStore(db);
  const layout = sampleLayout();
  const id = store.save(layout);
  assert.ok(Number.isInteger(id) && id > 0, 'save returns a positive row id');

  const restored = store.load(id);
  assert.ok(restored, 'row loaded back');
  assert.equal(restored.orientation, 'vertical');
  assert.equal(restored.paneCount, 3);
  assert.equal(restored.syncMode, 'proportional');
  assert.ok(closeArray(restored.ratios, [1 / 3, 1 / 3, 1 / 3]));
  assert.deepEqual(restored.links, [[0, 2]]);
  assert.deepEqual(restored.panes.map((p) => p.page), [12, 4, 73], 'unequal page positions survive');
  assert.equal(restored.bookId, 10);
});

test('saving the same layout id twice updates one row (idempotency)', () => {
  const db = makeDb();
  const store = createOracleStore(db);
  const first = sampleLayout();
  const id = store.save(first);
  const changed = Object.assign({}, first, { id, orientation: 'horizontal', ratios: [0.2, 0.3, 0.5] });
  assert.equal(store.save(changed), id, 'same id returned');
  assert.equal(store.count(), 1, 'no duplicate row');
  const loaded = store.load(id);
  assert.equal(loaded.orientation, 'horizontal');
  assert.ok(closeArray(loaded.ratios, [0.2, 0.3, 0.5]));
  const row = db.prepare(`SELECT created_at, updated_at FROM ${LAYOUT_TABLE} WHERE id = ?`).get(id);
  assert.ok(row.created_at && row.updated_at, 'timestamps populated');
});

test('unknown ids load as null and invalid inputs are rejected', () => {
  const db = makeDb();
  const store = createOracleStore(db);
  assert.equal(store.load(999), null);
  for (const bad of [0, -1, 1.5, NaN, 'x', null]) {
    assert.throws(() => store.load(bad), (e) => e && e.code === 'EINVAL', `load(${String(bad)}) rejected`);
  }
  for (const bad of [null, [], 'layout', 42, undefined]) {
    assert.throws(() => store.save(bad), (e) => e && e.code === 'EINVAL', `save(${String(bad)}) rejected`);
  }
  assert.throws(() => store.save(Object.assign({}, sampleLayout(), { bookId: -1 })),
    (e) => e && e.code === 'EINVAL', 'negative book id rejected');
});

test('corrupt stored JSON degrades to null rather than throwing', () => {
  const db = makeDb();
  const store = createOracleStore(db);
  const id = store.save(sampleLayout());
  db.prepare(`UPDATE ${LAYOUT_TABLE} SET data = ? WHERE id = ?`).run('{not-json', id);
  assert.equal(store.load(id), null);
});

// ---------------------------------------------------------------------------
// Adaptive integration with the concurrently-implemented core module
// ---------------------------------------------------------------------------

test('core migrate(db) is idempotent and creates b5_split_layout', (t) => {
  if (skipIfNoCore(t)) return;
  const loaded = loadCore();
  const db = makeDb();
  assert.equal(typeof loaded.module.migrate, 'function', 'migrate exported');
  assert.doesNotThrow(() => loaded.module.migrate(db), 'first migrate');
  assert.doesNotThrow(() => loaded.module.migrate(db), 'second migrate (idempotent)');
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(LAYOUT_TABLE);
  assert.ok(row, `${LAYOUT_TABLE} exists after migrate`);
  const cols = db.prepare(`PRAGMA table_info(${LAYOUT_TABLE})`).all().map((c) => c.name);
  for (const required of ['id', 'created_at', 'updated_at']) {
    assert.ok(cols.includes(required), `column ${required} present (got ${cols.join(',')})`);
  }
});

test('core service round-trips layout state through the DB', (t) => {
  if (skipIfNoCore(t)) return;
  const loaded = loadCore();
  const db = makeDb();
  loaded.module.migrate(db);
  const service = loaded.module.createService(makeCtx(db));
  assert.ok(service && typeof service === 'object', 'createService returns an object');

  const setter = pickMethod(service, ['setLayout', 'saveLayout', 'upsertLayout', 'applyLayout', 'setState']);
  const getter = pickMethod(service, ['state', 'getState', 'getLayout', 'readLayout', 'getSplitState']);
  assert.ok(setter, 'a setLayout-like method exists');
  assert.ok(getter, 'a state/getLayout-like method exists');

  const layout = sampleLayout();
  setter.fn.call(service, layout);
  const got = findLayoutObject(unwrap(getter.fn.call(service)));
  assert.ok(got, 'state returns a layout object');
  assert.ok(closeArray(got.ratios, layout.ratios), 'ratios survive the core round-trip');
  assert.equal(got.orientation, layout.orientation, 'orientation survives');
  assert.equal(got.paneCount, layout.paneCount, 'pane count survives');
});
