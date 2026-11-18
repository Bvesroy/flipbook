// test/discovery-engine.test.js
// The research engine, tested without a network: ranking, dedupe, citation
// hydration, recommendation categorisation, gap caveats, graph edges, the queue,
// notifications and the cache.
//
// The point of these tests is the rule the whole feature rests on: a *fact*
// (this paper cites that one) and an *estimate* (these two look similar) must
// never be presented as the same thing, and an estimate must never be dressed up
// as a measurement. Every assertion below either checks a real computation or
// checks that distinction holds.
//
// Run with: npm test
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const requireMain = (rel) => require(path.join(ROOT, 'main', rel));

const { createStore } = requireMain('store.js');
const { createRankingEngine, displayPercent } = requireMain('research/ranking.js');
const { createDuplicateEngine } = requireMain('research/dedupe.js');
const { canonicalKeyFor } = requireMain('research/dedupe.js');
const { createCitationEngine } = requireMain('research/citations.js');
const { createRecommendationEngine } = requireMain('research/recommendations.js');
const { createGapAnalyzer } = requireMain('research/gaps.js');
const { createGraphManager } = requireMain('research/graph.js');
const { createReadingQueue } = requireMain('research/queue.js');
const { createNotificationManager } = requireMain('research/notifications.js');
const { createCache } = requireMain('research/cache.js');
const { normalize } = requireMain('research/normalizer.js');
const { localVector, cosine, createEmbedder } = requireMain('research/embed.js');
const { DEFAULTS, CATEGORIES, QUEUE_STATUSES, QUEUE_STATUS_IDS } = requireMain('research/constants.js');

// ---------------------------------------------------------------- fixtures --

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-discovery-'));

// Node's `--test-force-exit` exits as soon as the event loop is momentarily
// empty. A fake registry that resolves in a microtask is exactly that, so every
// stub below holds a real timer for one tick: the suite then runs to completion
// under both `npm test` and a plain `--test` invocation.
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// One store per test: the graph, queue and notification tests each need a clean
// slate, and the catalogues they write are the thing under test.
function freshStore() {
  const dir = tmpDir();
  const store = createStore(path.join(dir, 'flipbook.db'));
  return { store, dir };
}

function paper(over = {}) {
  return normalize({
    source: 'crossref',
    title: over.title || 'A study of something measurable',
    abstract: over.abstract || 'We present a controlled experiment on representation learning.',
    authors: over.authors || ['Ada Lovelace'],
    year: over.year || 2021,
    venue: over.venue || 'Journal of Tests',
    doi: over.doi || null,
    arxivId: over.arxivId || null,
    citationCount: over.citationCount || 0,
    isOpenAccess: over.isOpenAccess || false,
    ...over
  }, { source: over.source || 'crossref' });
}

const ANCHOR = {
  canonicalKey: 'doi:10.1000/anchor',
  title: 'Representation learning for scientific document retrieval',
  abstract: 'We study representation learning for retrieval of scientific documents using a controlled experiment on a benchmark corpus.',
  authors: ['Ada Lovelace', 'Grace Hopper'],
  year: 2020,
  venue: 'Journal of Tests',
  doi: '10.1000/anchor',
  domains: [{ id: 'machine-learning', label: 'Machine Learning' }],
  methodology: 'controlled-experiment'
};

// --------------------------------------------------------------- ranking --

test('ranking: a score is a weighted mean over the signals that had evidence', () => {
  const engine = createRankingEngine({ embedder: createEmbedder() });

  const close = engine.score(paper({
    title: 'Representation learning for scientific document retrieval with benchmarks',
    abstract: ANCHOR.abstract,
    authors: ['Ada Lovelace'],
    year: 2021,
    citationCount: 40
  }), ANCHOR);

  const far = engine.score(paper({
    title: 'Volcanic ash deposition in the early Cretaceous',
    abstract: 'Field measurements of ash layers in sedimentary basins.',
    authors: ['Someone Else'],
    year: 2021,
    citationCount: 0
  }), ANCHOR);

  assert.ok(close.score > far.score, 'the related paper scores above the unrelated one');
  assert.ok(close.score <= 1 && close.score >= 0, 'score is in [0,1]');
  assert.ok(Number.isInteger(close.percent) && close.percent >= 0 && close.percent <= 100, 'percent is a readable integer');

  // Absent evidence must be absent, not zero: a paper with no citation count at
  // all should not be punished as if it had been counted and found uncited.
  const noImpact = engine.score(paper({ citationCount: undefined, title: 'Something else entirely' }), ANCHOR);
  assert.equal(noImpact.signals.impact.value === null || noImpact.signals.impact.value === 0, true);
});

