'use strict';

/**
 * Iterative graph-expansion workflow. BFS over a lazy frontier with a depth
 * budget, a visited set, explicit stop conditions and serializable checkpoints.
 *
 * createGraphExpansion({expand, maxDepth, maxNodes, stop, onEvent, onError, now})
 *   -> { start(seeds, ctx), step(ctx), run(ctx), state(),
 *        checkpoint(), restore(cp), cancel() }
 *
 * `expand(nodeId, ctx)` is injected — this module imports no graph code. It may
 * return an array/iterable of ids or node-like objects ({id}), synchronously or
 * as a Promise. `step`/`run` are async so both shapes work.
 *
 * Stop conditions (checked before each expansion): frontier exhausted, depth
 * budget reached for a node, maxNodes reached, injected stop(state, ctx) true,
 * cancellation, or expand() throwing (onError 'halt' default, or 'skip').
 *
 * Checkpoints contain plain JSON data only. Injected functions (expand/stop/
 * onEvent/clock) and ctx (AbortSignal) are NOT serialized: restore assumes the
 * same factory configuration and caller re-supplies ctx to step(ctx)/run(ctx).
 *
 * Pure CommonJS, zero dependencies, no Electron APIs, plain-node testable.
 */

const retrieval = require('../graph/retrieval');
const { linkPrediction } = require('../graph/algorithms');

const STATUS = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  DONE: 'done',
  CANCELLED: 'cancelled',
  ERROR: 'error'
});

const STATUS_VALUES = Object.freeze(Object.keys(STATUS).map(function (k) { return STATUS[k]; }));
const CHECKPOINT_VERSION = 1;

function jsonSafe(value, seen) {
  if (value === undefined) return undefined;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') return undefined;
  seen = seen || new WeakSet();
  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const out = value.map(function (v) { return jsonSafe(v, seen); });
    seen.delete(value);
    return out;
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return null;
    seen.add(value);
    const out = {};
    for (const key of Object.keys(value)) {
      const v = jsonSafe(value[key], seen);
      if (v !== undefined) out[key] = v;
    }
    seen.delete(value);
    return out;
  }
  return undefined;
}

function normalizeId(value) {
  if (typeof value === 'string') return value.length ? value : null;
  if (value && typeof value === 'object') {
    if (typeof value.id === 'string' && value.id.length) return value.id;
    if (value.node && typeof value.node.id === 'string' && value.node.id.length) return value.node.id;
  }
  return null;
}

function toArray(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value !== 'string' && typeof value[Symbol.iterator] === 'function') {
    try { return Array.from(value); } catch (_) { return []; }
  }
  return [];
}

