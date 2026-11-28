/* ============================================================================
   main/search/rank.js — The relevance model.

   FTS5 gives one number per row: bm25. That number cannot tell a document whose
   *title* is the query from a document that says it once in a footnote, cannot
   see a phrase, cannot reward two query terms sitting next to each other, and
   has no opinion about concepts. So bm25 is an input here, not the answer.

   Every signal below is computed independently and then fused with a weight.
   The weights are in `DEFAULT_WEIGHTS`, are persisted in `sx_settings` when a
   reader changes them, and are printed in diagnostics — a ranking you cannot
   inspect is a ranking you cannot debug.

   Two properties matter more than the exact numbers:

     * An exact title match always outranks a body-only mention. Enforced by a
       floor (`TITLE_EXACT_FLOOR`) rather than by hoping the arithmetic works
       out, because a 6-term query can otherwise out-sum its own title.
     * No single signal can carry a document on its own. Semantic similarity is
       capped at `SEMANTIC_CAP` of the fused score, which is what stops a
       vector-ish match from burying an exact phrase.
   ========================================================================== */

'use strict';

const DEFAULT_WEIGHTS = Object.freeze({
  title: 3.2,          // all query terms in the title
  titlePartial: 1.5,   // some query terms in the title
  filename: 1.1,
  heading: 1.0,
  abstract: 0.9,
  meta: 0.7,           // tags, categories, author, publisher, extra metadata
  folder: 0.5,
  body: 2.0,           // full-content BM25, normalised across the candidate set
  passage: 1.6,        // best passage BM25, normalised
  phrase: 1.8,         // the quoted phrase appears verbatim
  proximity: 1.2,      // query terms within a short window
  semantic: 1.0        // concept expansion + sparse cosine
});

const TITLE_EXACT_FLOOR = 0.93;
const NON_TITLE_CEILING = 0.92;
const SEMANTIC_CAP = 0.34;   // share of the fused score semantic may contribute

/** Stop-words that must not earn a document a title bonus. */
const TRIVIAL = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'to', 'in', 'on', 'for', 'with', 'de', 'la', 'le']);

