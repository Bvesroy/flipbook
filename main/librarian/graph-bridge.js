/* ============================================================================
   Research Librarian: graph projection bridge.

   The librarian owns proposals; the knowledge-graph engine owns the graph. This
   module is the only place the two meet, and it is deliberately optional: if the
   graph service is not installed, not initialised, or rejects a node it does not
   know, the librarian still works and its own ledger still records the proposal.

   The bridge never promotes a suggestion to a confirmed link. The graph's
   `suggest` writes an AI-origin edge that stays suggested until a person
   confirms it; `link` is called only after the reader accepts the same proposal
   here. Both are resolved lazily so either API revision works.
   ========================================================================== */

const { EDGE_STATUS } = require('./contracts');

function createGraphBridge({ logger = () => {} } = {}) {
  function service() {
    try {
      // Required lazily: the graph feature registers its singleton when its IPC
      // layer is constructed, and the librarian may be constructed first.
      const runtime = require('../graph/runtime');
      if (runtime && typeof runtime.getGraphService === 'function') return runtime.getGraphService();
    } catch (err) {
      // Feature not present in this build. Not an error.
    }
    return null;
  }

  function evidenceText(edge) {
    const parts = [];
    if (edge.explanation) parts.push(edge.explanation);
    for (const item of edge.evidence || []) {
      if (item && item.quote) parts.push(item.quote);
    }
    return parts.join(' ').slice(0, 1200) || 'Suggested by the research librarian.';
  }

  function payloadFor(edge, extra = {}) {
    return {
      from: edge.fromKey,
      to: edge.toKey,
      kind: edge.kind,
      confidence: Number(edge.confidence) || 0,
      evidence: evidenceText(edge),
      model: edge.model || null,
      promptVersion: edge.promptVersion || null,
      ...extra
    };
  }

  function suggestFn(graph) {
    if (typeof graph.suggestEdge === 'function') return graph.suggestEdge.bind(graph);
    if (typeof graph.suggest === 'function') return graph.suggest.bind(graph);
    return null;
  }

  function linkFn(graph) {
    if (typeof graph.linkEdge === 'function') return graph.linkEdge.bind(graph);
    if (typeof graph.link === 'function') return graph.link.bind(graph);
    return null;
  }

  async function suggest(edges = []) {
    const graph = service();
    const write = graph && suggestFn(graph);
    if (!write) return { ok: false, reason: 'graph-unavailable', suggested: 0 };
    let suggested = 0;
    const failures = [];
    for (const edge of edges) {
      if (!edge || !edge.fromKey || !edge.toKey) continue;
      try {
        const result = await write(payloadFor(edge));
        if (result && result.ok) suggested += 1;
        else failures.push({ edge: `${edge.fromKey}->${edge.toKey}`, reason: result && result.reason });
      } catch (err) {
        failures.push({ edge: `${edge.fromKey}->${edge.toKey}`, reason: err && err.message });
      }
    }
    if (failures.length) logger(`graph suggestions skipped: ${failures.length}`);
    return { ok: true, suggested, failures };
  }

  async function link(edge) {
    const graph = service();
    const write = graph && linkFn(graph);
    if (!write) return { ok: false, reason: 'graph-unavailable' };
    try {
      return await write(payloadFor(edge, { confidence: 1 }));
    } catch (err) {
      logger(`graph link failed: ${err && err.message}`);
      return { ok: false, reason: err && err.message };
    }
  }

  async function rebuild({ mode = 'incremental' } = {}) {
    const graph = service();
    if (!graph || typeof graph.rebuild !== 'function') return { ok: false, reason: 'graph-unavailable' };
    try {
      return await graph.rebuild({ mode });
    } catch (err) {
      logger(`graph rebuild failed: ${err && err.message}`);
      return { ok: false, reason: err && err.message };
    }
  }

  /** Keep the librarian ledger and the graph projection consistent after an
   *  accept/reject. The graph is allowed to say no; the decision still stands. */
  async function applyDecision(edge, status) {
    if (!edge) return { ok: false, reason: 'no-edge' };
    if (status === EDGE_STATUS.accepted) return link(edge);
    return { ok: true, skipped: true };
  }

  return { suggest, link, rebuild, applyDecision, available: () => Boolean(service()) };
}

module.exports = { createGraphBridge };