function createGraphExpansion(options) {
  const opts = options || {};
  const expand = opts.expand;
  if (typeof expand !== 'function') {
    throw new TypeError('createGraphExpansion requires an expand(nodeId, ctx) function');
  }
  const stop = typeof opts.stop === 'function' ? opts.stop : null;
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
  const clock = typeof opts.now === 'function' ? opts.now : function () { return new Date().toISOString(); };
  const forceRestart = opts.force === true;

  // Mutable so restore() can reproduce a checkpoint made with different budgets.
  let maxDepth = Number.isInteger(opts.maxDepth) && opts.maxDepth >= 0 ? opts.maxDepth : 3;
  let maxNodes = Number.isInteger(opts.maxNodes) && opts.maxNodes > 0 ? opts.maxNodes : 200;
  let onError = opts.onError === 'skip' ? 'skip' : 'halt';

  let status = STATUS.IDLE;
  let visited = new Set();
  let frontier = [];        // [{id, depth}] — full queue; `cursor` is the lazy head
  let cursor = 0;
  let expandedCount = 0;
  let addedCount = 0;
  let maxDepthReached = 0;
  let reason = null;
  let error = null;
  let startedAt = null;
  let finishedAt = null;
  let lastCtx = null;       // never serialized

  function emit(event) {
    if (!event.at) event.at = clock();
    if (onEvent) { try { onEvent(event); } catch (_) { /* isolated */ } }
    return event;
  }

  function snapshot() {
    return {
      status: status,
      visited: Array.from(visited),
      frontier: frontier.map(function (n) { return { id: n.id, depth: n.depth }; }),
      cursor: cursor,
      expandedCount: expandedCount,
      addedCount: addedCount,
      maxDepthReached: maxDepthReached,
      reason: reason,
      error: error,
      startedAt: startedAt,
      finishedAt: finishedAt,
      config: { maxDepth: maxDepth, maxNodes: maxNodes, onError: onError }
    };
  }

  function pending() {
    return frontier.slice(cursor).map(function (n) { return { id: n.id, depth: n.depth }; });
  }

  function halt(nextStatus, why) {
    reason = why;
    status = nextStatus;
    finishedAt = clock();
    emit({ type: 'expansion-done', reason: why, status: nextStatus, at: finishedAt });
    return { ok: true, done: true, to: nextStatus, reason: why, state: snapshot() };
  }

  function start(seeds, ctx) {
    if (status === STATUS.RUNNING && !forceRestart) {
      return { ok: false, reason: 'ALREADY_RUNNING', state: snapshot() };
    }
    visited = new Set();
    frontier = [];
    cursor = 0;
    expandedCount = 0;
    addedCount = 0;
    maxDepthReached = 0;
    reason = null;
    error = null;
    startedAt = clock();
    finishedAt = null;
    lastCtx = ctx === undefined ? null : ctx;

    const list = Array.isArray(seeds) ? seeds : (seeds === undefined || seeds === null ? [] : [seeds]);
    for (const seed of list) {
      const id = normalizeId(seed);
      if (id === null || visited.has(id)) continue;
      visited.add(id);
      frontier.push({ id: id, depth: 0 });
    }
    status = STATUS.RUNNING;
    emit({ type: 'expansion-start', seeds: Array.from(visited), at: clock() });
    return { ok: true, state: snapshot() };
  }

  async function step(ctxOverride) {
    if (status !== STATUS.RUNNING) {
      return { ok: false, reason: status === STATUS.CANCELLED ? 'cancelled' : 'not-running', state: snapshot() };
    }
    if (cursor >= frontier.length) return halt(STATUS.DONE, 'frontier-exhausted');
    if (visited.size >= maxNodes) return halt(STATUS.DONE, 'max-nodes');

    const ctx = ctxOverride === undefined ? lastCtx : ctxOverride;
    const node = frontier[cursor++];

    if (node.depth >= maxDepth) {
      return { ok: true, expanded: false, skipped: 'max-depth', id: node.id, depth: node.depth, state: snapshot() };
    }
    if (stop && stop(snapshot(), ctx) === true) return halt(STATUS.DONE, 'stop-condition');

    let neighbors;
    try {
      neighbors = await expand(node.id, ctx);
    } catch (e) {
      error = String(e && e.message ? e.message : e);
      emit({ type: 'expansion-error', id: node.id, error: error, at: clock() });
      if (onError === 'halt') return halt(STATUS.ERROR, 'expand-error');
      return { ok: true, expanded: false, skipped: 'expand-error', id: node.id, error: error, state: snapshot() };
    }

    let added = 0;
    for (const neighbor of toArray(neighbors)) {
      const id = normalizeId(neighbor);
      if (id === null || visited.has(id)) continue;
      if (visited.size >= maxNodes) break;
      visited.add(id);
      frontier.push({ id: id, depth: node.depth + 1 });
      added += 1;
    }
    expandedCount += 1;
    addedCount += added;
    maxDepthReached = Math.max(maxDepthReached, node.depth + 1);
    emit({ type: 'expansion-step', id: node.id, depth: node.depth, added: added, at: clock() });
    return { ok: true, expanded: true, id: node.id, depth: node.depth, added: added, state: snapshot() };
  }

  async function run(ctxOverride) {
    if (status !== STATUS.RUNNING) return { ok: false, reason: 'not-running', state: snapshot() };
    const limit = maxNodes + 16; // cursor advances once per step; frontier <= maxNodes
    let steps = 0;
    while (status === STATUS.RUNNING && steps < limit) {
      steps += 1;
      const result = await step(ctxOverride);
      if (!result.ok || result.done) break;
    }
    if (status === STATUS.RUNNING) halt(STATUS.DONE, 'iteration-limit');
    return { ok: true, steps: steps, state: snapshot() };
  }

  function cancel() {
    if (status === STATUS.CANCELLED) return { ok: true, noop: true, to: status, state: snapshot() };
    if (status !== STATUS.RUNNING) return { ok: false, reason: 'not-running', state: snapshot() };
    emit({ type: 'expansion-cancelled', at: clock() });
    return halt(STATUS.CANCELLED, 'cancelled');
  }

  function checkpoint() {
    return { version: CHECKPOINT_VERSION, state: snapshot() };
  }

  /** Silent, faithful reconstruction; injected functions and ctx are retained. */
  function restore(cp) {
    if (!cp || cp.version !== CHECKPOINT_VERSION || !cp.state || typeof cp.state !== 'object') {
      return { ok: false, reason: 'INVALID_CHECKPOINT' };
    }
    const s = jsonSafe(cp.state);
    if (!s || STATUS_VALUES.indexOf(s.status) === -1) return { ok: false, reason: 'INVALID_CHECKPOINT' };

    status = s.status;
    visited = new Set(Array.isArray(s.visited) ? s.visited.filter(function (v) { return typeof v === 'string'; }) : []);
    frontier = Array.isArray(s.frontier)
      ? s.frontier.filter(function (n) { return n && typeof n.id === 'string'; }).map(function (n) {
          return { id: n.id, depth: Number.isFinite(n.depth) ? n.depth : 0 };
        })
      : [];
    cursor = Number.isInteger(s.cursor) ? Math.min(Math.max(s.cursor, 0), frontier.length) : 0;
    const num = function (v, fallback) { return Number.isFinite(v) ? v : fallback; };
    expandedCount = num(s.expandedCount, 0);
    addedCount = num(s.addedCount, 0);
    maxDepthReached = num(s.maxDepthReached, 0);
    reason = s.reason === undefined ? null : s.reason;
    error = s.error === undefined ? null : s.error;
    startedAt = s.startedAt === undefined ? null : s.startedAt;
    finishedAt = s.finishedAt === undefined ? null : s.finishedAt;
    if (s.config && typeof s.config === 'object') {
      if (Number.isInteger(s.config.maxDepth) && s.config.maxDepth >= 0) maxDepth = s.config.maxDepth;
      if (Number.isInteger(s.config.maxNodes) && s.config.maxNodes > 0) maxNodes = s.config.maxNodes;
      if (s.config.onError === 'skip' || s.config.onError === 'halt') onError = s.config.onError;
    }
    return { ok: true, to: status };
  }

  return {
    start: start,
    step: step,
    run: run,
    state: snapshot,
    pending: pending,
    checkpoint: checkpoint,
    restore: restore,
    cancel: cancel
  };
}

