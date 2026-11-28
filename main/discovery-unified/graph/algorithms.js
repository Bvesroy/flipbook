'use strict';

/**
 * Pure graph algorithms over the INTERFACE.md §6 graph shape `{nodes, edges}`.
 *
 * Every function is deterministic, bounded and input-immutable. Adjacency is
 * built lazily per call and can be supplied by the caller via `opts.index` for
 * repeated queries (lazy-friendly: no work is done until an algorithm runs).
 * Functions never add or mutate edges — in particular link prediction returns
 * CANDIDATES, not evidence-backed claims, and must never be fed to buildGraph as
 * if they were observations.
 */

const MAX_DEFAULT_NODES = 2000;

function asObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function num(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

function boundInt(v, fallback, min, max) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
}

/**
 * Build directed + undirected adjacency. Nodes with no edges remain present.
 * Edge weight defaults to 1; negative weights are clamped to 0.
 */
function buildIndex(graph) {
  const g = asObject(graph) ? graph : {};
  const nodeList = Array.isArray(g.nodes) ? g.nodes : [];
  const nodeIds = nodeList.map((n) => n && n.id).filter((id) => typeof id === 'string' && id);
  const ids = new Set(nodeIds);
  const sorted = nodeIds.slice().sort();
  const out = Object.create(null);
  const incoming = Object.create(null);
  const undirected = Object.create(null);
  for (const id of sorted) { out[id] = Object.create(null); incoming[id] = Object.create(null); undirected[id] = Object.create(null); }
  for (const edge of (Array.isArray(g.edges) ? g.edges : [])) {
    if (!asObject(edge) || !ids.has(edge.source) || !ids.has(edge.target)) continue;
    const w = Number.isFinite(edge.weight) ? Math.max(0, edge.weight) : 1;
    out[edge.source][edge.target] = (out[edge.source][edge.target] || 0) + w;
    incoming[edge.target][edge.source] = (incoming[edge.target][edge.source] || 0) + w;
    if (edge.source !== edge.target) {
      undirected[edge.source][edge.target] = (undirected[edge.source][edge.target] || 0) + w;
      undirected[edge.target][edge.source] = (undirected[edge.target][edge.source] || 0) + w;
    }
  }
  return { ids, nodeIds: sorted, out, in: incoming, undirected };
}

function indexOf(graph, opts) {
  return asObject(opts) && asObject(opts.index) ? opts.index : buildIndex(graph);
}

function neighbors(index, id, undirected) {
  const table = undirected ? index.undirected : index.out;
  return table[id] ? Object.keys(table[id]) : [];
}

/** Breadth-first traversal. Returns plain objects (JSON-safe, no Map/Set). */
function bfs(graph, start, opts) {
  const index = indexOf(graph, opts);
  const o = asObject(opts) ? opts : {};
  const limit = boundInt(o.maxNodes, index.nodeIds.length || MAX_DEFAULT_NODES, 1, 100000);
  const und = o.directed !== true;
  if (!index.ids.has(start)) return { order: [], distance: {}, parent: {}, truncated: false, found: false };
  const queue = [start];
  const seen = new Set([start]);
  const distance = { [start]: 0 };
  const parent = { [start]: null };
  const order = [];
  let cursor = 0;
  while (cursor < queue.length && order.length < limit) {
    const id = queue[cursor++];
    order.push(id);
    for (const next of neighbors(index, id, und)) {
      if (seen.has(next)) continue;
      seen.add(next);
      distance[next] = distance[id] + 1;
      parent[next] = id;
      if (queue.length >= limit) return { order, distance, parent, truncated: true, found: true };
      queue.push(next);
    }
  }
  return { order, distance, parent, truncated: cursor < queue.length, found: true };
}

/** Iterative depth-first traversal (bounded; no recursion depth risk). */
function dfs(graph, start, opts) {
  const index = indexOf(graph, opts);
  const o = asObject(opts) ? opts : {};
  const limit = boundInt(o.maxNodes, index.nodeIds.length || MAX_DEFAULT_NODES, 1, 100000);
  const und = o.directed !== true;
  if (!index.ids.has(start)) return { order: [], truncated: false, found: false };
  const stack = [start];
  const seen = new Set();
  const order = [];
  while (stack.length && order.length < limit) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    const nexts = neighbors(index, id, und).sort().reverse();
    for (const next of nexts) if (!seen.has(next)) stack.push(next);
  }
  return { order, truncated: stack.length > 0, found: true };
}

