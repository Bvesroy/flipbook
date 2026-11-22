/* ============================================================================
   Persistent word/phrase index.

   The reader needs "find this word in the book" without a retrieval model, and
   the AI assistant needs the same text without building a second copy of it. The
   index here is the cheap, exact one: an inverted list from stemmed token to
   page numbers, built from the *same page records the highlighter uses*, saved
   beside them, and extended incrementally as pages arrive.

   What it is not: a vector store. Semantic retrieval belongs to the assistant's
   own index; conflating them is how a reader ends up loading embeddings to find
   the word "annealing".

   The tokenizer lives here and `main/ai/search.js` imports it, so a search for
   "networks" ranks the same way in the AI panel and in the reader's find bar.
   ========================================================================== */

const { LIMITS } = require('./contracts');
const { STOPWORDS } = require('./geometry');

/** Diacritic-insensitive lower case. `normalize('NFD')` plus stripping combining
 *  marks means "café" and "cafe" are one term, which is what a reader expects. */
function fold(text) {
  return String(text == null ? '' : text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** A light stemmer: enough to match "networks" to "network", "bases" to "base"
 *  and "learning" to "learn", not enough to be worth a dependency. */
function stem(term) {
  let t = term;
  if (t.length > 4 && t.endsWith('ies')) t = `${t.slice(0, -3)}y`;
  else if (t.length > 4 && t.endsWith('sses')) t = t.slice(0, -2);
  else if (t.length > 4 && t.endsWith('ses')) t = t.slice(0, -1);
  else if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
  if (t.length > 5 && t.endsWith('ing')) t = t.slice(0, -3);
  else if (t.length > 4 && t.endsWith('ed')) t = t.slice(0, -2);
  if (t.length > 6 && t.endsWith('ation')) t = `${t.slice(0, -5)}ate`; // approximation -> approximate
  else if (t.length > 6 && t.endsWith('ally')) t = t.slice(0, -2); // dynamically -> dynamical
  else if (t.length > 5 && t.endsWith('ly')) t = t.slice(0, -2); // approximately -> approximate
  return t;
}

function tokenize(text) {
  const folded = fold(text);
  const out = [];
  const parts = folded.split(/[^a-z0-9\u00c0-\u024f]+/);
  for (const raw of parts) {
    if (raw.length < LIMITS.minIndexedTokenLength) continue;
    if (STOPWORDS.has(raw)) continue;
    if (/^\d+$/.test(raw) && raw.length < 2) continue;
    out.push(stem(raw));
  }
  return out;
}

/** Tokens a query is searched by. Short queries keep every token, including a
 *  stopword: "the") is a legitimate thing to type into a find bar even though it
 *  is useless for retrieval. */
function queryTokens(query) {
  const tokens = tokenize(query);
  if (tokens.length) return tokens;
  return fold(query).split(/[^a-z0-9\u00c0-\u024f]+/)
    .filter((t) => t.length >= 1 && t.length <= LIMITS.maxIndexedTokenLength)
    .map(stem);
}

function createSearchIndex({ docId = null } = {}) {
  /** n -> { len, terms: Map<term, count> } */
  const pages = new Map();
  /** term -> sorted unique page numbers */
  const postings = new Map();
  let termCount = 0;

  function addPage(n, text) {
    if (pages.has(n)) removePage(n);
    const terms = new Map();
    let len = 0;
    for (const term of tokenize(text)) {
      if (term.length > LIMITS.maxIndexedTokenLength) continue;
      terms.set(term, (terms.get(term) || 0) + 1);
      len += 1;
    }
    pages.set(n, { len, terms });
    for (const term of terms.keys()) {
      let list = postings.get(term);
      if (!list) {
        list = [];
        postings.set(term, list);
        termCount += 1;
      }
      if (list[list.length - 1] !== n) list.push(n);
    }
  }

  function removePage(n) {
    const entry = pages.get(n);
    if (!entry) return;
    for (const term of entry.terms.keys()) {
      const list = postings.get(term);
      if (!list) continue;
      const at = list.indexOf(n);
      if (at >= 0) list.splice(at, 1);
      if (!list.length) {
        postings.delete(term);
        termCount -= 1;
      }
    }
    pages.delete(n);
  }

  const hasPage = (n) => pages.has(n);
  const pageNumbers = () => [...pages.keys()].sort((a, b) => a - b);

  /**
   * Rank pages for a query.
   *
   * The formula is BM25's shape without its length normalisation constant: term
   * frequency saturates (`tf / (tf + 1.2)`), rarity is rewarded, and a page that
   * matched every query term gets a small bonus so an AND-like hit outranks a
   * page that repeats one term ten times. Numbers were not tuned on a corpus
   * because this index has no ground truth — it is an ordering, and the reader
   * verifies the actual text of each hit before showing it.
   */
  function search(query, { limit = 60, pageScope = null } = {}) {
    const tokens = [...new Set(queryTokens(query))];
    if (!tokens.length || !pages.size) return [];
    const N = pages.size;
    const scores = new Map(); // page -> { score, matched }

    for (const term of tokens) {
      const list = postings.get(term);
      if (!list || !list.length) continue;
      const idf = Math.log(1 + N / (1 + list.length));
      for (const n of list) {
        if (pageScope != null && n !== pageScope) continue;
        const entry = pages.get(n);
        if (!entry) continue;
        const tf = entry.terms.get(term) || 0;
        const add = idf * (tf / (tf + 1.2));
        const prev = scores.get(n) || { score: 0, matched: 0 };
        scores.set(n, { score: prev.score + add, matched: prev.matched + 1 });
      }
    }

    const total = tokens.length;
    const out = [];
    for (const [page, entry] of scores) {
      const coverage = entry.matched / total;
      out.push({ page, score: entry.score * (0.7 + 0.6 * coverage), matched: entry.matched });
    }
    out.sort((a, b) => b.score - a.score || a.page - b.page);
    return out.slice(0, Math.max(1, limit));
  }

  /** Pages containing a token, for a word lookup that does not need ranking. */
  function pagesWith(term) {
    const list = postings.get(stem(fold(term)));
    return list ? list.slice() : [];
  }

  function stats() {
    let tokens = 0;
    for (const entry of pages.values()) tokens += entry.len;
    return { pages: pages.size, terms: termCount, tokens };
  }

  function serialize() {
    const p = {};
    for (const [term, list] of postings) p[term] = list;
    return {
      docId,
      pageCount: pages.size,
      pages: [...pages.entries()].map(([n, e]) => [n, e.len]),
      postings: p
    };
  }

  function load(data) {
    if (!data || !Array.isArray(data.pages) || !data.postings) return false;
    pages.clear();
    postings.clear();
    termCount = 0;
    for (const [n, len] of data.pages) pages.set(Number(n), { len: Number(len) || 0, terms: new Map() });
    for (const [term, list] of Object.entries(data.postings)) {
      if (!Array.isArray(list) || !list.length) continue;
      postings.set(term, list.map(Number));
      termCount += 1;
      for (const n of list) {
        const entry = pages.get(Number(n));
        if (entry) entry.terms.set(term, 1);
      }
    }
    return true;
  }

  return { addPage, removePage, hasPage, pageNumbers, search, pagesWith, stats, serialize, load, get docId() { return docId; } };
}

module.exports = { createSearchIndex, tokenize, queryTokens, fold, stem, STOPWORDS };