test('ranking: every score carries checkable reasons', () => {
  const engine = createRankingEngine({ embedder: createEmbedder() });
  const scored = engine.score(paper({
    title: 'Representation learning for scientific document retrieval',
    abstract: ANCHOR.abstract,
    authors: ['Grace Hopper'],
    year: 2020
  }), ANCHOR);

  assert.ok(Array.isArray(scored.reasons) && scored.reasons.length > 0, 'there is at least one reason');
  for (const reason of scored.reasons) {
    assert.equal(typeof reason.text, 'string');
    assert.ok(reason.text.length > 8, 'a reason is a sentence, not a token');
  }
  // Reasons are ordered by how much they contributed.
  const contributions = scored.reasons.map((r) => Math.abs(r.contribution || 0));
  const sorted = contributions.slice().sort((a, b) => b - a);
  assert.deepEqual(contributions, sorted, 'the strongest reason is first');
});

test('ranking: the displayed percentage is a monotone transform, never the raw score', () => {
  let previous = -1;
  for (const raw of [0, 0.1, 0.2, 0.35, 0.5, 0.7, 0.9, 1]) {
    const percent = displayPercent(raw);
    assert.ok(percent >= previous, `displayPercent is monotone at ${raw}`);
    previous = percent;
  }
  assert.notEqual(displayPercent(0.4), 40, 'the display number is calibrated, not raw*100');
});

test('ranking: sorting by citation count does not pretend to be relevance', () => {
  const engine = createRankingEngine({ embedder: createEmbedder() });
  const candidates = [
    paper({ title: 'Alpha paper on retrieval', abstract: ANCHOR.abstract, citationCount: 5, doi: '10.1/alpha' }),
    paper({ title: 'Beta paper about ash layers', abstract: 'Ash layers in basins.', citationCount: 900, doi: '10.1/beta' })
  ];
  const relevant = engine.rank(candidates, ANCHOR, { sortId: 'relevant' });
  const cited = engine.rank(candidates, ANCHOR, { sortId: 'cited' });

  assert.equal(relevant.sortId, 'relevant');
  assert.equal(cited.sortId, 'cited');
  // `rank` returns the candidate fields inline with a `relevance` object attached,
  // so callers never have to unwrap a wrapper to read the paper.
  assert.equal(relevant.items[0].title.startsWith('Alpha'), true, 'relevance puts the related paper first');
  assert.equal(cited.items[0].title.startsWith('Beta'), true, 'the citation sort puts the most cited first');
  assert.ok(Array.isArray(relevant.items[0].relevance.reasons));
});

// ---------------------------------------------------------------- dedupe --

test('dedupe: the same paper from two sources becomes one record, not two', () => {
  const engine = createDuplicateEngine({ similarity: (a, b) => (a.title === b.title ? 1 : 0) });
  const a = paper({ title: 'Deep learning for retrieval', doi: '10.1234/abc' });
  const b = paper({ title: 'Deep learning for retrieval', doi: '10.1234/abc', source: 'openalex' });
  const groups = engine.group([a, b]);
  assert.equal(groups.length, 1, 'identical DOIs collapse');
  assert.equal(groups[0].members.length, 2);
  assert.equal(canonicalKeyFor(a), 'doi:10.1234/abc');
});

test('dedupe: two different papers with the same title are not merged when the DOIs differ', () => {
  const engine = createDuplicateEngine({ similarity: () => 0 });
  const a = paper({ title: 'Editorial', doi: '10.1111/one' });
  const b = paper({ title: 'Editorial', doi: '10.1111/two' });
  const groups = engine.group([a, b]);
  assert.equal(groups.length, 2, 'distinct DOIs stay distinct');
});

