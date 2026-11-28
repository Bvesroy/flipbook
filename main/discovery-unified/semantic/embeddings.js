/* ============================================================================
   main/discovery-unified/semantic/embeddings.js

   Dependency-free semantic retrieval primitives. Two providers:

     (a) 'local-hash'  — deterministic signed FNV-1a feature hashing over
                         lower-cased unicode tokens (unigram + adjacent bigram),
                         sublinear term frequency, L2 normalised. Zero deps,
                         offline-first, identical output in every process.
     (b) 'adapter'     — delegates batches to an injected embed(texts) function
                         so an existing Sentence-Transformers / BGE / E5 service
                         can be plugged in later. No network code lives here.

   HONESTY: 'local-hash' vectors are a lexical-semantic approximation, NOT neural
   semantics (see LIMITATIONS in similarity.js). The `provider`/`label` fields
   always name the actual representation used; an adapter with no supplied model
   name is labelled 'adapter:unlabelled' rather than given a flattering name.

   CommonJS, Node built-ins only, no timers, no network, no Electron APIs.
   ========================================================================== */

'use strict';

/** Small stopword set: keeps hashing noise down; never affects determinism. */
const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have',
  'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'their', 'this',
  'to', 'was', 'were', 'with', 'will', 'into', 'than', 'then', 'but', 'not'
]);

const TOKEN_RE = /[\p{L}\p{N}]+/gu;

/** Lower-cased unicode word/number tokens. */
function tokenize(text) {
  const value = text == null ? '' : String(text);
  return value.toLowerCase().match(TOKEN_RE) || [];
}

/** 32-bit FNV-1a with a caller-supplied offset basis (stable across Node versions). */
function fnv1a(value, seed = 0x811c9dc5) {
  let hash = seed >>> 0;
  const text = String(value);
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** L2-normalise; zero / non-finite vectors stay zero rather than becoming NaN. */
function l2Normalize(vector) {
  const n = vector.length;
  const out = new Array(n).fill(0);
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const x = Number(vector[i]);
    if (!Number.isFinite(x)) continue;
    out[i] = x;
    sum += x * x;
  }
  if (!sum || !Number.isFinite(sum)) return out;
  const scale = 1 / Math.sqrt(sum);
  for (let i = 0; i < n; i += 1) out[i] = Math.round(out[i] * scale * 1e6) / 1e6;
  return out;
}

function clampDimensions(value, fallback = 256) {
  const n = Number.isFinite(Number(value)) ? Math.floor(Number(value)) : fallback;
  return Math.max(8, Math.min(4096, n));
}

/**
 * The local lexical-semantic vector for one text.
 * @param {string} text
 * @param {number} dimensions bucket count (dimension cap)
 * @returns {number[]} L2-normalised vector of length `dimensions`
 */
function localVector(text, dimensions = 256) {
  const dims = clampDimensions(dimensions);
  const vector = new Float64Array(dims);
  const add = (feature, weight) => {
    const hash = fnv1a(feature, 0x811c9dc5);
    const index = hash % dims;
    const sign = (fnv1a(feature, 0x9e3779b9) & 1) === 0 ? 1 : -1;
    vector[index] += sign * weight;
  };

  const tokens = tokenize(text).filter((t) => t.length > 1 && !STOPWORDS.has(t));
  const counts = new Map();
  for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
  for (const [token, count] of counts) add(`u:${token}`, 1 + Math.log(count));
  for (let i = 0; i + 1 < tokens.length; i += 1) add(`b:${tokens[i]}_${tokens[i + 1]}`, 0.5);

  return l2Normalize(Array.from(vector));
}

/** Normalise the many shapes an injected embedder may return into number[][]. */
function coerceAdapterVectors(raw, expectedCount, dimensions) {
  let list = raw;
  if (!Array.isArray(list) && raw && typeof raw === 'object') {
    if (Array.isArray(raw.embeddings)) list = raw.embeddings;
    else if (Array.isArray(raw.vectors)) list = raw.vectors;
    else if (Array.isArray(raw.data)) list = raw.data.map((x) => (x && (x.embedding || x.vector)) || x);
  }
  if (!Array.isArray(list) || list.length !== expectedCount) {
    throw new Error(`adapter embed(texts) returned ${Array.isArray(list) ? list.length : 'no'} vectors for ${expectedCount} texts`);
  }

  const out = [];
  const truncated = [];
  let seenLength = null;
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    const vector = Array.isArray(entry) ? entry : (entry && (entry.vector || entry.embedding));
    if (!Array.isArray(vector) || !vector.length) throw new Error(`adapter embed(texts) returned no vector at index ${i}`);
    if (!vector.every((x) => Number.isFinite(Number(x)))) throw new Error(`adapter vector at index ${i} contains non-finite values`);
    if (seenLength === null) seenLength = vector.length;
    if (vector.length !== seenLength) throw new Error(`adapter returned inconsistent vector lengths (${seenLength} vs ${vector.length})`);
    truncated.push(vector.length > dimensions);
    out.push(l2Normalize(vector.slice(0, dimensions)));
  }
  return { vectors: out, truncated };
}

