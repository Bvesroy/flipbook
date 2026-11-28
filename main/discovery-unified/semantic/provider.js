/* ============================================================================
   main/discovery-unified/semantic/provider.js

   THE injectable embedding provider for the additive discovery layer.

   Public contract (what the backend/federation agent codes against):

     createEmbedder(options?) -> {
       embed(text): number[] | Float32Array,   // SYNCHRONOUS, one text -> vector
       dimension: number,
       name: string,
       isApproximation: boolean
     }

     createSemanticIndex(options?) -> in-memory index with a sync query()

   ---------------------------------------------------------------------------
   LIMITATIONS — READ BEFORE TRUSTING A SCORE
   ---------------------------------------------------------------------------
   * This is a LOCAL APPROXIMATION, NOT a neural model. Vectors come from
     deterministic signed FNV-1a feature hashing (the "hashing trick") over
     lexical features: lower-cased word unigrams, adjacent word bigrams and
     character 3-4 grams. No external AI API, no network, no model download and
     no npm dependency is required; output is byte-identical in every process.
   * It has no synonymy or world knowledge: "car" and "automobile" do not
     relate unless they co-occur or share character n-grams. Collisions and
     sign cancellations leave unrelated texts with small non-zero similarity.
   * Scores are indicative ordering signals, not calibrated probabilities and
     not evidence of relevance on their own. Combine with BM25 / metadata.
   * Vectors are comparable ONLY within one provider instance/name. Do not mix
     vectors produced by a different embedder (or a different dimension).
   ---------------------------------------------------------------------------
   CommonJS, Node built-ins + sibling modules only. No timers, no Electron.
   ========================================================================== */

'use strict';

const { STOPWORDS, tokenize, fnv1a, l2Normalize, clampDimensions } = require('./embeddings');

/** Default field weights used when a doc-like object is embedded directly. */
const DEFAULT_FIELD_WEIGHTS = Object.freeze({ title: 3, abstract: 2, content: 1 });

const DEFAULT_NAME = 'local-hash-v2:word+bigram+char3-4';
const DEFAULT_DIMENSION = 384;
const SIGN_SEED = 0x9e3779b9;
const MIN_CHAR_NGRAM = 3;
const MAX_CHAR_NGRAM = 4;
const MAX_TOKEN_LENGTH = 32;
const MAX_CHAR_GRAMS_PER_TOKEN = 48;

function positiveFinite(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Resolve a field weight: explicit > DEFAULT_FIELD_WEIGHTS > 1. */
function fieldWeight(key, weights) {
  if (weights && Object.prototype.hasOwnProperty.call(weights, key)) {
    return positiveFinite(weights[key], DEFAULT_FIELD_WEIGHTS[key] == null ? 1 : DEFAULT_FIELD_WEIGHTS[key]);
  }
  return DEFAULT_FIELD_WEIGHTS[key] == null ? 1 : DEFAULT_FIELD_WEIGHTS[key];
}

/**
 * Deterministic, dependency-free embedder. `embed` accepts a plain string (the
 * documented contract) and additionally a { fields, weights } object so callers
 * can weight title/abstract/content precisely. Both paths are synchronous and
 * deterministic.
 *
 * @param {object} [options]
 * @param {number} [options.dimension=384] bucket count, clamped to 8..4096
 * @param {string} [options.name] provider name reported to callers
 * @param {number[]|object} [options.weights] per-field weights
 * @param {boolean} [options.charNgrams=true] toggle character n-gram features
 */
function createEmbedder(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const dimension = clampDimensions(opts.dimension == null ? opts.dimensions : opts.dimension, DEFAULT_DIMENSION);
  const name = typeof opts.name === 'string' && opts.name ? opts.name : `${DEFAULT_NAME}@${dimension}`;
  const useCharNgrams = opts.charNgrams !== false;
  const weights = opts.weights && typeof opts.weights === 'object' ? opts.weights : DEFAULT_FIELD_WEIGHTS;

  /** Signed hashing of one feature string into one bucket. */
  function add(vector, feature, weight) {
    if (!(weight > 0)) return;
    const index = fnv1a(feature) % dimension;
    const sign = (fnv1a(feature, SIGN_SEED) & 1) === 0 ? 1 : -1;
    vector[index] += sign * weight;
  }

  /** Hash a list of { text, weight } segments into one L2-normalised vector. */
  function embedSegments(segments) {
    const vector = new Float64Array(dimension);

    for (const segment of segments) {
      const fieldWeightValue = positiveFinite(segment && segment.weight, 1);
      if (!fieldWeightValue || !segment || !segment.text) continue;
      const text = Array.isArray(segment.text) ? segment.text.join(' ') : String(segment.text);
      const tokens = tokenize(text).filter((t) => t.length > 1 && !STOPWORDS.has(t));
      if (!tokens.length) continue;

      // Word unigrams with sublinear term frequency.
      const words = new Map();
      for (const token of tokens) words.set(token, (words.get(token) || 0) + 1);
      for (const [token, count] of words) add(vector, `w:${token}`, (1 + Math.log(count)) * fieldWeightValue);

      // Adjacent word bigrams: captures short word-order/phrase structure.
      const bigrams = new Map();
      for (let i = 0; i + 1 < tokens.length; i += 1) {
        const gram = `${tokens[i]}_${tokens[i + 1]}`;
        bigrams.set(gram, (bigrams.get(gram) || 0) + 1);
      }
      for (const [gram, count] of bigrams) {
        add(vector, `b:${gram}`, (1 + Math.log(count)) * 0.5 * fieldWeightValue);
      }

      // Character n-grams: morphological overlap, tolerant of inflections/typos.
      if (useCharNgrams) {
        const charGrams = new Map();
        for (const [token] of words) {
          if (token.length < MIN_CHAR_NGRAM || token.length > MAX_TOKEN_LENGTH) continue;
          let emitted = 0;
          for (let n = MIN_CHAR_NGRAM; n <= MAX_CHAR_NGRAM && emitted < MAX_CHAR_GRAMS_PER_TOKEN; n += 1) {
            for (let i = 0; i + n <= token.length && emitted < MAX_CHAR_GRAMS_PER_TOKEN; i += 1) {
              const gram = `c${n}:${token.slice(i, i + n)}`;
              charGrams.set(gram, (charGrams.get(gram) || 0) + 1);
              emitted += 1;
            }
          }
        }
        for (const [gram, count] of charGrams) {
          add(vector, gram, (1 + Math.log(count)) * 0.25 * fieldWeightValue);
        }
      }
    }

    return l2Normalize(Array.from(vector));
  }

  /**
   * The public embed method. String in -> number[] out, synchronously.
   * An object input is treated as { fields, weights } (weighted-field extension).
   */
  function embed(input) {
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      const fields = input.fields && typeof input.fields === 'object' ? input.fields : input;
      const fieldWeights = input.weights && typeof input.weights === 'object' ? input.weights : weights;
      return embedFields(fields, fieldWeights);
    }
    return embedSegments([{ text: input == null ? '' : input, weight: 1 }]);
  }

  /** Embed named fields (e.g. { title, abstract, content }) with per-field weights. */
  function embedFields(fields, fieldWeights = weights) {
    const source = fields && typeof fields === 'object' ? fields : {};
    const segments = [];
    for (const key of Object.keys(source)) {
      const value = source[key];
      if (typeof value !== 'string' && !Array.isArray(value)) continue;
      segments.push({ text: value, weight: fieldWeight(key, fieldWeights) });
    }
    return embedSegments(segments);
  }

  return Object.freeze({
    embed,
    embedFields,
    dimension,
    dimensions: dimension, // alias for callers of the earlier batch provider
    name,
    isApproximation: true,
    isNeural: false,
    kind: 'lexical-hash',
    describe: () => ({
      name,
      dimension,
      isApproximation: true,
      isNeural: false,
      kind: 'lexical-hash',
      limitations: 'Local deterministic token/character hashing: a lexical-semantic approximation, not a neural model; no external AI API required.'
    })
  });
}

