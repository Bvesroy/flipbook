#!/usr/bin/env node
'use strict';

/**
 * Unified discovery performance benchmark — plain Node, no Electron, no deps.
 *
 *   node benchmarks/discovery/perf/bench.js
 *
 * Everything written to results.json is measured in THIS process on THIS
 * machine. Inputs come from a seeded RNG so successive runs are comparable;
 * no baseline, speedup or browser-frame number is inferred from these results.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const profile = require('../../../main/discovery-unified/perf/profile');
const algorithms = require('../../../main/discovery-unified/graph/algorithms');
const bm25 = require('../../../main/discovery-unified/ranking/bm25');

const DOC_COUNT = 5000;
const NODE_COUNT = 5000;
const EDGE_COUNT = 12000;
const ITERATIONS = 3;
const WARMUP = 1;
const OUT = path.join(__dirname, 'results.json');

const SUBJECTS = [
  { title: 'Advanced Telescope Engineering', words: ['telescope', 'optics', 'astronomy', 'galaxies', 'lenses'] },
  { title: 'Introduction to Astronomy', words: ['astronomy', 'night', 'sky', 'stars', 'planets'] },
  { title: 'Italian Cooking', words: ['pasta', 'sauces', 'cooking', 'food', 'kitchen'] },
  { title: 'Clinical Haematology', words: ['blood', 'marrow', 'clinical', 'patient', 'diagnosis'] },
  { title: 'Constitutional Law', words: ['constitution', 'court', 'law', 'cases', 'rights'] },
  { title: 'Machine Learning Systems', words: ['machine', 'learning', 'models', 'training', 'serving'] },
  { title: 'Glaciers and Climate', words: ['glaciers', 'climate', 'ice', 'sea', 'level'] },
  { title: 'Renaissance Painting', words: ['renaissance', 'painting', 'colour', 'light', 'art'] },
  { title: 'Statistical Inference', words: ['statistics', 'inference', 'estimation', 'testing', 'samples'] },
  { title: 'Structural Engineering', words: ['structural', 'engineering', 'loads', 'beams', 'frames'] }
];
const FILLER = ('the of and to in a is that for it as with on be by this are from or an at not which but '
  + 'page chapter section figure table note reader library volume edition press journal review').split(' ');
const QUERIES = [
  'telescope optics galaxies',
  'blood marrow clinical',
  'renaissance painting colour',
  'machine learning models'
];

function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round(n, digits = 3) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** Run a stage and capture a JSON-safe summary of its last real output. */
function stage(label, fn, summarize) {
  let latest;
  const stats = profile.bench(label, () => { latest = fn(); return latest; }, {
    iterations: ITERATIONS,
    warmup: WARMUP
  });
  return { label, ms: stats, output: summarize ? summarize(latest) : null };
}

function makeDocs(n) {
  const random = rng(0x5eedb001);
  const docs = [];
  for (let i = 0; i < n; i += 1) {
    const subject = SUBJECTS[i % SUBJECTS.length];
    const words = [];
    for (let j = 0; j < 96; j += 1) {
      words.push(j % 8 === 0
        ? subject.words[Math.floor(random() * subject.words.length)]
        : FILLER[Math.floor(random() * FILLER.length)]);
    }
    docs.push({ id: `doc:${i}`, text: `${subject.title}. ${words.join(' ')}.` });
  }
  return docs;
}

function rankAll(queryTokens, tokenArrays, corpus) {
  const results = [];
  for (let i = 0; i < tokenArrays.length; i += 1) {
    const tokens = tokenArrays[i];
    const score = bm25.bm25Score(queryTokens, tokens, {
      N: corpus.N,
      df: corpus.df,
      idf: corpus.idf,
      avgDocLength: corpus.avgDocLength,
      docLength: tokens.length
    });
    results.push({ id: `doc:${i}`, score });
  }
  results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return results;
}

