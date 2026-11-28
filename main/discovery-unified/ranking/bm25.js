'use strict';

/**
 * Pure, dependency-free BM25 (Best Matching 25).
 *
 * Signature required by INTERFACE.md §10:
 *   bm25Score(queryTokens, docTokens, opts)
 *
 * Corpus statistics (N, df, avgDocLength) are injected via `opts` so scoring
 * stays O(queryTerms + docLength) per document after one O(totalTokens) pass.
 * With no corpus statistics, a neutral IDF of 1 is used, which degrades
 * gracefully to TF saturation (useful for tiny/local sets and unit tests).
 *
 * No Electron APIs, no I/O, no mutation of inputs.
 */

const DEFAULT_K1 = 1.5;
const DEFAULT_B = 0.75;

/** Split text into lowercase NFKC tokens; Unicode letters and digits only. */
function tokenize(text, opts) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const stopwords = opts && opts.stopwords;
  const stemmer = opts && typeof opts.stemmer === 'function' ? opts.stemmer : null;
  const raw = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const out = [];
  for (const word of raw) {
    const token = word.normalize('NFKC');
    if (stopwords && typeof stopwords.has === 'function' && stopwords.has(token)) continue;
    out.push(stemmer ? String(stemmer(token)) : token);
  }
  return out;
}

/**
 * Robertson/Sparck-Jones IDF: ln(1 + (N - df + 0.5) / (df + 0.5)).
 * Always finite and > 0. Returns 1 when statistics are missing.
 */
function idf(df, N) {
  const n = Number(N);
  if (!Number.isFinite(n) || n <= 0) return 1;
  let d = Number(df);
  if (!Number.isFinite(d)) return 1;
  d = Math.max(0, Math.min(d, n)); // df > N is inconsistent input, not a signal
  return Math.log(1 + (n - d + 0.5) / (d + 0.5));
}

/**
 * One O(totalTokens) pass over a corpus of token arrays (or raw strings).
 * @returns {{N:number, df:Object, avgDocLength:number, idf:Object}}
 */
function buildCorpusStats(docTokenArrays, opts) {
  const list = Array.isArray(docTokenArrays) ? docTokenArrays : [];
  const df = Object.create(null);
  let totalLength = 0;
  let count = 0;
  for (const entry of list) {
    const tokens = Array.isArray(entry) ? entry : tokenize(entry, opts);
    // Document frequency counts each term at most once per document.
    for (const term of new Set(tokens)) df[term] = (df[term] || 0) + 1;
    totalLength += tokens.length;
    count += 1;
  }
  const N = count;
  const idfMap = Object.create(null);
  for (const term of Object.keys(df)) idfMap[term] = idf(df[term], N);
  return { N, df, avgDocLength: N > 0 ? totalLength / N : 0, idf: idfMap };
}

/**
 * BM25 score of one document against one query.
 *
 * @param {string[]|string} queryTokens - pre-tokenized query, or a raw string
 * @param {string[]|string} docTokens   - pre-tokenized document, or a raw string
 * @param {object} [opts]
 *   k1=1.5, b=0.75, N, df, idf (map), avgDocLength, docLength, stopwords, stemmer
 * @returns {number} finite, >= 0
 */
function bm25Score(queryTokens, docTokens, opts) {
  const o = opts || {};
  const q = Array.isArray(queryTokens) ? queryTokens : tokenize(queryTokens, o);
  const d = Array.isArray(docTokens) ? docTokens : tokenize(docTokens, o);
  if (q.length === 0 || d.length === 0) return 0;

  const k1 = Number.isFinite(o.k1) && o.k1 >= 0 ? o.k1 : DEFAULT_K1;
  const b = Number.isFinite(o.b) && o.b >= 0 && o.b <= 1 ? o.b : DEFAULT_B;
  const dl = Number.isFinite(o.docLength) && o.docLength >= 0 ? o.docLength : d.length;
  const avgdl = Number.isFinite(o.avgDocLength) && o.avgDocLength > 0
    ? o.avgDocLength
    : (dl > 0 ? dl : 1);

  const N = Number.isFinite(o.N) && o.N > 0 ? o.N : 0;
  const df = o.df && typeof o.df === 'object' ? o.df : null;
  const idfMap = o.idf && typeof o.idf === 'object' ? o.idf : null;
  const termIdf = (term) => {
    if (idfMap && Number.isFinite(idfMap[term])) return Math.max(0, idfMap[term]);
    if (df && N > 0) return idf(df[term] || 0, N);
    return 1; // no corpus stats: neutral prior
  };

  const tf = Object.create(null);
  for (const term of d) tf[term] = (tf[term] || 0) + 1;

  const lengthNorm = 1 - b + (b * dl) / avgdl;
  let score = 0;
  for (const term of new Set(q)) { // repeated query terms must not stuff the score
    const count = tf[term] || 0;
    if (count === 0) continue;
    const saturation = (count * (k1 + 1)) / (count + k1 * lengthNorm);
    score += termIdf(term) * saturation;
  }
  return Number.isFinite(score) && score > 0 ? score : 0;
}

module.exports = { tokenize, idf, buildCorpusStats, bm25Score, DEFAULT_K1, DEFAULT_B };
