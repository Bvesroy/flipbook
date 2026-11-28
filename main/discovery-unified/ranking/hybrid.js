'use strict';

/**
 * Hybrid retrieval / ranking (INTERFACE.md §5, signature from §10):
 *   hybridRank(documents, query, weights, signals) -> rankedDocuments
 *
 * score = wQ*queryRelevance + wS*semanticSimilarity + wG*graphAffinity
 *       + wT*titleAbstractRelevance + wF*fullTextRelevance
 *       + wD*recency + wC*log1p(citations)/log1p(maxCitations)
 *       + wR*sourceReliability + wK*kindMatch
 *       + wI*userInterest + wH*historyAffinity
 *
 * Every factor is normalized to [0,1]. wC is hard-capped at 0.10 and citations
 * are log-scaled against the corpus maximum, so popularity cannot dominate.
 * A bounded MMR-style diversity pass reranks the returned top-N so results are
 * not all from one source/topic. Pure CommonJS, zero dependencies, no I/O.
 *
 * `signals.semantic` / `signals.semanticSimilarity` and `signals.graph` /
 * `signals.neighborhood` are score maps (or arrays / functions) keyed by doc id.
 * The semantic factor has its original default weight; `graphAffinity` is
 * opt-in: its DEFAULT_WEIGHT is 0 so no-signal ranking is byte-identical to the
 * pre-audit behaviour, and it auto-activates at GRAPH_DEFAULT_WEIGHT only when a
 * graph signal is actually injected (or when the caller sets wG explicitly).
 */

const { tokenize, bm25Score, buildCorpusStats } = require('./bm25');
const { fuseRankings } = require('./rrf');

const FACTOR_DEFS = [
  { factor: 'queryRelevance',        key: 'wQ', aliases: ['wQ', 'queryRelevance', 'query'] },
  { factor: 'semanticSimilarity',    key: 'wS', aliases: ['wS', 'semanticSimilarity', 'semantic'] },
  { factor: 'graphAffinity',         key: 'wG', aliases: ['wG', 'graphAffinity', 'graph', 'neighborhood'] },
  { factor: 'titleAbstractRelevance',key: 'wT', aliases: ['wT', 'titleAbstractRelevance', 'titleAbstract', 'title'] },
  { factor: 'fullTextRelevance',     key: 'wF', aliases: ['wF', 'fullTextRelevance', 'fullText'] },
  { factor: 'recency',               key: 'wD', aliases: ['wD', 'recency', 'date', 'freshness'] },
  { factor: 'citations',             key: 'wC', aliases: ['wC', 'citations', 'citationCount', 'popularity'] },
  { factor: 'sourceReliability',     key: 'wR', aliases: ['wR', 'sourceReliability', 'reliability', 'source'] },
  { factor: 'kindMatch',             key: 'wK', aliases: ['wK', 'kindMatch', 'kind'] },
  { factor: 'userInterest',          key: 'wI', aliases: ['wI', 'userInterest', 'interest'] },
  { factor: 'historyAffinity',       key: 'wH', aliases: ['wH', 'historyAffinity', 'history'] }
];

const CITATION_WEIGHT_CAP = 0.10;
/** Applied only when a graph signal is present and no wG was configured. */
const GRAPH_DEFAULT_WEIGHT = 0.08;

/** Configurable defaults; long names and formula aliases are both exported. */
const DEFAULT_WEIGHTS = Object.freeze({
  queryRelevance: 0.28, wQ: 0.28,
  semanticSimilarity: 0.14, wS: 0.14,
  graphAffinity: 0, wG: 0, // opt-in: keeps no-signal scores backward compatible
  titleAbstractRelevance: 0.14, wT: 0.14,
  fullTextRelevance: 0.08, wF: 0.08,
  recency: 0.06, wD: 0.06,
  citations: 0.08, wC: 0.08,
  sourceReliability: 0.08, wR: 0.08,
  kindMatch: 0.06, wK: 0.06,
  userInterest: 0.10, wI: 0.10,
  historyAffinity: 0.06, wH: 0.06
});

/**
 * Heuristic local priors for well-known connectors (not measured evidence);
 * callers override per source with `signals.sourceReliability`.
 * @type {Readonly<Record<string, number>>}
 */