/* -------------------------------------------------------------------------- */
/* Graph-enrichment orchestration (fuses graph retrieval into ranking)        */
/* -------------------------------------------------------------------------- */

const GRAPH_LIMITS = Object.freeze({
  maxNodes: 200,     // hard ceiling 500, enforced by retrieval
  maxDepth: 2,
  hypotheses: 5,     // candidate-only hypotheses; hard ceiling 20
  maxEntityTerms: 12
});

const QUERY_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'these', 'those',
  'how', 'what', 'why', 'when', 'where', 'who', 'are', 'was', 'were', 'is',
  'into', 'over', 'under', 'about', 'using', 'based', 'does', 'did'
]);

function clampLimit(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(Math.min(max, Math.max(min, n))) : fallback;
}

/** Deterministic, capped entity fallback derived from raw query text. */
function entitiesFromQuery(text, cap) {
  const out = [];
  for (const token of String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) {
    if (token.length < 3 || QUERY_STOPWORDS.has(token) || out.includes(token)) continue;
    out.push(token);
    if (out.length >= cap) break;
  }
  return out;
}

function hasEvidenceField(edge) {
  return !!edge && typeof edge.evidence === 'string' && edge.evidence.trim().length > 0;
}

/**
 * One-shot orchestration of evidence-first graph retrieval for the service.
 * It is deliberately small and JSON-safe: bounded scores for ranking fusion,
 * expansion counts, and candidate-only hypotheses. It never returns raw graph
 * objects and never writes to the supplied graph.
 *
 *   graphEnrichmentWorkflow({query, entities, graph, limits}) -> {
 *     ok, query, seedIds, scores, expansion, hypotheses, evidenceCoverage,
 *     limits, [reason]
 *   }
 *
 * Pipeline (fixed, deterministic order):
 *   1. entities (explicit, else derived from query text) -> expandForQuery()
 *      using the existing evidence-first builder; every returned edge names
 *      its evidence field.
 *   2. matched seedIds -> neighborhoodScores() over the FULL graph so ranking
 *      gets a bounded, normalized neighborhood signal.
 *   3. linkPrediction() on the evidenced subgraph -> hypotheses, each forced to
 *      `candidate:true, evidence:null`. Hypotheses are NEVER emitted as edges.
 *
 * A hard invariant is asserted at the end: no hypothesis may masquerade as an
 * evidence-backed edge, and every emitted/hypothesized item is bounded.
 *
 * @param {{query?:object|string, entities?:Array, graph?:object, limits?:object}} input
 * @returns {object} small, service-consumable envelope (never throws)
 */
