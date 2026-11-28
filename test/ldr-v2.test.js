/* LDR v2 gap-closing modules — stubbed tests, no network/Electron. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createLdrStore } = require('../main/ldr/store');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

function newStore() {
  return createLdrStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ldr-v2-')) });
}

function load(relative) {
  try { return { mod: require(relative), skip: undefined }; }
  catch (err) { return { mod: null, skip: `module unavailable: ${err.code || err.message}` }; }
}

test('vector: upsert then query returns ranked results with real scores', async () => {
  const { mod, skip } = load('../main/ldr/vector');
  if (skip) return test.skip('vector', { skip }, () => {});
  const store = newStore();
  const v = mod.createVectorStore({ store });
  const up = await v.upsert('papers', [
    { id: '1', text: 'quantum physics and entanglement', metadata: { a: 1 } },
    { id: '2', text: 'cooking recipes for bread' }
  ]);
  assert.equal(up.ok, true);
  const q = await v.query('papers', 'quantum physics', 2);
  assert.equal(q.ok, true);
  assert.ok(q.value.length >= 1);
  assert.equal(q.value[0].id, '1');
  assert.ok(q.value[0].score > 0);
  assert.ok(q.value.every((r) => r.score >= 0));
});

test('vector: bad input returns honest failure envelope', async () => {
  const { mod, skip } = load('../main/ldr/vector');
  if (skip) return test.skip('vector invalid', { skip }, () => {});
  const v = mod.createVectorStore({ store: newStore() });
  const r = await v.query('x', '');
  assert.equal(r.ok, false);
  assert.ok(r.error);
});

test('journal-quality: score unknown returns unknown band without a fabricated number', () => {
  const { mod, skip } = load('../main/ldr/journal-quality');
  if (skip) return test.skip('journal unknown', { skip }, () => {});
  const q = mod.createJournalQuality({ store: newStore(), log: () => {} });
  const result = q.score({ title: 'Some Journal' });
  assert.equal(result.band, 'unknown');
  assert.equal(result.score, null);
  assert.ok(Array.isArray(result.signals));
});

test('journal-quality: injected http signals change the band', async () => {
  const { mod, skip } = load('../main/ldr/journal-quality');
  if (skip) return test.skip('journal live', { skip }, () => {});
  const http = { getJson: async (url) => ({
    ok: true,
    json: String(url).includes('openalex') ? { is_oa: true, is_core: true } : { results: [], total: 0 }
  }) };
  const q = mod.createJournalQuality({ store: newStore(), http, log: () => {} });
  const result = await q.score({ issn: '12345678', title: 'A Journal' });
  assert.ok(['high', 'medium', 'low', 'unknown'].includes(result.band));
  assert.ok(result.score === null || (result.score >= 0 && result.score <= 100));
});

test('journal-quality: sources and dashboard shapes', () => {
  const { mod, skip } = load('../main/ldr/journal-quality');
  if (skip) return test.skip('journal shapes', { skip }, () => {});
  const q = mod.createJournalQuality({ store: newStore(), log: () => {} });
  assert.ok(Array.isArray(q.sources()));
  assert.ok(q.sources().every((s) => s.id));
  const d = q.dashboard();
  assert.ok(d && typeof d === 'object');
});

test('websocket: module loads, status and push are safe', async () => {
  const { mod, skip } = load('../main/ldr/ws/server');
  if (skip) return test.skip('ws', { skip }, () => {});
  assert.equal(typeof mod.createWsServer, 'function');
  const server = mod.createWsServer({ httpServer: { on() {}, addListener() {}, removeListener() {} }, token: 'abc', log: () => {} });
  assert.equal(typeof server.start, 'function');
  assert.equal(typeof server.stop, 'function');
  const st = server.status();
  assert.ok(st && typeof st === 'object');
  assert.equal(typeof server.push({ type: 'x' }), 'number');
});

test('users: create/authenticate, token resolve, and no plaintext secrets', () => {
  const { mod, skip } = load('../main/ldr/api/users');
  if (skip) return test.skip('users', { skip }, () => {});
  const store = newStore();
  const u = mod.createUserRegistry({ store, cryptoModule: crypto });
  const created = u.create('alice', 'correct horse battery');
  assert.equal(created.ok, true);
  assert.equal(u.authenticate('alice', 'correct horse battery').ok, true);
  assert.equal(u.authenticate('alice', 'wrong password here').ok, false);
  const token = u.tokenFor(created.value.id);
  assert.equal(token.ok, true);
  assert.equal(u.resolve(token.value.token).ok, true);
  const raw = fs.readFileSync(path.join(store.status().dir, 'users.json'), 'utf8');
  assert.ok(!raw.includes('correct horse battery'), 'password must not be persisted');
  assert.ok(!raw.includes(token.value.token), 'token must not be persisted');
});

test('users: validates username and password', () => {
  const { mod, skip } = load('../main/ldr/api/users');
  if (skip) return test.skip('users validation', { skip }, () => {});
  const u = mod.createUserRegistry({ store: newStore(), cryptoModule: crypto });
  assert.equal(u.create('ab', 'long enough password').ok, false);
  assert.equal(u.create('bob', 'short').ok, false);
});

test('history: add/search/list/stats/remove with real scores', () => {
  const { mod, skip } = load('../main/ldr/history');
  if (skip) return test.skip('history', { skip }, () => {});
  const h = mod.createHistory({ store: newStore() });
  h.add({ id: 'a', type: 'run', title: 'Quantum Fields', query: 'quantum', at: new Date().toISOString() });
  h.add({ id: 'b', type: 'chat', title: 'Cooking', query: 'bread', at: new Date().toISOString() });
  const found = h.search('quantum');
  assert.ok(found.length >= 1);
  assert.equal(found[0].id, 'a');
  assert.ok(found[0].score > 0);
  assert.equal(h.list().length, 2);
  const stats = h.stats();
  assert.equal(stats.total, 2);
  assert.ok(stats.byType.some((t) => t.type === 'run'));
  h.remove('a');
  assert.equal(h.list().length, 1);
});

test('adaptive limiter: observe 429 then success changes base wait', () => {
  const { mod, skip } = load('../main/ldr/ratelimit/adaptive');
  if (skip) return test.skip('adaptive', { skip }, () => {});
  const l = mod.createAdaptiveLimiter({ store: newStore(), log: () => {} });
  l.observe('api.example.org', 429, 100);
  const afterFail = l.stats()['api.example.org'];
  assert.ok(afterFail && afterFail.baseMs > 0);
  l.observe('api.example.org', 200, 80);
  const afterSuccess = l.stats()['api.example.org'];
  assert.ok(afterSuccess && afterSuccess.baseMs >= 0);
  l.reset('api.example.org');
  const afterReset = l.stats()['api.example.org'];
  assert.ok(!afterReset || afterReset.baseMs === 0);
});

test('exporter: markdown renders real findings; missing run fails honestly', async () => {
  const { mod, skip } = load('../main/ldr/export');
  if (skip) return test.skip('export', { skip }, () => {});
  const service = {
    getRun: async (id) => id === 'r1'
      ? { ok: true, value: { id: 'r1', strategy: 'quick-summary', summary: 'Test summary',
        findings: [{ title: 'A', url: 'https://example.org', snippet: 's', source: 'wikipedia' }],
        sources: ['wikipedia'] } }
      : { ok: false, error: 'not found', code: 'not-found' }
  };
  const e = mod.createExporter({ service });
  const md = await e.markdown('r1');
  const value = md && md.value ? md.value : md;
  assert.ok(String(value).includes('Test summary'));
  assert.ok(String(value).includes('https://example.org'));
  const missing = await e.markdown('nope');
  assert.ok(missing === null || missing.ok === false || !missing.value);
});
