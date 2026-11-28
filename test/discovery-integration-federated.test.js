'use strict';

// Integration tests for federated discovery (INTERFACE.md §2-§5, §10).
// No Electron: every side effect is injected. If the service has not landed,
// tests skip instead of failing the partially-built tree.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
function optionalRequire(rel) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) return null;
  try { return require(file); } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND') return null;
    throw err;
  }
}
const federationModule = optionalRequire('main/discovery-unified/service/federation.js');
const contracts = optionalRequire('main/discovery-unified/contracts.js');
const ranking = optionalRequire('main/discovery-unified/ranking/index.js');

function serviceFor(t, deps) {
  if (!federationModule || typeof federationModule.createFederatedSearch !== 'function') {
    t.skip('federation service unavailable');
    return null;
  }
  return federationModule.createFederatedSearch(Object.assign({
    contracts: contracts || {},
    ranking: ranking || {},
    config: {}
  }, deps || {}));
}

function doc(id, fingerprint, title, extra) {
  return Object.assign({
    id, fingerprint, kind: 'paper', title, subtitle: null,
    authors: [{ name: 'Ada Lovelace' }], year: 2024, publishedAt: '2024-06-01T00:00:00Z',
    abstract: `A study of ${title} for federated retrieval.`, description: '',
    source: id.split(':')[0], sourceName: id.split(':')[0],
    sourceUrl: `https://example.org/${encodeURIComponent(id)}`, sourceCategory: 'scientific',
    doi: null, isbn: null, identifiers: {}, url: null, license: 'CC-BY-4.0', rights: null,
    availability: 'open_access', openAccess: true, fileFormats: ['pdf'],
    previewUrl: null, downloadUrl: null, thumbnailUrl: null, keywords: [title],
    subjects: [], language: 'en', citationCount: 10, referencedByCount: 0,
    references: [], entities: [], relations: [], retrievedAt: '2026-11-25T00:00:00Z',
    raw: {}, provenance: { connector: id.split(':')[0], query: 'quantum retrieval', endpoint: 'mock', fetchedAt: '2026-11-25T00:00:00Z' },
    score: null, explanations: []
  }, extra || {});
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out: ' + label)), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function collect(service, query, ctx, onEvent) {
  const events = [];
  for await (const event of service.search(query, ctx || {})) {
    events.push(event);
    if (typeof onEvent === 'function') onEvent(event);
  }
  return events;
}

function statusEvents(events, source, status) {
  return events.filter((e) => e.type === 'status' && e.source === source && (!status || e.status === status));
}
function ofType(events, type) { return events.filter((e) => e.type === type); }

function healthyRegistry(calls) {
  return {
    list: async () => {
      calls.list += 1;
      return [
        { id: 'fail', enabled: true, search: async function* () { calls.fail += 1; throw new Error('source offline'); } },
        { id: 'slow', enabled: true, search: async function* () {
          calls.slow += 1;
          await new Promise((r) => setTimeout(r, 35));
          yield [doc('slow:1', 'fp:slow', 'Slow retrieval traversal')];
        } },
        { id: 'ok', enabled: true, search: async function* () {
          calls.ok += 1;
          yield [doc('ok:1', 'fp:shared', 'Quantum optics probe')];
        } }
      ];
    }
  };
}

test('progressive events arrive in order; one failing source does not sink the others', async (t) => {
  const calls = { list: 0, fail: 0, slow: 0, ok: 0, local: 0 };
  const service = serviceFor(t, {
    registry: healthyRegistry(calls),
    localSearch: async (q, ctx) => {
      calls.local += 1;
      assert.ok(ctx.signal, 'connectors receive an AbortSignal');
      return [doc('library:1', 'fp:shared', 'Quantum optics probe'), doc('library:2', 'fp:library', 'Library field notes')];
    }
  });
  if (!service) return;
  const events = await withTimeout(
    collect(service, { text: 'quantum retrieval', scope: 'all' }, { searchId: 'fde-it-progressive' }),
    5000, 'progressive federated search'
  );
  const firstResults = events.findIndex((e) => e.type === 'results');
  assert.ok(firstResults > 0, 'a results event was emitted');
  const searching = events.slice(0, firstResults).filter((e) => e.type === 'status' && e.status === 'searching');
  for (const source of ['fail', 'slow', 'ok', 'library']) {
    assert.ok(searching.some((e) => e.source === source), source + ' announced searching before first results');
  }
  assert.ok(events.some((e) => e.type === 'status' && e.source === 'fail' && e.status === 'failed'));
  assert.ok(events.some((e) => e.type === 'status' && e.source === 'library' && e.status === 'complete'));
  assert.equal(ofType(events, 'done').length, 1);
  assert.equal(ofType(events, 'done')[0].partial, true);
});

