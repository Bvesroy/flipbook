/* ============================================================================
   Research Discovery: semantic representation without a model download.

   "Semantic representation" here means a vector, and the vector is built by
   feature hashing over the paper's own words — title and keyphrases weighted
   above the abstract, unigrams plus adjacent bigrams. No weights are fetched, no
   GGUF is downloaded, nothing leaves the machine, and the same paper always
   produces the same vector on every machine.

   Why hashing and not embeddings from a model:

     - a downloaded encoder is a 100 MB–2 GB dependency that has to be present
       before a recommendation can be computed, and the brief for this feature is
       that opening a PDF must never wait on anything;
     - a remote embedding call per paper costs a network round trip on every
       document open, and the cached-vector path is the thing that makes
       reopening a paper instant;
     - lexical vectors are *explainable*: when two papers are close, the shared
       features can be shown to the reader as the words they actually share.

   The trade-off is real and stated rather than hidden: this representation
   cannot tell that "automobile" and "car" are the same thing. It compensates by
   not pretending to: every similarity it produces is labelled lexical-semantic
   in the UI, and the ranking engine combines it with citation and topic signals
   instead of trusting it alone.

   `createEmbedder` accepts an optional remote encoder. When one is configured it
   is used, its output is stored with `embedding_model` naming it, and a vector
   produced by a different model is never compared with a local one — that
   comparison would be meaningless and silently wrong.
   ========================================================================== */

const { stem, tokenize, contentTerms, isContentWord, keyphrases } = require('./text');

const LOCAL_MODEL = 'flipbook-hash-v1';
const DIMENSIONS = 384;

/** 32-bit FNV-1a. Small, dependency-free, and stable across Node versions. */
function fnv1a(value) {
  let hash = 0x811c9dc5;
  const text = String(value);
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Bucket and sign for a feature, so collisions cancel rather than accumulate. */
function bucketOf(feature) {
  const hash = fnv1a(feature);
  return { index: hash % DIMENSIONS, sign: (hash >>> 31) === 0 ? 1 : -1 };
}

/** L2 normalise in place; a zero vector stays zero rather than becoming NaN. */
function normalize(vector) {
  let sum = 0;
  for (let i = 0; i < vector.length; i += 1) sum += vector[i] * vector[i];
  if (!sum) return vector;
  const scale = 1 / Math.sqrt(sum);
  for (let i = 0; i < vector.length; i += 1) vector[i] *= scale;
  return vector;
}

/**
 * Build the local vector for one document.
 *
 * @param {{ title?: string, abstract?: string, keywords?: string[], concepts?: string[] }} doc
 * @returns {number[]}
 */
function localVector(doc = {}) {
  const vector = new Float64Array(DIMENSIONS);
  const add = (feature, weight) => {
    if (!feature || !weight) return;
    const { index, sign } = bucketOf(feature);
    vector[index] += sign * weight;
  };

  // Title: every content word, plus the bigrams a title builds. A title is the
  // densest statement of what a paper is about, so it carries the largest
  // weight by a wide margin.
  const titleTokens = tokenize(doc.title || '').filter(isContentWord).map(stem);
  for (const token of titleTokens) add(`t:${token}`, 3);
  for (let i = 0; i + 1 < titleTokens.length; i += 1) add(`b:${titleTokens[i]}_${titleTokens[i + 1]}`, 1.6);

  // Declared concepts and keyphrases: the terms an author or an indexer chose.
  for (const concept of doc.concepts || []) {
    const parts = tokenize(concept).filter(isContentWord).map(stem);
    if (!parts.length) continue;
    add(`c:${parts.join('_')}`, 2.4);
    for (const part of parts) add(`t:${part}`, 0.7);
  }
  for (const keyword of doc.keywords || []) {
    const parts = tokenize(keyword).filter(isContentWord).map(stem);
    if (!parts.length) continue;
    add(`k:${parts.join('_')}`, 1.9);
  }

  // Abstract: sublinear term frequency, so a word repeated nine times does not
  // outvote nine different words that each appear once.
  const terms = contentTerms(doc.abstract || '');
  for (const [key, term] of terms) {
    add(`t:${key}`, 1 + Math.log(1 + term.count));
  }

  // Abstract bigrams, at a lower weight than title bigrams: they carry method
  // vocabulary ("gradient descent", "model predictive control") that unigrams
  // lose.
  for (const phrase of keyphrases(doc.abstract || '', { minCount: 2, maxTerms: 16 })) {
    const parts = phrase.phrase.split(' ').map(stem);
    add(`b:${parts.join('_')}`, 0.9);
  }

  return normalize([...vector]);
}

/** Cosine similarity of two vectors, guarding every degenerate case. */
function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (!normA || !normB) return 0;
  return dot / Math.sqrt(normA * normB);
}

