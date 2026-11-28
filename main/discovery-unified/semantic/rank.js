/* ============================================================================
   main/discovery-unified/semantic/rank.js

   Synchronous, dependency-free semantic ranking over docs carrying
   { id, title, abstract, content }.

   Public contract (what the backend/federation agent codes against):

     semanticRank(query, docs, options?) -> { [docId]: score }  // score in [0,1]
     semanticText(doc, weights?) -> string

   ---------------------------------------------------------------------------
   LIMITATIONS — READ BEFORE TRUSTING A SCORE
   ---------------------------------------------------------------------------
   * This is a LOCAL APPROXIMATION, NOT a neural model. It uses the deterministic
     feature-hashing embedder from ./provider.js, so no external AI API, network
     or npm dependency is required and results are reproducible in every process.
   * Scores are cosine similarities clamped into [0,1]: 0 means no semantic
     evidence (including negative raw cosine), 1 means identical vectors. They
     are indicative orderings, NOT calibrated probabilities or proof of relevance.
   * The hashing approximation has no synonymy/world knowledge and can collide;
     use the map as ONE signal alongside BM25 and metadata, never alone.
   * Query and documents are embedded with ONE embedder instance; vectors from
     different providers/dimensions are not comparable.
   ---------------------------------------------------------------------------
   CommonJS, Node built-ins + sibling modules only. No Electron, no timers.
   ========================================================================== */

'use strict';

const { createEmbedder, DEFAULT_FIELD_WEIGHTS } = require('./provider');
const { cosineSimilarity, asVector } = require('./similarity');

const DOCUMENT_FIELDS = ['title', 'abstract', 'content'];

/** Clamp a raw cosine into the contract's [0,1] range (0 == no evidence). */
function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Normalise per-field weights, falling back to DEFAULT_FIELD_WEIGHTS then 1. */
function normalizeWeights(weights) {
  const out = Object.assign({}, DEFAULT_FIELD_WEIGHTS);
  if (weights && typeof weights === 'object') {
    for (const key of Object.keys(weights)) {
      const n = Number(weights[key]);
      out[key] = Number.isFinite(n) && n >= 0 ? n : 1;
    }
  }
  return out;
}

/** Extract named text fields from a doc-like object (arrays are joined). */
function fieldsOf(doc) {
  if (doc == null) return { content: '' };
  if (typeof doc === 'string') return { content: doc };
  const fields = {};
  for (const key of DOCUMENT_FIELDS) {
    const value = doc[key];
    if (typeof value === 'string' && value) fields[key] = value;
    else if (Array.isArray(value) && value.length) fields[key] = value.join(' ');
  }
  for (const key of ['keywords', 'subjects']) {
    if (Array.isArray(doc[key]) && doc[key].length) fields[key] = doc[key].join(' ');
  }
  return fields;
}

/**
 * Flatten a document into one weighted text string. Higher-weight fields are
 * repeated (title 3x, abstract 2x, content 1x by default), so the hashing
 * embedder's sublinear term frequency gives them more influence. Used as the
 * fallback path for injected embedders that only implement `embed(text)`.
 *
 * @param {object|string} doc
 * @param {object} [weights] per-field weights (title, abstract, content, ...)
 * @returns {string}
 */
function semanticText(doc, weights) {
  const resolved = normalizeWeights(weights);
  const fields = fieldsOf(doc);
  const parts = [];
  for (const key of Object.keys(fields)) {
    const times = Math.max(1, Math.round(resolved[key] == null ? 1 : resolved[key]));
    for (let i = 0; i < times; i += 1) parts.push(String(fields[key]));
  }
  return parts.join(' ');
}

function queryTextOf(query) {
  if (query && typeof query === 'object') {
    if (typeof query.text === 'string') return query.text;
    if (typeof query.query === 'string') return query.query;
    if (typeof query.q === 'string') return query.q;
    return '';
  }
  return query == null ? '' : String(query);
}

/** Synchronous single-vector embed with a clear error for async embedders. */
function embedSync(embedder, input) {
  const raw = embedder.embed(input);
  if (raw && typeof raw.then === 'function') {
    throw new Error('semanticRank requires a synchronous embed(text); use createEmbedder() from semantic/provider.js');
  }
  const vector = asVector(raw);
  if (!vector || !vector.length || !vector.every((x) => Number.isFinite(Number(x)))) {
    throw new Error('embed(text) must return a non-empty finite numeric vector');
  }
  return vector;
}

/**
 * Rank documents by semantic similarity to a query.
 *
 * @param {string|object} query query text (or { text })
 * @param {Array<object>} docs documents with { id, title, abstract, content }
 * @param {object} [options]
 * @param {object} [options.embedder] provider embedder; default createEmbedder()
 * @param {object} [options.weights] per-field weights { title, abstract, content }
 * @param {function} [options.textOf] custom doc -> text override
 * @param {number} [options.minScore=0] omit entries below this score
 * @returns {Object<string, number>} plain map of docId -> score in [0,1]
 */
function semanticRank(query, docs, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const embedder = opts.embedder || createEmbedder(opts);
  if (!embedder || typeof embedder.embed !== 'function') {
    throw new Error('semanticRank options.embedder must provide embed(text)');
  }
  const weights = normalizeWeights(opts.weights);
  const list = Array.isArray(docs) ? docs : [];
  const scores = {};
  const queryVector = embedSync(embedder, queryTextOf(query));
  const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : 0;

  for (let i = 0; i < list.length; i += 1) {
    const doc = list[i];
    // Prefer precise per-field weighting when the embedder supports it; injected
    // embedders with only embed(text) fall back to the flattened semanticText().
    const input = typeof opts.textOf === 'function'
      ? opts.textOf(doc, i)
      : (typeof embedder.embedFields === 'function'
        ? { fields: fieldsOf(doc), weights }
        : semanticText(doc, weights));
    const docVector = embedSync(embedder, input);
    const score = clamp01(cosineSimilarity(queryVector, docVector));
    if (score < minScore) continue;
    const id = doc && doc.id != null ? doc.id : i;
    scores[id] = score;
  }
  return scores;
}

module.exports = {
  semanticRank,
  semanticText,
  fieldsOf,
  clamp01,
  normalizeWeights,
  DOCUMENT_FIELDS
};
