'use strict';

/**
 * Evidence-first graph RETRIEVAL, fused into ranking (INTERFACE.md §6/§10).
 *
 * Two pure, dependency-free CommonJS entry points:
 *
 *   neighborhoodScores(seedIds, graph, options) -> {[docId]: score in [0,1]}
 *   expandForQuery(queryEntities, graph, options) -> {nodes, edges, seedIds, truncated}
 *
 * HARD INVARIANT (INTERFACE.md §6): an edge is a claim. This module never
 * creates, repairs or invents an edge. It only reads edges that already name
 * their evidence field; an edge with no evidence is dropped before traversal,
 * so it cannot contribute a score or appear in an expanded subgraph. Link
 * hypotheses are left to `algorithms.linkPrediction`, which marks them
 * `candidate:true, evidence:null`; they are never converted into edges here.
 *
 * Every function is deterministic (sorted traversal, no clocks/randomness),
 * non-mutating (input graph is never written) and bounded: maxNodes is clamped
 * to HARD_MAX_NODES = 500 regardless of caller input.
 */

const { buildIndex, pagerank } = require('./algorithms');
const { hasEvidence, clean } = require('./evidence');
const builder = require('./builder');

/** Absolute cap: a caller asking for more is clamped, never obeyed. */
const HARD_MAX_NODES = 500;
const HARD_MAX_DEPTH = 8;

/** Relative influence of each signal; normalized to sum 1 at call time. */
const DEFAULT_SIGNAL_WEIGHTS = Object.freeze({
  depth: 0.60,      // BFS depth-decayed, edge-type-weighted propagation
  pagerank: 0.25,   // global importance, normalized by observed max
  degree: 0.15      // weighted degree, normalized by observed max
});

/** Per-hop decay and per-edge-type multipliers, all in [0,1]. */
const DEFAULT_DEPTH_DECAY = 0.5;
const DEFAULT_EVIDENCE_BONUS = 0.05;
const DEFAULT_EDGE_TYPE_WEIGHTS = Object.freeze({
  cites: 1.0,
  same_as: 0.8,
  authored: 0.8,
  derived_from: 0.7,
  related: 0.5,
  part_of: 0.4,
  published_at: 0.3,
  other: 0.5
});

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function clamp(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function round6(value) {
  return Number(value.toFixed(6));
}

function nodeId(value) {
  if (typeof value === 'string') return value.trim() || null;
  if (isObj(value)) {
    if (typeof value.id === 'string' && value.id) return value.id;
    if (isObj(value.node) && typeof value.node.id === 'string' && value.node.id) return value.node.id;
  }
  return null;
}

/** Only document nodes are emitted: the consumer of the scores ranks documents. */
function isDocumentNode(node) {
  if (!isObj(node)) return false;
  const kind = node.kind;
  return kind === undefined || kind === null || kind === '' || kind === 'book' || kind === 'paper';
}

/**
 * Read-only normalization. Drops malformed nodes, dangling/self edges and —
 * critically — EVERY edge without a named evidence string, before any traversal.
 * Nodes are sorted by id; original node/edge objects are shared, never changed.
 */
function normalizeGraph(graph) {
  const g = isObj(graph) ? graph : {};
  const byId = new Map();
  for (const node of (Array.isArray(g.nodes) ? g.nodes : [])) {
    if (!isObj(node) || typeof node.id !== 'string' || !node.id || byId.has(node.id)) continue;
    byId.set(node.id, node);
  }
  const nodes = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  const edges = (Array.isArray(g.edges) ? g.edges : []).filter((edge) =>
    isObj(edge) && typeof edge.source === 'string' && typeof edge.target === 'string' &&
    edge.source !== edge.target && byId.has(edge.source) && byId.has(edge.target) &&
    hasEvidence(edge.evidence));
  return { nodes, edges, byId };
}

function edgeTypeWeights(options) {
  const user = isObj(options.edgeTypeWeights) ? options.edgeTypeWeights : {};
  const out = Object.assign(Object.create(null), DEFAULT_EDGE_TYPE_WEIGHTS);
  for (const key of Object.keys(user)) {
    if (typeof key === 'string' && key) out[key] = clamp(user[key], DEFAULT_EDGE_TYPE_WEIGHTS.other, 0, 1);
  }
  return out;
}

/** Effective edge multiplier in [0,1]: declared type weight × observed weight. */
function edgeWeight(edge, weights) {
  const typeWeight = weights[edge.type] === undefined ? weights.other : weights[edge.type];
  const observed = clamp(edge.weight, 1, 0, 1);
  return clamp(typeWeight, 0, 0, 1) * observed;
}

function otherEnd(edge, id) {
  return edge.source === id ? edge.target : edge.source;
}

/**
 * Deterministic multi-source BFS over EVIDENCED edges only. The frontier and
 * each candidate list are sorted by id, so a hard cap selects the same subset
 * on every run. Returns the selected ids (Set), depth per id and truncation.
 */
function bfsReach(nodes, edges, seeds, maxNodes, maxDepth) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const adjacency = new Map(nodes.map((n) => [n.id, []]));
  for (const edge of edges) {
    adjacency.get(edge.source).push(edge);
    adjacency.get(edge.target).push(edge);
  }
  for (const list of adjacency.values()) {
    // Canonical pair order; deterministic for both endpoints that share a list.
    list.sort((a, b) =>
      a.source.localeCompare(b.source) || a.target.localeCompare(b.target) ||
      String(a.type).localeCompare(String(b.type)) || String(a.id).localeCompare(String(b.id)));
  }

  const selected = new Set();
  const distance = Object.create(null);
  const first = [];
  for (const seed of seeds) {
    if (!byId.has(seed) || selected.has(seed)) continue;
    selected.add(seed);
    distance[seed] = 0;
    first.push(seed);
    if (selected.size >= maxNodes) break;
  }
  let truncated = false;
  let frontier = first.sort();
  for (let depth = 0; depth < maxDepth && frontier.length; depth += 1) {
    const candidates = new Set();
    for (const id of frontier) {
      for (const edge of adjacency.get(id) || []) {
        const other = otherEnd(edge, id);
        if (!selected.has(other)) candidates.add(other);
      }
    }
    const next = [];
    for (const id of [...candidates].sort()) {
      if (selected.size >= maxNodes) { truncated = true; break; }
      selected.add(id);
      distance[id] = depth + 1;
      next.push(id);
    }
    if (truncated) break;
    frontier = next;
  }
  return { selected, distance, truncated };
}

