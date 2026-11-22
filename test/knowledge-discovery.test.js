// test/knowledge-discovery.test.js
// Recommendation explanation, verification and failure behaviour, with the
// research service replaced by a stub. No network, no catalogue, no keys.
//
// The rules under test: an entry without an identifier is not a paper yet, a
// paper already in the library is linked rather than recommended again, a
// failed provider produces no items, and the relevance number always arrives
// with the terms that produced it.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { createDiscoveryEngine, titleKey } = require(path.join(ROOT, 'main/knowledge/discovery.js'));
const { RECOMMENDATION_CAVEAT } = require(path.join(ROOT, 'main/knowledge/contracts.js'));

function book(id, over = {}) {
  return {
    id: `book:${id}`,
    kind: 'book',
    refId: id,
    label: over.title || `Book ${id}`,
    weight: 0.6,
    firstSeenAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: null,
    metrics: { documents: 1, minutes: 30, distinctPages: 12, opens: 1 },
    payload: {
      title: over.title || `Book ${id}`,
      doi: over.doi || null,
      arxivId: over.arxivId || null,
      year: 2025,
      pageCount: 100,
      lastPage: 20,
      origin: 'local'
    }
  };
}

function subject(slug, label) {
  return {
    id: `subject:${slug}`,
    kind: 'subject',
    refId: slug,
    label,
    weight: 0.5,
    metrics: { documents: 3 },
    payload: { discipline: 'engineering', curated: true }
  };
}

function edge(from, to) {
  return { id: `${from}->${to}`, from, to, kind: 'mentions', origin: 'metadata', confidence: 0.9, weight: 0.5, directed: true };
}

const GRAPH = {
  id: 'discovery-test',
  nodes: [
    book(1, { title: 'Sensor fusion for autonomous drones', doi: '10.1000/owned' }),
    book(2, { title: 'State estimation with Kalman filters' }),
    subject('sensor-fusion', 'Sensor Fusion'),
    subject('state-estimation', 'State Estimation')
  ],
  edges: [
    edge('book:1', 'subject:sensor-fusion'),
    edge('book:2', 'subject:state-estimation'),
    edge('book:2', 'subject:sensor-fusion')
  ],
  stats: {}
};

const PAPER = {
  canonicalKey: 'doi:10.1000/a',
  title: 'Sensor fusion and state estimation for autonomous vehicles',
  abstract: 'We combine sensor fusion with state estimation and Kalman filtering for autonomous navigation.',
  authors: ['Ada Lovelace', 'Grace Hopper'],
  year: 2024,
  venue: 'Journal of Robotics',
  doi: '10.1000/a',
  landingUrl: 'https://example.org/paper-a',
  source: 'openalex',
  isOpenAccess: true
};

test('a verified result keeps its identifiers and says what was checked', async () => {
  const engine = createDiscoveryEngine({
    graph: GRAPH,
    search: async () => ({ ok: true, items: [PAPER], sources: [{ id: 'openalex', ok: true, contributed: true }] })
  });
  const result = await engine.recommend({ topic: 'sensor fusion', limit: 5 });
  assert.equal(result.ok, true);
  assert.equal(result.items.length, 1);
  const item = result.items[0];
  assert.equal(item.canonicalKey, 'doi:10.1000/a');
  assert.equal(item.doi, '10.1000/a');
  assert.ok(item.verified.fields.includes('doi'));
  assert.ok(item.verified.fields.includes('landingUrl'));
  assert.ok(item.relevance > 0 && item.relevance <= 1);
  assert.ok(item.why.includes('sensor fusion'), 'the reason names the overlap');
  assert.ok(item.why.includes('Sensor Fusion'), 'the reason names the library subject it connects to');
  assert.match(item.why, /^[A-Z]/, 'the explanation is a sentence');
  assert.ok(item.linkToDocuments.some((document) => document.id === 'book:1'), 'it links to the real document');
  assert.equal(result.caveat, RECOMMENDATION_CAVEAT);
  assert.deepEqual(result.sources.map((source) => source.id), ['openalex']);
  // No fabricated metadata: a field the source did not return is absent.
  assert.equal(item.citationCount, undefined);
});

test('entries without a title or identifier are not papers yet', async () => {
  const engine = createDiscoveryEngine({
    graph: GRAPH,
    search: async () => ({
      ok: true,
      items: [
        { title: 'No identifier at all', abstract: 'sensor fusion', source: 'arxiv' },
        { title: 'Shrt', doi: '10.1000/x', source: 'arxiv' },
        { title: 'A real paper about sensor fusion', arxivId: '2401.00002', source: 'arxiv' }
      ],
      sources: []
    })
  });
  const result = await engine.recommend({ topic: 'sensor fusion' });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].arxivId, '2401.00002');
  assert.equal(result.checked, 3, 'all returned records were inspected');
});