/** Damped PageRank over directed edges; converges or stops at maxIterations. */
function pagerank(graph, opts) {
  const index = indexOf(graph, opts);
  const o = asObject(opts) ? opts : {};
  const damping = Math.min(0.99, Math.max(0.01, num(o.damping, 0.85)));
  const iterations = boundInt(o.iterations, 20, 1, 100);
  const epsilon = Math.max(1e-9, num(o.epsilon, 1e-6));
  const ids = index.nodeIds;
  const n = ids.length;
  if (!n) return {};
  let rank = Object.create(null);
  const base = 1 / n;
  for (const id of ids) rank[id] = base;
  for (let step = 0; step < iterations; step += 1) {
    const next = Object.create(null);
    const teleport = (1 - damping) * base;
    // Nodes with no out-links redistribute their rank uniformly (no rank sink).
    let dangling = 0;
    for (const id of ids) if (neighbors(index, id, false).length === 0) dangling += rank[id];
    const shared = damping * dangling * base;
    for (const id of ids) next[id] = teleport + shared;
    for (const id of ids) {
      const outs = neighbors(index, id, false);
      if (!outs.length) continue;
      const share = damping * rank[id] / outs.length;
      for (const target of outs) next[target] = (next[target] || 0) + share;
    }
    let delta = 0;
    for (const id of ids) delta += Math.abs(next[id] - rank[id]);
    rank = next;
    if (delta < epsilon) break;
  }
  const out = {};
  for (const id of ids) out[id] = Number(rank[id].toFixed(8));
  return out;
}

/**
 * Brandes betweenness centrality on the undirected graph. Node count is capped
 * (`maxNodes`, default 400) to keep the O(V·(V+E)) pass bounded.
 */
function betweennessCentrality(graph, opts) {
  const index = indexOf(graph, opts);
  const o = asObject(opts) ? opts : {};
  const cap = boundInt(o.maxNodes, 400, 1, 5000);
  const ids = index.nodeIds.slice(0, cap);
  const scores = Object.create(null);
  for (const id of ids) scores[id] = 0;
  for (const source of ids) {
    const stack = [];
    const pred = Object.create(null);
    const sigma = Object.create(null);
    const dist = Object.create(null);
    for (const id of ids) { sigma[id] = 0; dist[id] = -1; }
    sigma[source] = 1;
    dist[source] = 0;
    const queue = [source];
    let cursor = 0;
    while (cursor < queue.length) {
      const v = queue[cursor++];
      stack.push(v);
      for (const w of neighbors(index, v, true)) {
        if (dist[w] < 0) { queue.push(w); dist[w] = dist[v] + 1; }
        if (dist[w] === dist[v] + 1) { sigma[w] += sigma[v]; (pred[w] || (pred[w] = [])).push(v); }
      }
    }
    const delta = Object.create(null);
    for (const id of ids) delta[id] = 0;
    while (stack.length) {
      const w = stack.pop();
      for (const v of pred[w] || []) delta[v] += (sigma[v] / sigma[w]) * (1 + delta[w]);
      if (w !== source) scores[w] += delta[w];
    }
  }
  // Brandes counts each unordered pair twice in an undirected graph.
  const out = {};
  for (const id of ids) out[id] = Number((scores[id] / 2).toFixed(8));
  return out;
}

/**
 * Louvain-style community detection in two bounded phases. Phase 1 moves nodes
 * between communities to maximize modularity gain; phase 2 repeats the same
 * local moving on the contracted community graph. Deterministic tie-breaking.
 */
