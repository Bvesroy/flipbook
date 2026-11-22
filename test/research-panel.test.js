// test/research-panel.test.js
// The AI Research Discovery panel's server half, against a real SQLite store:
// the profile, the durable session against the open paper, duplicate
// suppression across category buckets and repeated runs, cancellation, insights,
// and the honest refusal when the library importer is not wired.
//
// The network is never touched. The recommendation engine is replaced with a
// stub, because what is under test is the session/panel contract rather than a
// source connector.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { createStore } = requireMain('store.js');
const { createResearchService } = requireMain('research/service.js');

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-research-panel-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  const bookId = store.addBook({
    title: 'Attention Is All You Need',
    author: 'Ashish Vaswani',
    path: path.join(dir, 'attention.pdf'),
    pageCount: 11
  });
  store.upsertPublicationMeta(bookId, {
    source: 'crossref',
    title: 'Attention Is All You Need',
    abstract: 'The dominant sequence transduction models rely on recurrent networks. We propose the Transformer, based entirely on attention. We evaluate on WMT 2014 and show an improvement.',
    authors: ['Ashish Vaswani'],
    year: 2017,
    doi: '10.5555/3295222.3295349'
  });
  store.indexBookPages(bookId, [
    { page: 1, text: 'Attention Is All You Need Ashish Vaswani Google Brain Abstract The dominant sequence transduction models rely on recurrent networks. We propose the Transformer. We evaluate on the WMT 2014 dataset. Future work should explore sparse attention. Limitations: we do not address inference cost.' },
    { page: 2, text: 'References Vaswani, A. (2017). Attention is all you need. NeurIPS.' }
  ]);
  const service = createResearchService({ store, userData: dir });
  return { store, service, bookId, dir };
}

function paper(key, title, over = {}) {
  return {
    canonicalKey: key,
    title,
    authors: ['Ada Lovelace'],
    year: 2021,
    abstract: 'An abstract.',
    domains: [{ id: 'machine-learning', label: 'Machine Learning' }],
    isOpenAccess: true,
    citationCount: 12,
    sources: ['crossref'],
    relevance: {
      score: 0.7,
      percent: 88,
      signals: { relation: { value: 0, kind: null } },
      reasons: [{ text: 'Shares the central research topic and terminology.', contribution: 1 }]
    },
    ...over
  };
}

function payload() {
  const a = paper('doi:10.1/a', 'A directly related paper');
  const b = paper('doi:10.1/b', 'A survey of the field', { title: 'A survey of the field' });
  return {
    ok: true,
    reason: 'ok',
    categories: [
      { id: 'similar', label: 'Directly Related Research', hint: 'Close.', order: 1, count: 2, items: [a, { ...a }] },
      { id: 'surveys', label: 'Surveys & Literature Reviews', hint: 'Maps.', order: 9, count: 2, items: [a, b] }
    ],
    items: [a, b],
    stats: { candidates: 4, unique: 3, kept: 2, sources: 2, requested: 12, sourceResults: [], failed: [] },
    citationGraph: null,
    generatedAt: new Date().toISOString(),
    cached: false
  };
}

test('panel: opening a paper builds a profile without touching the network', async () => {
  const { store, service, bookId } = fixture();
  const state = await service.panel({ bookId });
  assert.equal(state.ok, true);
  assert.equal(state.anchor.title, 'Attention Is All You Need');
  assert.equal(state.profile.ok, true);
  assert.match(state.profile.problem, /We propose the Transformer/);
  assert.equal(state.profile.provenance.abstract, 'metadata');
  assert.equal(state.session, null, 'no run has happened yet');
  assert.deepEqual(state.categories, []);
  assert.equal(typeof state.disclosure, 'string');
  assert.ok(state.depths.length >= 3);
  assert.ok(store.getBook(bookId));
});