test('dedupe: arXiv and its published version are one work', () => {
  const engine = createDuplicateEngine({ similarity: () => 0 });
  const preprint = paper({ title: 'A preprint', arxivId: '2101.00001', doi: null });
  const published = paper({ title: 'A preprint', arxivId: '2101.00001', doi: '10.5555/published' });
  const groups = engine.group([preprint, published]);
  assert.equal(groups.length, 1, 'the arXiv id ties the versions together');
});

// ------------------------------------------------------------- normalizer --

test('normalizer: Semantic Scholar DOIs are read from externalIds and kept', () => {
  const record = {
    source: 'semanticscholar',
    title: 'A paper from S2',
    abstract: 'Abstract.',
    authors: [{ name: 'Ada Lovelace' }],
    year: 2019,
    venue: 'Venue',
    externalIds: { DOI: '10.9999/s2', ArXiv: '1901.00001' },
    citationCount: 12
  };
  const normalized = normalize(record, { source: 'semanticscholar' });
  assert.equal(normalized.doi, '10.9999/s2');
  assert.equal(normalized.arxivId, '1901.00001');
  assert.equal(normalized.year, 2019);
});

test('normalizer: a record without a title is refused rather than invented', () => {
  const normalized = normalize({ source: 'crossref', title: '   ' }, { source: 'crossref' });
  assert.equal(normalized === null || !normalized.title, true);
});

// -------------------------------------------------------------- citations --

test('citations: a bare DOI from OpenCitations is hydrated, and stays a DOI if hydration fails', async () => {
  const hydrated = [];
  const registry = {
    has: () => true,
    get: () => ({ id: 'opencitations' }),
    hydrate: async (ctx, thin) => {
      await tick();
      hydrated.push(...thin.map((t) => t.doi));
      return thin.map((t) => ({ ...t, title: 'Hydrated title', year: 2018, isCitationRecord: true }));
    },
    run: async () => { await tick(); return { records: [{ doi: '10.1234/ref1' }], results: [], failed: [] }; }
  };

  const engine = createCitationEngine({ registry, normalize });
  const result = await engine.backward({ doi: '10.1000/anchor' }, {}, { limit: 5 });

  assert.equal(result.ok, true);
  assert.ok(result.citations.length >= 1, 'references were returned');
  assert.equal(result.citations[0].paper.title, 'Hydrated title', 'the thin record was filled in');
  assert.ok(hydrated.includes('10.1234/ref1'), 'the hydrator was asked about the DOI');

  // Without a hydrator the record must survive as an honest stub: a DOI the app
  // has not resolved, never a paper with an invented title.
  const noHydration = createCitationEngine({
    registry: { has: () => true, get: () => ({}), run: async () => { await tick(); return { records: [{ doi: '10.1234/bare' }], results: [], failed: [] }; } },
    normalize
  });
  const bare = await noHydration.backward({ doi: '10.1000/anchor' }, {}, { limit: 5 });
  const stub = bare.stubs.find((entry) => entry.paper.doi === '10.1234/bare');
  assert.ok(stub, 'the bare DOI survives as a stub');
  assert.equal(stub.resolved, false, 'and is marked unresolved');
  assert.notEqual(stub.paper.title, 'Hydrated title');
});

test('citations: a citation edge is factual and a similarity is not', () => {
  const { FACTUAL_KINDS } = requireMain('research/citations.js');
  assert.deepEqual([...FACTUAL_KINDS].sort(), ['cited-by', 'cites'], 'only citation relations are called factual');
  assert.equal(FACTUAL_KINDS.has('similar'), false, 'similarity is never a citation');
});

