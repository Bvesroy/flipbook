/* ============================================================================
   main/discovery-unified/semantic/similarity.js

   Cosine similarity, top-K selection and semantic ranking over embeddings from
   ./embeddings.js. CommonJS, zero deps, plain-node testable, no network.

   ---------------------------------------------------------------------------
   LIMITATIONS — READ BEFORE TRUSTING A SCORE
   ---------------------------------------------------------------------------
   * 'local-hash' embeddings are a deterministic token-hashing representation:
     a lexical-semantic APPROXIMATION, NOT neural semantics. They cannot infer
     that "automobile" and "car" are related unless those words co-occur or a
     caller-supplied thesaurus / injected adapter supplies that structure.
   * Cosine scores are indicative ordering signals, not calibrated probabilities
     and not evidence of relevance on their own. Combine with BM25 / metadata
     signals; never treat a single score as ground truth.
   * Vectors from different models/providers are NOT comparable. semanticRank
     embeds the query and documents with ONE embedder instance, so they match;
     callers mixing stored vectors must enforce model identity themselves.
   * Scores are clamped to [-1, 1]; zero-norm, mismatched-dimension and
     non-finite vectors score 0 rather than throwing.
   ---------------------------------------------------------------------------
   ========================================================================== */

'use strict';

const { createEmbedder } = require('./embeddings');

const LIMITATIONS = Object.freeze([
  'local-hash embeddings are deterministic token hashing: a lexical-semantic approximation, not neural semantics.',
  'No synonymy or world knowledge: unrelated tokens that never co-occur score near zero.',
  'Cosine scores are indicative orderings, not calibrated probabilities or proof of relevance.',
  'Vectors are comparable only within one provider/model; cross-model comparisons are meaningless.',
  'Use as one ranking signal alongside lexical and metadata factors, never alone.'
]);

function limitations() { return LIMITATIONS.slice(); }

/** Extract a numeric vector from a raw vector or an embedding result object. */
function asVector(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && Array.isArray(value.vector)) return value.vector;
  return null;
}

