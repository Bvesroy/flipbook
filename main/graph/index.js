/* ============================================================================
   Knowledge Graph: the service.

   Sits between the projection (main/graph/build.js), its storage
   (main/graph/db.js) and the renderer. Every method here answers a question the
   UI actually asks — give me the graph, give me one node's neighbourhood, what
   does this connection mean, remember my filters — rather than exposing tables.

   Two performance decisions are made here and stated so they are not mistaken
   for accidents:

   * The projection is cached and keyed by a fingerprint of the library. Opening
     the graph a second time reads the stored rows; it does not re-derive them.
     A rebuild rewrites only rows whose signature moved.
   * The snapshot is filtered and limited in the main process. A renderer never
     receives 40,000 nodes it then has to discard; it receives the visible slice
     plus a count of what was left out, and asks for more with `expand`.

   The honesty rules from the projection are enforced again at this boundary,
   because IPC is a trust boundary: an external edge must name real nodes, carry
   a confidence and carry evidence, or it is returned in `rejectedEdges`.
   ========================================================================== */

const { buildGraph } = require('./build');
const { createGraphStore } = require('./db');
const { MODES, EDGE_KINDS, NODE_KINDS } = require('./constants');

const SNAPSHOT_LIMIT = 6000;
const DEFAULT_STATE = Object.freeze({
  mode: 'global',
  scope: 'library',
  hiddenNodeKinds: [],
  hiddenEdgeKinds: [],
  showAi: false,
  labels: true,
  selected: null,
  filters: {}
});

const SCOPE_MASK = { library: 1, cloud: 2, all: 3 };

function scopeMaskOf(scope) {
  return SCOPE_MASK[scope] || 1;
}

function modeOf(mode) {
  const key = mode === 'graph' ? 'global' : String(mode || 'global');
  return MODES[key] ? key : 'global';
}

function finiteLimit(value, fallback, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(max, Math.trunc(number));
}

/**
 * @param {object} options
 * @param {import('better-sqlite3').Database} options.db
 * @param {Function} [options.broadcast] - `(channel, payload) => void`
 * @param {Function} [options.log]
 * @param {boolean} [options.autoRebuild=true] - rebuild in the background after
 *   the library changes, but only if a graph has been built before.
 */
