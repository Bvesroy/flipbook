'use strict';

/**
 * FDE discovery evaluation runner.
 *
 * Loads the curated fixtures from cases.json, builds deterministic rankers on
 * top of the REAL main/discovery-unified ranking / query / semantic / graph
 * modules (read-only), scores them with ./harness.js, and writes report.json.
 *
 * Run: node benchmarks/discovery/evals/run.js
 * No dependencies beyond node: built-ins and the repository's own pure modules.
 */

const fs = require('node:fs');
const path = require('node:path');

const ranking = require('../../../main/discovery-unified/ranking');
const rrfModule = require('../../../main/discovery-unified/ranking/rrf');
const { expandQuery } = require('../../../main/discovery-unified/query/expansion');
const { localVector } = require('../../../main/discovery-unified/semantic/embeddings');
const { cosineSimilarity, defaultTextOf } = require('../../../main/discovery-unified/semantic/similarity');
const { neighborhoodScores } = require('../../../main/discovery-unified/graph/retrieval');
const { runSuite, assertGate } = require('./harness');

const { tokenize, buildCorpusStats, bm25Score, hybridRank, DEFAULT_WEIGHTS } = ranking;
const { fuseRankings } = rrfModule;

const CASES_PATH = path.join(__dirname, 'cases.json');
const REPORT_PATH = path.join(__dirname, 'report.json');

/**
 * Fail-closed quality floors. These are honest regression floors derived from
 * the measured baseline run (see README.md); any breach fails the gate.
 */
const THRESHOLDS = Object.freeze({
  minPrecisionAtK: 0.30,
  minRecallAtK: 0.60,
  minMRR: 0.50,
  minNDCGAtK: 0.50,
  maxExcludedInTopK: 0,
  minCases: 12,
  maxErrors: 0
});

/** Full text as hybridRank sees it: description + injected raw text fields. */
function fullTextOf(doc) {
  const raw = doc && doc.raw && typeof doc.raw === 'object' ? doc.raw : {};
  return [doc && doc.description, raw.text, raw.fullText, raw.content]
    .filter((s) => typeof s === 'string').join(' ');
}

/** Text used for the local-hash semantic signal (same single embedder for both sides). */
function semanticTextOf(doc) {
  return [defaultTextOf(doc), fullTextOf(doc)].filter(Boolean).join(' ');
}

/** Deterministic token-level typo correction from the fixture map. */
function correctTypos(query, corrections) {
  const map = corrections && typeof corrections === 'object' ? corrections : {};
  return String(query).split(/(\s+)/).map((part) => {
    const replacement = map[part.toLowerCase()];
    return typeof replacement === 'string' ? replacement : part;
  }).join('');
}