/**
 * Graph-neighborhood scores for ranking fusion.
 *
 * For each document node reached from any seed:
 *   score = clamp01(
 *       wDepth  * bestPathScore        // depth decay × edge-type weight × edge weight
 *     + wRank   * (pagerank / maxRank) // importance, normalized over reached nodes
 *     + wDegree * (degree / maxDegree) // weighted degree, normalized over reached nodes
 *     + evidenceBonus                 // node itself names its evidence field
 *   )
 * Signal weights are normalized to sum 1. Seeds score 1 (their path score is 1).
 *
 * @param {unknown} seedIds - id strings (or {id}/{node:{id}} objects)
 * @param {object} graph - evidence-backed {nodes, edges}
 * @param {object} [options]
 * @returns {Object<string, number>} docId -> score in [0,1], keys sorted by id
 */
function neighborhoodScores(seedIds, graph, options) {
  const opts = isObj(options) ? options : {};
  const normalized = normalizeGraph(graph);
  const seeds = [];
  const inputSeeds = Array.isArray(seedIds) ? seedIds : (seedIds == null ? [] : [seedIds]);
  for (const item of inputSeeds) {
    const id = nodeId(item);
    if (id && !seeds.includes(id)) seeds.push(id);
  }
  seeds.sort();
  if (!seeds.length || !normalized.nodes.length) return {};

  const maxNodes = Math.floor(clamp(opts.maxNodes, 200, 1, HARD_MAX_NODES));
  const maxDepth = Math.floor(clamp(opts.maxDepth, 3, 0, HARD_MAX_DEPTH));
  const reach = bfsReach(normalized.nodes, normalized.edges, seeds, maxNodes, maxDepth);
  if (!reach.selected.size) return {};

  const weights = edgeTypeWeights(opts);
  const decay = clamp(opts.depthDecay, DEFAULT_DEPTH_DECAY, 0, 1);
  const maxDepthReached = Object.keys(reach.distance).reduce((m, id) => Math.max(m, reach.distance[id]), 0);

  // Best incoming propagation. Each node is reached at its MINIMUM BFS depth,
  // so processing levels in order makes this order-independent and exact.
  const pathScore = Object.create(null);
  for (const id of reach.selected) pathScore[id] = reach.distance[id] === 0 ? 1 : 0;
  const incoming = new Map([...reach.selected].map((id) => [id, []]));
  for (const edge of normalized.edges) {
    if (incoming.has(edge.source)) incoming.get(edge.source).push({ edge, parent: edge.target });
    if (incoming.has(edge.target)) incoming.get(edge.target).push({ edge, parent: edge.source });
  }
  for (let depth = 1; depth <= maxDepthReached; depth += 1) {
    const atDepth = [...reach.selected].filter((id) => reach.distance[id] === depth).sort();
    for (const id of atDepth) {
      let best = 0;
      for (const { edge, parent } of incoming.get(id)) {
        if (!reach.selected.has(parent) || reach.distance[parent] !== depth - 1) continue;
        const candidate = pathScore[parent] * edgeWeight(edge, weights) * decay;
        if (candidate > best) best = candidate;
      }
      pathScore[id] = best;
    }
  }

  const reachedNodes = [...reach.selected].sort().map((id) => normalized.byId.get(id));
  const inducedEdges = normalized.edges.filter((e) => reach.selected.has(e.source) && reach.selected.has(e.target));
  const induced = { nodes: reachedNodes, edges: inducedEdges };
  const index = buildIndex(induced);
  const rank = pagerank(induced, {
    index,
    damping: clamp(opts.damping, 0.85, 0.01, 0.99),
    iterations: Math.floor(clamp(opts.iterations, 20, 1, 100))
  });

  let rankMax = 0;
  for (const id of reach.selected) rankMax = Math.max(rankMax, rank[id] || 0);
  const degree = Object.create(null);
  for (const edge of inducedEdges) {
    const w = edgeWeight(edge, weights);
    degree[edge.source] = (degree[edge.source] || 0) + w;
    degree[edge.target] = (degree[edge.target] || 0) + w;
  }
  let degreeMax = 0;
  for (const id of reach.selected) degreeMax = Math.max(degreeMax, degree[id] || 0);

  const depthWeight = clamp(opts.depthWeight, DEFAULT_SIGNAL_WEIGHTS.depth, 0, 1);
  const rankWeight = clamp(opts.pagerankWeight, DEFAULT_SIGNAL_WEIGHTS.pagerank, 0, 1);
  const degreeWeight = clamp(opts.degreeWeight, DEFAULT_SIGNAL_WEIGHTS.degree, 0, 1);
  const weightSum = depthWeight + rankWeight + degreeWeight || 1;
  const wD = depthWeight / weightSum;
  const wR = rankWeight / weightSum;
  const wG = degreeWeight / weightSum;
  const evidenceBonus = clamp(opts.evidenceBonus, DEFAULT_EVIDENCE_BONUS, 0, 0.2);

  const out = {};
  for (const id of [...reach.selected].sort()) {
    const node = normalized.byId.get(id);
    if (!isDocumentNode(node)) continue;
    const value = wD * pathScore[id] +
      wR * (rankMax > 0 ? (rank[id] || 0) / rankMax : 0) +
      wG * (degreeMax > 0 ? (degree[id] || 0) / degreeMax : 0) +
      (hasEvidence(node.evidence) ? evidenceBonus : 0);
    out[id] = round6(Math.min(1, Math.max(0, value)));
  }
  return out;
}

