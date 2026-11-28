'use strict';

/**
 * Deterministic, injectable profiling helpers for the unified discovery graph.
 *
 * Design rules:
 *  - `measure` and `bench` never read a clock unless they are allowed to; the
 *    caller can inject `now` (milliseconds) to make every number reproducible.
 *  - No I/O, no Electron, no timers, no global state mutation.
 *  - `simulateGraphLoad` reports COUNTS and REAL algorithm outputs. It does not
 *    manufacture timings: a projection is not a measurement.
 *
 * The graph algorithms are imported read-only from `../graph/algorithms.js` so a
 * projection and a real benchmark exercise the same code paths.
 */

const algorithms = require('../graph/algorithms');

const MAX_NODES = 20000;
const MAX_EDGES = 200000;
const DEFAULT_ITERATIONS = 5;
const DEFAULT_WARMUP = 1;

function defaultNow() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
}

function clamp(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function round6(n) {
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : n;
}

/**
 * One timed call. `now` must return a finite number of milliseconds; with an
 * injected clock the result depends only on that clock and `fn`'s return value.
 * Warmup inside `bench` calls `fn` directly (no clock reads) — `measure` always
 * consumes exactly two clock ticks, one before and one after `fn`.
 */
function measure(fn, now) {
  if (typeof fn !== 'function') throw new TypeError('measure: fn must be a function');
  const tick = now === undefined ? defaultNow : now;
  if (typeof tick !== 'function') throw new TypeError('measure: now must be a function');
  const start = Number(tick());
  const value = fn();
  const end = Number(tick());
  const ms = end - start;
  if (!Number.isFinite(ms)) throw new TypeError('measure: now() must return finite milliseconds');
  return { ms, value };
}

/** Nearest-rank percentiles over finite samples. */
function stats(samples) {
  const clean = Array.isArray(samples) ? samples.filter((n) => Number.isFinite(n)).sort((a, b) => a - b) : [];
  if (!clean.length) {
    return { n: 0, min: null, p50: null, p95: null, max: null, mean: null };
  }
  const at = (p) => clean[Math.min(clean.length - 1, Math.max(0, Math.ceil((p / 100) * clean.length) - 1))];
  return {
    n: clean.length,
    min: round6(clean[0]),
    p50: round6(at(50)),
    p95: round6(at(95)),
    max: round6(clean[clean.length - 1]),
    mean: round6(clean.reduce((a, b) => a + b, 0) / clean.length)
  };
}

/**
 * Repeat `fn`, discarding `warmup` untimed calls, and return p50/p95/max (plus
 * min/mean/samples). Options: `{ iterations = 5, warmup = 1, now }`.
 */
function bench(label, fn, options) {
  if (typeof fn !== 'function') throw new TypeError('bench: fn must be a function');
  const o = options && typeof options === 'object' ? options : {};
  const iterations = clampInt(o.iterations, DEFAULT_ITERATIONS, 1, 100000);
  const warmup = clampInt(o.warmup, DEFAULT_WARMUP, 0, 100000);
  const tick = o.now === undefined ? defaultNow : o.now;
  if (typeof tick !== 'function') throw new TypeError('bench: options.now must be a function');
  for (let i = 0; i < warmup; i += 1) fn();
  const samples = [];
  for (let i = 0; i < iterations; i += 1) samples.push(measure(fn, tick).ms);
  return {
    label: String(label),
    iterations,
    warmup,
    ...stats(samples),
    samples: samples.map(round6)
  };
}

/** Small seeded RNG (mulberry32) so generated inputs are identical on reruns. */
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

/**
 * Deterministic `{nodes, edges}` in the INTERFACE.md §6 wire shape.
 * Counts are clamped for safety; `requested` vs `actual` stays visible to the
 * caller so a clamp can never be mistaken for the requested workload.
 */
function makeSyntheticGraph(nodeCount, edgeCount) {
  const n = clampInt(nodeCount, 5000, 1, MAX_NODES);
  const wanted = clampInt(edgeCount, 12000, 0, MAX_EDGES);
  const random = rng((0x5eed5eed ^ Math.imul(n, 7919) ^ Math.imul(wanted, 104729)) >>> 0);
  const nodes = [];
  for (let i = 0; i < n; i += 1) {
    nodes.push({ id: `n:${String(i).padStart(6, '0')}`, kind: 'topic', label: `Node ${i}` });
  }
  const edges = [];
  const seen = new Set();
  // Undirected dedupe: the algorithms treat these edges as undirected where it
  // matters, and one pair must not be counted twice.
  for (let attempt = 0; attempt < wanted * 4 && edges.length < wanted; attempt += 1) {
    const a = attempt % n;
    const span = n > 1 ? 1 + Math.floor(random() * (n - 1)) : 0;
    const b = (a + span) % n;
    if (a === b) continue;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${lo}\u0000${hi}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      id: `e:${lo}-${hi}`,
      source: nodes[a].id,
      target: nodes[b].id,
      type: 'related',
      weight: Number((0.25 + random() * 0.75).toFixed(4)),
      evidence: 'synthetic:seeded-rng'
    });
  }
  return { nodes, edges, requested: { nodeCount: n, edgeCount: wanted } };
}