/** Lexical BM25 list built with the real ranking primitives. */
function lexicalRanking(docs, expanded) {
  const tokenArrays = docs.map((doc) => tokenize(
    [semanticTextOf(doc)].join(' ')
  ));
  const stats = buildCorpusStats(tokenArrays);
  const qTokens = tokenize([expanded.text].concat(expanded.expanded).join(' '));
  const scored = docs.map((doc, i) => ({
    id: doc.id,
    score: bm25Score(qTokens, tokenArrays[i], {
      N: stats.N, df: stats.df, idf: stats.idf, avgDocLength: stats.avgDocLength
    })
  })).filter((entry) => entry.score > 0);
  scored.sort((a, b) => (b.score - a.score) ||
    (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
  return scored;
}

/** Semantic map built with the real local-hash embedder + cosine similarity. */
function semanticMap(docs, expanded) {
  const queryVector = localVector([expanded.text].concat(expanded.expanded).join(' '));
  const out = {};
  for (const doc of docs) out[doc.id] = cosineSimilarity(queryVector, localVector(semanticTextOf(doc)));
  return out;
}

/** Ordered id list from a {id: score} map, descending, id-tie-broken. */
function scoreMapToList(map) {
  return Object.keys(map)
    .filter((id) => Number.isFinite(map[id]) && map[id] > 0)
    .sort((a, b) => (map[b] - map[a]) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Build a sync ranker over the real FDE modules for one case.
 * `ranker(query, docs)` returns ordered {id, score} entries.
 */
function buildRanker(caseDef, fixture) {
  const kind = caseDef.ranker;
  const corrections = fixture.typoCorrections || {};
  const synonyms = fixture.expansionSynonyms || {};

  return function rank(query, docs) {
    const corrected = correctTypos(query, corrections);
    const expanded = expandQuery(corrected, { synonyms });
    const lexical = lexicalRanking(docs, expanded);
    const semantic = semanticMap(docs, expanded);
    const graph = caseDef.graphSeeds
      ? neighborhoodScores(caseDef.graphSeeds, fixture.graph || {}, { maxNodes: 500, maxDepth: 3 })
      : null;

    if (kind === 'bm25') return lexical;

    if (kind === 'rrf') {
      const fused = fuseRankings({
        lexical: lexical.map((entry) => entry.id),
        semantic: scoreMapToList(semantic),
        graph: graph ? scoreMapToList(graph) : []
      }, { k: 60 });
      return fused.map((entry) => ({ id: entry.id, score: entry.score }));
    }

    if (kind === 'hybrid') {
      const signals = {
        now: fixture.now || '2026-11-26T00:00:00Z',
        semantic,
        topN: docs.length,
        diversity: { enabled: false } // pure relevance order; no MMR perturbation in metrics
      };
      if (graph) signals.graph = graph;
      const ranked = hybridRank(docs, {
        text: expanded.text,
        expanded: expanded.expanded,
        kind: caseDef.kind || null
      }, DEFAULT_WEIGHTS, signals);
      // Zero-evidence cutoff: metadata-only scores (recency/citations/reliability)
      // are not a reason to return a document for a query with no textual signal.
      // hybridRank intentionally does not copy its internal `factors` map onto
      // results, so evidence is checked against the injected score maps.
      const hasEvidence = lexical.some((entry) => Number(entry.score) > 0.8)
        || Object.values(semantic).some((s) => Number(s) > 0.12)
        || Object.values(graph || {}).some((s) => Number(s) > 0.12);
      if (!hasEvidence) return [];
      return ranked.map((entry) => ({ id: entry.id, score: entry.score }));
    }

    throw new Error(`unknown ranker kind: ${String(kind)}`);
  };
}

function main() {
  const fixture = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8'));
  const documents = Array.isArray(fixture.documents) ? fixture.documents : [];
  const byId = new Map(documents.map((doc) => [doc.id, doc]));

  const unknownIds = [];
  for (const def of fixture.cases) {
    for (const id of (def.expectedIds || []).concat(def.excludedIds || [])) {
      if (!byId.has(id) && !unknownIds.includes(id)) unknownIds.push(id);
    }
  }

  const cases = fixture.cases.map((def) => {
    const docs = Array.isArray(def.docIds)
      ? def.docIds.map((id) => byId.get(id)).filter(Boolean)
      : documents;
    const ranker = buildRanker(def, fixture.fixtures || {});
    return {
      name: def.id,
      category: def.category,
      query: def.query,
      expectedIds: def.expectedIds || [],
      excludedIds: def.excludedIds || [],
      docs,
      ranker,
      rankerKind: def.ranker,
      k: Number.isFinite(Number(def.k)) ? Number(def.k)
        : (Number.isFinite(Number(fixture.k)) ? Number(fixture.k) : 10),
      rationale: def.rationale
    };
  });

  const report = runSuite(cases);
  report.fixtureIntegrity = {
    documentCount: documents.length,
    graphNodeCount: (fixture.fixtures.graph && fixture.fixtures.graph.nodes || []).length,
    unknownJudgementIds: unknownIds,
    modules: [
      'main/discovery-unified/ranking',
      'main/discovery-unified/ranking/rrf',
      'main/discovery-unified/query/expansion',
      'main/discovery-unified/semantic/embeddings',
      'main/discovery-unified/semantic/similarity',
      'main/discovery-unified/graph/retrieval'
    ]
  };

  const gate = assertGate(report, THRESHOLDS);
  report.gate = gate;
  fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const a = report.aggregate;
  console.log(`FDE discovery eval: ${a.caseCount} cases, ${a.scoredCaseCount} scored, ${a.negativeCaseCount} no-match, ${a.errorCount} errors`);
  console.log(`  mean precision@10 = ${a.meanPrecisionAtK}`);
  console.log(`  mean recall@10    = ${a.meanRecallAtK}`);
  console.log(`  mean MRR          = ${a.meanMRR}`);
  console.log(`  mean nDCG@10      = ${a.meanNDCGAtK}`);
  console.log(`  excluded in top10 = ${a.totalExcludedInTopK}`);
  for (const c of report.cases) {
    const pair = c.error ? `ERROR ${c.error}` :
      `P=${c.precisionAtK} R=${c.recallAtK} MRR=${c.mrr} nDCG=${c.ndcgAtK}`;
    console.log(`  ${c.name.padEnd(22)} ${c.rankerKind.padEnd(6)} ${pair}`);
  }
  console.log(`  gate: ${gate.pass ? 'PASS' : 'FAIL'} (${gate.violations.length} violations)`);
  if (!gate.pass) {
    for (const v of gate.violations) console.log(`    - ${v.scope}: ${v.metric} expected ${v.expected}, got ${v.actual}`);
  }
  console.log(`  report: ${path.relative(process.cwd(), REPORT_PATH)}`);
  process.exitCode = gate.pass ? 0 : 1;
}

main();
