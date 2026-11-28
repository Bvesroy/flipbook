/* ============================================================================
   Batch 5 / Feature 45 — pure Node tests. No Electron, no app start.
   Run: node --test main/batch5/selection-toolbar/*.test.js
   ========================================================================== */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const contract = require('../contract');
const model = require('./model');
const store = require('./store');
const service = require('./service');
const ipc = require('./ipc');
const feature = require('./index');

function openDb() {
  let db;
  try {
    // The repo's better-sqlite3 binary is built for Electron's Node ABI, so a
    // plain `node --test` cannot load it. Fall back to the built-in SQLite.
    const Database = require('better-sqlite3');
    db = new Database(':memory:');
  } catch (err) {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(':memory:');
  }
  store.migrate(db);
  return db;
}

const baseRef = { bookId: 7, page: 12, chapter: 'Optics', section: 'Refraction' };

test('exact quote round-trip preserves unicode, newlines and tabs', () => {
  const quote = 'Café — Δ\nsecond line\t“verbatim” \u00a0 end';
  const record = model.capture({ quote, method: 'text', ...baseRef });
  assert.equal(record.quote, quote);
  assert.equal(record.exactQuote, true);
  assert.equal(record.needsReview, false);
  assert.equal(record.method, 'text');
  assert.equal(record.source.bookId, 7);
  assert.equal(record.source.page, 12);
  assert.ok(record.id && record.createdAt);

  const db = openDb();
  const s = store.createStore({ db });
  s.insert(record);
  const fetched = s.get(record.id);
  assert.equal(fetched.quote, quote);
  assert.equal(fetched.exactQuote, true);
  assert.equal(fetched.bookId, 7);
  assert.equal(fetched.page, 12);
  db.close();
});

test('OCR confidence guard: 0.69 needs review, 0.7 accepted, missing flagged', () => {
  const quote = 'an OCR reading';
  const low = model.capture({ quote, method: 'ocr', confidence: 0.69, ...baseRef });
  assert.equal(low.needsReview, true);
  assert.ok(!low.exactQuote);
  assert.equal(low.confidence, 0.69);

  const edge = model.capture({ quote, method: 'ocr', confidence: 0.7, ...baseRef });
  assert.equal(edge.needsReview, false);
  assert.equal(edge.exactQuote, true);

  const missing = model.capture({ quote, method: 'ocr', ...baseRef });
  assert.equal(missing.needsReview, true);
  assert.ok(!missing.exactQuote);

  const unreadable = model.capture({ quote, method: 'ocr', confidence: NaN, ...baseRef });
  assert.equal(unreadable.needsReview, true);
  assert.ok(!unreadable.exactQuote);
});

test('source ref rect normalization clamps to the original page', () => {
  const record = model.capture({ quote: 'a passage', method: 'text', ...baseRef, rect: { x: 0.8, y: -0.2, w: 0.9, h: 2 } });
  assert.ok(record.source.rect);
  assert.equal(record.source.rect.x, 0.8);
  assert.equal(record.source.rect.y, 0);
  assert.ok(record.source.rect.w <= 1 - record.source.rect.x + 1e-9);
  assert.ok(record.source.rect.h >= 0 && record.source.rect.h <= 1);
});

test('action registry has exactly the 14 documented actions', () => {
  const db = openDb();
  const svc = service.createService({ db });
  const ids = svc.actionRegistry().map((a) => a.id);
  assert.equal(ids.length, 14);
  assert.deepEqual(ids, [
    'highlight', 'underline', 'strikethrough', 'note', 'copy', 'searchLibrary',
    'relatedConcepts', 'similarExplanations', 'explain', 'questions',
    'notebook', 'course', 'flashcard', 'references'
  ]);
  db.close();
});

test('invalid quotes are rejected', () => {
  for (const bad of ['', '   ', null, undefined, 42, {}, 'x'.repeat(20001)]) {
    assert.throws(() => model.capture({ quote: bad, method: 'text', ...baseRef }), (err) => err && err.code === 'EINVAL');
  }
  assert.throws(() => model.capture({ method: 'text' }), (err) => err && err.code === 'EINVAL');
});

test('persistence round-trip, filters, removal and action recording', async () => {
  const db = openDb();
  const svc = service.createService({ db });
  const rec = svc.capture({ quote: 'persisted “quote”\nline two', method: 'text', ...baseRef });
  assert.equal(svc.get(rec.id).quote, rec.quote);
  assert.equal(svc.list({ bookId: 7 }).length, 1);
  assert.equal(svc.list({ bookId: 9 }).length, 0);
  assert.equal(svc.list({ needsReview: true }).length, 0);

  const copy = await svc.applyAction(rec.id, 'copy', {});
  assert.equal(copy.ok, true);
  assert.equal(copy.result.text, rec.quote);
  assert.equal(svc.listActions(rec.id).length, 1);

  const unavailable = await svc.applyAction(rec.id, 'searchLibrary', {});
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.reason, 'service unavailable');

  await assert.rejects(() => svc.applyAction(rec.id, 'bogus', {}), (err) => err && err.code === 'EINVAL');
  assert.equal(svc.remove(rec.id), true);
  assert.equal(svc.get(rec.id), null);
  db.close();
});

test('ctx delegation: search envelope, related concepts and similar explanations', async () => {
  const db = openDb();
  const search = {
    search(q) { return { ok: true, data: { total: 2, results: [{ id: 7, title: 'same book' }, { id: 99, title: 'other book' }] } }; },
    expandConcepts(tokens) { return new Map(tokens.map((t) => [t, { weight: 0.8 }])); }
  };
  const svc = service.createService({ db, search });
  const rec = svc.capture({ quote: 'optical refraction', method: 'text', ...baseRef });

  const found = await svc.searchLibrary(rec.quote, { limit: 5 });
  assert.equal(found.ok, true);
  assert.equal(found.total, 2);

  const concepts = await svc.relatedConcepts(rec.id);
  assert.equal(concepts.ok, true);
  assert.ok(concepts.concepts.length > 0);

  const similar = await svc.similarExplanations(rec.id);
  assert.equal(similar.ok, true);
  assert.deepEqual(similar.results.map((r) => r.id), [99]);
  db.close();
});

test('module exports are not mutated and the IPC surface is namespaced', () => {
  const contractKeys = Object.keys(contract).sort();
  assert.equal(contract.FEATURES.includes('selection-toolbar'), true);
  assert.deepEqual(Object.keys(feature).sort(), ['createService', 'migrate', 'name', 'registerIpc', 'version']);
  assert.equal(feature.name, 'selection-toolbar');
  assert.equal(feature.version, 1);

  const handlers = new Map();
  const result = ipc.registerIpc({
    ipcMain: { handle(ch, fn) { handlers.set(ch, fn); } },
    service: { capture() { return { id: 'x' }; }, list() { return []; }, get() { return null; }, remove() { return true; } }
  });
  assert.equal(result.channels.length, 9);
  for (const ch of handlers.keys()) assert.ok(ch.startsWith('batch5:selection-toolbar:'));
  assert.deepEqual(Object.keys(contract).sort(), contractKeys);
});