test('panel: a run is stored against the paper and deduplicated across buckets', async () => {
  const { store, service, bookId } = fixture();
  const original = service._internals.recommendations.discover;
  service._internals.recommendations.discover = async () => payload();
  try {
    const result = await service.runPanel({ bookId, depth: 'standard' });
    assert.equal(result.ok, true);
    assert.equal(result.session.status, 'done');
    assert.equal(result.session.depth, 'standard');
    assert.equal(result.counts.papers, 2);
    assert.equal(result.counts.sourcesSearched, 12);
    const similar = result.categories.find((entry) => entry.id === 'similar');
    const surveys = result.categories.find((entry) => entry.id === 'surveys');
    assert.equal(similar.items.length, 1, 'a duplicate key is drawn once');
    assert.equal(surveys.items.length, 1, 'the duplicate across buckets is removed');
    assert.equal(surveys.items[0].canonicalKey, 'doi:10.1/b');

    const stored = store.latestResearchSession({ bookId, completedOnly: true });
    assert.ok(stored);
    assert.equal(stored.papersCount, 2);
    assert.deepEqual(stored.dedupeKeys.sort(), ['doi:10.1/a', 'doi:10.1/b']);
    assert.equal(stored.profile.title, 'Attention Is All You Need');
  } finally {
    service._internals.recommendations.discover = original;
  }
});

test('panel: restoring a session shows the same map, and a second run marks what was seen', async () => {
  const { store, service, bookId } = fixture();
  const original = service._internals.recommendations.discover;
  service._internals.recommendations.discover = async () => payload();
  try {
    await service.runPanel({ bookId, depth: 'quick' });
    const restored = await service.panel({ bookId });
    assert.equal(restored.categories.length, 2);
    assert.equal(restored.session.depth, 'quick');
    assert.equal(restored.stats.requested, 12);

    const second = await service.runPanel({ bookId, depth: 'deep' });
    assert.equal(second.ok, true);
    const items = second.items || [];
    assert.ok(items.length === 2);
    assert.ok(items.every((entry) => entry.seenBefore === true), 'the previous session keys are acknowledged');
    assert.equal(second.session.depth, 'deep');
    assert.ok(store.countResearchSessions(bookId) >= 2, 'a run writes a new session rather than overwriting history');
  } finally {
    service._internals.recommendations.discover = original;
  }
});

test('panel: a cancelled run is visible as a cancelled session, not a silent no-op', async () => {
  const { store, service, bookId } = fixture();
  const original = service._internals.recommendations.discover;
  service._internals.recommendations.discover = async () => ({ ok: false, reason: 'cancelled', message: 'Discovery was cancelled.', categories: [], items: [], stats: { requested: 3 } });
  try {
    const result = await service.runPanel({ bookId });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'cancelled');
    const stored = store.latestResearchSession({ bookId });
    assert.equal(stored.status, 'cancelled');
    assert.equal(stored.error, 'Discovery was cancelled.');
  } finally {
    service._internals.recommendations.discover = original;
  }
});

test('panel: insights quote the paper and name what it did not state', async () => {
  const { service, bookId } = fixture();
  const result = await service.insights({ bookId });
  assert.equal(result.ok, true);
  assert.ok(result.insights.length >= 4);
  assert.ok(result.insights.some((card) => card.title === 'Limitations'));
  assert.ok(result.profile.datasets.some((entry) => entry.name === 'WMT' || entry.name === 'ImageNet'));
  assert.equal(typeof result.disclosure, 'string');
});

test('panel: import refuses honestly when the library importer is not wired', async () => {
  const { service, store, bookId } = fixture();
  store.upsertResearchPaper(paper('doi:10.1/import', 'An importable paper', { doi: '10.1/import' }));
  const result = await service.importPaper({ canonicalKey: 'doi:10.1/import' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unavailable');
  assert.ok(result.message.length > 10);
  assert.ok(bookId);
});

test('panel: a document with no metadata is refused with an actionable reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-research-panel-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  const bookId = store.addBook({ title: '', path: path.join(dir, 'blank.pdf') });
  const service = createResearchService({ store, userData: dir });
  const state = await service.panel({ bookId });
  assert.equal(state.ok, false);
  assert.equal(state.reason, 'no-metadata');
  assert.ok(state.message.length > 20);
});
