/* ============================================================================
   test/batch5/handwriting/service.test.js

   Feature 49 service behaviours: persistence across service instances,
   invalid-input rejection and runtime overlay-only proof.
   ========================================================================== */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const H = require('./helpers');
const P = require('./probe');

function setup(t) {
  const feature = H.requireFeature(t);
  if (!feature) return null;
  const db = H.freshDb();
  if (typeof feature.migrate === 'function') feature.migrate(db);
  return { feature, db, svc: feature.createService(H.makeCtx(db)) };
}

test('persistence: an item survives a second service on the same DB', (t) => {
  const ctx = setup(t);
  if (!ctx) return;
  const probe = P.createProbe(ctx.svc);
  assert.ok(H.hasValue(probe.record, P.TEXT));

  const svc2 = ctx.feature.createService(H.makeCtx(ctx.db));
  const found = P.findRecord(P.method(svc2, ['list', 'getAll', 'all', 'listItems']), P.TEXT);
  assert.ok(found, 'a fresh service on the same DB must see the persisted handwriting item');
  for (const [key, value] of Object.entries(P.STYLE)) {
    assert.ok(H.hasValue(found, value), `persisted style.${key} lost after service recreation`);
  }
  ctx.db.close();
});

test('persistence: re-running migrate does not erase stored items', (t) => {
  const ctx = setup(t);
  if (!ctx) return;
  const probe = P.createProbe(ctx.svc);
  assert.doesNotThrow(() => ctx.feature.migrate(ctx.db));
  const list = P.method(ctx.svc, ['list', 'getAll', 'all', 'listItems']);
  assert.ok(P.findRecord(list, P.TEXT), 'migrate() must be data-preserving');
  ctx.db.close();
});

test('invalid input is rejected instead of silently coerced', (t) => {
  const ctx = setup(t);
  if (!ctx) return;
  const up = H.method(ctx.svc, ['upsert', 'save', 'put', 'add', 'create', 'set']);
  assert.ok(up, 'service needs an upsert-like method');
  const invalid = [
    null,
    undefined,
    {},
    [],
    { bookId: 'not-an-id', page: 3, text: P.TEXT },
    Object.assign({}, P.shapes()[0], { placement: 'definitely-not-a-placement' })
  ];
  const thrown = invalid.map((value) => {
    try { up.fn(value); return false; } catch (_) { return true; }
  });
  assert.equal(thrown[0], true, 'upsert(null) must throw');
  assert.equal(thrown[1], true, 'upsert(undefined) must throw');
  assert.ok(thrown.filter(Boolean).length >= 4,
    `at least four invalid inputs must be rejected; throw map: ${thrown.join(',')}`);
  ctx.db.close();
});

test('runtime overlay-only: service CRUD does not write PDF files', (t) => {
  const ctx = setup(t);
  if (!ctx) return;
  const originals = {
    writeFileSync: fs.writeFileSync,
    writeFile: fs.writeFile,
    createWriteStream: fs.createWriteStream,
    appendFileSync: fs.appendFileSync
  };
  const calls = [];
  const trap = (name) => (...args) => {
    calls.push({ name, arg: String(args[0]) });
    return originals[name].apply(fs, args);
  };
  fs.writeFileSync = trap('writeFileSync');
  fs.writeFile = trap('writeFile');
  fs.createWriteStream = trap('createWriteStream');
  fs.appendFileSync = trap('appendFileSync');
  try {
    const probe = P.createProbe(ctx.svc);
    assert.ok(probe.record);
    const pdfCalls = calls.filter((c) => /\.(pdf|ai|eps|psd|indd)\b/i.test(c.arg));
    assert.deepEqual(pdfCalls, [], 'handwriting CRUD must never write a PDF/document file');
  } finally {
    fs.writeFileSync = originals.writeFileSync;
    fs.writeFile = originals.writeFile;
    fs.createWriteStream = originals.createWriteStream;
    fs.appendFileSync = originals.appendFileSync;
  }
  ctx.db.close();
});