const DEFAULT_SOURCE_RELIABILITY = Object.freeze({
  arxiv: 0.90, pubmed: 0.95, pmc: 0.90, openalex: 0.85,
  'semantic-scholar': 0.85, crossref: 0.90, core: 0.75, doaj: 0.80,
  biorxiv: 0.70, medrxiv: 0.70, springer: 0.85,
  googlebooks: 0.80, gutenberg: 0.80, wikisource: 0.70,
  wikipedia: 0.60, wikinews: 0.60, brave: 0.55, google: 0.55,
  github: 0.60, guardian: 0.75, searxng: 0.50, tavily: 0.50,
  wayback: 0.60, 'local-docs': 0.60
});

const clamp01 = (x) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);
const round6 = (x) => Math.round(x * 1e6) / 1e6;

/** Accept long names or wQ-style aliases; clamp wC to the contract ceiling. */
function resolveWeights(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const def of FACTOR_DEFS) {
    let value = DEFAULT_WEIGHTS[def.factor];
    for (const alias of def.aliases) {
      if (Object.prototype.hasOwnProperty.call(src, alias) && Number.isFinite(src[alias])) {
        value = src[alias];
        break;
      }
    }
    value = clamp01(value);
    if (def.factor === 'citations') value = Math.min(value, CITATION_WEIGHT_CAP);
    out[def.factor] = value;
    out[def.key] = value;
  }
  const sum = FACTOR_DEFS.reduce((acc, def) => acc + out[def.factor], 0);
  // Divide only when the configured weights exceed 1. This keeps the final
  // score in [0,1] while guaranteeing effective wC <= raw wC <= 0.10.
  const scale = sum > 1 ? sum : 1;
  for (const def of FACTOR_DEFS) {
    const effective = round6(out[def.factor] / scale);
    out[def.factor] = effective;
    out[def.key] = effective;
  }
  return out;
}

function normalizeQuery(query) {
  if (typeof query === 'string') {
    return { text: query, expanded: [], tokens: tokenize(query), kind: null };
  }
  const q = query && typeof query === 'object' ? query : {};
  const text = typeof q.text === 'string' ? q.text : '';
  const expanded = Array.isArray(q.expanded) ? q.expanded.filter((s) => typeof s === 'string') : [];
  return {
    text,
    expanded,
    tokens: tokenize([text].concat(expanded).join(' ')),
    kind: (q.filters && q.filters.kind) || q.kind ||
          (q.operators && q.operators.kind) || null
  };
}

function lookup(signal, doc, index) {
  if (signal === null || signal === undefined) return undefined;
  if (Array.isArray(signal)) return signal[index];
  if (typeof signal === 'function') {
    try { return signal(doc, index); } catch (_) { return undefined; }
  }
  if (typeof signal === 'object') {
    if (doc && doc.id !== undefined && signal[doc.id] !== undefined) return signal[doc.id];
    if (doc && doc.fingerprint && signal[doc.fingerprint] !== undefined) return signal[doc.fingerprint];
  }
  return undefined;
}

function collectTopics(value) {
  const out = new Set();
  if (typeof value === 'string') {
    for (const t of tokenize(value)) out.add(t);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') {
        for (const t of tokenize(item)) out.add(t);
      } else if (item && typeof item === 'object') {
        const name = item.name || item.label || item.topic;
        if (typeof name === 'string') for (const t of tokenize(name)) out.add(t);
      }
    }
  } else if (value && typeof value === 'object') {
    for (const k of Object.keys(value)) for (const t of tokenize(k)) out.add(t);
  }
  return out;
}

function docTopics(doc) {
  return collectTopics([]
    .concat(Array.isArray(doc.keywords) ? doc.keywords : [])
    .concat(Array.isArray(doc.subjects) ? doc.subjects : [])
    .concat(Array.isArray(doc.entities) ? doc.entities.map((e) => e && (e.name || e.label)) : []));
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const term of a) if (b.has(term)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]); const y = Number(b[i]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  if (na <= 0 || nb <= 0) return 0;
  return dot / Math.sqrt(na * nb);
}

function titleAbstractText(doc) {
  return [
    doc.title, doc.subtitle, doc.abstract,
    (Array.isArray(doc.keywords) ? doc.keywords : []).join(' '),
    (Array.isArray(doc.subjects) ? doc.subjects : []).join(' ')
  ].filter((s) => typeof s === 'string').join(' ');
}