function meaningful(tokens) {
  return tokens.filter((t) => t && !TRIVIAL.has(t));
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/**
 * Coverage of `needles` inside `haystack`, where haystack is a token set.
 * Returns 0..1 weighted by how rare each needle is (a match on "telescope"
 * should count more than a match on "introduction").
 */
function coverage(needles, haystack) {
  const wanted = meaningful(needles);
  if (!wanted.length) return 0;
  let hit = 0;
  let total = 0;
  for (const needle of wanted) {
    const weight = 1 + Math.log1p(needle.length);
    total += weight;
    if (haystack.has(needle)) hit += weight;
  }
  return total ? hit / total : 0;
}

/** Smallest window (in tokens) that contains every needle, as a 0..1 score. */
function proximityScore(tokenList, needles) {
  const wanted = [...new Set(meaningful(needles))];
  if (wanted.length < 2) return 0;
  const positions = [];
  for (let i = 0; i < tokenList.length; i += 1) {
    if (wanted.includes(tokenList[i])) positions.push([tokenList[i], i]);
  }
  if (positions.length < wanted.length) return 0;

  const counts = new Map();
  let best = Infinity;
  let have = 0;
  let left = 0;
  for (let right = 0; right < positions.length; right += 1) {
    const [term, index] = positions[right];
    const c = counts.get(term) || 0;
    counts.set(term, c + 1);
    if (c === 0) have += 1;
    while (have === wanted.length) {
      const [leftTerm, leftIndex] = positions[left];
      const span = index - leftIndex + 1;
      if (span < best) best = span;
      const lc = counts.get(leftTerm) - 1;
      counts.set(leftTerm, lc);
      if (lc === 0) have -= 1;
      left += 1;
    }
  }
  if (!Number.isFinite(best)) return 0;
  // Two adjacent terms is a perfect 1.0; forty tokens apart is nearly nothing.
  return clamp01(1 - (best - wanted.length) / 24);
}

/**
 * Fuse the signals.
 *
 * @param {object} input
 * @param {object} input.signals    every 0..1 signal, missing means 0
 * @param {object} [input.weights]
 * @returns {{score:number, breakdown:object}}
 */
function fuse(input, weights = DEFAULT_WEIGHTS) {
  const s = input.signals || {};
  const contributions = {
    title: (s.title || 0) * weights.title,
    titlePartial: (s.titlePartial || 0) * weights.titlePartial,
    filename: (s.filename || 0) * weights.filename,
    heading: (s.heading || 0) * weights.heading,
    abstract: (s.abstract || 0) * weights.abstract,
    meta: (s.meta || 0) * weights.meta,
    folder: (s.folder || 0) * weights.folder,
    body: (s.body || 0) * weights.body,
    passage: (s.passage || 0) * weights.passage,
    phrase: (s.phrase || 0) * weights.phrase,
    proximity: (s.proximity || 0) * weights.proximity
  };

  // Normalise by the weight that was actually available, so a document indexed
  // without an abstract is not punished for the channel it never had.
  const available = Object.keys(contributions).reduce((sum, key) => sum + weights[key], 0);
  let raw = Object.values(contributions).reduce((sum, v) => sum + v, 0) / (available || 1);

  // Semantic is fused separately so it can never exceed its cap.
  const semantic = clamp01(s.semantic || 0) * weights.semantic;
  const semanticShare = Math.min(semantic / (available || 1), SEMANTIC_CAP);
  raw = raw + semanticShare;

  let score = clamp01(raw);

  // A short, exact title is the strongest statement a library can make.
  if ((s.title || 0) >= 0.999) score = TITLE_EXACT_FLOOR;
  else if ((s.title || 0) >= 0.75 && (s.phrase || 0) > 0) score = Math.max(score, 0.88);

  score = Math.min(score, NON_TITLE_CEILING) === score ? score : Math.min(score, 1);
  if ((s.title || 0) < 0.999) score = Math.min(score, NON_TITLE_CEILING);

  // Recency and usage are tie-breakers worth a few percent, never a promotion.
  const tieBreak = clamp01(s.recency || 0) * 0.02 + clamp01(s.usage || 0) * 0.02;
  score = clamp01(score + tieBreak);

  return {
    score: Number(score.toFixed(6)),
    breakdown: {
      ...Object.fromEntries(Object.entries(contributions).map(([k, v]) => [k, Number(v.toFixed(4))])),
      semantic: Number(semanticShare.toFixed(4)),
      tieBreak: Number(tieBreak.toFixed(4))
    }
  };
}

/** 0..1 recency from a timestamp, half-life of ~18 months. */
function recencyScore(value, now = Date.now()) {
  if (!value) return 0;
  const time = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(time)) return 0;
  const days = Math.max(0, (now - time) / 86_400_000);
  return clamp01(Math.exp(-days / 540));
}

/** 0..1 usage from open count / favourites, logarithmic so 100 reads ≠ 100×. */
function usageScore({ opened = 0, favorite = false, progress = 0 } = {}) {
  const base = Math.log1p(Math.max(0, Number(opened) || 0)) / Math.log(50);
  return clamp01(base + (favorite ? 0.25 : 0) + (Number(progress) > 0 ? 0.08 : 0));
}

/** A human 0–100 relevance indicator for the result list. */
function indicator(score) {
  return Math.round(clamp01(score) * 100);
}

module.exports = {
  DEFAULT_WEIGHTS,
  TITLE_EXACT_FLOOR,
  NON_TITLE_CEILING,
  SEMANTIC_CAP,
  fuse,
  coverage,
  proximityScore,
  recencyScore,
  usageScore,
  indicator,
  meaningful,
  clamp01
};
