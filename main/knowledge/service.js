/* ============================================================================
   Knowledge Evolution: the service that ties the evidence to the questions.

   One shared data model, no second index. The service reads the library tables
   the app already maintains, builds one graph, persists it content-addressed,
   and answers the seven questions Feature 07 asks:

     map        what does my research knowledge look like now?
     timeline   what did it look like before, and what changed?
     clusters   which groups of research belong together?
     gaps       what foundations is this collection thin on?
     pathway    in what order should I approach a target subject?
     identity   what does my activity say I work on, and can I correct it?
     discovery  what should I read next, and why?

   Every response carries `caveat` strings from contracts.js so the UI cannot
   render an inference as a measurement. Nothing here writes a library table;
   the only writes are to `knowledge_*` and `library_state`.

   Rebuild policy: a cheap revision fingerprint decides whether the graph is
   stale. Opening the panel must not rebuild a 20,000-document graph; changing
   the library must not leave the panel showing yesterday's map. The fingerprint
   is counts plus the newest timestamp in each evidence table, which is cheap,
   and a rebuild is content-addressed, so an unnecessary rebuild costs one hash
   and no new rows.
   ========================================================================== */

const { collect } = require('./sources');
const { buildGraph, hydrateGraph, indexNodes, activityAsOf } = require('./build');
const { createKnowledgeStore } = require('./store');
const {
  GAP_CAVEAT,
  IDENTITY_CAVEAT,
  PATHWAY_CAVEAT,
  RECOMMENDATION_CAVEAT,
  LIMITS,
  nodeId,
  timestamp,
  monthKey,
  slugify
} = require('./contracts');
const { subjectFor, subjectById, disciplineLabel } = require('./taxonomy');

/**
 * Engines are loaded lazily and a missing one degrades that surface only.
 *
 * The knowledge section is additive: it must not be able to stop the window
 * opening because one of its analysis modules is absent from a build. A require
 * at module load time would throw before the constructor's try/catch in
 * main/ipc.js could catch it, which is exactly the failure this avoids.
 */
const moduleCache = new Map();
function engine(name, logger) {
  if (moduleCache.has(name)) return moduleCache.get(name);
  let loaded = null;
  try {
    loaded = require(`./${name}`);
  } catch (err) {
    if (typeof logger === 'function') logger(`knowledge engine '${name}' unavailable: ${err && err.message}`);
    loaded = null;
  }
  moduleCache.set(name, loaded);
  return loaded;
}

function unavailable(surface) {
  return {
    ok: false,
    reason: 'unavailable',
    message: `The ${surface} analysis is not present in this build. The rest of the knowledge map still works.`
  };
}

const REVISION_KEY = 'knowledge.revision';
const GRAPH_KEY = 'knowledge.graphId';

/** Tables whose change should invalidate the cached graph. */
const REVISION_QUERIES = [
  ['books', 'SELECT COUNT(*) AS n, COALESCE(MAX(created_at), \'\') AS t, COALESCE(MAX(modified_at), \'\') AS u, COALESCE(MAX(last_opened_at), \'\') AS o FROM books'],
  ['notes', 'SELECT COUNT(*) AS n, COALESCE(MAX(created_at), \'\') AS t FROM notes'],
  ['annotations', 'SELECT COUNT(*) AS n, COALESCE(MAX(created_at), \'\') AS t FROM annotations'],
  ['bookmarks', 'SELECT COUNT(*) AS n, COALESCE(MAX(created_at), \'\') AS t FROM bookmarks'],
  ['page_visits', 'SELECT COUNT(*) AS n, COALESCE(MAX(visited_at), \'\') AS t FROM page_visits'],
  ['reading_history', 'SELECT COUNT(*) AS n, COALESCE(MAX(recorded_at), \'\') AS t FROM reading_history'],
  ['research_papers', 'SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), \'\') AS t FROM research_papers'],
  ['research_edges', 'SELECT COUNT(*) AS n, COALESCE(MAX(created_at), \'\') AS t FROM research_edges'],
  ['document_links', 'SELECT COUNT(*) AS n, COALESCE(MAX(created_at), \'\') AS t FROM document_links'],
  ['librarian_edges', 'SELECT COUNT(*) AS n, COALESCE(MAX(updated_at), \'\') AS t FROM librarian_edges'],
  ['reading_sessions', 'SELECT COUNT(*) AS n, COALESCE(MAX(created_at), \'\') AS t FROM reading_sessions']
];