test('the same work from two sources is one row', async () => {
  const engine = createDiscoveryEngine({
    graph: GRAPH,
    search: async () => ({
      ok: true,
      items: [
        PAPER,
        { ...PAPER, source: 'crossref', landingUrl: null },
        { ...PAPER, doi: null, canonicalKey: 'arxiv:2401.99999', arxivId: '2401.99999', title: PAPER.title.toUpperCase() }
      ],
      sources: []
    })
  });
  const result = await engine.recommend({ topic: 'sensor fusion' });
  assert.equal(result.items.length, 1, 'DOI, canonical key and normalized title all deduplicate');
});

test('a paper already in the library is linked, not recommended again', async () => {
  const engine = createDiscoveryEngine({
    graph: GRAPH,
    search: async () => ({
      ok: true,
      items: [{ ...PAPER, doi: '10.1000/owned', canonicalKey: 'doi:10.1000/owned', title: 'Sensor fusion for autonomous drones' }],
      sources: []
    })
  });
  const result = await engine.recommend({ topic: 'sensor fusion' });
  assert.equal(result.items.length, 1);
  const item = result.items[0];
  assert.equal(item.inLibrary, true);
  assert.equal(item.libraryDocumentId, 'book:1');
  assert.ok(!item.linkToDocuments.some((document) => document.id === 'book:1'), 'the owned document is not offered as a similar one');
});

test('results are ranked by explained relevance, strongest first', async () => {
  const weak = {
    canonicalKey: 'doi:10.1000/weak',
    title: 'Sensor fusion practice in civil engineering',
    abstract: 'A short note.',
    doi: '10.1000/weak',
    year: 2020,
    source: 'crossref'
  };
  const strong = { ...PAPER };
  const engine = createDiscoveryEngine({
    graph: GRAPH,
    search: async () => ({ ok: true, items: [weak, strong], sources: [] })
  });
  const result = await engine.recommend({ topic: 'sensor fusion state estimation' });
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].canonicalKey, strong.canonicalKey);
  assert.ok(result.items[0].relevance >= result.items[1].relevance);
});

test('a failed or absent provider produces no items and says why', async () => {
  const noProvider = createDiscoveryEngine({ graph: GRAPH, search: null });
  const absent = await noProvider.recommend({ topic: 'sensor fusion' });
  assert.equal(absent.ok, false);
  assert.equal(absent.reason, 'no-search-provider');
  assert.deepEqual(absent.items, []);
  assert.equal(absent.caveat, RECOMMENDATION_CAVEAT);

  const throwing = createDiscoveryEngine({ graph: GRAPH, search: async () => { throw new Error('offline'); } });
  const failed = await throwing.recommend({ topic: 'sensor fusion' });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'search-failed');
  assert.deepEqual(failed.items, []);

  const reported = createDiscoveryEngine({
    graph: GRAPH,
    search: async () => ({ ok: false, error: 'rate limited', sources: [{ id: 'openalex', ok: false, error: 'rate limited' }] })
  });
  const reportedResult = await reported.recommend({ topic: 'sensor fusion' });
  assert.equal(reportedResult.ok, false);
  assert.equal(reportedResult.message, 'rate limited');
  assert.equal(reportedResult.sources[0].ok, false);
});

test('an empty result is a stated outcome, not a fabricated list', async () => {
  const engine = createDiscoveryEngine({
    graph: GRAPH,
    search: async () => ({ ok: true, items: [], sources: [{ id: 'arxiv', ok: true, contributed: true }] })
  });
  const result = await engine.recommend({ topic: 'volcanic ash stratigraphy' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.items, []);
  assert.match(result.notice, /nothing overlapped|broader/i);
  assert.ok(result.caveat.length > 20);
});

test('an empty topic is rejected before any provider call', async () => {
  let called = false;
  const engine = createDiscoveryEngine({
    graph: GRAPH,
    search: async () => { called = true; return { ok: true, items: [], sources: [] }; }
  });
  const result = await engine.recommend({ topic: '   ' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'empty-topic');
  assert.equal(called, false);
});

test('titleKey folds punctuation and case for duplicate detection', () => {
  assert.equal(titleKey('Sensor Fusion: A Study!'), titleKey('sensor fusion a study'));
});
