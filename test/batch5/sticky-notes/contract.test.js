// Feature 44 — locked module contract, shared anchoring helpers and idempotent migrate.
// Runs with plain `node --test` (no Electron). Pure logic only.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');
const C = H.CONTRACT;

/* ---- Always-running: coordinator-owned pure helpers -------------------- */
test('shared contract: sticky-notes is a registered batch5 feature', () => {
  assert.ok(C.FEATURES.includes('sticky-notes'));
  assert.equal(C.PREFIX, 'batch5:');
  assert.equal(C.channel('sticky-notes', 'list'), 'batch5:sticky-notes:list');
  assert.equal(C.channel('sticky-notes', 'upsert'), 'batch5:sticky-notes:upsert');
  assert.equal(C.channel('sticky-notes', 'remove'), 'batch5:sticky-notes:remove');
});

test('normalized anchoring: parsePageRef clamps rect into 0..1 page space', () => {
  const ref = C.parsePageRef({
    bookId: 7, page: 2,
    rect: { x: 0.2, y: 0.25, w: 0.9, h: 0.8 }
  });
  assert.equal(ref.bookId, 7);
  assert.equal(ref.page, 2);
  // w/h are truncated so x+w and y+h never exceed the page edge.
  assert.deepEqual(ref.rect, { x: 0.2, y: 0.25, w: 0.8, h: 0.75 });
});

test('normalized anchoring: out-of-range coordinates are rejected, not stored', () => {
  const ref = C.parsePageRef({ page: 0, rect: { x: -3, y: 5, w: -1, h: 2 } });
  assert.equal(ref.page, 1, 'page is floored to 1');
  // The shared parser drops an out-of-range rect rather than clamping it into
  // a meaningless corner of the page; an absent rect is the safe result.
  assert.equal(ref.rect, null);
  const none = C.parsePageRef({ rect: null });
  assert.equal(none.rect, null, 'an absent rect stays absent');
});

test('invalid input: shared coercion helpers reject/neutralize bad values', () => {
  assert.equal(C.asId('12'), 12);
  assert.equal(C.asId(null), null);
  assert.throws(() => C.asId(-1), /non-negative integer/);
  assert.throws(() => C.asId('nope'), /non-negative integer/);
  assert.equal(C.asString('  Hello   world  '), 'Hello world');
  assert.equal(C.asString(''), null);
  assert.equal(C.clamp('nope', 0, 1, 0.5), 0.5);
  assert.equal(C.clamp(2, 0, 1, 0.5), 1);
  assert.deepEqual(C.asJson('{"a":1}', {}), { a: 1 });
  assert.deepEqual(C.asJson('not json', { fallback: true }), { fallback: true });
});

/* ---- Gated: feature module contract surface ---------------------------- */
test('module surface: index.js exports exactly the contract shape', {
  skip: H.index ? false : H.skipReason('index.js module surface')
}, () => {
  assert.equal(H.index.name, 'sticky-notes');
  assert.equal(H.index.version, 1);
  assert.equal(typeof H.index.migrate, 'function');
  assert.equal(typeof H.index.createService, 'function');
  assert.equal(typeof H.index.registerIpc, 'function');
});

test('module surface: createService returns a plain method object', {
  skip: !H.service ? H.skipReason('createService(ctx)') : false
}, () => {
  assert.ok(H.service && typeof H.service === 'object');
  const methods = Object.values(H.service).filter((v) => typeof v === 'function');
  assert.ok(methods.length > 0, 'service exposes at least one method');
  assert.ok(
    ['list', 'upsert', 'remove'].some((n) => typeof H.service[n] === 'function'),
    'service exposes the documented CRUD op names'
  );
});

test('registerIpc: only batch5:sticky-notes:* channels are registered', {
  skip: !H.index || typeof H.index.registerIpc !== 'function'
    ? H.skipReason('registerIpc')
    : false
}, () => {
  const registered = [];
  const ipcMain = { handle(channel) { registered.push(channel); } };
  assert.doesNotThrow(() => H.index.registerIpc({
    ipcMain,
    service: H.service || {},
    broadcast() {}
  }));
  assert.ok(registered.length > 0, 'at least one channel registered');
  for (const channel of registered) {
    assert.match(channel, /^batch5:sticky-notes:/, `${channel} is namespaced`);
  }
  assert.equal(new Set(registered).size, registered.length, 'no duplicate channels');
});

test('migrate: idempotent CREATE TABLE IF NOT EXISTS, no ALTER/DROP, b5_ prefix', {
  skip: !H.index || typeof H.index.migrate !== 'function'
    ? H.skipReason('migrate(db)')
    : false
}, () => {
  const db = H.makeFakeDb();
  assert.doesNotThrow(() => H.index.migrate(db));
  const first = db._calls.map((c) => c.sql).join('\n');
  assert.doesNotThrow(() => H.index.migrate(db), 'second call is safe');
  const both = db._calls.map((c) => c.sql).join('\n');

  assert.match(first, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS/i, 'creates at least one table');
  const creates = both.match(/CREATE\s+TABLE[^;]*/gi) || [];
  assert.ok(creates.length > 0);
  for (const sql of creates) {
    assert.match(sql, /\bb5_[a-z0-9_]+/i, 'new table is b5_-prefixed');
    assert.match(sql, /IF\s+NOT\s+EXISTS/i, 'creation is conditional');
  }
  assert.doesNotMatch(both, /\bALTER\s+TABLE\b/i, 'never ALTERs a pre-existing table');
  assert.doesNotMatch(both, /\b(DROP|DELETE\s+FROM|TRUNCATE)\b/i, 'migrate is non-destructive');
});