/** Stable string for the fingerprint; missing tables simply contribute nothing. */
function revisionOf(db, log) {
  const parts = [];
  for (const [name, sql] of REVISION_QUERIES) {
    try {
      const row = db.prepare(sql).get();
      if (!row) continue;
      parts.push(`${name}:${Number(row.n) || 0}:${row.t || ''}:${row.u || ''}:${row.o || ''}`);
    } catch (_) {
      // An optional table that does not exist is not a revision change.
    }
  }
  // Cluster edits and overrides also change what the panel must show.
  try {
    parts.push(`cluster_edits:${db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(created_at), \'\') AS t FROM knowledge_cluster_events').get().n}`);
  } catch (err) {
    log(`revision: cluster edits unreadable: ${err && err.message}`);
  }
  try {
    parts.push(`overrides:${db.prepare('SELECT COUNT(*) AS n FROM knowledge_identity_overrides').get().n}`);
  } catch (err) {
    log(`revision: overrides unreadable: ${err && err.message}`);
  }
  return parts.join('|');
}

/**
 * @param {object} options
 * @param {object} options.store - createStore() from main/store.js
 * @param {string} [options.booksDir] - highlight sidecar directory
 * @param {object} [options.research] - the discovery service, for recommendations
 * @param {Function} [options.now]
 * @param {Function} [options.log]
 */