/**
 * Project viewport work for a large graph using the REAL algorithms on a
 * deterministic synthetic graph. Returns counts and algorithm outputs only —
 * no duration is inferred or extrapolated.
 *
 * @param {number} nodeCount number of graph nodes to model
 * @param {number} edgeCount number of graph edges to model
 * @param {number} cullRatio fraction of nodes assumed outside the viewport (0..1)
 * @param {object} [options] { batchSize = 250, sampleNodes = 300, maxPairs = 4000, iterations = 4 }
 */
function simulateGraphLoad(nodeCount, edgeCount, cullRatio, options) {
  const o = options && typeof options === 'object' ? options : {};
  const requestedCount = Number(nodeCount);
  const requestedEdges = Number(edgeCount);
  const requestedCull = Number(cullRatio);
  const graph = makeSyntheticGraph(requestedCount, requestedEdges);
  const index = algorithms.buildIndex(graph);
  const n = graph.nodes.length;
  const e = graph.edges.length;
  const cull = clamp(requestedCull, 0.8, 0, 1);

  // Model: a viewport keeps the first `visibleNodes` ids in sorted order.
  const visibleNodes = Math.max(1, Math.round(n * (1 - cull)));
  const visibleIds = new Set(index.nodeIds.slice(0, visibleNodes));
  let visibleEdges = 0;
  for (const edge of graph.edges) {
    if (visibleIds.has(edge.source) && visibleIds.has(edge.target)) visibleEdges += 1;
  }

  const bfs = algorithms.bfs(graph, graph.nodes[0].id, { index, maxNodes: visibleNodes });
  const path = algorithms.shortestPath(graph, graph.nodes[0].id, graph.nodes[n - 1].id, { index, maxNodes: n });
  const jaccard = algorithms.jaccardSimilarity(graph, graph.nodes[0].id, graph.nodes[Math.min(1, n - 1)].id, { index });

  // Bounded sample for the super-linear algorithms; never silently run them on
  // the full graph, and always report the sample size used.
  const sampleNodes = Math.min(n, clampInt(o.sampleNodes, 300, 2, 2000));
  const sampleGraph = { nodes: graph.nodes.slice(0, sampleNodes), edges: [] };
  for (const edge of graph.edges) {
    if (visibleIds.has(edge.source) && visibleIds.has(edge.target) &&
      Number(edge.source.slice(2)) < sampleNodes && Number(edge.target.slice(2)) < sampleNodes) {
      sampleGraph.edges.push(edge);
    }
  }
  const sampleIndex = algorithms.buildIndex(sampleGraph);
  const iterations = clampInt(o.iterations, 4, 1, 20);
  const ranks = algorithms.pagerank(sampleGraph, { index: sampleIndex, iterations });
  const communities = algorithms.louvainCommunities(sampleGraph, { index: sampleIndex, maxPasses: 4 });
  const betweenness = algorithms.betweennessCentrality(sampleGraph, { index: sampleIndex, maxNodes: Math.min(sampleNodes, 80) });
  const maxPairs = clampInt(o.maxPairs, 4000, 1, 200000);
  const similarity = algorithms.nodeSimilarity(graph, { index, maxPairs, topK: 10 });
  const prediction = algorithms.linkPrediction(graph, { index, maxPairs, topK: 10 });
  const batchSize = clampInt(o.batchSize, 250, 1, MAX_NODES);
  const maxDistance = Object.keys(bfs.distance).length
    ? Math.max(...Object.values(bfs.distance)) : 0;

  return {
    kind: 'projection',
    units: 'counts and algorithm outputs; no timings',
    requested: { nodeCount: requestedCount, edgeCount: requestedEdges, cullRatio: requestedCull },
    effective: { nodeCount: n, edgeCount: e, cullRatio: cull },
    viewport: {
      visibleNodes,
      culledNodes: n - visibleNodes,
      visibleEdges,
      culledEdges: e - visibleEdges,
      assumption: 'viewport keeps the first visibleNodes ids in sorted order'
    },
    progressive: {
      batchSize,
      batches: Math.ceil(visibleNodes / batchSize),
      firstBatchNodes: Math.min(batchSize, visibleNodes),
      assumption: 'nodes are revealed in bounded batches; no timing is implied'
    },
    lod: {
      sampleNodes,
      sampleEdges: sampleGraph.edges.length,
      pagerankIterations: iterations
    },
    algorithmOutputs: {
      bfsVisited: bfs.order.length,
      bfsTruncated: bfs.truncated,
      bfsMaxDistance: maxDistance,
      shortestPathLength: path ? path.length : null,
      jaccard: jaccard,
      pagerankNodesScored: Object.keys(ranks).length,
      louvainGroups: communities.groups.length,
      louvainModularity: communities.modularity,
      betweennessNodesScored: Object.keys(betweenness).length,
      similarityPairs: similarity.length,
      predictionCandidates: prediction.length
    },
    workUnits: {
      indexPass: n + e,
      fullTraversalBound: visibleNodes + visibleEdges,
      pagerankSamplePasses: sampleNodes * iterations,
      betweennessBound: Math.min(sampleNodes, 80) * (sampleNodes + sampleGraph.edges.length),
      pairComparisons: maxPairs * 2
    }
  };
}

module.exports = {
  measure,
  bench,
  stats,
  makeSyntheticGraph,
  simulateGraphLoad
};