test('cancellation terminates the stream and aborts a slow connector', async (t) => {
  let observedAbort = false;
  const registry = { list: async () => [{ id: 'slow', enabled: true, search: async function* (q, ctx) {
    await new Promise((r) => setTimeout(r, 80));
    observedAbort = Boolean(ctx && ctx.signal && ctx.signal.aborted);
    yield [doc('slow:1', 'fp:slow', 'Item')];
  } }] };
  const service = serviceFor(t, {
    registry,
    localSearch: async () => [doc('local:1', 'fp:local', 'Immediate local result')]
  });
  if (!service) return;
  let cancelled = false;
  const events = await withTimeout(collect(service, { text: 'cancel probe', scope: 'all' }, { searchId: 'fde-it-cancel' }, (event) => {
    if (!cancelled && event.type === 'results') cancelled = service.cancel('fde-it-cancel');
  }), 5000, 'cancelled federated search');
  assert.equal(cancelled, true);
  assert.equal(observedAbort, true);
  assert.equal(ofType(events, 'done').length, 1);
  assert.equal(service.status().counts.cancelled, 1);
});

test('scope switching reaches only the requested half of the federation', async (t) => {
  const externalCalls = { list: 0, ok: 0 };
  const externalService = serviceFor(t, {
    registry: { list: async () => {
      externalCalls.list += 1;
      return [{ id: 'ok', enabled: true, search: async function* () { externalCalls.ok += 1; yield [doc('ext:1', 'fp:ext', 'External-only paper')]; } }];
    } },
    localSearch: async () => { throw new Error('localSearch must not run in external scope'); }
  });
  if (!externalService) return;
  const externalEvents = await withTimeout(collect(externalService, { text: 'external only', scope: 'external' }), 5000, 'external scope');
  assert.ok(!externalEvents.some((e) => e.source === 'library'));
  assert.deepEqual(ofType(externalEvents, 'ranked')[0].documents.map((d) => d.id), ['ext:1']);
  assert.equal(externalCalls.ok, 1);

  let localCalls = 0, listCalls = 0;
  const libraryService = serviceFor(t, {
    registry: { list: async () => { listCalls += 1; throw new Error('registry must not be consulted in library scope'); } },
    localSearch: async () => { localCalls += 1; return [doc('lib:1', 'fp:lib', 'Library-only paper')]; }
  });
  const libraryEvents = await withTimeout(collect(libraryService, { text: 'library only', scope: 'library' }), 5000, 'library scope');
  assert.equal(localCalls, 1);
  assert.equal(listCalls, 0);
  assert.ok(libraryEvents.some((e) => e.source === 'library' && e.status === 'complete'));
});

test('ranked documents carry contract-shaped score explanations', async (t) => {
  if (!ranking || typeof ranking.hybridRank !== 'function') { t.skip('ranking unavailable'); return; }
  assert.ok(ranking.DEFAULT_WEIGHTS.wC <= 0.10, 'citation weight stays within the cap');
  const sourceDoc = doc('rank:1', 'fp:rank', 'Quantum retrieval ranking', { citationCount: 20 });
  const service = serviceFor(t, { registry: {}, localSearch: async () => [sourceDoc] });
  if (!service) return;
  const events = await withTimeout(collect(service, { text: 'quantum retrieval', scope: 'library' }), 5000, 'ranked explanations');
  const ranked = ofType(events, 'ranked')[0].documents;
  assert.equal(ranked.length, 1);
  assert.ok(Number.isFinite(ranked[0].score) && ranked[0].score >= 0);
  assert.ok(Array.isArray(ranked[0].explanations) && ranked[0].explanations.length >= 1);
  for (const explanation of ranked[0].explanations) {
    assert.ok(Number.isFinite(explanation.weight));
    assert.equal(typeof explanation.detail, 'string');
    assert.ok(ranking.FACTOR_DEFS.some((def) => def.factor === explanation.factor) || explanation.factor === 'diversity');
  }
  assert.equal(sourceDoc.score, null, 'ranking did not mutate the source document');
});