/** Case/diacritic/punctuation-insensitive comparison for entity labels. */
function normalizeText(value) {
  return clean(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function entityInput(value) {
  if (Array.isArray(value)) return value;
  if (isObj(value) && Array.isArray(value.entities)) return value.entities;
  return value === undefined || value === null ? [] : [value];
}

/**
 * Match query entities to graph nodes by canonical builder id or by label.
 * Entities may be strings or objects ({name|label|text|id, type}).
 */
function matchEntityIds(entities, nodes, byId) {
  const found = [];
  const add = (id) => { if (id && byId.has(id) && !found.includes(id)) found.push(id); };

  for (const entity of entityInput(entities)) {
    const name = typeof entity === 'string' ? entity
      : (isObj(entity) ? (entity.name || entity.label || entity.text || entity.id) : '');
    const type = isObj(entity) && typeof entity.type === 'string' ? entity.type : '';
    const ids = [];
    if (typeof entity === 'string' && clean(entity)) ids.push(clean(entity));
    if (isObj(entity) && clean(entity.id)) ids.push(clean(entity.id));
    const text = normalizeText(name);
    if (text) {
      if (type === 'author' || type === 'researcher') ids.push(builder._ids.personNodeId(name));
      else if (type === 'institution') ids.push(builder._ids.institutionNodeId(name));
      else if (type === 'collection') ids.push(builder._ids.collectionNodeId(name));
      else ids.push(builder._ids.conceptNodeId(name, type || 'topic'));
    }
    for (const id of ids) add(id);
    if (text) for (const node of nodes) if (normalizeText(node.label) === text) add(node.id);
  }
  return found.sort();
}

function cloneNode(node) {
  return Object.assign({}, node, { props: Object.assign({}, isObj(node.props) ? node.props : {}) });
}

function cloneEdge(edge) {
  return Object.assign({}, edge, { props: Object.assign({}, isObj(edge.props) ? edge.props : {}) });
}

/**
 * Expand query entities into an evidence-backed subgraph using the existing
 * builder's bounded `expandNode`. The builder is handed the ALREADY-FILTERED
 * graph (only evidenced edges), so no unevidenced edge can be traversed or
 * emitted. Nodes and edges are copied; no input object is mutated.
 *
 * @param {unknown} queryEntities - strings or {name, type} objects
 * @param {object} graph - evidence-backed {nodes, edges}
 * @param {object} [options] - maxNodes (<=500), maxDepth, edgeTypes, nodeKinds
 * @returns {{nodes:Array<object>, edges:Array<object>, seedIds:string[], truncated:boolean}}
 */
function expandForQuery(queryEntities, graph, options) {
  const opts = isObj(options) ? options : {};
  const filtered = normalizeGraph(graph);
  const seeds = matchEntityIds(queryEntities, filtered.nodes, filtered.byId);
  const maxNodes = Math.floor(clamp(opts.maxNodes, 200, 1, HARD_MAX_NODES));
  const maxDepth = Math.floor(clamp(opts.maxDepth, 2, 0, HARD_MAX_DEPTH));
  if (!seeds.length || !filtered.nodes.length) {
    return { nodes: [], edges: [], seedIds: [], truncated: false };
  }

  const evidencedGraph = { nodes: filtered.nodes, edges: filtered.edges };
  const selected = new Set();
  let truncated = false;
  for (const seed of seeds) {
    const remaining = maxNodes - selected.size;
    if (remaining <= 0) { truncated = true; break; }
    let expanded = null;
    try {
      expanded = builder.expandNode(evidencedGraph, seed, {
        maxDepth,
        maxNodes: remaining,
        edgeTypes: opts.edgeTypes,
        nodeKinds: opts.nodeKinds
      });
    } catch (_) {
      // A hostile builder invocation must not fail the caller or mutate state.
      continue;
    }
    if (!expanded || expanded.found === false) continue;
    if (expanded.truncated === true) truncated = true;
    for (const node of (Array.isArray(expanded.nodes) ? expanded.nodes : [])) {
      if (!filtered.byId.has(node.id)) continue;
      if (selected.size >= maxNodes) { truncated = true; break; }
      selected.add(node.id);
    }
  }

  const allowedTypes = Array.isArray(opts.edgeTypes) ? new Set(opts.edgeTypes) : null;
  const allowedKinds = Array.isArray(opts.nodeKinds) ? new Set(opts.nodeKinds) : null;
  const nodes = [...selected].sort()
    .filter((id) => !allowedKinds || allowedKinds.has(filtered.byId.get(id).kind))
    .map((id) => cloneNode(filtered.byId.get(id)));
  const keptIds = new Set(nodes.map((n) => n.id));
  const edges = filtered.edges
    .filter((edge) => keptIds.has(edge.source) && keptIds.has(edge.target) &&
      (!allowedTypes || allowedTypes.has(edge.type)))
    .map(cloneEdge);

  return {
    nodes,
    edges,
    seedIds: seeds.filter((id) => keptIds.has(id)),
    truncated
  };
}

module.exports = {
  neighborhoodScores,
  expandForQuery,
  HARD_MAX_NODES,
  HARD_MAX_DEPTH,
  DEFAULT_EDGE_TYPE_WEIGHTS,
  DEFAULT_SIGNAL_WEIGHTS,
  _internal: { normalizeGraph, bfsReach, matchEntityIds, normalizeText }
};