function createKnowledgeService(options = {}) {
  const store = options.store;
  if (!store || typeof store.getDb !== 'function') throw new Error('knowledge service needs the library store');
  const db = store.getDb();
  if (!db) throw new Error('knowledge service needs an open database');
  const log = typeof options.log === 'function' ? options.log : () => {};
  const clock = typeof options.now === 'function' ? options.now : () => new Date().toISOString();
  const research = options.research || null;
  const booksDir = options.booksDir || null;

  const kstore = createKnowledgeStore({ db, log });

  const state = {
    sources: null,
    graph: null,
    clusterCache: null,
    builtAt: null,
    revision: null,
    lastReason: null
  };

  // ------------------------------------------------------------- evidence --

  /** Collect + build without persisting. Used by live and historical views. */
  function buildAt(asOf = null) {
    const sources = collect({
      db,
      booksDir,
      now: clock(),
      log: (message) => log(message)
    });
    return { sources, graph: buildGraph(sources, { asOf }) };
  }

  function revision() {
    return revisionOf(db, log);
  }

  /**
   * Whether a cached graph no longer matches the library.
   *
   * No cached graph is not "stale" - it is "not built yet", which `status().ready`
   * reports. Conflating the two made a freshly built map claim it was out of date.
   */
  function stale() {
    if (!state.graph) return false;
    return state.revision !== revision();
  }

  /**
   * Ensure a current graph exists.
   *
   * Fast path: if the stored revision matches and the last snapshot's graph is
   * on disk, reuse the snapshot payload. Slow path: collect and build.
   */
  function ensure({ force = false } = {}) {
    const current = revision();
    if (!force && state.graph && state.revision === current) return state;

    // Fast path: the last snapshot describes exactly this revision.
    if (!force) {
      const stored = kstore.getState(GRAPH_KEY);
      const latest = kstore.latestSnapshot();
      if (stored && latest && latest.graphId === stored) {
        const row = kstore.getGraph(stored);
        if (row) {
          const graph = hydrateGraph(row);
          if (graph) {
            state.graph = graph;
            state.builtAt = row.built_at;
            state.revision = current;
            state.lastReason = 'cache';
            return state;
          }
        }
      }
    }

    const { sources, graph } = buildAt(null);
    state.sources = sources;
    state.graph = graph;
    state.builtAt = graph.builtAt;
    state.revision = current;
    state.clusterCache = null;
    state.lastReason = force ? 'forced' : 'built';
    return state;
  }

  /** Persist the current graph and record a snapshot when it is new. */
  function checkpoint({ reason = 'manual', label = null, explicit = false } = {}) {
    const graph = state.graph;
    if (!graph) return { created: false, snapshot: null };
    const saved = kstore.saveGraph(graph);
    kstore.setState(GRAPH_KEY, graph.id);
    const latest = kstore.latestSnapshot();
    const automatic = !explicit;
    if (automatic && latest && latest.graphId === graph.id) {
      return { created: false, snapshot: latest, graphSaved: saved.created };
    }
    const asOf = graph.asOf || latestEvidenceAt(graph) || clock();
    const recorded = kstore.recordSnapshot({
      graphId: graph.id,
      asOf,
      reason: explicit ? 'explicit' : reason,
      label,
      sourceCount: (graph.stats && graph.stats.sources ? graph.stats.sources.length : 0)
    });
    const trimmed = kstore.trimSnapshots();
    kstore.logEvent('snapshot', { graphId: graph.id, reason, asOf, created: recorded.created });
    return { ...recorded, trimmed, graphSaved: saved.created };
  }

  /** The newest dated fact in the graph, or null when nothing is dated. */
  function latestEvidenceAt(graph) {
    let latest = null;
    for (const node of graph.nodes) {
      for (const candidate of [node.firstSeenAt, node.lastActivityAt]) {
        const at = timestamp(candidate);
        if (at && (!latest || at > latest)) latest = at;
      }
    }
    for (const edge of graph.edges) {
      const at = timestamp(edge.at);
      if (at && (!latest || at > latest)) latest = at;
    }
    return latest;
  }

  /** Recompute clusters for the current graph and persist them. */
  function recomputeClusters({ force = false } = {}) {
    const graph = state.graph;
    if (!graph) return [];
    const existing = kstore.listClusters(graph.id);
    if (existing.length && !force) return existing;

    const clustersModule = engine('clusters', log);
    const clusterEngine = clustersModule && clustersModule.createClusterEngine;
    if (!clusterEngine) return existing;
    const engineInstance = clusterEngine({ graph, log });
    const computed = engineInstance.compute({ minSize: 3 });
    // Cluster rows carry a foreign key to the graph. Persist the payload first
    // (content-addressed, so this is a no-op when a checkpoint already exists)
    // instead of relying on the caller having recorded a snapshot.
    kstore.saveGraph(graph);
    // Carry the reader's edits from the previous graph before the automatic
    // clusters are replaced, so a refresh never discards a rename or a split.
    const adopted = kstore.adoptUserClusters(graph.id);
    let clustersToWrite = computed.clusters;
    if (adopted) {
      log(`clusters: carried ${adopted} edited cluster(s) onto the new graph`);
      // The reader's version of a group wins: drop the automatic cluster that
      // describes the same members, so the panel does not list the group twice
      // (one row they edited, one row they did not).
      const editedIds = new Set();
      const editedMembers = new Set();
      for (const row of kstore.listClusters(graph.id)) {
        if (row.origin !== 'user') continue;
        editedIds.add(row.id);
        editedMembers.add(kstore.clusterMembers(row.id).map((member) => member.nodeId).sort().join('|'));
      }
      clustersToWrite = clustersToWrite.filter((cluster) => {
        if (editedIds.has(cluster.id)) return false;
        const key = (cluster.members || []).map((member) => member.nodeId).sort().join('|');
        return !editedMembers.has(key);
      });
    }
    kstore.replaceClusters(graph.id, clustersToWrite, { origin: 'auto' });
    for (const cluster of computed.clusters) {
      kstore.logClusterEvent({ clusterId: cluster.id, graphId: graph.id, op: 'recompute', payload: { size: cluster.size } });
    }
    kstore.logEvent('recompute-clusters', { graphId: graph.id, clusters: computed.clusters.length });
    state.clusterCache = null;
    return kstore.listClusters(graph.id);
  }

  /** Hydrate cluster members into nodes for rendering. */
  function decorateClusters(clusters, graph) {
    const nodes = indexNodes(graph.nodes);
    const members = new Map();
    for (const cluster of clusters) {
      const rows = kstore.clusterMembers(cluster.id);
      const resolved = [];
      for (const row of rows) {
        const node = nodes.get(row.nodeId);
        if (!node) continue; // the graph moved on; keep the row, hide the ghost
        resolved.push({ ...row, node });
      }
      members.set(cluster.id, resolved);
    }
    return clusters.map((cluster) => ({
      ...cluster,
      members: members.get(cluster.id) || [],
      memberNodes: (members.get(cluster.id) || []).map((entry) => entry.node),
      nodeCount: (members.get(cluster.id) || []).length,
      discipline: clusterDiscipline(members.get(cluster.id) || [])
    }));
  }

  function clusterDiscipline(members) {
    const counts = new Map();
    for (const member of members) {
      const discipline = member.node && member.node.payload ? member.node.payload.discipline : null;
      if (!discipline) continue;
      counts.set(discipline, (counts.get(discipline) || 0) + 1);
    }
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    return best ? { id: best[0], label: disciplineLabel(best[0]), count: best[1] } : null;
  }

  /** Attach the cluster id to each node so the map can colour in one pass. */
  function withClusterIds(graph) {
    const clusters = kstore.listClusters(graph.id);
    if (!clusters.length) return graph;
    const assignment = new Map();
    for (const cluster of clusters) {
      for (const member of kstore.clusterMembers(cluster.id)) {
        if (!assignment.has(member.nodeId)) assignment.set(member.nodeId, { id: cluster.id, label: cluster.label, color: cluster.color });
      }
    }
    return {
      ...graph,
      nodes: graph.nodes.map((node) => {
        const found = assignment.get(node.id);
        return found ? { ...node, cluster: found } : node;
      })
    };
  }

  // --------------------------------------------------------------- status --

  function features() {
    const has = (table) => {
      try {
        db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get('table', table);
        return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
      } catch (_) {
        return false;
      }
    };
    return {
      research: Boolean(research),
      recommendations: Boolean(research && typeof research.search === 'function'),
      readingSessions: has('reading_sessions'),
      librarianEdges: has('librarian_edges'),
      highlightSidecars: Boolean(booksDir),
      discoveryGraph: has('research_edges')
    };
  }

  function status() {
    // Measured before `ensure()` repairs the view: after the rebuild the cached
    // revision always matches, so reporting staleness afterwards would make the
    // flag permanently false and the badge impossible to show.
    const outOfDate = stale();
    ensure();
    const graph = state.graph;
    const latest = kstore.latestSnapshot();
    return {
      ok: true,
      ready: Boolean(graph),
      builtAt: state.builtAt,
      stale: outOfDate,
      provenance: state.lastReason,
      counts: graph ? graph.stats : null,
      snapshot: latest,
      database: kstore.stats(),
      features: features(),
      caveats: {
        gap: GAP_CAVEAT,
        identity: IDENTITY_CAVEAT,
        pathway: PATHWAY_CAVEAT,
        recommendations: RECOMMENDATION_CAVEAT
      },
      disclosure: 'The knowledge map is built from documents and activity stored on this machine.'
    };
  }

  // ------------------------------------------------------------------ map --

  function map({ asOf = null, scope = 'all', nodeLimit = LIMITS.nodes, edgeLimit = LIMITS.edges } = {}) {
    let graph;
    let basis;
    if (asOf) {
      const at = timestamp(asOf);
      if (!at) return { ok: false, reason: 'invalid-date', message: 'That is not a date this app can read.' };
      graph = buildAt(at).graph;
      basis = 'reconstructed';
    } else {
      ensure();
      graph = state.graph;
      basis = 'live';
    }
    if (!graph) return { ok: false, reason: 'empty' };

    let nodes = graph.nodes;
    let edges = graph.edges;
    if (scope === 'documents') {
      const keep = new Set(nodes.filter((node) => node.kind === 'book' || node.kind === 'paper').map((node) => node.id));
      nodes = nodes.filter((node) => keep.has(node.id));
      edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
    } else if (scope === 'concepts') {
      const keep = new Set(nodes.filter((node) => node.kind === 'subject' || node.kind === 'concept').map((node) => node.id));
      nodes = nodes.filter((node) => keep.has(node.id));
      edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
    }
    const truncated = nodes.length > nodeLimit || edges.length > edgeLimit;
    return {
      ok: true,
      basis,
      asOf: graph.asOf,
      builtAt: graph.builtAt,
      positions: basis === 'live' ? 'clusters' : 'reconstructed',
      graph: {
        id: graph.id,
        asOf: graph.asOf,
        builtAt: graph.builtAt,
        nodes: nodes.slice(0, nodeLimit),
        edges: edges.slice(0, edgeLimit),
        stats: { ...(graph.stats || {}), truncated }
      }
    };
  }

  /** One node plus its incident edges, for the inspector. */
  function node(id) {
    ensure();
    const graph = state.graph;
    if (!graph) return { ok: false, reason: 'empty' };
    const found = graph.nodes.find((entry) => entry.id === String(id));
    if (!found) return { ok: false, reason: 'not-found', message: 'That node is not in the current graph.' };
    const incident = graph.edges.filter((edge) => edge.from === found.id || edge.to === found.id);
    const neighbours = incident
      .map((edge) => (edge.from === found.id ? edge.to : edge.from))
      .map((neighbourId) => graph.nodes.find((entry) => entry.id === neighbourId))
      .filter(Boolean)
      .slice(0, 40);
    return {
      ok: true,
      node: found,
      edges: incident,
      neighbours,
      clusters: kstore.clustersForNode(found.id)
    };
  }

  /** Substring search over node labels; capped and case-folded. */
  function searchNodes(term, limit = 30) {
    ensure();
    const needle = String(term || '').trim().toLowerCase();
    if (!needle) return { ok: true, items: [] };
    const graph = state.graph;
    const items = graph.nodes
      .filter((entry) => String(entry.label || '').toLowerCase().includes(needle))
      .sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id))
      .slice(0, Math.min(100, Math.max(1, Number(limit) || 30)));
    return { ok: true, query: needle, items };
  }

  // -------------------------------------------------------------- timeline --

  function timelineEngine() {
    const timelineModule = engine('timeline', log);
    if (!timelineModule || typeof timelineModule.createTimeline !== 'function') return null;
    return timelineModule.createTimeline({
      store: kstore,
      log,
      graphFor: (iso) => {
        const { graph } = buildAt(iso);
        return graph;
      }
    });
  }

  function timeline({ months = 12, to = null, from = null } = {}) {
    ensure();
    const timelineEngineInstance = timelineEngine();
    if (!timelineEngineInstance) return unavailable('timeline');
    // A checkpoint first, so the current state is always the last point.
    checkpoint({ reason: 'auto' });
    const series = timelineEngineInstance.series({ months, to, from });
    return {
      ok: true,
      series,
      snapshots: kstore.listSnapshots(120),
      caveat: 'History is reconstructed from the dates stored on documents, notes, highlights and reading activity. '
        + 'Anything the app has no dated row for appears only at the point it was first seen.'
    };
  }

  function timelinePoint({ snapshotId = null, asOf = null, month = null } = {}) {
    ensure();
    const timelineEngineInstance = timelineEngine();
    if (!timelineEngineInstance) return unavailable('timeline');
    const point = timelineEngineInstance.point({ snapshotId, asOf, month });
    if (!point) return { ok: false, reason: 'no-history', message: 'Nothing in this library is dated that early.' };
    const graph = withClusterIds(point.graph);
    return { ok: true, ...point, graph };
  }

  function timelineDelta({ fromId = null, toId = null } = {}) {
    ensure();
    checkpoint({ reason: 'auto' });
    const timelineEngineInstance = timelineEngine();
    if (!timelineEngineInstance) return unavailable('timeline');
    const snapshots = kstore.listSnapshots(240);
    if (snapshots.length < 2) {
      return { ok: false, reason: 'not-enough-history', message: 'Two points are needed before a change can be shown.' };
    }
    const to = toId ? Number(toId) : snapshots[snapshots.length - 1].id;
    const from = fromId ? Number(fromId) : snapshots[snapshots.length - 2].id;
    const delta = timelineEngineInstance.delta({ fromId: from, toId: to });
    if (!delta) return { ok: false, reason: 'not-found', message: 'One of those snapshots no longer exists.' };
    return { ok: true, ...delta };
  }

  function snapshots({ limit = 120 } = {}) {
    ensure();
    return { ok: true, items: kstore.listSnapshots(limit) };
  }

  // -------------------------------------------------------------- clusters --

  function clusters({ refresh = false } = {}) {
    ensure();
    const graph = state.graph;
    if (!graph) return { ok: true, items: [], stats: { clusters: 0 } };
    const stored = recomputeClusters({ force: refresh });
    const items = decorateClusters(stored, graph).sort((a, b) => b.size - a.size);
    return {
      ok: true,
      graphId: graph.id,
      items,
      stats: {
        clusters: items.length,
        clustered: items.reduce((sum, item) => sum + item.size, 0),
        editable: true
      },
      caveat: 'Clusters are computed from co-mention and citation edges in this library. A cluster is a starting point for looking, not a classification of the field.'
    };
  }

  function clusterInspect({ clusterId } = {}) {
    ensure();
    const cluster = kstore.clusterById(clusterId);
    if (!cluster) return { ok: false, reason: 'not-found', message: 'That cluster no longer exists.' };
    const graph = state.graph;
    const nodes = indexNodes(graph.nodes);
    const members = kstore.clusterMembers(cluster.id)
      .map((member) => {
        const node = nodes.get(member.nodeId);
        return node ? { score: member.score, role: member.role, node } : null;
      })
      .filter(Boolean);
    const edges = graph.edges.filter((edge) => {
      const from = members.some((member) => member.node.id === edge.from);
      const to = members.some((member) => member.node.id === edge.to);
      return from && to;
    });
    return {
      ok: true,
      cluster: { ...cluster, members },
      edges,
      events: kstore.clusterEvents(cluster.graphId, 20).filter((event) => event.clusterId === cluster.id),
      documents: members.filter((member) => member.node.kind === 'book' || member.node.kind === 'paper').map((member) => member.node),
      concepts: members.filter((member) => member.node.kind === 'subject' || member.node.kind === 'concept').map((member) => member.node)
    };
  }

  function clusterEdit(payload = {}) {
    ensure();
    const graph = state.graph;
    const op = String(payload.op || '');
    let cluster = null;
    if (op === 'rename') {
      if (!payload.label) return { ok: false, reason: 'invalid', message: 'A cluster needs a name.' };
      cluster = kstore.renameCluster(payload.clusterId, payload.label);
    } else if (op === 'merge') {
      const ids = Array.isArray(payload.clusterIds) ? payload.clusterIds : [];
      cluster = kstore.mergeClusters(ids, payload.label || null);
    } else if (op === 'split') {
      const nodeIds = Array.isArray(payload.nodeIds) ? payload.nodeIds : [];
      if (!nodeIds.length) return { ok: false, reason: 'invalid', message: 'Select the members to move first.' };
      cluster = kstore.splitCluster(payload.clusterId, { nodeIds, label: payload.label || null });
    } else if (op === 'assign') {
      cluster = kstore.assignMember(payload.clusterId, payload.nodeId);
    } else if (op === 'remove') {
      cluster = kstore.removeMember(payload.clusterId, payload.nodeId);
    } else if (op === 'create') {
      const nodeIds = Array.isArray(payload.nodeIds) ? payload.nodeIds : [];
      if (!nodeIds.length) return { ok: false, reason: 'invalid', message: 'A new cluster needs at least one member.' };
      cluster = kstore.createCluster({ graphId: graph.id, label: payload.label || 'Cluster', nodeIds });
    } else {
      return { ok: false, reason: 'unknown-op', message: 'That cluster operation is not supported.' };
    }
    if (!cluster) return { ok: false, reason: 'not-found', message: 'That cluster or member could not be found.' };
    // Cluster edits change the revision fingerprint; reflect that immediately.
    state.revision = revision();
    return { ok: true, cluster, list: clusters({}).items };
  }

  // ----------------------------------------------------------------- gaps --

  function gaps({ focus = null, limit = LIMITS.gapCandidates } = {}) {
    ensure();
    const graph = state.graph;
    if (!graph) return { ok: true, ...emptyGaps() };
    const gapsModule = engine('gaps', log);
    const analysis = gapsModule && typeof gapsModule.analyzeGaps === 'function'
      ? gapsModule.analyzeGaps(graph, { limit })
      : null;
    if (!analysis) return { ok: true, ...emptyGaps(), ...unavailable('foundations') };
    const focusSubject = focus ? subjectFor(focus) : null;
    if (!focusSubject) return { ok: true, ...analysis, focus: null };
    const focusNode = nodeId('subject', focusSubject.id);
    const relevant = (entry) => (entry.prerequisitesOf || []).some((item) => item.slug === focusSubject.id);
    return {
      ok: true,
      ...analysis,
      focus: { slug: focusSubject.id, label: focusSubject.label, discipline: focusSubject.discipline, nodeId: focusNode },
      foundations: analysis.foundations.filter(relevant),
      adjacent: analysis.adjacent.filter((entry) => (entry.sharedPrerequisites || []).some((item) => item.slug === focusSubject.id)
        || (focusSubject.prerequisites || []).includes(entry.slug))
    };
  }

  function emptyGaps() {
    return {
      basis: { documents: 0, subjects: 0, concepts: 0, edges: 0, asOf: null },
      subjects: [],
      foundations: [],
      thinCoverage: [],
      adjacent: [],
      coverage: { documents: 0, read: 0, subjects: [], disciplines: [] },
      caveat: GAP_CAVEAT,
      confidence: 'low',
      explanation: 'The library has no documents yet, so there is nothing to analyse.'
    };
  }

  // -------------------------------------------------------------- pathway --

  /** Recommendations for one pathway step, reusing the discovery service. */
  async function recommendForStep({ topic }) {
    const engine = discoveryEngine();
    if (!engine) return { ok: false, reason: 'no-search-provider', items: [] };
    return engine.recommend({ topic, limit: 4 });
  }

  async function pathway({ topic, maxSteps = 12, includeOptional = false, save = true, withRecommendations = false } = {}) {
    ensure();
    const graph = state.graph;
    // A graph with no documents is the empty case too: the taxonomy alone must
    // never be presented as a path through a library that has nothing in it.
    const hasDocuments = Boolean(graph) && graph.nodes.some((node) => node.kind === 'book' || node.kind === 'paper');
    if (!graph || !hasDocuments) return { ok: false, reason: 'empty', message: 'Add a document before generating a research path.' };
    const pathwayModule = engine('pathway', log);
    if (!pathwayModule || typeof pathwayModule.createPathwayGenerator !== 'function') return unavailable('research pathway');
    const generator = pathwayModule.createPathwayGenerator({ graph, log, recommend: recommendForStep });
    let result = generator.generate({ topic, maxSteps, includeOptional });
    if (result.ok && withRecommendations) {
      result = await generator.withRecommendations(result, { limit: 3 });
    }
    if (result.ok && save) {
      try {
        generator.persist(kstore, result);
      } catch (err) {
        log(`pathway persist failed: ${err && err.message}`);
      }
    }
    return result;
  }

  function pathways({ limit = 20 } = {}) {
    return { ok: true, items: kstore.listPathways(limit) };
  }

  function pathwayGet({ id } = {}) {
    const found = kstore.pathwayById(id);
    if (!found) return { ok: false, reason: 'not-found', message: 'That research path is no longer stored.' };
    return { ok: true, pathway: found };
  }

  function pathwayRemove({ id } = {}) {
    return { ok: kstore.removePathway(id) };
  }

  // -------------------------------------------------------------- identity --

  function identity() {
    ensure();
    const graph = state.graph;
    const overrides = kstore.listOverrides();
    const reset = kstore.identityState();
    if (!graph) {
      return {
        ok: true,
        empty: true,
        subjects: [],
        diversity: { subjects: 0, disciplines: 0, entropy: 0, label: 'empty' },
        emerging: [],
        declining: [],
        connectedConcepts: [],
        readingDepth: { documents: 0, read: 0, inProgress: 0, unread: 0, sustained: 0, minutes: 0, pages: 0, averageCompletion: 0 },
        interdisciplinary: [],
        timeline: [],
        overrides: { pinned: [], hidden: [], renamed: [] },
        caveat: IDENTITY_CAVEAT,
        confidence: 'low',
        resetAt: reset.resetAt
      };
    }
    const identityModule = engine('identity', log);
    if (!identityModule || typeof identityModule.buildIdentity !== 'function') {
      return { ok: false, ...unavailable('research profile') };
    }
    const built = identityModule.buildIdentity(graph, {
      overrides,
      activity: state.sources ? activityAsOf(state.sources, null) : null,
      resetAt: reset.resetAt,
      now: clock()
    });
    return { ok: true, ...built, caveat: IDENTITY_CAVEAT, resetAt: reset.resetAt };
  }

  function identityEdit({ subjectSlug, action, label = null, note = null } = {}) {
    try {
      const list = kstore.setOverride({ subjectSlug, action, label, note });
      state.revision = revision();
      kstore.logEvent('identity-edit', { subjectSlug, action, label });
      return { ok: true, overrides: list, identity: identity() };
    } catch (err) {
      return { ok: false, reason: 'invalid', message: err && err.message ? err.message : 'That correction could not be saved.' };
    }
  }

  function identityClear({ subjectSlug, action = null } = {}) {
    const list = kstore.clearOverride({ subjectSlug, action });
    state.revision = revision();
    return { ok: true, overrides: list, identity: identity() };
  }

  function identityReset() {
    const result = kstore.resetIdentity();
    state.revision = revision();
    kstore.logEvent('identity-reset', result);
    return { ok: true, ...result, identity: identity() };
  }

  // ------------------------------------------------------------- discovery --

  function discoveryEngine() {
    const search = research && typeof research.search === 'function'
      ? async (params) => {
          // The research service owns sources, keys, caching and rate limits.
          // This module adds explanation and verification, never a second client.
          const response = await research.search({ query: params.query, limit: params.limit || 20 });
          if (!response || !response.ok) {
            return { ok: false, error: (response && response.reason) || 'search-failed', items: [], sources: response ? response.sources : [] };
          }
          return {
            ok: true,
            items: response.items || [],
            sources: (response.sources || []).map((source) => ({
              id: source.id || source.name || 'source',
              ok: source.ok !== false,
              error: source.error || null,
              contributed: source.contributed !== false
            }))
          };
        }
      : null;
    const discoveryModule = engine('discovery', log);
    if (!discoveryModule || typeof discoveryModule.createDiscoveryEngine !== 'function') return null;
    return discoveryModule.createDiscoveryEngine({ graph: state.graph, search, log });
  }

  async function discover({ topic, limit = 12 } = {}) {
    ensure();
    if (!topic || !String(topic).trim()) {
      return { ok: false, reason: 'empty-topic', message: 'Name a subject to look for.', caveat: RECOMMENDATION_CAVEAT };
    }
    const engine = discoveryEngine();
    if (!engine) {
      return {
        ok: false,
        reason: 'no-search-provider',
        message: 'The research discovery service is unavailable, so nothing is being recommended.',
        caveat: RECOMMENDATION_CAVEAT
      };
    }
    return engine.recommend({ topic, limit });
  }

  // --------------------------------------------------------------- refresh --

  /**
   * Rebuild from the library and persist what changed.
   *
   * @param {{ reason?: string, explicit?: boolean, clusters?: boolean }} [options]
   */
  function refresh({ reason = 'manual', explicit = false, clusters: recompute = true } = {}) {
    const before = state.graph ? state.graph.id : null;
    ensure({ force: true });
    const graph = state.graph;
    kstore.saveConcepts(state.sources ? state.sources.concepts : []);
    if (recompute) recomputeClusters({ force: true });
    const checkpointResult = checkpoint({ reason, label: null, explicit });
    kstore.logEvent('refresh', { reason, graphId: graph.id, changed: before !== graph.id });
    return {
      ok: true,
      graphId: graph.id,
      changed: before !== graph.id,
      builtAt: graph.builtAt,
      stats: graph.stats,
      snapshot: checkpointResult.snapshot,
      snapshotCreated: checkpointResult.created,
      trimmed: checkpointResult.trimmed || null,
      clusters: kstore.listClusters(graph.id).length
    };
  }

  /** Monthly aggregate used by the Analytics dashboard, without a second pipeline. */
  function evolution({ months = 12 } = {}) {
    ensure();
    const engine = timelineEngine();
    const series = engine.series({ months });
    const points = series.map((point) => ({
      month: point.month,
      documents: point.documents,
      nodes: point.nodes,
      edges: point.edges,
      minutes: point.readingMinutes || 0,
      subjects: (point.subjects || []).slice(0, 12).map((subject) => ({
        slug: subject.slug,
        label: subject.label,
        documents: subject.documents,
        weight: subject.weight,
        isNew: Boolean(subject.isNew)
      }))
    }));
    // Months with no evidence are labelled so a dashboard does not read a gap in
    // the data as a gap in the reader's activity.
    return {
      ok: true,
      points,
      first: points.find((point) => point.documents > 0) || null,
      caveat: 'Months before the first dated document are empty because no evidence was recorded, not because nothing was read.'
    };
  }

  return {
    status,
    map,
    node,
    searchNodes,
    timeline,
    timelinePoint,
    timelineDelta,
    snapshots,
    clusters,
    clusterInspect,
    clusterEdit,
    gaps,
    pathway,
    pathways,
    pathwayGet,
    pathwayRemove,
    identity,
    identityEdit,
    identityClear,
    identityReset,
    discover,
    evolution,
    refresh,
    _internals: { kstore, db, state, buildAt, recomputeClusters, revision }
  };
}

module.exports = { createKnowledgeService, revisionOf, REVISION_QUERIES };
