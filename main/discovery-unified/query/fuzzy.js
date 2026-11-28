'use strict';

/**
 * Deterministic, bounded typo tolerance and prefix/partial matching for the
 * Flipbook Discovery Engine query-understanding subsystem.
 *
 * No dependencies, no external service, no randomness. Levenshtein distance is
 * computed with a banded two-row DP, an early exit, and hard length/similarity
 * caps, so the work per query is bounded and predictable. Matches are ranked
 * by a total order (kind, distance, length, lexical) and then capped.
 */

const { normalizeTerm } = require('./synonyms');

/** Defaults for fuzzy matching. @type {Readonly<{max:number,maxDistance:number,minTokenLength:number,minPrefixLength:number,maxPerToken:number,maxConcepts:number}>} */
const FUZZY_DEFAULTS = Object.freeze({
  max: 4,             // expansions emitted per text
  maxDistance: 2,     // capped edit distance
  minTokenLength: 4,  // a typo needs a long enough token
  minPrefixLength: 3, // shortest prefix / partial token
  maxPerToken: 1,     // best match only, per query token
  maxConcepts: 256    // bounded known-concept set
});

/** Tokens that are query scaffolding, never fuzzy concept targets. @type {Readonly<Set<string>>} */
const STOPWORDS = Object.freeze(new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'using', 'based',
  'how', 'why', 'what', 'when', 'where', 'which', 'does', 'did', 'can', 'are',
  'was', 'were', 'have', 'has', 'not', 'via'
]));

/**
 * Levenshtein edit distance, capped. Returns `limit + 1` as an "over budget"
 * sentinel instead of the true (possibly large) distance. Only cells with
 * |i-j| <= limit can influence a result <= limit, so the DP is banded.
 *
 * @param {string} a
 * @param {string} b
 * @param {number} limit - maximum distance of interest (bounded to >= 0)
 * @returns {number} exact distance when <= limit, otherwise limit + 1
 */
function levenshtein(a, b, limit) {
  const cap = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : FUZZY_DEFAULTS.maxDistance;
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  if (a.length > 64 || b.length > 64) return cap + 1;

  const over = cap + 1;
  const n = b.length;
  let prev = new Array(n + 1).fill(over);
  let cur = new Array(n + 1).fill(over);
  prev[0] = 0;
  for (let j = 1; j <= Math.min(cap, n); j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    cur.fill(over);
    const lo = Math.max(0, i - cap);
    const hi = Math.min(n, i + cap);
    let rowMin = over;
    if (lo === 0) {
      cur[0] = i;
      rowMin = i;
    }
    for (let j = Math.max(1, lo); j <= hi; j += 1) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const value = Math.min(prev[j - 1] + cost, prev[j] + 1, cur[j - 1] + 1, over);
      cur[j] = value;
      if (value < rowMin) rowMin = value;
    }
    // If every live cell in this row is over the cap, no later row can recover.
    if (rowMin > cap) return over;
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return prev[n] <= cap ? prev[n] : over;
}

/**
 * True when `token` is a prefix of the whole concept or of any word inside it.
 * Used for partial queries such as "quant" -> "quantum computing".
 *
 * @param {string} token - lowercased token
 * @param {string} concept - normalized concept
 * @param {number} minPrefix
 * @returns {boolean}
 */
function isPrefixMatch(token, concept, minPrefix) {
  if (token.length < minPrefix || !concept) return false;
  if (concept.startsWith(token)) return true;
  const words = concept.split(/[^a-z0-9]+/);
  for (const word of words) {
    if (word.length >= minPrefix && word.startsWith(token)) return true;
  }
  return false;
}

/**
 * Lowercase, Unicode-aware word tokens, deduped in first-seen order.
 * @param {unknown} text
 * @returns {string[]}
 */