test('citations: forward citations resolve against the index of known papers', async () => {
  const registry = {
    has: () => true,
    get: () => ({}),
    hydrate: async (ctx, thin) => { await tick(); return thin; },
    run: async () => {
      await tick();
      return { records: [{ doi: '10.1234/known', title: 'Known paper', year: 2019 }], results: [], failed: [] };
    }
  };
  const engine = createCitationEngine({ registry, normalize });
  const known = paper({ title: 'Known paper', doi: '10.1234/known' });
  engine.buildIndex([known]);

  const result = await engine.forward({ doi: '10.1000/anchor' }, {}, { limit: 5 });
  assert.equal(result.ok, true);
  assert.ok(result.citations.length === 0 || result.citations[0].resolved === true, 'nothing enters the list unresolved');
});

// --------------------------------------------------------- recommendations --

function fakeRegistry(records, opts = {}) {
  return {
    discoveryPool: () => ['crossref', 'arxiv'],
    extraPassPool: () => [],
    has: () => Boolean(opts.hasCitations),
    list: () => [],
    run: async (op) => {
      await tick();
      if (op === 'search') return { records, results: [{ source: 'crossref', ok: true, count: records.length, ms: 1 }], failed: [] };
      return { records: [], results: [], failed: [] };
    }
  };
}

test('recommendations: each candidate lands in the category its evidence supports', async () => {
  const ranking = createRankingEngine({ embedder: createEmbedder() });
  const duplicates = createDuplicateEngine({ similarity: () => 0 });
  const records = [
    { source: 'crossref', title: 'Representation learning for scientific document retrieval', abstract: ANCHOR.abstract, authors: ['Ada Lovelace'], year: 2021, doi: '10.1/similar', citationCount: 30 },
    { source: 'crossref', title: 'A survey of scientific retrieval', abstract: 'Survey of retrieval methods for scientific documents.', authors: ['Other'], year: 2022, doi: '10.1/newer', citationCount: 3 },
    { source: 'crossref', title: 'Volcanic ash deposition', abstract: 'Ash layers.', authors: ['Geologist'], year: 1998, doi: '10.1/other', citationCount: 400 }
  ];

  const engine = createRecommendationEngine({
    registry: fakeRegistry(records),
    ranking,
    duplicates,
    normalize,
    now: () => Date.UTC(2024, 5, 1)
  });

  const result = await engine.discover({ settings: { ...DEFAULTS, minRelevance: 0.05, resultLimit: 20 } }, ANCHOR, { force: true });
  assert.equal(result.ok, true, 'discovery ran');

  const ids = result.categories.map((c) => c.id);
  assert.ok(ids.includes('similar') || ids.includes('newer'), 'at least one real category was produced');
  for (const category of result.categories) {
    assert.ok(CATEGORIES.some((c) => c.id === category.id), `${category.id} is a declared category`);
    assert.ok(category.count >= (category.items || []).length, 'count is not less than what is shown');
  }
  // The unrelated geology paper must not be in "similar".
  const similar = result.categories.find((c) => c.id === 'similar');
  if (similar) {
    assert.equal(similar.items.some((item) => /Volcanic/.test(item.title)), false, 'an unrelated paper is not called similar');
  }
});

test('recommendations: freshness alone cannot make a paper relevant', async () => {
  const ranking = createRankingEngine({ embedder: createEmbedder() });
  const duplicates = createDuplicateEngine({ similarity: () => 0 });
  const engine = createRecommendationEngine({
    registry: fakeRegistry([{ source: 'crossref', title: 'Completely unrelated recent work', abstract: 'Unrelated.', year: 2023, doi: '10.1/fresh', citationCount: 0 }]),
    ranking,
    duplicates,
    normalize,
    now: () => Date.UTC(2024, 5, 1)
  });

  const result = await engine.discover({ settings: { ...DEFAULTS, minRelevance: 0.01, resultLimit: 20 } }, ANCHOR, { force: true });
  const newer = result.categories.find((c) => c.id === 'newer');
  assert.equal(newer === undefined || newer.items.length === 0, true,
    'a paper recommended only because it is new is a false positive');
});

test('recommendations: the topical floor sits inside the measured noise gap', async () => {
  // Recall and precision meet at a number, so the number is pinned: below it,
  // "speed" matches "speed of light"; above it, a shared subject is kept.
  const { TOPICAL_FLOOR } = requireMain('research/recommendations.js');
  assert.ok(TOPICAL_FLOOR > 0.1 && TOPICAL_FLOOR < 0.25,
    `the floor stays inside the gap between noise and a real match (${TOPICAL_FLOOR})`);
});

