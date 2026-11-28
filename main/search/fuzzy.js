/* ============================================================================
   main/search/fuzzy.js — typo tolerance without a second index.

   FTS5 gives us prefix matching and nothing else. Rather than bolt on a
   trigram table, we keep our own vocabulary (`sx_term`) and generate the
   edit-distance-1 neighbourhood of a term that missed: every single-character
   deletion plus every adjacent transposition. That pair covers the overwhelming
   majority of real typing errors ("telescpoe", "telescpe", "telscope") for a
   fraction of the work a full Levenshtein scan would need, and every candidate
   is a primary-key lookup.

   Deliberately not included: substitutions. A substitution neighbourhood is
   |alphabet| × |term| entries, which turns a 12-character miss into ~500
   probes. It is also the neighbourhood that produces the worst false friends.
   ========================================================================== */

'use strict';

const MAX_CANDIDATES = 600;

/** Unique edit-distance-1 deletions and transpositions of a folded string. */
function editOneVariants(term) {
  const chars = Array.from(term);
  const out = new Set();
  if (chars.length < 3 || chars.length > 40) return out;

  for (let i = 0; i < chars.length; i += 1) {
    const copy = chars.slice();
    copy.splice(i, 1);
    const candidate = copy.join('');
    if (candidate.length >= 2) out.add(candidate);
    if (out.size >= MAX_CANDIDATES) return out;
  }
  for (let i = 0; i < chars.length - 1; i += 1) {
    if (chars[i] === chars[i + 1]) continue;
    const copy = chars.slice();
    const tmp = copy[i];
    copy[i] = copy[i + 1];
    copy[i + 1] = tmp;
    out.add(copy.join(''));
    if (out.size >= MAX_CANDIDATES) return out;
  }
  return out;
}

/** True edit distance, used only to rank the survivors of the lookup. */
function distance(a, b) {
  const s = Array.from(a);
  const t = Array.from(b);
  if (Math.abs(s.length - t.length) > 2) return 3;
  const prev = new Array(t.length + 1);
  const cur = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j += 1) prev[j] = j;
  for (let i = 1; i <= s.length; i += 1) {
    cur[0] = i;
    for (let j = 1; j <= t.length; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= t.length; j += 1) prev[j] = cur[j];
  }
  return prev[t.length];
}

/** Vocabulary membership for a batch of folded terms. */
function termsPresent(db, terms) {
  if (!terms.length) return [];
  const found = [];
  const CHUNK = 400;
  const stmt = db.prepare('SELECT term, df FROM sx_term WHERE term = ?');
  for (let i = 0; i < terms.length; i += CHUNK) {
    for (const term of terms.slice(i, i + CHUNK)) {
      const row = stmt.get(term);
      if (row && row.df > 0) found.push({ term: row.term, df: row.df, distance: 0 });
    }
  }
  return found;
}

/** Terms that begin with `prefix`, cheaply, using the primary-key range. */
function termsWithPrefix(db, prefix, limit = 12) {
  if (!prefix || prefix.length < 2) return [];
  const upper = `${prefix}\uFFFF`;
  return db
    .prepare('SELECT term, df FROM sx_term WHERE term >= ? AND term < ? AND df > 0 ORDER BY df DESC LIMIT ?')
    .all(prefix, upper, limit);
}

/**
 * Neighbours of a miss.
 *
 * @returns {Array<{term:string, df:number, distance:number}>} best first
 */
function neighbours(db, term, { max = 6, minDf = 1 } = {}) {
  const folded = String(term || '').toLowerCase();
  if (folded.length < 4) return [];
  const variants = editOneVariants(folded);
  if (!variants.size) return [];

  const rows = [];
  const stmt = db.prepare('SELECT term, df FROM sx_term WHERE term = ? AND df >= ?');
  for (const variant of variants) {
    const row = stmt.get(variant, minDf);
    if (row) rows.push({ term: row.term, df: row.df, distance: 1 });
  }

  // Frequency breaks ties: "networks" beats a one-off word at the same distance.
  rows.sort((a, b) => a.distance - b.distance || b.df - a.df);
  return rows.slice(0, max);
}

/**
 * Expand a set of query terms that produced too few hits.
 *
 * A term only earns expansion when it is rare or absent in the index, so a
 * well-spelled query costs one dictionary lookup per term and nothing more.
 */
function expandQueryTerms(db, terms, { maxPerTerm = 3 } = {}) {
  const expansions = [];
  for (const term of terms) {
    if (!term || term.length < 4) continue;
    const row = db.prepare('SELECT df FROM sx_term WHERE term = ?').get(term);
    const df = row ? Number(row.df) : 0;
    const near = neighbours(db, term, { max: maxPerTerm });
    const useful = near.filter((n) => n.term !== term && (df === 0 || n.df > df));
    if (!useful.length) {
      // A rare-but-present term still benefits from prefix completion when the
      // reader stopped typing mid-word ("telesco").
      const prefixed = termsWithPrefix(db, term, 4).filter((p) => p.term !== term);
      for (const p of prefixed) expansions.push({ from: term, term: p.term, df: p.df, distance: distance(term, p.term) });
      continue;
    }
    for (const n of useful) expansions.push({ from: term, term: n.term, df: n.df, distance: n.distance });
  }
  return expansions;
}

module.exports = { editOneVariants, neighbours, expandQueryTerms, termsPresent, termsWithPrefix, distance };
