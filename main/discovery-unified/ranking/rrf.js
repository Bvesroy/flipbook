'use strict';

/**
 * Reciprocal Rank Fusion (dependency-free).
 *
 * Signature required by INTERFACE.md §10: rrf(rankings, k = 60)
 *
 * Input: an array of ordered result lists, or an object of named ordered lists.
 * List members may be ids (string/number) or objects carrying an `id` field.
 * Duplicate ids inside one list are counted once (first occurrence wins), so a
 * single source cannot inflate its own fusion weight.
 *
 * Output: [{ id, score, rank, lists, bestRank, ranks, sources, item }], sorted
 * by descending RRF score. Ties break deterministically: more supporting lists
 * first, then better best rank, then first-seen order, then id. This makes the
 * result stable across runs without reordering genuinely equal candidates.
 *
 * `rrf` also accepts an options object as its second argument:
 *   { k, weights: { <listName>: number } }  // weighted RRF; default weight 1
 * so old numeric-`k` callers stay source-compatible.
 *
 * `fuseRankings({ bm25, semantic, graph }, options)` is the named-list facade
 * used by `rankWithFusion`; it normalizes score maps / `{ranked}` envelopes into
 * ordered lists before delegating to `rrf`.
 */

const DEFAULT_K = 60;

/**
 * Turn a score map (`{id: score}`), an ordered list, or a semantic-style
 * `{ranked: [{id, score}]}` envelope into an ordered list. Pure and deterministic.
 * @param {*} value
 * @returns {Array<string|number|object>}
 */
function rankingToList(value) {
  if (Array.isArray(value)) return value.slice();
  if (value && typeof value === 'object') {
    if (Array.isArray(value.ranked)) {
      return value.ranked.map((hit) => {
        if (!hit || typeof hit !== 'object' || Array.isArray(hit)) return hit;
        const copy = Object.assign({}, hit);
        if (copy.id === undefined && copy.docId !== undefined) copy.id = copy.docId;
        return copy;
      });
    }
    const scored = Object.keys(value)
      .map((id) => ({ id, score: Number(value[id]) }))
      .filter((entry) => Number.isFinite(entry.score));
    if (scored.length > 0) {
      scored.sort((a, b) => (b.score - a.score) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return scored;
    }
  }
  return [];
}

/** @private Accept a numeric k (legacy) or an options object. */
function optionsToRrf(kOrOptions) {
  if (kOrOptions && typeof kOrOptions === 'object' && !Array.isArray(kOrOptions)) {
    const k = Number.isFinite(kOrOptions.k) ? kOrOptions.k
      : (Number.isFinite(kOrOptions.rrfK) ? kOrOptions.rrfK : DEFAULT_K);
    const weights = kOrOptions.weights && typeof kOrOptions.weights === 'object' &&
      !Array.isArray(kOrOptions.weights) ? kOrOptions.weights : null;
    return { k, weights };
  }
  return { k: Number.isFinite(kOrOptions) ? kOrOptions : DEFAULT_K, weights: null };
}

/**
 * Fuse ordered rankings. Deterministic for identical input (no Date/random use).
 *
 * @param {Array<Array>|Record<string,Array>} rankings
 * @param {number|{k?:number, rrfK?:number, weights?:Record<string,number>}} [kOrOptions]
 * @returns {Array<{id:string, score:number, rank:number, lists:number, bestRank:number, ranks:number[], sources:string[], item:*}>}
 */
function rrf(rankings, kOrOptions) {
  const { k, weights } = optionsToRrf(kOrOptions);
  const kk = k >= 0 ? k : DEFAULT_K;
  let lists;
  let names = null;
  if (Array.isArray(rankings)) {
    lists = rankings;
  } else if (rankings && typeof rankings === 'object') {
    names = Object.keys(rankings);
    lists = names.map((name) => rankings[name]);
  } else {
    throw new TypeError('rrf: rankings must be an array of lists or an object of named lists');
  }

  const weightFor = (name) => {
    if (!weights || name === null) return 1;
    const raw = Object.prototype.hasOwnProperty.call(weights, name) ? weights[name] : 1;
    return Number.isFinite(raw) && raw >= 0 ? raw : 1;
  };

  const acc = new Map();
  let firstSeenCounter = 0;
  for (let li = 0; li < lists.length; li += 1) {
    const list = lists[li];
    if (!Array.isArray(list)) continue;
    const listWeight = weightFor(names ? names[li] : null);
    const seen = new Set();
    let position = 0;
    for (const raw of list) {
      const rawId = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.id : raw;
      if (rawId === null || rawId === undefined) continue;
      const id = String(rawId);
      if (seen.has(id)) continue; // per-list dedupe: no self-boosting
      seen.add(id);
      position += 1; // 1-based rank, as required by the RRF formula

      let entry = acc.get(id);
      if (!entry) {
        entry = {
          id,
          item: raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null,
          score: 0,
          lists: 0,
          bestRank: position,
          ranks: [],
          sources: [],
          _firstSeen: firstSeenCounter++
        };
        acc.set(id, entry);
      }
      entry.score += listWeight / (kk + position);
      entry.lists += 1;
      entry.ranks.push(position);
      if (position < entry.bestRank) entry.bestRank = position;
      if (names) entry.sources.push(names[li]);
    }
  }

  const out = Array.from(acc.values());
  out.sort((a, b) => (
    (b.score - a.score) ||
    (b.lists - a.lists) ||
    (a.bestRank - b.bestRank) ||
    (a._firstSeen - b._firstSeen) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  ));
  for (let i = 0; i < out.length; i += 1) {
    delete out[i]._firstSeen;
    out[i].rank = i + 1;
  }
  return out;
}

/**
 * Named-list RRF facade: `fuseRankings({ bm25, semantic, graph }, options)`.
 * Each value may be an ordered list of ids/documents, a `{id: score}` map, or a
 * `{ranked: [{id, score}]}` envelope (the shape returned by semanticRank).
 * Empty/missing lists are skipped rather than contributing zero-weight noise.
 *
 * @param {Record<string,Array|Object>|Array<Array>} input
 * @param {{k?:number, rrfK?:number, weights?:Record<string,number>, listWeights?:Record<string,number>}} [options]
 * @returns {Array<object>} same shape as `rrf`
 */
function fuseRankings(input, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (Array.isArray(input)) return rrf(input, opts);
  const src = input && typeof input === 'object' ? input : {};
  const named = {};
  for (const name of Object.keys(src)) {
    const list = rankingToList(src[name]);
    if (list.length > 0) named[name] = list;
  }
  if (Object.keys(named).length === 0) return [];
  return rrf(named, {
    k: opts.k !== undefined ? opts.k : opts.rrfK,
    weights: opts.weights || opts.listWeights
  });
}

module.exports = { rrf, fuseRankings, rankingToList, DEFAULT_K };