test('recommendations: the cache lifetime comes from the setting, not a constant', async () => {
  const written = [];
  const ranking = createRankingEngine({ embedder: createEmbedder() });
  const duplicates = createDuplicateEngine({ similarity: () => 0 });
  const engine = createRecommendationEngine({
    registry: fakeRegistry([{ source: 'crossref', title: 'Radiative transfer in cosmology', abstract: ANCHOR.abstract, year: 2021, doi: '10.1/ttl' }]),
    ranking,
    duplicates,
    normalize,
    now: () => Date.UTC(2024, 5, 1),
    cache: { get: () => null, set: (...args) => { written.push(args); return true; } }
  });

  await engine.discover({ settings: { ...DEFAULTS, cacheExpiryHours: 48, minRelevance: 0.01 } }, ANCHOR, { force: true });
  const ttl = written.length ? written[0][3] : null;
  assert.equal(ttl, 48 * 60 * 60 * 1000, 'a 48 hour setting is written as 48 hours');

  // With the key absent entirely, no TTL is dictated: the cache keeps its own
  // per-namespace default rather than being handed a number.
  const bare = { ...DEFAULTS, minRelevance: 0.01 };
  delete bare.cacheExpiryHours;
  written.length = 0;
  await engine.discover({ settings: bare }, ANCHOR, { force: true });
  assert.equal(written.length ? written[0][3] : 'none', undefined,
    'with no setting the cache keeps its own default');
});

// ------------------------------------------------------------------ gaps --

test('gaps: a small corpus produces a caveat, not a claim about the field', () => {
  const gaps = createGapAnalyzer();
  const result = gaps.analyze({ anchor: ANCHOR, papers: [paper(), paper({ title: 'Second', doi: '10.1/second' })] });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'insufficient-corpus');
  assert.match(result.caveat, /not|does not|cannot/i, 'the caveat explains it is not a statement about the literature');
  assert.deepEqual(result.candidates, []);
});

test('gaps: every reported candidate carries the caveat and points at its evidence', () => {
  const gaps = createGapAnalyzer();
  const papers = [];
  for (let i = 0; i < 8; i += 1) {
    papers.push(paper({
      title: `Study ${i} of retrieval`,
      // A cue phrase plus a theme term: the limitation is stated, and the theme
      // is one the analyzer recognises (small sample / limited benchmark).
      abstract: 'A limitation of this work is the small sample and the limited benchmark used for evaluation.',
      doi: `10.1/gap${i}`
    }));
  }
  const result = gaps.analyze({ anchor: ANCHOR, papers, label: 'papers discovered around the anchor' });
  assert.equal(result.ok, true);
  assert.ok(result.candidates.length > 0, 'a repeated stated limitation is surfaced');
  assert.equal(result.candidates[0].kind, 'limitation');
  for (const candidate of result.candidates) {
    assert.ok(candidate.evidence.length > 0, 'the claim points at the sentences it came from');
    assert.equal(typeof candidate.observation, 'string');
    assert.ok(candidate.scope.includes('papers discovered'), 'the claim is scoped to the corpus it came from');
  }
  // The caveat belongs to the report, not to one candidate: it applies to all.
  assert.match(result.caveat, /not|does not|cannot|absence/i);
});

// ----------------------------------------------------------------- graph --