function louvainCommunities(graph, opts) {
  const index = indexOf(graph, opts);
  const o = asObject(opts) ? opts : {};
  const passes = boundInt(o.maxPasses, 8, 1, 30);
  const ids = index.nodeIds;
  const n = ids.length;
  if (!n) return { communities: {}, groups: [], modularity: 0, levels: 0 };

  function assign(nodeIds, adjacency, degree) {
    const comm = Object.create(null);
    nodeIds.forEach((id, i) => { comm[id] = i; });
    const m2 = nodeIds.reduce((sum, id) => sum + (degree[id] || 0), 0); // = 2m
    if (m2 <= 0) return comm;
    const commDegree = Object.create(null);
    for (const id of nodeIds) commDegree[comm[id]] = (commDegree[comm[id]] || 0) + (degree[id] || 0);
    for (let pass = 0; pass < passes; pass += 1) {
      let changed = 0;
      for (const id of nodeIds) {
        const own = comm[id];
        const ki = degree[id] || 0;
        commDegree[own] -= ki; // evaluate the node as if detached from its community
        const weights = Object.create(null);
        for (const [neighbor, weight] of Object.entries(adjacency[id] || {})) {
          if (neighbor === id) continue;
          weights[comm[neighbor]] = (weights[comm[neighbor]] || 0) + weight;
        }
        // ΔQ(i -> c) = w(i,c) - ki * K_c / (2m); comparing candidates this way
        // is exact because all candidate-independent terms cancel.
        let best = own;
        let bestGain = (weights[own] || 0) - ki * (commDegree[own] || 0) / m2;
        for (const candidate of Object.keys(weights).map(Number).sort((a, b) => a - b)) {
          if (candidate === own) continue;
          const gain = weights[candidate] - ki * (commDegree[candidate] || 0) / m2;
          if (gain > bestGain + 1e-12) { bestGain = gain; best = candidate; }
        }
        comm[id] = best;
        commDegree[best] = (commDegree[best] || 0) + ki;
        if (best !== own) changed += 1;
      }
      if (!changed) break;
    }
    return comm;
  }

  // Phase 1 on original nodes (undirected weights).
  const degree = Object.create(null);
  for (const id of ids) {
    degree[id] = Object.values(index.undirected[id] || {}).reduce((a, b) => a + b, 0);
  }
  let comm = assign(ids, index.undirected, degree);
  let levels = 1;

  // Phase 2: contract communities into a weighted multigraph and re-run.
  const groups = Object.create(null);
  for (const id of ids) (groups[comm[id]] || (groups[comm[id]] = [])).push(id);
  const groupKeys = Object.keys(groups).map(Number).sort((a, b) => a - b);
  if (groupKeys.length > 1 && groupKeys.length < ids.length) {
    const contracted = Object.create(null);
    const cdegree = Object.create(null);
    for (const key of groupKeys) { contracted[key] = Object.create(null); cdegree[key] = 0; }
    for (const edgeId of ids) {
      for (const [other, w] of Object.entries(index.undirected[edgeId] || {})) {
        const a = comm[edgeId];
        const b = comm[other];
        if (a === b) continue;
        contracted[a][b] = (contracted[a][b] || 0) + w;
        contracted[b][a] = (contracted[b][a] || 0) + w;
        cdegree[a] += w;
        cdegree[b] += w;
      }
    }
    const second = assign(groupKeys, contracted, cdegree);
    const mapped = Object.create(null);
    for (const id of ids) mapped[id] = second[comm[id]];
    comm = mapped;
    levels = 2;
  }

  // Modularity of the FINAL partition on the original graph (real value).
  const finalGroups = Object.create(null);
  for (const id of ids) (finalGroups[comm[id]] || (finalGroups[comm[id]] = [])).push(id);
  let totalWeight = 0;
  for (const id of ids) totalWeight += degree[id];
  totalWeight /= 2; // m, so 2*m is the sum of all degrees
  let modularity = 0;
  if (totalWeight > 0) {
    modularity = 0;
    for (const members of Object.values(finalGroups)) {
      let degreeSum = 0;
      for (const id of members) degreeSum += degree[id];
      modularity += (internalFor(members, index, comm) / totalWeight) - Math.pow(degreeSum / (2 * totalWeight), 2);
    }
  }
  return {
    communities: Object.assign({}, comm),
    groups: Object.keys(finalGroups).sort((a, b) => Number(a) - Number(b)).map((k) => finalGroups[k].slice().sort()),
    modularity: Number(modularity.toFixed(6)),
    levels
  };
}

function internalFor(members, index, comm) {
  let sum = 0;
  for (const id of members) {
    for (const [other, w] of Object.entries(index.undirected[id] || {})) {
      if (comm[other] === comm[id]) sum += w;
    }
  }
  return sum / 2;
}

function jaccardOf(a, b) {
  const intersection = a.filter((x) => b.includes(x)).length;
  const union = new Set(a.concat(b)).size;
  return union ? Number((intersection / union).toFixed(6)) : 0;
}

/** Jaccard similarity over undirected adjacency sets. */
function jaccardSimilarity(graph, a, b, opts) {
  const index = indexOf(graph, opts);
  if (!index.ids.has(a) || !index.ids.has(b)) return 0;
  if (a === b) return 1;
  return jaccardOf(neighbors(index, a, true), neighbors(index, b, true));
}

