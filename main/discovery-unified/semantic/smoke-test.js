'use strict';

/**
 * Focused plain-Node smoke test for the semantic layer (no Electron, no deps).
 * Run: node main/discovery-unified/semantic/smoke-test.js
 *
 * Co-located here because the swarm ownership matrix grants this agent write
 * access to `main/discovery-unified/semantic/**` only.
 */

const assert = require('node:assert/strict');
const api = require('./index');

const {
  createEmbedder,
  createSemanticIndex,
  semanticRank,
  semanticText,
  cosineSimilarity
} = api;

// --- API surface / contract -----------------------------------------------
assert.equal(typeof createEmbedder, 'function');
assert.equal(typeof createSemanticIndex, 'function');
assert.equal(typeof semanticRank, 'function');
assert.equal(typeof semanticText, 'function');
assert.equal(typeof cosineSimilarity, 'function');

// Existing exports are preserved (including aliases for the redefined names).
for (const name of [
  'createBatchEmbedder', 'semanticRankDetailed', 'createSemanticRetriever',
  'createSimilarityScorer', 'topK', 'localVector', 'tokenize', 'fnv1a',
  'l2Normalize', 'defaultTextOf', 'limitations'
]) assert.equal(typeof api[name], 'function', `missing preserved export: ${name}`);

// --- Deterministic embed ---------------------------------------------------
const embedder = createEmbedder();
assert.equal(typeof embedder.embed, 'function');
assert.equal(typeof embedder.dimension, 'number');
assert.equal(embedder.name, String(embedder.name));
assert.equal(embedder.isApproximation, true);
assert.equal(embedder.isNeural, false);

const text = 'Semantic search with dense vector embeddings for retrieval.';
const a = embedder.embed(text);
const b = embedder.embed(text);
assert.ok(Array.isArray(a) || a instanceof Float32Array);
assert.equal(a.length, embedder.dimension);
assert.ok(Array.from(a).every((x) => Number.isFinite(x)));
assert.deepEqual(Array.from(a), Array.from(b), 'same text must embed identically');
assert.notDeepEqual(Array.from(a), Array.from(embedder.embed('sourdough bread baking recipe')));
assert.deepEqual(Array.from(embedder.embed('')), Array.from(embedder.embed('')), 'empty text stays deterministic');
assert.ok(Array.from(embedder.embed('')).every((x) => x === 0), 'empty text yields a zero vector');

// A different dimension changes the bucket count, deterministically.
const small = createEmbedder({ dimension: 64 });
assert.equal(small.embed(text).length, 64);
assert.deepEqual(Array.from(small.embed(text)), Array.from(small.embed(text)));

// --- Cosine symmetry -------------------------------------------------------
const v1 = embedder.embed('neural retrieval systems');
const v2 = embedder.embed('ranking documents by relevance');
const c12 = cosineSimilarity(v1, v2);
const c21 = cosineSimilarity(v2, v1);
assert.equal(c12, c21, 'cosine must be symmetric');
assert.ok(Math.abs(cosineSimilarity(v1, v1) - 1) < 1e-6, 'self-similarity must be ~1');
assert.equal(cosineSimilarity(embedder.embed(''), v1), 0, 'zero vector scores 0');
assert.equal(cosineSimilarity(v1, [1, 2, 3]), 0, 'dimension mismatch scores 0');

// --- Ranking sanity on 3 synthetic docs -----------------------------------
const docs = [
  {
    id: 'paper:retrieval',
    title: 'Neural semantic search with dense vector embeddings',
    abstract: 'Cosine similarity over embeddings ranks scientific literature by semantic relevance.',
    content: 'We study retrieval, ranking, queries and vector indexes for semantic document search.'
  },
  {
    id: 'web:kitchen',
    title: 'Sourdough bread baking at home',
    abstract: 'Flour, water and fermentation times for a crusty sourdough loaf.',
    content: 'A kitchen recipe with yeast starter, dough folding and an oven bake.'
  },
  {
    id: 'paper:index',
    title: 'Vector index design for semantic retrieval',
    abstract: 'Approximate nearest neighbour search over document embeddings and cosine ranking.',
    content: 'Index construction, query embeddings and top-k retrieval over scientific abstracts.'
  }
];
const query = 'semantic search embeddings cosine retrieval ranking';
const snapshot = JSON.stringify(docs);

const scores = semanticRank(query, docs, { embedder });
assert.deepEqual(Object.keys(scores).sort(), docs.map((d) => d.id).sort());
assert.ok(Object.values(scores).every((s) => Number.isFinite(s) && s >= 0 && s <= 1));
assert.ok(scores['paper:retrieval'] > scores['web:kitchen'], 'relevant paper must outrank recipe');
assert.ok(scores['paper:index'] > scores['web:kitchen'], 'relevant index paper must outrank recipe');
assert.deepEqual(scores, semanticRank(query, docs, { embedder }), 'ranking must be deterministic');
assert.equal(JSON.stringify(docs), snapshot, 'inputs must not be mutated');
assert.ok(semanticRank(query, [], { embedder }).constructor === Object);

// Plain-object contract holds even when no embedder is injected (default path).
const defaultScores = semanticRank(query, docs);
assert.deepEqual(Object.keys(defaultScores).sort(), docs.map((d) => d.id).sort());

// semanticText helper weights title/abstract/content deterministically.
const flattened = semanticText(docs[0]);
assert.ok(flattened.includes('Neural semantic search') && flattened.includes('Cosine similarity') && flattened.includes('retrieval'));
assert.equal(flattened, semanticText(docs[0]));
assert.equal(semanticRank(query, docs, { embedder, textOf: (d) => semanticText(d) }).constructor, Object);

// In-memory index agrees with the stateless ranking for the same corpus.
const index = createSemanticIndex({ embedder });
assert.equal(index.addAll(docs), 3);
assert.deepEqual(Object.keys(index.query(query)).sort(), docs.map((d) => d.id).sort());
const indexedScores = index.query(query);
assert.ok(Object.values(indexedScores).every((s) => Number.isFinite(s) && s >= 0 && s <= 1));
assert.ok(indexedScores['paper:retrieval'] > indexedScores['web:kitchen'],
  'index and stateless ranking must agree on the relevant document');
index.clear();
assert.equal(index.size(), 0);

console.log('=== Embedding determinism ===');
console.log(`  embedder=${embedder.name} dimension=${embedder.dimension} approximation=${embedder.isApproximation}`);
console.log(`  repeat embed identical=${JSON.stringify(Array.from(a)) === JSON.stringify(Array.from(b))}`);
console.log('=== Cosine symmetry ===');
console.log(`  cos(v1,v2)=${c12.toFixed(6)} cos(v2,v1)=${c21.toFixed(6)} self=${cosineSimilarity(v1, v1).toFixed(6)}`);
console.log('=== Semantic ranking (query: "%s") ===', query);
for (const id of Object.keys(scores).sort((x, y) => scores[y] - scores[x])) console.log(`  ${id.padEnd(16)} ${scores[id].toFixed(6)}`);
console.log('SMOKE TEST PASSED');