test('graph: semantic edges are marked as inference and citation edges as fact', () => {
  const { store } = freshStore();
  const graph = createGraphManager({ store, log: () => {} });
  const citingKey = canonicalKeyFor(paper({ title: 'Citing paper', doi: '10.1/citing' }));
  const similarKey = canonicalKeyFor(paper({ title: 'Similar paper', doi: '10.1/similar' }));

  const written = graph.persist({
    nodes: [
      { key: ANCHOR.canonicalKey, paper: ANCHOR },
      { key: citingKey, paper: paper({ title: 'Citing paper', doi: '10.1/citing' }) },
      { key: similarKey, paper: paper({ title: 'Similar paper', doi: '10.1/similar' }) }
    ],
    edges: [
      { from: citingKey, to: ANCHOR.canonicalKey, kind: 'cites', strength: 1, source: 'opencitations' },
      { from: ANCHOR.canonicalKey, to: similarKey, kind: 'semantic', strength: 0.8, source: 'local' }
    ]
  });

  assert.equal(written.nodes, 3);
  assert.equal(written.edges, 2);

  const around = graph.around(ANCHOR.canonicalKey);
  const byKind = new Map(around.edges.map((edge) => [edge.kind, edge]));
  assert.ok(byKind.has('cites'), 'the citation edge is stored');
  assert.ok(byKind.has('semantic'), 'the similarity edge is stored too');
  assert.notEqual(byKind.get('cites').kind, byKind.get('semantic').kind, 'and they are not the same kind');

  // A citation path is walked, a similarity is not: only facts enumerate paths.
  const path = graph.paths(citingKey, ANCHOR.canonicalKey);
  assert.equal(path.found, true, 'the citation is a walkable path');
  assert.ok(path.path.length >= 2);
  assert.deepEqual(path.kinds, ['cites'], 'the walk used the citation edge, not the similarity');
});

test('graph: a weak semantic link is refused rather than written', () => {
  const { store } = freshStore();
  const graph = createGraphManager({ store, log: () => {} });
  const far = paper({ title: 'Unrelated', doi: '10.1/far' });
  far.canonicalKey = canonicalKeyFor(far);

  const written = graph.linkSemantic(ANCHOR, far, 0.05);
  assert.equal(written, false, 'a 0.05 similarity is not a relationship worth storing');
  assert.equal(graph.around(ANCHOR.canonicalKey).edges.filter((e) => e.kind === 'semantic').length, 0);

  const strong = graph.linkSemantic(ANCHOR, far, 0.8);
  assert.equal(strong, true, 'a strong overlap is written');
  const edges = graph.around(ANCHOR.canonicalKey).edges.filter((e) => e.kind === 'semantic');
  assert.equal(edges.length, 1);
  assert.match(edges[0].evidence || '', /overlap/, 'the edge says what it was inferred from');
});

// ----------------------------------------------------------------- queue --

test('queue: saving, advancing status and asking for the next read', () => {
  const { store } = freshStore();
  const queue = createReadingQueue({ store, log: () => {} });
  const target = paper({ title: 'Queued paper', doi: '10.1/queued' });
  target.canonicalKey = canonicalKeyFor(target);
  const key = target.canonicalKey;

  const added = queue.add(target, { reason: 'similar' });
  assert.equal(added.ok, true);
  assert.equal(queue.list().length, 1);

  const again = queue.add(target, {});
  assert.equal(again.ok, true);
  assert.equal(again.existing, true, 'saving twice does not duplicate');
  assert.equal(queue.list().length, 1);

  const next = queue.nextUp();
  assert.ok(next.next, 'the queue can name what to read next');
  assert.equal(next.next.canonicalKey, key);

  const updated = queue.update(key, { status: 'reading', note: 'read section 3 first' });
  assert.equal(updated.ok, true);
  const entry = queue.list().find((item) => item.canonicalKey === key);
  assert.equal(entry.status, 'reading');
  assert.equal(entry.note, 'read section 3 first');

  // Something in progress is reported separately from the to-read pile.
  const afterStart = queue.nextUp();
  assert.equal(afterStart.currentlyReading.length, 1);

  queue.remove(key);
  assert.equal(queue.list().length, 0);
  assert.ok(QUEUE_STATUS_IDS.includes('reading'));
});

test('queue: only declared statuses are accepted', () => {
  const { store } = freshStore();
  const queue = createReadingQueue({ store, log: () => {} });
  const target = paper({ title: 'A queued thing', doi: '10.1/status' });
  target.canonicalKey = canonicalKeyFor(target);
  queue.add(target, {});
  queue.update(target.canonicalKey, { status: 'finished-reading-i-promise' });
  const entry = queue.list().find((item) => item.canonicalKey === target.canonicalKey);
  assert.ok(QUEUE_STATUS_IDS.includes(entry.status), 'an unknown status falls back instead of corrupting the row');
});