/**
 * Small in-memory semantic index over documents. Useful when the same corpus is
 * queried repeatedly: vectors are computed once at add() time. `query` is
 * synchronous and returns a plain { [docId]: score } map with scores in [0,1].
 */
function createSemanticIndex(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const embedder = opts.embedder || createEmbedder(opts);
  const textOf = typeof opts.textOf === 'function' ? opts.textOf : (doc) => {
    if (doc == null) return '';
    if (typeof doc === 'string') return doc;
    const parts = [doc.title, doc.abstract, doc.content, doc.description];
    if (Array.isArray(doc.keywords)) parts.push(doc.keywords.join(' '));
    if (Array.isArray(doc.subjects)) parts.push(doc.subjects.join(' '));
    return parts.filter((p) => typeof p === 'string' && p).join(' ');
  };
  const docs = new Map();

  function idOf(doc, index) {
    return doc && doc.id != null ? doc.id : index;
  }

  function add(doc) {
    const id = idOf(doc, docs.size);
    const vector = embedder.embed(textOf(doc));
    docs.set(id, { doc, vector });
    return id;
  }

  function addAll(list) {
    for (const doc of (Array.isArray(list) ? list : [])) add(doc);
    return docs.size;
  }

  function query(text) {
    const queryVector = embedder.embed(text);
    const scores = {};
    for (const [id, entry] of docs) {
      let dot = 0;
      let normQ = 0;
      let normD = 0;
      const a = queryVector;
      const b = entry.vector;
      if (!a || !b || a.length !== b.length) { scores[id] = 0; continue; }
      for (let i = 0; i < a.length; i += 1) {
        const x = Number(a[i]);
        const y = Number(b[i]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) { dot = NaN; break; }
        dot += x * y;
        normQ += x * x;
        normD += y * y;
      }
      let score = Number.isFinite(dot) && normQ > 0 && normD > 0
        ? dot / Math.sqrt(normQ * normD) : 0;
      score = Math.max(0, Math.min(1, Number.isFinite(score) ? score : 0));
      scores[id] = score;
    }
    return scores;
  }

  return Object.freeze({
    add,
    addAll,
    query,
    has: (id) => docs.has(id),
    get: (id) => docs.get(id),
    list: () => Array.from(docs.keys()),
    size: () => docs.size,
    clear: () => { docs.clear(); },
    embedder
  });
}

module.exports = {
  createEmbedder,
  createSemanticIndex,
  embedFields: (fields, weights, options) => createEmbedder(options).embedFields(fields, weights),
  DEFAULT_FIELD_WEIGHTS,
  DEFAULT_NAME,
  DEFAULT_DIMENSION
};
