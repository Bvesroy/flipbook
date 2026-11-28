'use strict';

/**
 * Explainable relevance metrics for the unified discovery layer (INTERFACE.md
 * §6/§7). Pure CommonJS: no Electron, no clock, no network, no dependencies.
 *
 * THE HONESTY RULE (shared with `graph/evidence.js` and `graph/builder.js`):
 * every number and every explanation is derived ONLY from observations handed
 * to this module. With no attempts, successRate is null — never 0. With no
 * evidence-backed path, `explainConnection` reports that, never a guess.
 * All exports are total over hostile input: no throws, no input mutation.
 */

const algorithms = require('../graph/algorithms');

/** Coerce to a finite number or fall back. @param {unknown} v @param {number} fallback @returns {number} */
function number(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** @param {number} n @param {number} digits @returns {number} */
function round(n, digits) {
  const factor = Math.pow(10, digits);
  return Math.round(n * factor) / factor;
}

/** @param {unknown} v @returns {boolean} plain object, not array/null */
function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** @param {unknown} v @returns {boolean} a real, non-empty evidence string */
function hasEvidence(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Shared accumulator behind `createMetrics` and `aggregateSourceStats`.
 * Kept deliberately identical to the original `createMetrics` state machine so
 * the public `createMetrics()` contract does not change by a single field.
 * @returns {{ingest:Function, snapshot:Function, reset:Function}}
 */
function createAccumulator() {
  const sources = new Map();
  let searches = 0;
  let completed = 0;
  let failed = 0;
  let cancelled = 0;
  let results = 0;
  let deduped = 0;
  let rankMs = 0;
  let rankings = 0;

  function bucket(source) {
    const id = String(source == null ? 'unknown' : source);
    if (!sources.has(id)) {
      sources.set(id, {
        source: id,
        attempts: 0,
        complete: 0,
        failed: 0,
        cancelled: 0,
        documents: 0,
        totalMs: 0,
        reasons: {}
      });
    }
    return sources.get(id);
  }

  /** @param {unknown} event progressive-search event */
  function ingest(event) {
    if (!isObj(event)) return;
    const b = bucket(event.source);
    switch (event.type) {
      case 'status': {
        const status = String(event.status || '');
        if (status === 'searching') { b.attempts += 1; searches += 1; }
        else if (status === 'complete') { b.complete += 1; completed += 1; }
        else if (status === 'failed') {
          b.failed += 1;
          failed += 1;
          const reason = String(event.error && (event.error.code || event.error.reason) || 'unknown');
          b.reasons[reason] = (b.reasons[reason] || 0) + 1;
        } else if (status === 'cancelled') { b.cancelled += 1; cancelled += 1; }
        if (Number.isFinite(Number(event.ms))) b.totalMs += Math.max(0, Number(event.ms));
        break;
      }
      case 'results': {
        const count = Array.isArray(event.documents) ? event.documents.length : number(event.count, 0);
        b.documents += count;
        results += count;
        break;
      }
      case 'dedupe':
        deduped += number(event.removed, 0);
        break;
      case 'ranked':
        rankings += 1;
        if (Number.isFinite(Number(event.ms))) rankMs += Math.max(0, Number(event.ms));
        break;
      case 'done':
        if (event.partial) failed += 1;
        break;
      default:
        break;
    }
  }

  /** @returns {object} JSON-safe diagnostic snapshot with honest null rates */
  function snapshot() {
    const rows = Array.from(sources.values()).map((b) => Object.assign({}, b, {
      successRate: b.attempts > 0 ? b.complete / b.attempts : null,
      avgMs: b.attempts > 0 ? b.totalMs / b.attempts : null
    }));
    rows.sort((a, b) => a.source.localeCompare(b.source));
    return {
      searches,
      completed,
      failed,
      cancelled,
      results,
      deduped,
      rankings,
      avgRankMs: rankings > 0 ? rankMs / rankings : null,
      sources: rows
    };
  }

  function reset() {
    sources.clear();
    searches = completed = failed = cancelled = results = deduped = rankings = rankMs = 0;
  }

  return { ingest, snapshot, reset };
}

/**
 * Stateful metrics collector used by `integration.js` (preserved export).
 * Call `ingest(event)` per progressive-search event and `snapshot()` to read.
 * @returns {{ingest:Function, snapshot:Function, reset:Function}}
 */
function createMetrics() {
  return createAccumulator();
}

/**
 * Pure, one-shot version of the collector: aggregate a batch of search events
 * into the SAME snapshot shape as `createMetrics().snapshot()`.
 * @param {unknown} events array of progressive-search events
 * @returns {object} {searches, completed, failed, cancelled, results, deduped, rankings, avgRankMs, sources}
 */
function aggregateSourceStats(events) {
  const acc = createAccumulator();
  for (const event of (Array.isArray(events) ? events : [])) acc.ingest(event);
  return acc.snapshot();
}

/**
 * Extract unique ids (first occurrence wins) from an id list or `{id}` list.
 * @param {unknown} value
 * @returns {string[]}
 */
function idList(value) {
  const out = [];
  const seen = new Set();
  for (const item of (Array.isArray(value) ? value : [])) {
    const id = typeof item === 'string' ? item : (isObj(item) && typeof item.id === 'string' ? item.id : '');
    if (id && !seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

/**
 * Measure ranking stability between two ordered id lists. Membership counts
 * are exact; `orderPreserved` is the concordant fraction of same-item pairs
 * (Kendall-style, bounded by `maxPairs`) and is null when <2 items are shared.
 * No score is invented when either list is empty.
 * @param {unknown} beforeIds ordered ids before re-ranking
 * @param {unknown} afterIds ordered ids after re-ranking
 * @param {{maxPairs?:number}} [opts]
 * @returns {object} counts, added/removed ids, jaccard overlap, retention, pair concordance
 */
function rankStability(beforeIds, afterIds, opts) {
  const before = idList(beforeIds);
  const after = idList(afterIds);
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const common = before.filter((id) => afterSet.has(id));
  const added = after.filter((id) => !beforeSet.has(id));
  const removed = before.filter((id) => !beforeSet.has(id));
  const unionSize = beforeSet.size + added.length;

  const posBefore = new Map(before.map((id, i) => [id, i]));
  const posAfter = new Map(after.map((id, i) => [id, i]));
  const requested = number(opts && opts.maxPairs, 20000);
  const maxPairs = Math.max(1, Math.trunc(requested));
  let concordant = 0;
  let discordant = 0;
  let pairs = 0;
  let truncated = false;
  for (let i = 0; i < common.length && !truncated; i += 1) {
    for (let j = i + 1; j < common.length; j += 1) {
      if (pairs >= maxPairs) { truncated = true; break; }
      pairs += 1;
      const sameDirection = (posBefore.get(common[i]) < posBefore.get(common[j])) ===
        (posAfter.get(common[i]) < posAfter.get(common[j]));
      if (sameDirection) concordant += 1; else discordant += 1;
    }
  }

  return {
    beforeCount: before.length,
    afterCount: after.length,
    commonCount: common.length,
    common,
    added,
    removed,
    overlap: unionSize ? round(common.length / unionSize, 4) : null,
    retention: before.length ? round(common.length / before.length, 4) : null,
    concordantPairs: concordant,
    discordantPairs: discordant,
    orderPreserved: pairs ? round(concordant / pairs, 4) : null,
    truncated
  };
}

/* Edge-type phrases. `forward` is used when the traversed hop follows the
 * stored edge direction; `reverse` when the path walks against it. */
const EDGE_PHRASES = Object.freeze({
  cites: Object.freeze({ forward: 'cites', reverse: 'is cited by' }),
  related: Object.freeze({ forward: 'is related to', reverse: 'is related to' }),
  part_of: Object.freeze({ forward: 'is part of', reverse: 'contains' }),
  same_as: Object.freeze({ forward: 'is the same work as', reverse: 'is the same work as' }),
  authored: Object.freeze({ forward: 'authored', reverse: 'was authored by' }),
  derived_from: Object.freeze({ forward: 'is derived from', reverse: 'is the source for' }),
  published_at: Object.freeze({ forward: 'was published at', reverse: 'is the venue of' })
});

/** @param {string} type @param {boolean} forward @returns {string} */
function phraseFor(type, forward) {
  const phrases = EDGE_PHRASES[type];
  if (!phrases) return String(type || 'is linked to').replace(/_/g, ' ');
  return forward ? phrases.forward : phrases.reverse;
}

/** @param {unknown} node @param {string} id @returns {string} */
function labelOf(node, id) {
  const label = isObj(node) && typeof node.label === 'string' ? node.label.trim() : '';
  return label || id;
}

/**
 * Resolve a real, evidence-backed path between two graph nodes. Uses the
 * read-only `algorithms.shortestPath` over the supplied graph and maps every
 * node pair back to the ACTUAL edges; a hop with no evidenced edge invalidates
 * the path. Parallel evidenced edges are all reported (corroboration).
 * @param {object} graph {nodes, edges}
 * @param {string} fromId
 * @param {string} toId
 * @param {Map<string,object>} byId
 * @returns {{hops:Array, evidence:string[], confidence:number}|null}
 */
function evidencedPath(graph, fromId, toId, byId) {
  const path = algorithms.shortestPath(graph, fromId, toId, { directed: false });
  if (!path || !Array.isArray(path.path) || path.path.length < 2) return null;
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  const hops = [];
  const evidence = [];
  let weakest = 1;
  for (let i = 0; i + 1 < path.path.length; i += 1) {
    const a = path.path[i];
    const b = path.path[i + 1];
    const found = edges.filter((edge) => isObj(edge) && hasEvidence(edge.evidence) &&
      ((edge.source === a && edge.target === b) || (edge.source === b && edge.target === a)));
    if (!found.length) return null;
    const phrases = [];
    let bestWeight = 0;
    for (const edge of found) {
      const phrase = phraseFor(edge.type, edge.source === a);
      if (!phrases.includes(phrase)) phrases.push(phrase);
      if (!evidence.includes(edge.evidence)) evidence.push(edge.evidence);
      bestWeight = Math.max(bestWeight, number(edge.weight, 1));
    }
    hops.push({ from: a, to: b, phrases });
    weakest = Math.min(weakest, Math.max(0, bestWeight));
  }
  // Explainability heuristic (NOT a probability): weakest corroborated hop
  // weight discounted by hop count; 1 for a single weight-1 edge, lower for
  // indirect paths. Only observed weights and the real hop count enter it.
  return { hops, evidence, confidence: round(Math.min(1, weakest / hops.length), 4) };
}

/**
 * Explain why two discovered nodes are connected, using ONLY real graph edges.
 * Accepts node objects or ids for `sourceNode`/`targetNode`. The returned
 * `evidence` entries are verbatim `edge.evidence` strings; none are generated.
 * `reason` names only observed edge types and observed node labels.
 * @param {object|string} sourceNode
 * @param {object|string} targetNode
 * @param {object} graph {nodes:Array<{id,kind,label,evidence,props}>, edges:Array<{source,target,type,weight,evidence}>}
 * @returns {{reason:string, evidence:string[], confidence:number}}
 */
function explainConnection(sourceNode, targetNode, graph) {
  const g = isObj(graph) ? graph : {};
  const nodes = Array.isArray(g.nodes) ? g.nodes : [];
  const byId = new Map(nodes.filter(isObj).map((node) => [node.id, node]));
  const sourceId = typeof sourceNode === 'string' ? sourceNode : (isObj(sourceNode) ? sourceNode.id : '');
  const targetId = typeof targetNode === 'string' ? targetNode : (isObj(targetNode) ? targetNode.id : '');
  const sourceLabel = labelOf(typeof sourceNode === 'string' ? byId.get(sourceId) : sourceNode, sourceId);
  const targetLabel = labelOf(typeof targetNode === 'string' ? byId.get(targetId) : targetNode, targetId);

  const unresolved = (text) => ({ reason: text, evidence: [], confidence: 0 });
  if (!sourceId || !targetId || !byId.has(sourceId) || !byId.has(targetId)) {
    return unresolved(`No evidence-backed connection between ${sourceLabel || 'source'} and ${targetLabel || 'target'}`);
  }
  if (sourceId === targetId) {
    const node = byId.get(sourceId);
    return {
      reason: `Same node: ${sourceLabel}`,
      evidence: hasEvidence(node.evidence) ? [node.evidence] : [],
      confidence: 1
    };
  }

  const path = evidencedPath(g, sourceId, targetId, byId);
  if (!path) return unresolved(`No evidence-backed connection between ${sourceLabel} and ${targetLabel}`);

  const parts = path.hops.map((hop) => {
    const labels = [labelOf(byId.get(hop.from), hop.from), labelOf(byId.get(hop.to), hop.to)];
    return `${labels[0]} ${hop.phrases.join(' and ')} ${labels[1]}`;
  });
  return {
    reason: parts.join(' → '),
    evidence: path.evidence,
    confidence: path.confidence
  };
}

/**
 * Compact, UI-facing summary of a search report. Accepts a metrics snapshot,
 * a `done`/status-style envelope, or a raw event array. Missing facts stay null
 * or are omitted from the headline — no fabricated counts or durations.
 * @param {unknown} report
 * @returns {object} {query, headline, state, resultCount, sourceCount, elapsedMs, failed, cancelled, deduped, warnings, sources}
 */
function summarizeSearch(report) {
  const events = Array.isArray(report) ? report
    : (isObj(report) && Array.isArray(report.events) ? report.events : null);
  const stats = events ? aggregateSourceStats(events) : null;
  const r = isObj(report) ? report : {};
  const data = isObj(r.data) ? r.data : {};
  const counts = isObj(r.counts) ? r.counts : (isObj(data.counts) ? data.counts : {});

  function pick() {
    for (const value of arguments) {
      if (Number.isFinite(value)) return value;
      const n = Number(value);
      if (value !== null && value !== undefined && value !== '' && Number.isFinite(n)) return n;
    }
    return null;
  }
  const firstString = (...values) => {
    for (const value of values) if (typeof value === 'string' && value.trim()) return value.trim();
    return null;
  };

  const resultCount = pick(r.total, data.total, r.results, data.results, r.resultCount, data.resultCount);
  const elapsedMs = pick(r.elapsedMs, data.elapsedMs);
  const failed = pick(r.failed, counts.failed, data.failed, stats && stats.failed);
  const cancelled = pick(r.cancelled, counts.cancelled, data.cancelled, stats && stats.cancelled);
  const deduped = pick(r.deduped, data.deduped, stats && stats.deduped);

  const sourceRows = (Array.isArray(r.sources) ? r.sources : (Array.isArray(data.sources) ? data.sources : []))
    .filter((row) => isObj(row) && (Number.isFinite(row.attempts) || Number.isFinite(row.documents)));
  const sourceCount = sourceRows.length ? sourceRows.length : null;
  const sources = sourceRows.map((row) => ({
    source: String(row.source == null ? 'unknown' : row.source),
    attempts: pick(row.attempts),
    complete: pick(row.complete),
    failed: pick(row.failed),
    documents: pick(row.documents),
    successRate: pick(row.successRate),
    avgMs: pick(row.avgMs)
  })).sort((a, b) => a.source.localeCompare(b.source));

  const partial = r.partial === true || data.partial === true;
  const declaredState = firstString(r.state, data.state);
  const state = partial ? 'partial' : (declaredState || 'unknown');

  const pieces = [];
  if (resultCount !== null) pieces.push(`${resultCount} result${resultCount === 1 ? '' : 's'}`);
  if (sourceCount !== null) pieces.push(`from ${sourceCount} source${sourceCount === 1 ? '' : 's'}`);
  if (elapsedMs !== null) pieces.push(`in ${round(elapsedMs, 1)} ms`);
  if (partial) pieces.push('(partial)');

  const warnings = [];
  if (failed !== null && failed > 0) warnings.push(`${failed} failed source attempt${failed === 1 ? '' : 's'}`);
  if (cancelled !== null && cancelled > 0) warnings.push(`${cancelled} cancelled`);
  if (partial) warnings.push('search ended partially');

  return {
    query: firstString(r.query, data.query, r.text, data.text),
    headline: pieces.length ? pieces.join(' ') : 'Search summary unavailable',
    state,
    resultCount,
    sourceCount,
    elapsedMs,
    failed,
    cancelled,
    deduped,
    warnings,
    sources
  };
}

module.exports = {
  createMetrics,
  aggregateSourceStats,
  rankStability,
  explainConnection,
  summarizeSearch
};