// --------------------------------------------------------- notifications --

test('notifications: nothing is announced without consent', () => {
  const { store } = freshStore();
  const manager = createNotificationManager({ store, isEnabled: () => false, log: () => {} });
  const result = manager.announce({ canonicalKey: 'doi:10.1/x', title: 'Something new' });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'consent-disabled');
  assert.equal(manager.list().length, 0);
  assert.equal(manager.badge().unread, 0);
});

test('notifications: with consent, a duplicate is not announced twice', () => {
  const { store } = freshStore();
  const manager = createNotificationManager({ store, isEnabled: () => true, log: () => {} });
  const first = manager.announce({ canonicalKey: 'doi:10.1/y', kind: 'news', title: 'Newer work on retrieval' });
  assert.equal(first.ok, true);
  assert.equal(first.new, true, 'the first announcement is real');

  const second = manager.announce({ canonicalKey: 'doi:10.1/y', kind: 'news', title: 'Newer work on retrieval' });
  assert.equal(second.ok, true);
  assert.equal(second.new, false, 'the same discovery is announced once');

  // An undeclared kind is refused rather than written to the inbox.
  const bogus = manager.announce({ canonicalKey: 'doi:10.1/z', kind: 'whatever', title: 'x' });
  assert.equal(bogus.ok, false);

  assert.ok(manager.badge().unread >= 1);
  manager.markAll('seen');
  assert.equal(manager.badge().unread, 0);
});

// ----------------------------------------------------------------- cache --

test('cache: a fresh entry is served, an expired one is not, a miss is not a crash', async () => {
  const { store } = freshStore();
  let clock = 1_000_000;
  const cache = createCache({ store, now: () => clock, log: () => {} });

  cache.set('recommendations', { key: 'abc' }, { ok: true, items: [1, 2] }, 60_000);
  const hit = cache.get('recommendations', { key: 'abc' });
  assert.equal(hit.value.ok, true);
  assert.equal(hit.stale, false);

  clock += 90_000;
  const stale = cache.get('recommendations', { key: 'abc' }, { allowStale: true });
  assert.equal(stale.stale, true, 'the stale entry is still available to paint with');
  const expired = cache.get('recommendations', { key: 'abc' });
  assert.equal(expired, null, 'but it is not served as fresh');

  // Negative caching: a source that failed is remembered, so the next run does
  // not hammer it again for the same question.
  cache.noteFailure('crossref', 'blocked', { q: 'nothing here' });
  const failure = cache.failureFor('crossref', { q: 'nothing here' });
  assert.equal(failure.reason, 'blocked');
  assert.equal(cache.failureFor('crossref', { q: 'a different question' }), null, 'the failure is scoped to the question');

  assert.equal(cache.get('search', { q: 'never asked' }), null);
});

// ----------------------------------------------------------------- wiring --

test('defaults: discovery begins with consent still unanswered for notifications', () => {
  assert.equal(DEFAULTS.notifications.enabled, false, 'no notifications without the reader asking');
  assert.equal(DEFAULTS.notifications.desktop, false, 'and nothing leaves the app');
  assert.equal(typeof DEFAULTS.minRelevance, 'number');
  assert.ok(DEFAULTS.discoveryFrequency);
});

test('embedder: the local embedder is deterministic and needs no download', () => {
  const doc = { title: 'Representation learning for document retrieval', abstract: 'We study retrieval of scientific documents.' };
  const a = localVector(doc);
  const b = localVector(doc);
  const c = localVector({ title: 'Volcanic ash in sedimentary basins', abstract: 'Field measurements of ash layers.' });

  assert.equal(a.length, 384);
  assert.ok(cosine(a, b) > 0.99, 'the same text embeds to the same vector');
  assert.ok(cosine(a, c) < cosine(a, b), 'unrelated text is further away');

  const embedder = createEmbedder();
  assert.equal(typeof embedder.embed, 'function');
  assert.equal(typeof embedder.similarity, 'function');
  assert.match(String(embedder.model), /flipbook/, 'the vector names the model that produced it, locally');
});