/** Ranked node pairs with shared neighbors; bounded by maxPairs and topK. */
function nodeSimilarity(graph, opts) {
  const index = indexOf(graph, opts);
  const o = asObject(opts) ? opts : {};
  const topK = boundInt(o.topK, 20, 1, 500);
  const maxPairs = boundInt(o.maxPairs, 20000, 1, 200000);
  const minShared = boundInt(o.minShared, 1, 1, 100);
  const adjacencySets = new Map(index.nodeIds.map((id) => [id, new Set(neighbors(index, id, true))]));
  const results = [];
  let examined = 0;
  for (let i = 0; i < index.nodeIds.length && examined < maxPairs; i += 1) {
    const a = index.nodeIds[i];
    for (let j = i + 1; j < index.nodeIds.length && examined < maxPairs; j += 1) {
      const b = index.nodeIds[j];
      examined += 1;
      const setA = adjacencySets.get(a);
      const setB = adjacencySets.get(b);
      let shared = 0;
      for (const x of setA) if (setB.has(x)) shared += 1;
      if (shared < minShared) continue;
      const union = new Set([...setA, ...setB]).size;
      results.push({ a, b, score: Number((shared / union).toFixed(6)), shared });
    }
  }
  results.sort((x, y) => y.score - x.score || y.shared - x.shared || x.a.localeCompare(y.a) || x.b.localeCompare(y.b));
  return results.slice(0, topK);
}

/** Shortest path (unweighted by default); returns {path, length} or null. */
function shortestPath(graph, start, goal, opts) {
  const index = indexOf(graph, opts);
  const o = asObject(opts) ? opts : {};
  const und = o.directed !== true;
  const cap = boundInt(o.maxNodes, 100000, 1, 200000);
  if (!index.ids.has(start) || !index.ids.has(goal)) return null;
  if (start === goal) return { path: [start], length: 0 };
  const queue = [start];
  const seen = new Set([start]);
  const parent = { [start]: null };
  let cursor = 0;
  while (cursor < queue.length && cursor < cap) {
    const id = queue[cursor++];
    for (const next of neighbors(index, id, und)) {
      if (seen.has(next)) continue;
      seen.add(next);
      parent[next] = id;
      if (next === goal) {
        const path = [];
        let node = goal;
        while (node !== null && node !== undefined) { path.push(node); node = parent[node]; }
        path.reverse();
        return { path, length: path.length - 1 };
      }
      queue.push(next);
    }
  }
  return null;
}

/**
 * Link PREDICTION candidates only — hypotheses such as common neighbors and
 * Jaccard score. These carry no evidence and are NOT graph edges; callers must
 * not insert them into `graph.edges` (that would violate INTERFACE.md §6).
 */
function linkPrediction(graph, opts) {
  const index = indexOf(graph, opts);
  const o = asObject(opts) ? opts : {};
  const topK = boundInt(o.topK, 20, 1, 500);
  const maxPairs = boundInt(o.maxPairs, 20000, 1, 200000);
  const minCommon = boundInt(o.minCommon, 1, 1, 100);
  const sets = new Map(index.nodeIds.map((id) => [id, new Set(neighbors(index, id, true))]));
  const candidates = [];
  let examined = 0;
  for (let i = 0; i < index.nodeIds.length && examined < maxPairs; i += 1) {
    const a = index.nodeIds[i];
    for (let j = i + 1; j < index.nodeIds.length && examined < maxPairs; j += 1) {
      const b = index.nodeIds[j];
      examined += 1;
      if (sets.get(a).has(b) || sets.get(b).has(a)) continue;
      const common = [...sets.get(a)].filter((x) => sets.get(b).has(x));
      if (common.length < minCommon) continue;
      const union = new Set([...sets.get(a), ...sets.get(b)]).size || 1;
      candidates.push({
        source: a,
        target: b,
        score: Number((common.length / union).toFixed(6)),
        commonNeighbors: common.length,
        reason: 'common-neighbors',
        candidate: true,
        evidence: null
      });
    }
  }
  candidates.sort((x, y) => y.score - x.score || y.commonNeighbors - x.commonNeighbors || x.source.localeCompare(y.source) || x.target.localeCompare(y.target));
  return candidates.slice(0, topK);
}

module.exports = {
  buildIndex,
  bfs,
  dfs,
  pagerank,
  betweennessCentrality,
  louvainCommunities,
  jaccardSimilarity,
  nodeSimilarity,
  shortestPath,
  linkPrediction
};