function main() {
  const docs = makeDocs(DOC_COUNT);
  const queryTokens = QUERIES.map((q) => bm25.tokenize(q));

  const corpusTokens = docs.map((d) => bm25.tokenize(d.text));
  const corpus = bm25.buildCorpusStats(corpusTokens);
  const tokenStats = stage('bm25.tokenize corpus', () => docs.map((d) => bm25.tokenize(d.text)),
    (arrays) => ({ documents: arrays.length, tokens: arrays.reduce((sum, a) => sum + a.length, 0) }));
  const statsStage = stage('bm25.buildCorpusStats', () => bm25.buildCorpusStats(corpusTokens),
    (c) => ({ documents: c.N, uniqueTerms: Object.keys(c.df).length, avgDocLength: round(c.avgDocLength, 3) }));
  const ranked = stage('bm25.rank all docs (4 queries)',
    () => QUERIES.map((q, i) => rankAll(queryTokens[i], corpusTokens, corpus)),
    (rows) => ({
      queries: rows.length,
      topHits: rows.map((row, i) => ({ query: QUERIES[i], id: row[0] && row[0].id, score: row[0] ? round(row[0].score, 4) : null }))
    }));

  const graph = profile.makeSyntheticGraph(NODE_COUNT, EDGE_COUNT);
  const index = algorithms.buildIndex(graph);
  const startId = graph.nodes[0].id;
  const goalId = graph.nodes[graph.nodes.length - 1].id;
  const pairId = graph.nodes[1].id;

  const graphStages = [
    stage('graph.buildIndex', () => algorithms.buildIndex(graph),
      (ix) => ({ nodes: ix.nodeIds.length, edges: graph.edges.length })),
    stage('graph.bfs (viewport bound)', () => algorithms.bfs(graph, startId, { index, maxNodes: NODE_COUNT }),
      (r) => ({ visited: r.order.length, maxDistance: r.distance ? Math.max(...Object.values(r.distance)) : 0, truncated: r.truncated })),
    stage('graph.dfs', () => algorithms.dfs(graph, startId, { index, maxNodes: NODE_COUNT }),
      (r) => ({ visited: r.order.length, truncated: r.truncated })),
    stage('graph.pagerank (6 iterations)', () => algorithms.pagerank(graph, { index, iterations: 6 }),
      (r) => ({ scoredNodes: Object.keys(r).length, topScore: Math.max(...Object.values(r)) })),
    stage('graph.louvainCommunities (4 passes)', () => algorithms.louvainCommunities(graph, { index, maxPasses: 4 }),
      (r) => ({ groups: r.groups.length, modularity: r.modularity, levels: r.levels })),
    stage('graph.betweennessCentrality (80 nodes)', () => algorithms.betweennessCentrality(graph, { index, maxNodes: 80 }),
      (r) => ({ scoredNodes: Object.keys(r).length, topScore: Math.max(...Object.values(r)) })),
    stage('graph.shortestPath', () => algorithms.shortestPath(graph, startId, goalId, { index, maxNodes: NODE_COUNT }),
      (r) => ({ length: r ? r.length : null })),
    stage('graph.jaccardSimilarity', () => algorithms.jaccardSimilarity(graph, startId, pairId, { index }),
      (r) => ({ score: r })),
    stage('graph.nodeSimilarity (4000 pairs)', () => algorithms.nodeSimilarity(graph, { index, maxPairs: 4000, topK: 10 }),
      (r) => ({ results: r.length, topScore: r.length ? r[0].score : null })),
    stage('graph.linkPrediction (4000 pairs)', () => algorithms.linkPrediction(graph, { index, maxPairs: 4000, topK: 10 }),
      (r) => ({ candidates: r.length, topScore: r.length ? r[0].score : null }))
  ];

  const report = {
    generatedAt: new Date().toISOString(),
    runner: 'node (no Electron), seeded synthetic inputs',
    machine: {
      cpu: os.cpus()[0].model.trim(),
      cores: os.cpus().length,
      ramBytes: os.totalmem(),
      platform: `${os.platform()} ${os.release()}`,
      node: process.versions.node
    },
    method: {
      iterations: ITERATIONS,
      warmup: WARMUP,
      percentiles: 'nearest-rank over measured milliseconds',
      claim: 'measured in this run only; no speedup or extrapolation'
    },
    inputs: {
      documents: DOC_COUNT,
      graphNodes: graph.nodes.length,
      graphEdges: graph.edges.length,
      queries: QUERIES
    },
    bm25: {
      stages: [tokenStats, statsStage, ranked],
      corpus: { documents: corpus.N, uniqueTerms: Object.keys(corpus.df).length, avgDocLength: round(corpus.avgDocLength, 3) }
    },
    graph: { stages: graphStages },
    projection: profile.simulateGraphLoad(NODE_COUNT, EDGE_COUNT, 0.8)
  };

  fs.writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);

  const print = (s) => {
    const m = s.ms;
    process.stdout.write(`  ${s.label.padEnd(38)} p50 ${String(m.p50).padStart(8)} ms  p95 ${String(m.p95).padStart(8)} ms  max ${String(m.max).padStart(8)} ms\n`);
  };
  process.stdout.write(`BM25 over ${DOC_COUNT.toLocaleString()} docs\n`);
  report.bm25.stages.forEach(print);
  process.stdout.write(`\nGraph with ${graph.nodes.length.toLocaleString()} nodes / ${graph.edges.length.toLocaleString()} edges\n`);
  graphStages.forEach(print);
  process.stdout.write(`\nProjection (counts only, 80% culled): ${report.projection.viewport.visibleNodes} visible nodes, ${report.projection.viewport.visibleEdges} visible edges, ${report.projection.progressive.batches} batches\n`);
  process.stdout.write(`Wrote ${OUT}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`benchmark failed: ${error.stack || error.message}\n`);
  process.exit(1);
}