/** Cosine similarity of two vectors (or embedding results), guarded. */
function cosineSimilarity(a, b) {
  const va = asVector(a);
  const vb = asVector(b);
  if (!va || !vb || !va.length || va.length !== vb.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < va.length; i += 1) {
    const x = Number(va[i]);
    const y = Number(vb[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (!normA || !normB) return 0;
  const score = dot / Math.sqrt(normA * normB);
  return Math.max(-1, Math.min(1, Number.isFinite(score) ? score : 0));
}

/** Stable tie-break: higher score first, then id/index lexicographically. */
function compareHits(x, y) {
  if (y.score !== x.score) return y.score - x.score;
  const idX = String(x.id == null ? x.index : x.id);
  const idY = String(y.id == null ? y.index : y.id);
  if (idX < idY) return -1;
  if (idX > idY) return 1;
  return x.index - y.index;
}

/**
 * Top-K by cosine similarity.
 * @param {number[]|object} query vector or embedding result
 * @param {Array<object|number[]>} candidates items with { id, vector } / { id, embedding } or raw vectors
 * @param {number|object} [k=10] or { k, minScore }
 * @returns {Array<{id,index,score,item}>} descending, deterministic
 */
function topK(query, candidates, k = 10) {
  const opts = typeof k === 'number' ? { k } : (k || {});
  const limitRaw = opts.k == null ? 10 : Number(opts.k);
  const limit = Number.isFinite(limitRaw) ? Math.max(0, Math.floor(limitRaw)) : 10;
  const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : -Infinity;
  const list = Array.isArray(candidates) ? candidates : [];
  const hits = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const vector = asVector(item) || asVector(item && item.embedding) || asVector(item && item.embedding && item.embedding.vector);
    if (!vector) continue;
    const score = cosineSimilarity(query, vector);
    if (!Number.isFinite(score) || score < minScore) continue;
    hits.push({ id: item && item.id != null ? item.id : i, index: i, score, item });
  }
  hits.sort(compareHits);
  return hits.slice(0, limit);
}

/** Default text extractor for UnifiedDocument-like objects. */
function defaultTextOf(doc) {
  if (doc == null) return '';
  if (typeof doc === 'string') return doc;
  const parts = [doc.title, doc.subtitle, doc.abstract, doc.description];
  if (Array.isArray(doc.keywords)) parts.push(doc.keywords.join(' '));
  if (Array.isArray(doc.subjects)) parts.push(doc.subjects.join(' '));
  if (Array.isArray(doc.entities)) parts.push(doc.entities.map((e) => e && e.name).filter(Boolean).join(' '));
  return parts.filter(Boolean).join(' ');
}

function defaultIdOf(doc, index) {
  return doc && doc.id != null ? doc.id : index;
}

/**
 * Stateful scorer with bounded query/document embedding caches.
 * @param {object} [options]
 * @param {object} [options.embedder] from createEmbedder(); default local-hash
 * @param {number} [options.cacheSize=1024] max cached query + document texts
 */
function createSimilarityScorer(options = {}) {
  const embedder = options.embedder || createEmbedder();
  const cacheSizeRaw = options.cacheSize == null ? 1024 : Number(options.cacheSize);
  const cacheSize = Number.isFinite(cacheSizeRaw) ? Math.max(0, Math.floor(cacheSizeRaw)) : 1024;
  const queryCache = new Map();
  const docCache = new Map();

  function put(cache, key, value) {
    if (!cacheSize) return;
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
  }
  function get(cache, key) {
    if (!cache.has(key)) return null;
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  }

  async function embedQuery(text) {
    const key = String(text == null ? '' : text);
    const hit = get(queryCache, key);
    if (hit) return hit;
    const result = await embedder.embedOne(key);
    put(queryCache, key, result);
    return result;
  }

  async function embedDocuments(documents, textOf = defaultTextOf) {
    const list = Array.isArray(documents) ? documents : [];
    const texts = list.map((doc) => String(textOf(doc) || ''));
    const out = new Array(list.length);
    const pending = [];
    const byText = new Map();
    texts.forEach((text, i) => {
      const hit = get(docCache, text);
      if (hit) { out[i] = hit; return; }
      let slot = byText.get(text);
      if (!slot) { slot = { text, indices: [] }; byText.set(text, slot); pending.push(slot); }
      slot.indices.push(i);
    });
    if (pending.length) {
      const embedded = await embedder.embed(pending.map((slot) => slot.text));
      pending.forEach((slot, j) => {
        put(docCache, slot.text, embedded[j]);
        for (const i of slot.indices) out[i] = embedded[j];
      });
    }
    return out;
  }

  /**
   * Rank documents by cosine similarity to the query text.
   * @returns {Promise<{ranked:Array, provider:string, label:string, limitations:string[], warnings:string[]}>}
   */
  async function semanticRank(queryText, documents, rankOptions = {}) {
    const k = Number.isFinite(Number(rankOptions.k)) ? Number(rankOptions.k) : (documents || []).length;
    const minScore = Number.isFinite(Number(rankOptions.minScore)) ? Number(rankOptions.minScore) : -Infinity;
    const textOf = typeof rankOptions.textOf === 'function' ? rankOptions.textOf : defaultTextOf;
    const idOf = typeof rankOptions.idOf === 'function' ? rankOptions.idOf : defaultIdOf;
    const list = Array.isArray(documents) ? documents : [];

    const [queryEmbedding, docEmbeddings] = await Promise.all([
      embedQuery(queryText),
      embedDocuments(list, textOf)
    ]);

    const hits = [];
    docEmbeddings.forEach((embedding, i) => {
      const score = cosineSimilarity(queryEmbedding, embedding);
      if (!Number.isFinite(score) || score < minScore) return;
      hits.push({
        id: idOf(list[i], i),
        index: i,
        score,
        document: list[i],
        explanations: [{
          factor: 'semanticSimilarity',
          weight: 1,
          detail: `cosine=${score.toFixed(6)} via ${embedder.label}${embedding && embedding.truncated ? ' (vector truncated to dimension cap)' : ''}`
        }]
      });
    });
    hits.sort(compareHits);

    const warnings = [];
    if (embedder.kind === 'lexical-hash') {
      warnings.push('Lexical-semantic approximation (token hashing), not neural semantics; do not treat scores as calibrated relevance.');
    }
    if (hits.some((h) => docEmbeddings[h.index] && docEmbeddings[h.index].truncated)) {
      warnings.push('At least one document vector exceeded the dimension cap and was truncated.');
    }

    return {
      ranked: hits.slice(0, Math.max(0, k)),
      provider: embedder.provider,
      label: embedder.label,
      limitations: limitations(),
      warnings
    };
  }

  function clearCache() { queryCache.clear(); docCache.clear(); }
  function cacheStats() {
    return { queries: queryCache.size, documents: docCache.size, max: cacheSize, provider: embedder.label };
  }

  return { embedQuery, embedDocuments, semanticRank, cosineSimilarity, topK, clearCache, cacheStats, limitations, embedder };
}

/**
 * Stateless convenience: create a local-hash scorer and rank once.
 * Pass `options.embedder` to use an adapter or shared embedder instance.
 */
async function semanticRank(queryText, documents, options = {}) {
  const scorer = options.scorer || createSimilarityScorer(options);
  return scorer.semanticRank(queryText, documents, options);
}

module.exports = {
  cosineSimilarity, topK, semanticRank,
  createSimilarityScorer, defaultTextOf, asVector,
  LIMITATIONS, limitations
};
