/* ============================================================================
   SemanticSearchEngine: the hybrid retrieval half of the assistant.

   Three signals, deliberately kept separate so their contributions can be
   inspected rather than blended into an unarguable number:

     keyword   BM25 over the document's chunks. Exact terminology, names,
               numbers and section titles land here, and it needs no model.
     vector    cosine similarity against chunk embeddings, when an embedding
               model is configured and the document was indexed with it. This is
               what lets "how does it learn?" find a paragraph about "training
               adjusts the weights".
     phrase    a raw normalized substring hit. Cheap, and it is the signal that
               makes a quoted search exact.

   The fused score is `weights.keyword * keyword + weights.vector * vector`, each
   normalized against the best candidate for that signal so the weights mean what
   they say. When no embeddings exist the vector weight is dropped and the search
   reports `mode: 'keyword'`, so the UI can be honest about which one ran.
   ========================================================================== */

const { LIMITS } = require('./contracts');
const { STOPWORDS, normalizeSpace } = require('./geometry');

const DEFAULT_WEIGHTS = { keyword: 0.55, vector: 0.45 };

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
  // Derivational suffixes, so a question worded with one part of speech still
  // reaches the same passage as the paper's. Without this "approximate" and
  // "approximately" never match "approximation", and a question about a paper's
  // approximation retrieves whichever page repeats the adverb instead.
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
    if (raw.length < 2) continue;
    if (STOPWORDS.has(raw)) continue;
    if (/^\d+$/.test(raw) && raw.length < 2) continue;
    out.push(stem(raw));
  }
  return out;
}

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function createSearchEngine({ k1 = 1.2, b = 0.75, weights = DEFAULT_WEIGHTS } = {}) {
  // A caller may override only one signal; the other keeps its default rather
  // than turning the fused score into NaN.
  const mergedWeights = {
    keyword: Number.isFinite(weights && weights.keyword) ? weights.keyword : DEFAULT_WEIGHTS.keyword,
    vector: Number.isFinite(weights && weights.vector) ? weights.vector : DEFAULT_WEIGHTS.vector
  };
  // Term statistics are derived once per index and cached beside it, not inside
  // the serialized document.
  const statsCache = new WeakMap();

  function statsFor(index) {
    const cached = statsCache.get(index);
    if (cached) return cached;
    const chunks = index.chunks || [];
    const df = new Map();
    const tfs = [];
    let totalLen = 0;
    for (const chunk of chunks) {
      const terms = tokenize(`${chunk.section ? `${chunk.section} ` : ''}${chunk.text}`);
      totalLen += terms.length;
      const tf = new Map();
      for (const term of terms) tf.set(term, (tf.get(term) || 0) + 1);
      tfs.push(tf);
      for (const term of tf.keys()) df.set(term, (df.get(term) || 0) + 1);
    }
    const stats = {
      df,
      tfs,
      avgdl: chunks.length ? totalLen / chunks.length : 0,
      n: chunks.length,
      folded: chunks.map((c) => fold(normalizeSpace(c.text)))
    };
    statsCache.set(index, stats);
    return stats;
  }

  /**
   * Score every chunk against a query.
   *
   * @returns {{hits: Array<{chunk:Object, score:number, parts:Object}>, mode:string, terms:string[]}}
   */
  function search(index, query, {
    topK = LIMITS.defaultTopK,
    pageFilter = null,
    pageBoost = null,
    sectionFilter = null,
    queryVector = null
  } = {}) {
    const chunks = index && index.chunks ? index.chunks : [];
    if (!chunks.length) return { hits: [], mode: 'none', terms: [] };
    const stats = statsFor(index);
    const terms = tokenize(query);
    const phrase = fold(normalizeSpace(query));
    const hasVectors = !!(queryVector && chunks.some((c) => Array.isArray(c.vec) && c.vec.length));

    const rawKeyword = [];
    const rawVector = [];
    const rawPhrase = [];

    chunks.forEach((chunk, i) => {
      const tf = stats.tfs[i];
      let score = 0;
      for (const term of terms) {
        const f = tf.get(term) || 0;
        if (!f) continue;
        const df = stats.df.get(term) || 0;
        const idf = Math.log(1 + (stats.n - df + 0.5) / (df + 0.5));
        const dl = [...tf.values()].reduce((n, v) => n + v, 0);
        const denom = f + k1 * (1 - b + (b * dl) / (stats.avgdl || 1));
        score += idf * ((f * (k1 + 1)) / denom);
      }
      rawKeyword[i] = score;
      rawVector[i] = hasVectors && Array.isArray(chunk.vec) ? cosine(queryVector, chunk.vec) : 0;
      // A phrase hit is a strong signal, and it is what makes a quoted search
      // behave like one.
      rawPhrase[i] = phrase.length >= 3 && stats.folded[i].includes(phrase) ? 1 : 0;
    });

    const maxKeyword = rawKeyword.reduce((m, v) => (v > m ? v : m), 0);
    const maxVector = rawVector.reduce((m, v) => (v > m ? v : m), 0);

    const hits = [];
    chunks.forEach((chunk, i) => {
      let score =
        (maxKeyword > 0 ? (rawKeyword[i] / maxKeyword) * mergedWeights.keyword : 0) +
        (maxVector > 0 ? (rawVector[i] / maxVector) * mergedWeights.vector : 0) +
        rawPhrase[i] * 0.35;

      if (pageFilter) {
        const inRange = chunk.pageStart <= pageFilter.to && chunk.pageEnd >= pageFilter.from;
        if (!inRange) return;
        // Inside a page scope, a chunk that starts on the page beats one that
        // merely reaches it.
        if (chunk.pageStart === pageFilter.from) score += 0.15;
      }
      if (sectionFilter && chunk.section) {
        const wanted = sectionFilter.toLowerCase();
        const have = chunk.section.toLowerCase();
        if (have === wanted) score += 0.4;
        else if (have.includes(wanted) || wanted.includes(have)) score += 0.2;
      }
      if (pageBoost && pageBoost.length) {
        const near = pageBoost.some((p) => Math.abs(p - chunk.pageStart) <= 2 || Math.abs(p - chunk.pageEnd) <= 2);
        if (near) score += 0.12;
      }
      if (score <= 0) return;
      hits.push({
        chunk,
        score,
        parts: { keyword: rawKeyword[i], vector: rawVector[i], phrase: rawPhrase[i] }
      });
    });

    hits.sort((a, b2) => b2.score - a.score);
    // Diversity: a page that is very on-topic otherwise fills the whole result
    // set, and every citation then points at one page.
    const perPage = new Map();
    const capped = [];
    for (const hit of hits) {
      const key = hit.chunk.pageStart;
      const used = perPage.get(key) || 0;
      if (used >= LIMITS.maxChunksPerPage) continue;
      perPage.set(key, used + 1);
      capped.push(hit);
      if (capped.length >= Math.max(topK, 1)) break;
    }

    return {
      hits: capped,
      mode: hasVectors ? 'hybrid' : 'keyword',
      terms
    };
  }

  return { search, tokenize, stem, statsFor };
}

module.exports = { createSearchEngine, tokenize, stem, cosine, DEFAULT_WEIGHTS };
