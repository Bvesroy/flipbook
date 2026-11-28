'use strict';

/**
 * Focused plain-Node smoke test for the ranking stage (no Electron, no deps).
 * Run: node main/discovery-unified/ranking/smoke-test.js
 * Co-located here because the swarm ownership matrix grants this agent write
 * access to `main/discovery-unified/ranking/**` only.
 */

const assert = require('node:assert/strict');
const { bm25Score, tokenize, buildCorpusStats, rrf, hybridRank, DEFAULT_WEIGHTS } = require('./index');

const doc = (id, source, kind, title, abstract, year, citations, keywords) => ({
  id, fingerprint: `fp:${id}`, source, sourceName: source, kind, title, subtitle: null,
  abstract, description: `${abstract} Full text discussing ${keywords.join(' ')} in detail.`,
  year, publishedAt: `${year}-06-01T00:00:00Z`, citationCount: citations,
  keywords, subjects: keywords.slice(0, 1), entities: [], authors: [],
  openAccess: true, availability: 'open_access', raw: {}, retrievedAt: '2026-11-25T00:00:00Z'
});

const documents = [
  doc('paper:a', 'arxiv', 'paper', 'Neural BM25 retrieval at scale',
    'A study of lexical retrieval and BM25 over large scientific corpora.', 2024, 400, ['retrieval', 'bm25']),
  doc('paper:b', 'pubmed', 'paper', 'Semantic search for biomedical literature',
    'Semantic search and retrieval applied to biomedical abstracts.', 2023, 60, ['semantic search', 'retrieval']),
  doc('web:c', 'wikipedia', 'webpage', 'BM25',
    'Okapi BM25 is a ranking function used by search engines.', 2022, 15, ['bm25', 'ranking']),
  doc('book:d', 'gutenberg', 'book', 'The Discovery of Knowledge',
    'A historical account of discovery and the search for understanding.', 2018, 3, ['discovery']),
  doc('code:e', 'github', 'code', 'hybrid retrieval demo',
    'A small demo combining lexical and semantic retrieval.', 2025, 0, ['retrieval', 'bm25'])
];

// --- BM25 ----------------------------------------------------------------
const corpus = documents.map((d) => tokenize([d.title, d.abstract].join(' ')));
const stats = buildCorpusStats(corpus);
const qTokens = tokenize('semantic search retrieval');
const lexical = documents.map((d, i) => ({ id: d.id, bm25: bm25Score(qTokens, corpus[i], stats) }));
assert.ok(lexical.every((x) => Number.isFinite(x.bm25) && x.bm25 >= 0));
assert.ok(bm25Score([], corpus[0]) === 0 && bm25Score(qTokens, []) === 0);
assert.ok(bm25Score(qTokens, corpus[0], { k1: 1.2, b: 0.4 }) >= 0);

// --- RRF -----------------------------------------------------------------
const lexOrder = lexical.slice().sort((a, b) => b.bm25 - a.bm25).map((x) => x.id);
const semOrder = ['paper:b', 'paper:a', 'code:e', 'web:c', 'book:d'];
const fused = rrf([lexOrder, semOrder], 60);
assert.deepEqual(fused.map((x) => x.rank), fused.map((_, i) => i + 1));
assert.ok(fused.every((x) => x.score > 0 && x.lists >= 1 && x.ranks.length === x.lists));
assert.ok(fused[0].score >= fused[fused.length - 1].score);
const named = rrf({ lexical: lexOrder, semantic: semOrder });
assert.ok(named.every((x) => x.sources.length >= 1));
assert.equal(rrf([[documents[0], documents[0], documents[1]]]).length, 2); // per-list dedupe

// --- Hybrid --------------------------------------------------------------
assert.ok(DEFAULT_WEIGHTS.wC <= 0.10, 'citation weight must respect the contract cap');
const query = { text: 'semantic search retrieval', expanded: [], filters: { kind: 'paper' } };
const signals = {
  now: '2026-11-25T00:00:00Z',
  semantic: { 'paper:b': 0.92, 'paper:a': 0.70, 'code:e': 0.55, 'web:c': 0.30, 'book:d': 0.10 },
  userInterest: { retrieval: 0.8, 'semantic search': 0.9 },
  interests: ['retrieval', 'semantic search'],
  history: ['retrieval', 'bm25'],
  sourceReliability: { wikipedia: 0.55, github: 0.50 },
  topN: 3,
  diversity: { lambda: 0.75, maxPerSource: 1 }
};
const ranked = hybridRank(documents, query, DEFAULT_WEIGHTS, signals);
assert.equal(ranked.length, 3);
assert.ok(ranked.every((d) => Number.isFinite(d.score) && d.score >= 0 && d.score <= 1));
assert.ok(ranked.every((d) => d.explanations.length >= 1));
assert.ok(ranked.every((d) => d.score <= d.explanations.reduce((s, e) => s + e.weight, 0) + 1e-6));
assert.ok(new Set(ranked.map((d) => d.source)).size > 1, 'top-N must not be one source');
assert.ok(documents.every((d) => d.score === undefined), 'inputs must not be mutated');

console.log('=== BM25 (query: "semantic search retrieval") ===');
for (const x of lexical.slice().sort((a, b) => b.bm25 - a.bm25)) console.log(`  ${x.id.padEnd(8)} ${x.bm25.toFixed(4)}`);
console.log('=== RRF (lexical + semantic, k=60) ===');
for (const x of fused) console.log(`  #${x.rank} ${x.id.padEnd(8)} score=${x.score.toFixed(4)} lists=${x.lists} ranks=[${x.ranks}]`);
console.log('=== Hybrid top-3 (score + explanations) ===');
for (const d of ranked) {
  console.log(`  #${d.rank} ${d.id.padEnd(8)} score=${d.score.toFixed(4)}`);
  for (const e of d.explanations) console.log(`      ${e.factor.padEnd(22)} w=${e.weight.toFixed(4)} ${e.detail}`);
}
console.log('SMOKE TEST PASSED');