function createGraphService(options = {}) {
  const { db, broadcast = () => {}, log = () => {} } = options;
  const autoRebuild = options.autoRebuild !== false;
  const store = createGraphStore({ db });

  let building = null;
  let stale = true;
  let lastBuiltAt = null;
  let rebuildTimer = null;
  let disposed = false;

  function notify(payload) {
    try {
      broadcast('graph:changed', payload);
    } catch (err) {
      log(`graph broadcast failed: ${err && err.message}`);
    }
  }

  /**
   * Ensure the stored projection matches the library.
   *
   * @param {{ force?: boolean, mode?: string, scope?: string }} [options]
   */
  function ensure(options = {}) {
    const started = Date.now();
    const fingerprint = store.fingerprint();
    const previous = store.readState('graph.signature');
    const counts = store.counts();

    // A build is synchronous: better-sqlite3 is synchronous and the projection
    // is pure, so there is no await between reading the library and writing the
    // projection. That is deliberate — it means a snapshot can never observe a
    // half-written graph, and the value returned here is a plain object that
    // survives structured cloning over IPC.
    if (!options.force && previous && previous.fingerprint === fingerprint && counts.nodes > 0) {
      stale = false;
      return { reused: true, fingerprint, nodes: counts.nodes, edges: counts.edges, ms: 0 };
    }
    if (building) return building;

    building = true;
    try {
      const input = store.loadInput();
      const projection = buildGraph(input, { paperLimit: input.paperLimit });
      const ms = Date.now() - started;
      const written = store.persist({
        nodes: projection.nodes,
        edges: projection.edges,
        signature: fingerprint,
        mode: options.mode || 'auto',
        scope: options.scope || 'all',
        ms
      });
      store.writeState('graph.signature', {
        fingerprint,
        at: new Date().toISOString(),
        nodes: projection.nodes.length,
        edges: projection.edges.length
      });
      store.writeState('graph.stats', projection.stats);
      store.writeState('graph.clusters', projection.clusters);
      store.writeState('graph.warnings', projection.warnings);
      stale = false;
      lastBuiltAt = new Date().toISOString();
      const result = {
        reused: false,
        fingerprint,
        ms: Date.now() - started,
        nodes: projection.nodes.length,
        edges: projection.edges.length,
        written,
        stats: projection.stats,
        clusters: projection.clusters.length,
        warnings: projection.warnings
      };
      log(`graph rebuilt in ${result.ms}ms: ${result.nodes} nodes, ${result.edges} edges (${written.insertedNodes}+${written.updatedNodes} nodes written, ${written.removedNodes} removed)`);
      notify({ at: lastBuiltAt, rebuilt: true, stats: projection.stats });
      return result;
    } finally {
      building = false;
    }
  }

  /** Mark the projection out of date. Called from the library change hook. */
  function markStale(reason = 'library') {
    stale = true;
    if (!autoRebuild || disposed) return { stale: true };
    const counts = store.counts();
    // Nothing has ever been built: do not spend work for a reader who has not
    // opened the graph. The first open will build it.
    if (!counts.nodes) return { stale: true, deferred: true };
    if (rebuildTimer) return { stale: true, scheduled: true };
    rebuildTimer = setTimeout(() => {
      rebuildTimer = null;
      if (disposed) return;
      Promise.resolve()
        .then(() => ensure({ mode: 'background' }))
        .catch((err) => log(`background graph rebuild failed (${reason}): ${err && err.message}`));
    }, 1800);
    if (rebuildTimer.unref) rebuildTimer.unref();
    return { stale: true, scheduled: true };
  }

  function modeKinds(modeKey) {
    return MODES[modeKey] || MODES.global;
  }

  /**
   * The visible graph.
   *
   * @param {object} [params]
   * @param {'library'|'cloud'|'all'} [params.scope]
   * @param {string} [params.mode]
   * @param {number} [params.limit]
   * @param {string} [params.focus] - restict to a neighbourhood of this node
   * @param {number} [params.depth=1]
   * @param {string[]} [params.nodeKinds]
   * @param {string[]} [params.edgeKinds]
   * @param {boolean} [params.showAi]
   * @param {object[]} [params.extraEdges]
   */
  function snapshot(params = {}) {
    const scope = SCOPE_MASK[params.scope] ? params.scope : 'library';
    const modeKey = modeOf(params.mode);
    const mode = modeKinds(modeKey);
    const mask = scopeMaskOf(scope);
    const limit = finiteLimit(params.limit, SNAPSHOT_LIMIT, 20000);

    const ensureResult = ensure({ mode: `snapshot:${modeKey}` });
    const allNodes = store.nodes();
    const allEdges = store.edges();

    const allowedNodeKinds = new Set(
      Array.isArray(params.nodeKinds) && params.nodeKinds.length
        ? params.nodeKinds.filter((kind) => NODE_KINDS.includes(kind))
        : mode.nodeKinds
    );
    const allowedEdgeKinds = new Set(
      Array.isArray(params.edgeKinds) && params.edgeKinds.length
        ? params.edgeKinds.filter((kind) => EDGE_KINDS[kind])
        : mode.edgeKinds
    );
    const showAi = Boolean(params.showAi);

    let visibleNodes = allNodes.filter((node) => (node.scopeMask & mask) !== 0 && allowedNodeKinds.has(node.kind));
    let visibleEdges = allEdges.filter((edge) => allowedEdgeKinds.has(edge.kind) && (showAi || edge.origin !== 'ai'));

    // Focus: a bounded walk from one node. Used by "focus mode" and by the
    // side panel, and deliberately computed from the filtered edge set so a
    // focus never pulls in a kind the current mode hides.
    if (params.focus) {
      const depth = finiteLimit(params.depth, 1, 4);
      const present = new Set(visibleNodes.map((node) => node.id));
      if (present.has(String(params.focus))) {
        const adjacency = new Map();
        for (const edge of visibleEdges) {
          if (!present.has(edge.from) || !present.has(edge.to)) continue;
          if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
          if (!adjacency.has(edge.to)) adjacency.set(edge.to, []);
          adjacency.get(edge.from).push(edge.to);
          adjacency.get(edge.to).push(edge.from);
        }
        const keep = new Set([String(params.focus)]);
        let frontier = [String(params.focus)];
        for (let level = 0; level < depth; level += 1) {
          const next = [];
          for (const id of frontier) {
            for (const neighbour of adjacency.get(id) || []) {
              if (keep.has(neighbour)) continue;
              keep.add(neighbour);
              next.push(neighbour);
            }
          }
          frontier = next;
          if (!frontier.length) break;
        }
        visibleNodes = visibleNodes.filter((node) => keep.has(node.id));
        visibleEdges = visibleEdges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
      }
    }

    const total = visibleNodes.length;
    let truncated = false;
    if (total > limit) {
      truncated = true;
      const ranked = [...visibleNodes].sort((a, b) => b.importance - a.importance || a.id.localeCompare(b.id));
      const kept = new Set(ranked.slice(0, limit).map((node) => node.id));
      visibleNodes = visibleNodes.filter((node) => kept.has(node.id));
      visibleEdges = visibleEdges.filter((edge) => kept.has(edge.from) && kept.has(edge.to));
    }

    const nodeIds = new Set(visibleNodes.map((node) => node.id));
    const rejectedEdges = [];
    const extra = Array.isArray(params.extraEdges) ? params.extraEdges.slice(0, 2000) : [];
    for (const edge of extra) {
      const spec = edge && EDGE_KINDS[edge.kind];
      if (!spec) { rejectedEdges.push({ edge, reason: 'unknown-kind' }); continue; }
      if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) { rejectedEdges.push({ edge, reason: 'unknown-node' }); continue; }
      if (edge.origin !== 'integration') { rejectedEdges.push({ edge, reason: 'origin-not-integration' }); continue; }
      if (!Number.isFinite(Number(edge.confidence)) || Number(edge.confidence) <= 0) { rejectedEdges.push({ edge, reason: 'confidence-required' }); continue; }
      if (!edge.evidence || String(edge.evidence).trim().length < 12) { rejectedEdges.push({ edge, reason: 'evidence-required' }); continue; }
      rejectedEdges.push({ edge, reason: 'not-persisted' });
    }

    const clusterSizes = new Map();
    for (const node of visibleNodes) {
      const id = node.meta && node.meta.cluster;
      if (!id) continue;
      const entry = clusterSizes.get(id) || { id, size: 0, label: null, topKind: null, sample: [] };
      entry.size += 1;
      if (!entry.label) entry.label = node.label;
      if (entry.sample.length < 5) entry.sample.push({ id: node.id, label: node.label, kind: node.kind });
      clusterSizes.set(id, entry);
    }
    const counts = store.counts();
    const storedStats = store.readState('graph.stats') || {};

    return {
      ok: true,
      scope,
      mode: modeKey,
      nodes: visibleNodes,
      edges: visibleEdges,
      clusters: [...clusterSizes.values()].filter((cluster) => cluster.size >= 3).sort((a, b) => b.size - a.size),
      stats: {
        visibleNodes: visibleNodes.length,
        visibleEdges: visibleEdges.length,
        totalNodes: total,
        storedNodes: counts.nodes,
        storedEdges: counts.edges,
        documents: visibleNodes.filter((node) => node.kind === 'book' || node.kind === 'paper').length,
        hiddenByMode: allNodes.length - allNodes.filter((node) => allowedNodeKinds.has(node.kind)).length,
        nodeKinds: storedStats.nodeKinds || {},
        edgeKinds: storedStats.edgeKinds || {},
        generatedAt: lastBuiltAt
      },
      truncated,
      limit,
      rejectedEdges,
      build: ensureResult
    };
  }

  /** One hop out from a node, regardless of what the current view holds. */
  function expand(params = {}) {
    const id = String(params.nodeId || params.id || '');
    if (!id) return { ok: false, error: 'A node id is required.', code: 'invalid' };
    ensure();
    const node = store.node(id);
    if (!node) return { ok: false, error: 'That node is no longer in the graph.', code: 'not-found' };
    const incident = store.edgesAround(id);
    const kinds = Array.isArray(params.edgeKinds) && params.edgeKinds.length ? new Set(params.edgeKinds) : null;
    const limit = finiteLimit(params.limit, 200, 2000);
    const edges = incident.filter((edge) => !kinds || kinds.has(edge.kind)).slice(0, limit);
    const nodes = new Map([[node.id, node]]);
    for (const edge of edges) {
      const peerId = edge.from === id ? edge.to : edge.from;
      const peer = store.node(peerId);
      if (peer) nodes.set(peer.id, peer);
    }
    return { ok: true, node, nodes: [...nodes.values()], edges, truncated: incident.length > edges.length };
  }

  /**
   * Everything known about one node, including what each edge means.
   */
  function inspect(nodeId) {
    const id = String(nodeId || '');
    ensure();
    const node = store.node(id);
    if (!node) return { ok: false, error: 'That node is no longer in the graph.', code: 'not-found' };
    const edges = store.edgesAround(id).map((edge) => {
      const peerId = edge.from === id ? edge.to : edge.from;
      const peer = store.node(peerId);
      return {
        ...edge,
        direction: edge.directed ? (edge.from === id ? 'out' : 'in') : 'none',
        kindLabel: (EDGE_KINDS[edge.kind] && EDGE_KINDS[edge.kind].label) || edge.kind,
        // A declared concept membership is a fact even though the *kind* is one
        // that can also be inferred. What decides is the origin, not the label.
        inferred: edge.origin === 'text' || edge.origin === 'embedding' || edge.origin === 'ai',
        peer: peer ? { id: peer.id, label: peer.label, kind: peer.kind, sublabel: peer.sublabel, importance: peer.importance } : null,
        peerId
      };
    }).filter((edge) => edge.peer);
    const byKind = {};
    for (const edge of edges) byKind[edge.kind] = (byKind[edge.kind] || 0) + 1;
    return {
      ok: true,
      node,
      edges: edges.sort((a, b) => b.confidence - a.confidence || b.peer.importance - a.peer.importance),
      counts: { total: edges.length, byKind },
      citations: edges.filter((edge) => edge.kind === 'citation').length,
      inferences: edges.filter((edge) => edge.inferred).length,
      userLinks: edges.filter((edge) => edge.origin === 'user').length,
      suggestions: edges.filter((edge) => edge.origin === 'ai').length
    };
  }

  function search(params = {}) {
    const query = String(params.query || params.q || '').trim();
    if (!query) return { ok: true, items: [] };
    const mask = scopeMaskOf(params.scope);
    const needle = query.toLowerCase();
    const limit = finiteLimit(params.limit, 40, 200);
    const items = store.nodes()
      .filter((node) => (node.scopeMask & mask) !== 0)
      .filter((node) => node.label.toLowerCase().includes(needle)
        || (node.sublabel && node.sublabel.toLowerCase().includes(needle))
        || (node.meta && node.meta.canonicalKey && String(node.meta.canonicalKey).toLowerCase().includes(needle)))
      .sort((a, b) => {
        const aStarts = a.label.toLowerCase().startsWith(needle) ? 0 : 1;
        const bStarts = b.label.toLowerCase().startsWith(needle) ? 0 : 1;
        return aStarts - bStarts || b.importance - a.importance || a.label.localeCompare(b.label);
      })
      .slice(0, limit)
      .map((node) => ({
        id: node.id,
        kind: node.kind,
        label: node.label,
        sublabel: node.sublabel,
        importance: node.importance,
        degree: node.degree
      }));
    return { ok: true, items, query };
  }

  function link(payload = {}) {
    const result = store.saveExternalEdge({ ...payload, origin: 'user' });
    if (result.ok) notify({ at: new Date().toISOString(), linked: result.id });
    return result;
  }

  function suggest(payload = {}) {
    const result = store.saveExternalEdge({ ...payload, origin: 'ai' });
    if (result.ok) notify({ at: new Date().toISOString(), suggested: result.id });
    return result;
  }

  function confirm(edgeId) {
    const result = store.confirmExternalEdge(edgeId);
    if (result.ok) notify({ at: new Date().toISOString(), confirmed: edgeId });
    return result;
  }

  function unlink(edgeId) {
    const result = store.removeExternalEdge(edgeId);
    if (result.ok) notify({ at: new Date().toISOString(), unlinked: edgeId });
    return result;
  }

  function pin(params = {}) {
    const id = String(params.nodeId || params.id || '');
    if (!id) return { ok: false, error: 'A node id is required.', code: 'invalid' };
    const pinned = params.pinned !== false;
    store.setPinned(id, pinned);
    return { ok: true, nodeId: id, pinned };
  }

  function state() {
    const stored = store.readState('graph.state');
    return {
      ok: true,
      state: {
        ...DEFAULT_STATE,
        ...(stored && typeof stored === 'object' ? stored : {}),
        filters: { ...DEFAULT_STATE.filters, ...(stored && stored.filters ? stored.filters : {}) }
      }
    };
  }

  function saveState(patch = {}) {
    const current = state().state;
    const next = {
      ...current,
      ...patch,
      filters: { ...current.filters, ...(patch.filters && typeof patch.filters === 'object' ? patch.filters : {}) }
    };
    // Only the fields the surface owns are persisted. A renderer cannot smuggle
    // a build signature or a layout blob into the state row.
    const sanitized = {
      mode: modeOf(next.mode),
      scope: SCOPE_MASK[next.scope] ? next.scope : 'library',
      hiddenNodeKinds: Array.isArray(next.hiddenNodeKinds) ? next.hiddenNodeKinds.filter((kind) => NODE_KINDS.includes(kind)).slice(0, 20) : [],
      hiddenEdgeKinds: Array.isArray(next.hiddenEdgeKinds) ? next.hiddenEdgeKinds.filter((kind) => EDGE_KINDS[kind]).slice(0, 20) : [],
      showAi: Boolean(next.showAi),
      labels: next.labels !== false,
      selected: next.selected ? String(next.selected).slice(0, 200) : null,
      filters: next.filters && typeof next.filters === 'object' ? next.filters : {},
      savedAt: new Date().toISOString()
    };
    store.writeState('graph.state', sanitized);
    return { ok: true, state: sanitized };
  }

  function layout() {
    const positions = Object.fromEntries(store.readLayout());
    return { ok: true, positions };
  }

  function saveLayout(entries) {
    const written = store.writeLayout(Array.isArray(entries) ? entries : []);
    return { ok: true, written };
  }

  function clusters(params = {}) {
    ensure();
    const mask = scopeMaskOf(params.scope);
    const stored = store.readState('graph.clusters');
    if (Array.isArray(stored) && stored.length) {
      const known = new Map(stored.map((cluster) => [cluster.id, cluster]));
      const counts = new Map();
      for (const node of store.nodes()) {
        if ((node.scopeMask & mask) === 0) continue;
        const id = node.meta && node.meta.cluster;
        if (!id) continue;
        const entry = counts.get(id) || {
          id,
          label: (known.get(id) && known.get(id).label) || id,
          topKind: (known.get(id) && known.get(id).topKind) || null,
          sample: (known.get(id) && known.get(id).sample) || [],
          size: 0
        };
        entry.size += 1;
        counts.set(id, entry);
      }
      const list = [...counts.values()].filter((cluster) => cluster.size >= 3).sort((a, b) => b.size - a.size);
      return { ok: true, clusters: list, source: 'projection' };
    }
    // A fallback for an empty graph: no clusters is the honest answer.
    return { ok: true, clusters: [], source: 'empty' };
  }

  function stats() {
    const ensureResult = ensure();
    return {
      ok: true,
      stats: store.readState('graph.stats') || {},
      counts: store.counts(),
      signature: store.readState('graph.signature'),
      warnings: store.readState('graph.warnings') || [],
      builds: store.builds(8),
      lastBuiltAt,
      build: ensureResult
    };
  }

  function rebuild(params = {}) {
    stale = true;
    return ensure({ force: true, mode: params.mode === 'full' ? 'full' : 'incremental', scope: params.scope || 'all' });
  }

  function dispose() {
    disposed = true;
    if (rebuildTimer) clearTimeout(rebuildTimer);
    rebuildTimer = null;
  }

  return {
    ensure,
    markStale,
    snapshot,
    expand,
    inspect,
    search,
    link,
    suggest,
    confirm,
    unlink,
    pin,
    state,
    saveState,
    layout,
    saveLayout,
    clusters,
    stats,
    rebuild,
    dispose,
    edges: () => store.edges(),
    nodes: () => store.nodes(),
    _store: store
  };
}

module.exports = { createGraphService, SNAPSHOT_LIMIT };
