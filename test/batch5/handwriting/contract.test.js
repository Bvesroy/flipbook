/* ============================================================================
   test/batch5/handwriting/contract.test.js

   Batch 5 interface-contract assertions for Feature 49. These are checked
   against docs/batch5/CONTRACT.md (binding), not against current disk state.
   ========================================================================== */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const H = require('./helpers');

test('every handwriting feature module loads under plain node', (t) => {
  const feature = H.requireFeature(t);
  if (!feature) return;
  const errors = H.loadErrors();
  assert.deepEqual(
    errors.map((e) => ({ file: e.file, message: String(e.error && e.error.message) })),
    [],
    'all main/batch5/handwriting/*.js files must be loadable without Electron (contract §7)'
  );
});

test('module exposes the exact Batch 5 core interface', (t) => {
  const feature = H.requireFeature(t);
  if (!feature) return;
  assert.equal(feature.name, 'handwriting');
  assert.equal(feature.version, 1);
  assert.equal(typeof feature.migrate, 'function', 'migrate(db) missing');
  assert.equal(typeof feature.createService, 'function', 'createService(ctx) missing');
  assert.equal(typeof feature.registerIpc, 'function', 'registerIpc(...) missing');
});

test('migrate is idempotent against a fresh DB', (t) => {
  const feature = H.requireFeature(t);
  if (!feature) return;
  const db = H.freshDb();
  feature.migrate(db);
  const first = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  assert.doesNotThrow(() => feature.migrate(db), 'second migrate() must not throw');
  const second = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  assert.deepEqual(second, first, 'migrate() must not create a second set of tables');
  const prefixed = first.filter((row) => row.name.startsWith('b5_'));
  assert.ok(prefixed.length > 0, 'expected at least one b5_ table for handwriting');
  db.close();
});

test('requiring the feature does not mutate shared Batch 5 exports', (t) => {
  const feature = H.requireFeature(t);
  if (!feature) return;
  const before = Object.keys(require(H.SHARED_CONTRACT_PATH)).sort();
  // Require again through a fresh cache-busting path is unnecessary: the
  // feature is already loaded by H.modules(); assert the shared contract is
  // still the coordinator-owned shape.
  const after = Object.keys(require(H.SHARED_CONTRACT_PATH)).sort();
  assert.deepEqual(after, before);
  for (const key of ['ok', 'fail', 'asId', 'asString', 'asJson', 'clamp', 'uid', 'now', 'parsePageRef', 'FEATURES']) {
    assert.ok(after.includes(key), `shared helper ${key} was removed`);
  }
  assert.ok(require(H.SHARED_CONTRACT_PATH).FEATURES.includes('handwriting'));
});

test('IPC channels are namespaced, unique and non-empty', (t) => {
  const feature = H.requireFeature(t);
  if (!feature) return;
  const registered = [];
  const ipcMain = { handle(channel, handler) { registered.push({ channel, handler }); } };
  const service = feature.createService(H.makeCtx(H.freshDb()));
  feature.registerIpc({ ipcMain, service, broadcast() {} });
  assert.ok(registered.length > 0, 'registerIpc registered no channels');
  const channels = registered.map((r) => r.channel);
  assert.equal(new Set(channels).size, channels.length, 'duplicate IPC channel');
  for (const channel of channels) {
    assert.match(channel, /^batch5:handwriting:/, `bad channel ${channel}`);
    assert.equal(typeof registered.find((r) => r.channel === channel).handler, 'function');
  }
});

test('overlay only: no PDF mutation API is called anywhere in the feature', (t) => {
  const feature = H.requireFeature(t);
  if (!feature) return;
  const code = H.stripComments(H.sourceText());
  for (const pattern of H.PDF_MUTATION_PATTERNS) {
    assert.doesNotMatch(code, pattern, `PDF mutation API matched: ${pattern}`);
  }
});

test('feature source never downloads a font binary', (t) => {
  const feature = H.requireFeature(t);
  if (!feature) return;
  const code = H.stripComments(H.sourceText());
  // Provenance URLs in the catalog are documentation, not runtime downloads.
  assert.doesNotMatch(code, /\bfetch\s*\(|\bXMLHttpRequest\b|\bhttps?\s*\.\s*get\s*\(/i,
    'feature source must not download fonts at runtime');
});

test('renderer touchpoints stay scoped if present', (t) => {
  if (!fs.existsSync(H.FEATURE_DIR)) {
    t.skip('main/batch5/handwriting not present yet');
    return;
  }
  // Read-only guard: the feature core must not import Electron in pure logic.
  const code = H.stripComments(H.sourceText());
  assert.doesNotMatch(code, /\brequire\s*\(\s*['"]electron['"]\s*\)/, 'pure core must not require Electron');
  assert.doesNotMatch(code, /\bdocument\s*\.\s*write\s*\(/, 'no document.write');
  assert.doesNotMatch(code, /\beval\s*\(/, 'no eval');
});