/**
 * @param {object} [options]
 * @param {'local-hash'|'adapter'|object} [options.provider='local-hash']
 *        object form: { type:'adapter', embed, model?, label? }
 * @param {(texts: string[]) => any} [options.embed] injected batch embedder for 'adapter'
 * @param {number} [options.dimensions=256] dimension cap / bucket count (8..4096)
 * @param {number} [options.batchSize=64] adapter calls per batch
 * @param {number} [options.maxCache=512] bounded LRU text cache (0 disables)
 */
function createEmbedder(options = {}) {
  const config = typeof options.provider === 'string'
    ? { type: options.provider }
    : (options.provider && typeof options.provider === 'object' ? options.provider : { type: 'local-hash' });

  const providerType = config.type === 'adapter' ? 'adapter' : 'local-hash';
  const adapterFn = typeof config.embed === 'function' ? config.embed
    : (typeof options.embed === 'function' ? options.embed : null);
  if (providerType === 'adapter' && !adapterFn) {
    throw new Error("createEmbedder({provider:'adapter'}) requires an injected embed(texts) function");
  }

  const dimensions = clampDimensions(options.dimensions == null ? config.dimensions : options.dimensions);
  const batchSize = Math.max(1, Math.floor(Number(options.batchSize) || 64));
  const maxCacheRaw = options.maxCache == null ? 512 : Number(options.maxCache);
  const maxCache = Number.isFinite(maxCacheRaw) ? Math.max(0, Math.floor(maxCacheRaw)) : 512;
  const label = providerType === 'local-hash'
    ? `local-hash:fnv1a-signed:${dimensions}`
    : String(config.label || config.model || 'adapter:unlabelled');

  const cache = new Map();
  const cacheKey = (text) => `${label}\u0000${text}`;
  function cacheGet(key) {
    if (!cache.has(key)) return null;
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value); // LRU touch
    return value;
  }
  function cacheSet(key, value) {
    if (!maxCache) return;
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    while (cache.size > maxCache) cache.delete(cache.keys().next().value);
  }
  function copy(result) {
    return { vector: result.vector.slice(), provider: result.provider, providerType: result.providerType, text: result.text, truncated: result.truncated };
  }

  /** Batch embed. Accepts a string or string[]; always returns an array of results. */
  async function embed(texts) {
    const input = Array.isArray(texts) ? texts : [texts];
    const normalized = input.map((t) => (t == null ? '' : String(t)));
    const results = new Array(normalized.length);
    const pending = [];
    const byText = new Map();

    normalized.forEach((text, i) => {
      const hit = cacheGet(cacheKey(text));
      if (hit) { results[i] = copy(hit); return; }
      let slot = byText.get(text);
      if (!slot) { slot = { text, indices: [] }; byText.set(text, slot); pending.push(slot); }
      slot.indices.push(i);
    });

    for (let start = 0; start < pending.length; start += batchSize) {
      const chunk = pending.slice(start, start + batchSize);
      let vectors;
      let truncatedFlags;
      if (providerType === 'local-hash') {
        vectors = chunk.map((slot) => localVector(slot.text, dimensions));
        truncatedFlags = chunk.map(() => false);
      } else {
        const coerced = coerceAdapterVectors(await adapterFn(chunk.map((slot) => slot.text)), chunk.length, dimensions);
        vectors = coerced.vectors;
        truncatedFlags = coerced.truncated;
      }
      chunk.forEach((slot, j) => {
        const result = Object.freeze({
          vector: Object.freeze(vectors[j]), provider: label, providerType,
          text: slot.text, truncated: truncatedFlags[j]
        });
        cacheSet(cacheKey(slot.text), result);
        for (const i of slot.indices) results[i] = copy(result);
      });
    }
    return results;
  }

  /** Convenience single-text embed. */
  async function embedOne(text) {
    return (await embed([text]))[0];
  }

  function clearCache() { cache.clear(); }
  function cacheStats() { return { size: cache.size, max: maxCache, provider: label }; }
  function describe() {
    return {
      provider: providerType,
      label,
      dimensions,
      kind: providerType === 'local-hash' ? 'lexical-hash' : 'injected-model',
      semantic: providerType !== 'local-hash',
      limitations: providerType === 'local-hash'
        ? 'Deterministic token hashing: lexical-semantic approximation, not neural semantics.'
        : 'Vectors are only comparable with embeddings from the same injected model.'
    };
  }

  return {
    embed, embedOne, clearCache, cacheStats, describe,
    provider: providerType, label, dimensions, kind: providerType === 'local-hash' ? 'lexical-hash' : 'injected-model'
  };
}

module.exports = {
  createEmbedder,
  tokenize, fnv1a, l2Normalize, localVector, clampDimensions, coerceAdapterVectors,
  STOPWORDS
};