function tokenize(text) {
  const raw = typeof text === 'string' ? text : (text == null ? '' : String(text));
  const seen = new Set();
  const out = [];
  for (const token of raw.match(/[\p{L}\p{N}]+/gu) || []) {
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

/**
 * @param {Array<{kind:string,distance:number,concept:string}>} a
 * @param {Array<{kind:string,distance:number,concept:string}>} b
 * @returns {number} total order; prefix matches first, then closest, then
 *   shorter, then alphabetical — all deterministic.
 */
function compareMatches(a, b) {
  if (a.kind !== b.kind) return a.kind === 'prefix' ? -1 : 1;
  if (a.distance !== b.distance) return a.distance - b.distance;
  if (a.concept.length !== b.concept.length) return a.concept.length - b.concept.length;
  if (a.concept < b.concept) return -1;
  if (a.concept > b.concept) return 1;
  return 0;
}

/**
 * Find bounded, explainable fuzzy matches against a known-concept list.
 *
 * @param {unknown} text
 * @param {Iterable<string>} concepts - known concept phrases/labels
 * @param {object=} options - overrides FUZZY_DEFAULTS
 * @returns {Array<{source:'fuzzy', term:string, expansion:string, distance:number, kind:'prefix'|'edit'}>}
 */
function fuzzyMatches(text, concepts, options) {
  const cfg = Object.assign(Object.create(null), FUZZY_DEFAULTS,
    options && typeof options === 'object' ? options : {});
  let maxConcepts = Number(cfg.maxConcepts);
  if (!Number.isFinite(maxConcepts)) maxConcepts = FUZZY_DEFAULTS.maxConcepts;
  maxConcepts = Math.max(0, Math.floor(maxConcepts));
  const max = Math.max(0, Math.floor(Number(cfg.max) || 0));
  const maxDistance = Math.max(0, Math.floor(Number(cfg.maxDistance) || 0));
  const minTokenLength = Math.max(1, Math.floor(Number(cfg.minTokenLength) || 0) || 1);
  const minPrefixLength = Math.max(1, Math.floor(Number(cfg.minPrefixLength) || 0) || 1);
  const maxPerToken = Math.max(0, Math.floor(Number(cfg.maxPerToken) || 0));

  const seenConcepts = new Set();
  const known = [];
  if (concepts && typeof concepts[Symbol.iterator] === 'function') {
    for (const entry of concepts) {
      const concept = normalizeTerm(entry);
      if (!concept || seenConcepts.has(concept)) continue;
      seenConcepts.add(concept);
      known.push(concept);
      if (known.length >= maxConcepts) break;
    }
  }

  const records = [];
  const seenExpansions = new Set();
  for (const token of tokenize(text)) {
    if (STOPWORDS.has(token) || seenConcepts.has(token)) continue;
    const candidates = [];
    for (const concept of known) {
      if (isPrefixMatch(token, concept, minPrefixLength)) {
        candidates.push({ kind: 'prefix', distance: 0, concept });
        continue;
      }
      if (token.length < minTokenLength) continue;
      // A single typo'd word must still reach a multi-word concept, so compare
      // against each sufficiently long word inside it, keeping the best score.
      const words = concept.split(/[^a-z0-9]+/).filter(function longEnough(word) {
        return word.length >= minTokenLength;
      });
      let bestDistance = maxDistance + 1;
      for (const word of words) {
        if (Math.abs(token.length - word.length) > maxDistance) continue;
        const distance = levenshtein(token, word, maxDistance);
        if (distance < bestDistance) bestDistance = distance;
        if (bestDistance === 0) break;
      }
      if (bestDistance <= maxDistance) candidates.push({ kind: 'edit', distance: bestDistance, concept });
    }
    if (!candidates.length) continue;
    candidates.sort(compareMatches);
    for (const best of candidates.slice(0, maxPerToken)) {
      if (seenExpansions.has(best.concept)) continue;
      seenExpansions.add(best.concept);
      records.push({
        source: 'fuzzy',
        term: token,
        expansion: best.concept,
        distance: best.distance,
        kind: best.kind
      });
      if (records.length >= max) return records;
    }
  }
  return records;
}

/**
 * Convenience form: just the expansion strings.
 * @param {unknown} text
 * @param {Iterable<string>} concepts
 * @param {object=} options
 * @returns {string[]}
 */
function expandFuzzy(text, concepts, options) {
  return fuzzyMatches(text, concepts, options).map(function toTerm(record) {
    return record.expansion;
  });
}

module.exports = {
  FUZZY_DEFAULTS,
  levenshtein,
  isPrefixMatch,
  fuzzyMatches,
  expandFuzzy,
  tokenize
};