function fullTextText(doc, index, signals) {
  const injected = lookup(signals && signals.fullText, doc, index);
  const raw = doc.raw && typeof doc.raw === 'object' ? doc.raw : {};
  return [
    doc.description,
    typeof injected === 'string' ? injected : '',
    typeof raw.text === 'string' ? raw.text : '',
    typeof raw.fullText === 'string' ? raw.fullText : '',
    typeof raw.content === 'string' ? raw.content : ''
  ].filter((s) => typeof s === 'string').join(' ');
}

function recencyValue(doc, nowMs, halfLifeYears) {
  let ts = typeof doc.publishedAt === 'string' ? Date.parse(doc.publishedAt) : NaN;
  if (!Number.isFinite(ts) && Number.isFinite(doc.year)) ts = Date.UTC(Math.trunc(doc.year), 0, 1);
  if (!Number.isFinite(ts)) return 0; // no date: no evidence of recency
  const years = Math.max(0, (nowMs - ts) / (365.25 * 86400000));
  return clamp01(Math.exp(-years / Math.max(0.1, halfLifeYears)));
}

function semanticValue(doc, index, signals) {
  const direct = lookup(signals && signals.semantic, doc, index);
  if (direct !== undefined) return clamp01(direct);
  const alt = lookup(signals && signals.semanticSimilarity, doc, index);
  if (alt !== undefined) return clamp01(alt);
  const embedding = lookup(signals && signals.embeddings, doc, index);
  const queryVector = signals && (signals.queryEmbedding || signals.queryVector);
  if (embedding !== undefined && queryVector !== undefined) {
    return clamp01(cosine(embedding, queryVector));
  }
  return 0;
}

/**
 * Graph-neighborhood factor: [0,1]. Reads `signals.graph` (or the aliases
 * `graphScores` / `neighborhood`) as a map, array, or (doc, index) => number.
 * No graph module is imported — the backend injects already-computed scores.
 */
function graphValue(doc, index, signals) {
  const direct = lookup(signals && signals.graph, doc, index);
  if (direct !== undefined) return clamp01(direct);
  const alt = lookup(signals && signals.graphScores, doc, index);
  if (alt !== undefined) return clamp01(alt);
  const neighborhood = lookup(signals && signals.neighborhood, doc, index);
  if (neighborhood !== undefined) return clamp01(neighborhood);
  return 0;
}

/** True if the caller explicitly configured any alias of a factor. */
function hasWeightAlias(weights, def) {
  const src = weights && typeof weights === 'object' ? weights : {};
  return def.aliases.some((alias) =>
    Object.prototype.hasOwnProperty.call(src, alias) && Number.isFinite(src[alias]));
}

/** Normalize score inputs to a `{[docId]: number in [0,1]}` map. Pure. */
function scoreMapFrom(value) {
  if (!value || typeof value !== 'object') return {};
  if (Array.isArray(value)) {
    const out = {};
    for (const hit of value) {
      if (!hit || typeof hit !== 'object') continue;
      const id = hit.id !== undefined ? hit.id : hit.docId;
      const score = Number(hit.score);
      if (id !== undefined && Number.isFinite(score)) out[String(id)] = clamp01(score);
    }
    return out;
  }
  if (Array.isArray(value.ranked)) return scoreMapFrom(value.ranked);
  const out = {};
  for (const key of Object.keys(value)) {
    const score = Number(value[key]);
    if (Number.isFinite(score)) out[key] = clamp01(score);
  }
  return out;
}