/**
 * The features two vectors most agree on, rendered as words.
 *
 * This is what makes an explanation possible: a component of a hashed vector is
 * not self-describing, so the embedder keeps a small reverse index of the
 * features it wrote, and a similarity can name them.
 *
 * @param {number[]} a
 * @param {number[]} b
 * @param {Array<{ index: number, feature: string, value: number }>} featuresA
 * @param {number} [limit]
 * @returns {string[]}
 */
function sharedFeatures(featuresA, featuresB, limit = 6) {
  const byIndex = new Map();
  for (const feature of featuresB || []) {
    if (!byIndex.has(feature.index)) byIndex.set(feature.index, []);
    byIndex.get(feature.index).push(feature);
  }
  const scored = [];
  for (const feature of featuresA || []) {
    const others = byIndex.get(feature.index);
    if (!others) continue;
    for (const other of others) {
      if (other.feature !== feature.feature) continue;
      scored.push({ feature: feature.feature, weight: Math.abs(feature.value) + Math.abs(other.value) });
    }
  }
  const seen = new Set();
  const words = [];
  for (const entry of scored.sort((x, y) => y.weight - x.weight)) {
    const label = entry.feature.replace(/^[a-z]:/, '').replace(/_/g, ' ');
    if (seen.has(label)) continue;
    seen.add(label);
    words.push(label);
    if (words.length >= limit) break;
  }
  return words;
}

/**
 * Build the feature list a vector was made from. Returned alongside the vector
 * so an explanation survives a cache round trip.
 */
function localFeatures(doc = {}) {
  const features = [];
  const push = (feature, value) => features.push({ index: bucketOf(feature).index, feature, value });
  const titleTokens = tokenize(doc.title || '').filter(isContentWord).map(stem);
  for (const token of titleTokens) push(`t:${token}`, 3);
  for (let i = 0; i + 1 < titleTokens.length; i += 1) push(`b:${titleTokens[i]}_${titleTokens[i + 1]}`, 1.6);
  for (const concept of doc.concepts || []) {
    const parts = tokenize(concept).filter(isContentWord).map(stem);
    if (parts.length) push(`c:${parts.join('_')}`, 2.4);
  }
  for (const [key, term] of contentTerms(doc.abstract || '')) push(`t:${key}`, 1 + Math.log(1 + term.count));
  return features;
}

/**
 * @param {object} [options]
 * @param {(doc: object) => Promise<{ vector: number[], model: string } | null>} [options.remote]
 *   - an optional remote encoder. Returning null falls back to the local vector.
 */
function createEmbedder(options = {}) {
  const remote = typeof options.remote === 'function' ? options.remote : null;

  /** The vector plus its provenance. `model` decides comparability. */
  async function embed(doc = {}) {
    if (remote) {
      try {
        const result = await remote(doc);
        if (result && Array.isArray(result.vector) && result.vector.length && result.model) {
          return { vector: normalize(result.vector.slice()), model: String(result.model), features: [] };
        }
      } catch (_) {
        // A remote encoder that fails must never stop a recommendation: the
        // local vector is always available and always comparable with itself.
      }
    }
    return { vector: localVector(doc), model: LOCAL_MODEL, features: localFeatures(doc) };
  }

  /**
   * Similarity between two stored embeddings. Vectors from different models are
   * reported as incomparable (0) rather than silently compared.
   */
  function similarity(a, b) {
    if (!a || !b) return 0;
    const modelA = a.model || LOCAL_MODEL;
    const modelB = b.model || LOCAL_MODEL;
    if (modelA !== modelB) return 0;
    return cosine(a.vector, b.vector);
  }

  return { embed, similarity, model: LOCAL_MODEL, dimensions: DIMENSIONS };
}

module.exports = {
  createEmbedder,
  localVector,
  localFeatures,
  cosine,
  normalize,
  sharedFeatures,
  bucketOf,
  fnv1a,
  LOCAL_MODEL,
  DIMENSIONS
};