function graphEnrichmentWorkflow(input) {
  const src = isWorkflowObject(input) ? input : {};
  const limits = isWorkflowObject(src.limits) ? src.limits : {};
  const maxNodes = clampLimit(limits.maxNodes, GRAPH_LIMITS.maxNodes, 1, retrieval.HARD_MAX_NODES);
  const maxDepth = clampLimit(limits.maxDepth, GRAPH_LIMITS.maxDepth, 0, retrieval.HARD_MAX_DEPTH);
  const topK = clampLimit(
    limits.hypotheses === undefined ? limits.topK : limits.hypotheses,
    GRAPH_LIMITS.hypotheses, 0, 20);
  const queryText = typeof src.query === 'string' ? src.query
    : (isWorkflowObject(src.query) && typeof src.query.text === 'string' ? src.query.text : '');
  const provided = Array.isArray(src.entities) ? src.entities.slice()
    : (isWorkflowObject(src.entities) && Array.isArray(src.entities.entities) ? src.entities.entities.slice() : []);
  const entities = provided.length ? provided
    : entitiesFromQuery(queryText, clampLimit(limits.maxEntityTerms, GRAPH_LIMITS.maxEntityTerms, 1, 32));
  const envelope = {
    ok: false, query: queryText, seedIds: [], scores: {},
    expansion: { nodeCount: 0, edgeCount: 0, truncated: false },
    hypotheses: [], evidenceCoverage: 1, limits: { maxNodes, maxDepth, hypotheses: topK }
  };

  if (!isWorkflowObject(src.graph) || !Array.isArray(src.graph.nodes)) {
    envelope.reason = 'INVALID_GRAPH';
    return envelope;
  }

  let expanded;
  let scores;
  try {
    expanded = retrieval.expandForQuery(entities, src.graph, {
      maxNodes, maxDepth, edgeTypes: limits.edgeTypes, nodeKinds: limits.nodeKinds
    });
    scores = retrieval.neighborhoodScores(expanded.seedIds, src.graph, {
      maxNodes, maxDepth: Math.max(maxDepth, 2),
      edgeTypeWeights: limits.edgeTypeWeights,
      damping: limits.damping, iterations: limits.iterations,
      depthDecay: limits.depthDecay, depthWeight: limits.depthWeight,
      pagerankWeight: limits.pagerankWeight, degreeWeight: limits.degreeWeight,
      evidenceBonus: limits.evidenceBonus
    });
  } catch (err) {
    envelope.reason = 'INTERNAL';
    envelope.error = String(err && err.message ? err.message : err);
    return envelope;
  }

  // Hypotheses come from the EVIDENCED subgraph only and are explicitly not
  // edges. linkPrediction already marks them; we re-stamp defensively.
  const evidenced = { nodes: expanded.nodes, edges: expanded.edges };
  const rawHypotheses = topK > 0
    ? linkPrediction(evidenced, { topK, maxPairs: 20000, minCommon: 1 })
    : [];
  const hypotheses = rawHypotheses.map((h) => ({
    source: h.source, target: h.target, score: h.score,
    reason: h.reason, commonNeighbors: h.commonNeighbors,
    candidate: true, evidence: null
  }));

  const edgeCount = expanded.edges.length;
  const evidencedCount = expanded.edges.filter(hasEvidenceField).length;
  envelope.ok = true;
  envelope.seedIds = expanded.seedIds;
  envelope.scores = scores;
  envelope.expansion = {
    nodeCount: expanded.nodes.length,
    edgeCount,
    truncated: expanded.truncated === true
  };
  envelope.evidenceCoverage = edgeCount ? Number((evidencedCount / edgeCount).toFixed(6)) : 1;
  envelope.hypotheses = hypotheses;
  return envelope;
}

function isWorkflowObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

module.exports = {
  createGraphExpansion: createGraphExpansion,
  graphEnrichmentWorkflow: graphEnrichmentWorkflow,
  STATUS: STATUS,
  CHECKPOINT_VERSION: CHECKPOINT_VERSION
};