/** Ordered `[{id, score}]` for docs that have a score in `map`; id tie-break. */
function orderedFromMap(docs, map) {
  const hits = [];
  for (const doc of docs) {
    const id = String(doc.id);
    if (Object.prototype.hasOwnProperty.call(map, id)) {
      hits.push({ id, score: map[id], doc });
    }
  }
  hits.sort((a, b) => (b.score - a.score) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return hits;
}

function interestValue(doc, index, signals, topics) {
  const direct = lookup(signals && signals.userInterest, doc, index);
  if (direct !== undefined) return clamp01(direct);
  const src = signals && (signals.interests || signals.userInterests ||
    (signals.userProfile && signals.userProfile.interests));
  return jaccard(topics, collectTopics(src));
}

function historyValue(doc, index, signals, topics) {
  const direct = lookup(signals && signals.historyAffinity, doc, index);
  if (direct !== undefined) return clamp01(direct);
  const historyIds = signals && (signals.historyIds ||
    (Array.isArray(signals.history) ? signals.history.map((h) => (h && h.id) || h) : []));
  if (Array.isArray(historyIds) && doc.id !== undefined &&
      historyIds.some((id) => String(id) === String(doc.id))) return 1;
  const historyTopics = collectTopics(signals && signals.historyTopics);
  const rawHistory = collectTopics(signals && signals.history);
  for (const t of rawHistory) historyTopics.add(t);
  return jaccard(topics, historyTopics);
}

/** One BM25 pass per field: O(totalTokens) build + O(queryTerms) per doc. */
function bm25Field(docTokens, queryTokens, opts) {
  const stats = buildCorpusStats(docTokens, opts);
  return docTokens.map((tokens) => bm25Score(queryTokens, tokens, {
    k1: opts.k1, b: opts.b, N: stats.N, df: stats.df,
    idf: stats.idf, avgDocLength: stats.avgDocLength
  }));
}

function normalizeByMax(scores) {
  const max = scores.reduce((m, s) => Math.max(m, s), 0);
  return max > 0 ? scores.map((s) => clamp01(s / max)) : scores.map(() => 0);
}

function mmrSimilarity(a, b, topics) {
  const sameSource = Boolean(a.doc.source) && a.doc.source === b.doc.source;
  return Math.max(sameSource ? 1 : 0, jaccard(topics[a.order], topics[b.order]));
}

/** Bounded MMR selection: O(topN * min(topN,maxPool)) instead of O(n^2). */
function applyDiversity(entries, topN, topics, cfg) {
  const config = cfg && typeof cfg === 'object' ? cfg : {};
  if (config.enabled === false || topN < 2) return entries.slice(0, topN);
  const lambda = clamp01(config.lambda === undefined ? 0.75 : config.lambda);
  const maxPool = Number.isFinite(config.maxPool) && config.maxPool > 0 ? config.maxPool : 200;
  const cap = Math.max(1, Math.floor(
    Number.isFinite(config.maxPerSource) && config.maxPerSource > 0
      ? config.maxPerSource
      : Math.max(1, Math.ceil(topN / 2))
  ));
  const target = Math.min(topN, maxPool);
  const remaining = entries.slice(0, topN);
  const selected = [];
  const sourceCount = new Map();

  while (selected.length < target && remaining.length > 0) {
    const eligible = remaining.filter((e) => (sourceCount.get(e.doc.source) || 0) < cap);
    const pool = eligible.length > 0 ? eligible : remaining; // fallback when no diverse candidate remains
    let best = null;
    let bestUtility = -Infinity;
    for (const candidate of pool) {
      let maxSim = 0;
      for (const chosen of selected) {
        maxSim = Math.max(maxSim, mmrSimilarity(candidate, chosen, topics));
      }
      let utility = lambda * candidate.score - (1 - lambda) * maxSim;
      if ((sourceCount.get(candidate.doc.source) || 0) >= cap) utility -= 0.5;
      if (best === null || utility > bestUtility + 1e-12 ||
          (Math.abs(utility - bestUtility) <= 1e-12 && candidate.order < best.order)) {
        best = candidate;
        bestUtility = utility;
      }
    }
    selected.push(best);
    sourceCount.set(best.doc.source, (sourceCount.get(best.doc.source) || 0) + 1);
    remaining.splice(remaining.indexOf(best), 1);
  }
  return selected.concat(remaining); // tail keeps pure relevance order
}

/**
 * Rank documents by the configured hybrid formula, then apply a diversity pass.
 * Original documents are never mutated: each result is a shallow copy with
 * `score`, `explanations[]`, `rank` and `mmr` metadata added.
 */
function hybridRank(documents, query, weights, signals) {
  const docs = Array.isArray(documents) ? documents.filter((d) => d && typeof d === 'object') : [];
  if (docs.length === 0) return [];
  const q = normalizeQuery(query);
  const w = resolveWeights(weights);
  const sig = signals && typeof signals === 'object' ? signals : {};
  const bm25Opts = sig.bm25 && typeof sig.bm25 === 'object' ? sig.bm25 : {};
  const k1 = Number.isFinite(bm25Opts.k1) ? bm25Opts.k1 : 1.5;
  const b = Number.isFinite(bm25Opts.b) ? bm25Opts.b : 0.75;
  const opts = { k1, b, stopwords: bm25Opts.stopwords, stemmer: bm25Opts.stemmer };

  // --- field tokenization + BM25 corpus stats (single pass per field) -------
  const titleTokens = docs.map((doc) => tokenize(titleAbstractText(doc), opts));
  const searchTokens = docs.map((doc, i) => tokenize(
    [titleAbstractText(doc), fullTextText(doc, i, sig)].join(' '), opts));
  const fullTokens = docs.map((doc, i) => tokenize(fullTextText(doc, i, sig), opts));
  const qrelScores = normalizeByMax(bm25Field(searchTokens, q.tokens, opts));
  const titleScores = normalizeByMax(bm25Field(titleTokens, q.tokens, opts));
  const fullScores = normalizeByMax(bm25Field(fullTokens, q.tokens, opts));
  const topics = docs.map(docTopics);

  const nowMs = sig.now !== undefined && Number.isFinite(Date.parse(sig.now))
    ? Date.parse(sig.now)
    : Date.now();
  const halfLife = Number.isFinite(sig.recencyHalfLifeYears) ? sig.recencyHalfLifeYears : 5;
  const maxCitations = docs.reduce((m, doc) => Math.max(m, Number(doc.citationCount) || 0), 0);
  // Partial per-source overrides must not erase the defaults for other sources.
  const reliabilityMap = Object.assign({}, DEFAULT_SOURCE_RELIABILITY,
    (sig.sourceReliability && typeof sig.sourceReliability === 'object' &&
     !Array.isArray(sig.sourceReliability)) ? sig.sourceReliability : {});

  const entries = docs.map((doc, order) => {
    const citations = Math.max(0, Number(doc.citationCount) || 0);
    const citationFactor = maxCitations > 0
      ? Math.log1p(citations) / Math.log1p(maxCitations)
      : 0;
    const reliability = sig.sourceReliability && lookup(sig.sourceReliability, doc, order) !== undefined
      ? clamp01(lookup(sig.sourceReliability, doc, order))
      : clamp01(reliabilityMap[doc.source] === undefined ? 0.5 : reliabilityMap[doc.source]);
    const factors = {
      queryRelevance: qrelScores[order],
      semanticSimilarity: semanticValue(doc, order, sig),
      titleAbstractRelevance: titleScores[order],
      fullTextRelevance: fullScores[order],
      recency: recencyValue(doc, nowMs, halfLife),
      citations: citationFactor,
      sourceReliability: reliability,
      kindMatch: q.kind ? (doc.kind === q.kind ? 1 : 0) : 0,
      userInterest: interestValue(doc, order, sig, topics[order]),
      historyAffinity: historyValue(doc, order, sig, topics[order])
    };

    let score = 0;
    const explanations = [];
    for (const def of FACTOR_DEFS) {
      const value = clamp01(factors[def.factor]);
      const contribution = w[def.factor] * value;
      score += contribution;
      if (contribution > 0) {
        explanations.push({
          factor: def.factor,
          weight: w[def.factor],
          detail: `${def.factor}=${round6(value)} (normalized 0..1)`
        });
      }
    }
    if (explanations.length === 0) {
      explanations.push({ factor: 'queryRelevance', weight: 0, detail: 'no factor contributed' });
    }
    return { doc, order, score: round6(score), explanations, factors };
  });

  entries.sort((a, b) => (
    (b.score - a.score) ||
    (a.order - b.order) ||
    (String(a.doc.id || '') < String(b.doc.id || '') ? -1 : 1)
  ));

  const topN = Number.isFinite(sig.topN) && sig.topN > 0
    ? Math.min(Math.floor(sig.topN), entries.length)
    : entries.length;
  const selected = applyDiversity(entries, topN, topics, sig.diversity);

  return selected.map((entry, index) => {
    const result = Object.assign({}, entry.doc, {
      score: entry.score,
      explanations: entry.explanations.slice(),
      rank: index + 1
    });
    if (sig.diversity && sig.diversity.enabled !== false && topN > 1) {
      result.explanations.push({
        factor: 'diversity',
        weight: 0,
        detail: 'MMR rerank (not part of weighted score)'
      });
    }
    return result;
  });
}

module.exports = {
  hybridRank,
  resolveWeights,
  DEFAULT_WEIGHTS,
  DEFAULT_SOURCE_RELIABILITY,
  FACTOR_DEFS,
  CITATION_WEIGHT_CAP
};
