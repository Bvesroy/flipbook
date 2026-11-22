/* ============================================================================
   Knowledge Evolution: persistence for this module's own tables.

   One place for the SQL so that the engine modules stay pure. Nothing here
   touches a library table; the only foreign keys are internal.

   Two behaviours worth knowing:

   - **Graphs are content-addressed.** `saveGraph` inserts only when the id is
     new, so rebuilding an unchanged library costs one SELECT and a snapshot
     costs one row. `trimSnapshots` removes old pointers and then any graph no
     pointer references, which keeps the file from growing without bound.

   - **A reader's cluster edits survive a recompute of the same graph.** Cluster
     rows are keyed to the graph id. When the cluster engine recomputes, it
     replaces `origin='auto'` clusters but keeps a cluster whose origin is
     `user`, and re-attaches the automatic members that are still valid. The
     event log records the replacement so "why did my rename disappear after the
     library changed" has an answer: the graph changed, so the cluster's basis
     changed with it.
   ========================================================================== */

const crypto = require('node:crypto');

const { ensureKnowledgeSchema, LAST_SNAPSHOT_KEY } = require('./schema');
const { LIMITS, timestamp } = require('./contracts');
const { parseNodeId } = require('./contracts');

const CLUSTER_ACTIONS = new Set(['rename', 'merge', 'split', 'assign', 'remove', 'create', 'recompute']);
const IDENTITY_ACTIONS = new Set(['pin', 'hide', 'rename']);

function nowIso() {
  return new Date().toISOString();
}

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

function mapClusterRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    graphId: row.graph_id,
    key: row.key,
    label: row.label,
    origin: row.origin,
    color: row.color,
    size: Number(row.size) || 0,
    cohesion: row.cohesion == null ? null : Number(row.cohesion),
    summary: row.summary || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapSnapshotRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    graphId: row.graph_id,
    asOf: row.as_of,
    reason: row.reason,
    label: row.label || null,
    sourceCount: Number(row.source_count) || 0,
    createdAt: row.created_at
  };
}

/**
 * @param {object} options
 * @param {object} options.db - better-sqlite3 handle
 * @param {Function} [options.log]
 */
function createKnowledgeStore(options = {}) {
  const db = options.db;
  if (!db) throw new Error('createKnowledgeStore needs a database handle');
  const log = typeof options.log === 'function' ? options.log : () => {};

  ensureKnowledgeSchema(db);
  /** @type {Map<string, any>} */
  const statements = new Map();
  const stmt = (sql) => {
    let prepared = statements.get(sql);
    if (!prepared) {
      prepared = db.prepare(sql);
      statements.set(sql, prepared);
    }
    return prepared;
  };

  // ----------------------------------------------------------------- state --

  function getState(key) {
    const row = stmt('SELECT value FROM library_state WHERE key = ?').get(String(key));
    return row ? row.value : null;
  }

  function setState(key, value) {
    stmt('INSERT OR REPLACE INTO library_state (key, value) VALUES (?, ?)').run(String(key), String(value));
  }

  // ---------------------------------------------------------------- graphs --

  /**
   * Store a graph payload once.
   *
   * @returns {{ id: string, created: boolean }}
   */
  function saveGraph(graph) {
    if (!graph || !graph.id) throw new Error('saveGraph needs a graph with an id');
    const existing = stmt('SELECT id FROM knowledge_graphs WHERE id = ?').get(graph.id);
    if (existing) return { id: graph.id, created: false };
    stmt(`INSERT INTO knowledge_graphs (id, nodes_json, edges_json, node_count, edge_count, as_of, built_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      graph.id,
      JSON.stringify(graph.nodes || []),
      JSON.stringify(graph.edges || []),
      (graph.nodes || []).length,
      (graph.edges || []).length,
      graph.asOf || null,
      graph.builtAt || nowIso()
    );
    return { id: graph.id, created: true };
  }

  function getGraph(id) {
    return stmt('SELECT * FROM knowledge_graphs WHERE id = ?').get(String(id)) || null;
  }

  function graphExists(id) {
    return Boolean(stmt('SELECT 1 AS ok FROM knowledge_graphs WHERE id = ?').get(String(id)));
  }

  // -------------------------------------------------------------- snapshots --

  /**
   * Append a snapshot pointer. The same graph may be snapshotted twice (a
   * rebuild that changed nothing but was requested) — that is intentional: the
   * history answers "when did the app confirm this state", not only "when did
   * the content change".
   *
   * @returns {{ snapshot: object, created: boolean }}
   */
  function recordSnapshot({ graphId, asOf, reason = 'manual', label = null, sourceCount = 0 }) {
    if (!graphId) throw new Error('recordSnapshot needs a graphId');
    const at = timestamp(asOf) || nowIso();
    const latest = stmt('SELECT * FROM knowledge_snapshots ORDER BY id DESC LIMIT 1').get();
    if (latest && latest.graph_id === graphId && latest.reason === reason && reason !== 'explicit') {
      return { snapshot: mapSnapshotRow(latest), created: false };
    }
    const info = stmt(`INSERT INTO knowledge_snapshots (graph_id, as_of, reason, label, source_count)
                       VALUES (?, ?, ?, ?, ?)`).run(String(graphId), at, String(reason), label, Number(sourceCount) || 0);
    const row = stmt('SELECT * FROM knowledge_snapshots WHERE id = ?').get(Number(info.lastInsertRowid));
    setState(LAST_SNAPSHOT_KEY, at);
    return { snapshot: mapSnapshotRow(row), created: true };
  }

  function latestSnapshot() {
    return mapSnapshotRow(stmt('SELECT * FROM knowledge_snapshots ORDER BY id DESC LIMIT 1').get());
  }

  function snapshotById(id) {
    return mapSnapshotRow(stmt('SELECT * FROM knowledge_snapshots WHERE id = ?').get(Number(id)));
  }

  /** The newest snapshot whose as_of is at or before the requested instant. */
  function snapshotAsOf(asOf) {
    return mapSnapshotRow(stmt('SELECT * FROM knowledge_snapshots WHERE as_of <= ? ORDER BY as_of DESC, id DESC LIMIT 1').get(String(asOf)));
  }

  function listSnapshots(limit = 120) {
    return stmt('SELECT * FROM knowledge_snapshots ORDER BY as_of ASC, id ASC LIMIT ?')
      .all(Math.min(LIMITS.timelinePoints, Math.max(1, Number(limit) || 120)))
      .map(mapSnapshotRow);
  }

  /**
   * Keep the newest `keep` snapshots plus every snapshot that is the only one
   * for its month, so a monthly timeline never loses a month to the trim.
   */
  function trimSnapshots(keep = LIMITS.snapshotKeep) {
    const all = stmt('SELECT id, as_of, graph_id FROM knowledge_snapshots ORDER BY as_of ASC').all();
    if (all.length <= keep) return { removed: 0, graphsRemoved: 0 };
    const keepIds = new Set();
    const newest = [...all].reverse().slice(0, keep);
    for (const row of newest) keepIds.add(row.id);
    // Preserve one per month for the older ones.
    const seenMonths = new Set();
    for (const row of all) {
      const month = String(row.as_of || '').slice(0, 7);
      if (seenMonths.has(month)) continue;
      seenMonths.add(month);
      keepIds.add(row.id);
    }
    let removed = 0;
    for (const row of all) {
      if (keepIds.has(row.id)) continue;
      stmt('DELETE FROM knowledge_snapshots WHERE id = ?').run(row.id);
      removed += 1;
    }
    // Remove graphs nothing points at any more (clusters cascade with them).
    const orphans = stmt(`
      SELECT g.id FROM knowledge_graphs g
      LEFT JOIN knowledge_snapshots s ON s.graph_id = g.id
      WHERE s.id IS NULL
    `).all();
    let graphsRemoved = 0;
    for (const row of orphans) {
      stmt('DELETE FROM knowledge_graphs WHERE id = ?').run(row.id);
      graphsRemoved += 1;
    }
    return { removed, graphsRemoved };
  }

  // --------------------------------------------------------------- clusters --

  function listClusters(graphId) {
    return stmt('SELECT * FROM knowledge_clusters WHERE graph_id = ? ORDER BY size DESC, label COLLATE NOCASE ASC')
      .all(String(graphId))
      .map(mapClusterRow);
  }

  function clusterById(id) {
    return mapClusterRow(stmt('SELECT * FROM knowledge_clusters WHERE id = ?').get(String(id)));
  }

  function clusterMembers(clusterId) {
    return stmt('SELECT node_id, score, role FROM knowledge_cluster_members WHERE cluster_id = ? ORDER BY score DESC, node_id ASC')
      .all(String(clusterId))
      .map((row) => ({ nodeId: row.node_id, score: Number(row.score) || 0, role: row.role }));
  }

  function logClusterEvent({ clusterId = null, graphId = null, op, payload = null }) {
    if (!CLUSTER_ACTIONS.has(op)) throw new Error(`unknown cluster operation: ${op}`);
    stmt('INSERT INTO knowledge_cluster_events (cluster_id, graph_id, op, payload_json) VALUES (?, ?, ?, ?)')
      .run(clusterId, graphId, op, payload == null ? null : JSON.stringify(payload));
  }

  /**
   * Replace the automatic clusters of one graph, keeping the reader's own.
   *
   * @param {string} graphId
   * @param {object[]} clusters - [{ id, key, label, color, size, cohesion, summary, members:[{nodeId,score,role}] }]
   * @param {{ origin?: string }} [options]
   */
  function replaceClusters(graphId, clusters, options = {}) {
    const origin = options.origin === 'user' ? 'user' : 'auto';
    const replace = db.transaction(() => {
      if (origin === 'auto') {
        const preserved = stmt("SELECT id FROM knowledge_clusters WHERE graph_id = ? AND origin = 'user'").all(graphId);
        const keep = new Set(preserved.map((row) => row.id));
        for (const row of stmt("SELECT id FROM knowledge_clusters WHERE graph_id = ? AND origin = 'auto'").all(graphId)) {
          if (!keep.has(row.id)) stmt('DELETE FROM knowledge_clusters WHERE id = ?').run(row.id);
        }
      }
      let written = 0;
      for (const cluster of clusters) {
        if (!cluster || !cluster.id) continue;
        const exists = stmt('SELECT origin FROM knowledge_clusters WHERE id = ?').get(cluster.id);
        stmt(`INSERT INTO knowledge_clusters (id, graph_id, key, label, origin, color, size, cohesion, summary)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                label = excluded.label,
                color = COALESCE(excluded.color, knowledge_clusters.color),
                size = excluded.size,
                cohesion = excluded.cohesion,
                summary = excluded.summary,
                updated_at = datetime('now')
              WHERE knowledge_clusters.origin = 'auto' OR excluded.origin = 'user'`).run(
          cluster.id,
          graphId,
          cluster.key || cluster.id,
          cluster.label || 'Cluster',
          cluster.origin || origin,
          cluster.color || null,
          Number(cluster.size) || (cluster.members || []).length,
          cluster.cohesion == null ? null : Number(cluster.cohesion),
          cluster.summary || null
        );
        if (exists) stmt('DELETE FROM knowledge_cluster_members WHERE cluster_id = ?').run(cluster.id);
        for (const member of cluster.members || []) {
          stmt('INSERT OR REPLACE INTO knowledge_cluster_members (cluster_id, node_id, score, role) VALUES (?, ?, ?, ?)')
            .run(cluster.id, member.nodeId, Number(member.score) || 0, member.role || 'member');
        }
        written += 1;
      }
      return written;
    });
    return { written: replace() };
  }

  function createCluster({ graphId, label, nodeIds = [], color = null, key = null }) {
    const id = newId('cluster');
    const unique = [...new Set(nodeIds)];
    stmt(`INSERT INTO knowledge_clusters (id, graph_id, key, label, origin, color, size, cohesion, summary)
          VALUES (?, ?, ?, ?, 'user', ?, ?, NULL, ?)`).run(
      id, graphId, key || id, label || 'Cluster', color, unique.length, 'Created by the reader.'
    );
    for (const nodeId of unique) {
      stmt("INSERT OR REPLACE INTO knowledge_cluster_members (cluster_id, node_id, score, role) VALUES (?, ?, 1, 'member')").run(id, nodeId);
    }
    logClusterEvent({ clusterId: id, graphId, op: 'create', payload: { label, members: unique.length } });
    return clusterById(id);
  }

  function renameCluster(id, label) {
    const cluster = clusterById(id);
    if (!cluster) return null;
    stmt("UPDATE knowledge_clusters SET label = ?, origin = 'user', updated_at = datetime('now') WHERE id = ?")
      .run(String(label), String(id));
    logClusterEvent({ clusterId: id, graphId: cluster.graphId, op: 'rename', payload: { from: cluster.label, to: String(label) } });
    return clusterById(id);
  }

  /** Merge clusters into the first one; membership is unioned. */
  function mergeClusters(ids, label = null) {
    const clusters = ids.map(clusterById).filter(Boolean);
    if (clusters.length < 2) return null;
    const target = clusters[0];
    const merge = db.transaction(() => {
      for (const cluster of clusters.slice(1)) {
        stmt('INSERT OR REPLACE INTO knowledge_cluster_members (cluster_id, node_id, score, role) SELECT ?, node_id, score, role FROM knowledge_cluster_members WHERE cluster_id = ?')
          .run(target.id, cluster.id);
        stmt('DELETE FROM knowledge_clusters WHERE id = ?').run(cluster.id);
      }
      const size = stmt('SELECT COUNT(*) AS n FROM knowledge_cluster_members WHERE cluster_id = ?').get(target.id).n;
      stmt("UPDATE knowledge_clusters SET label = COALESCE(?, label), origin = 'user', size = ?, updated_at = datetime('now') WHERE id = ?")
        .run(label, size, target.id);
      return size;
    });
    const size = merge();
    logClusterEvent({
      clusterId: target.id,
      graphId: target.graphId,
      op: 'merge',
      payload: { merged: clusters.map((cluster) => cluster.id), label: label || target.label, size }
    });
    return clusterById(target.id);
  }

  /** Move a set of members out of a cluster into a new one. */
  function splitCluster(id, { nodeIds = [], label = null } = {}) {
    const cluster = clusterById(id);
    if (!cluster) return null;
    const members = new Set(clusterMembers(id).map((member) => member.nodeId));
    const moving = [...new Set(nodeIds)].filter((nodeId) => members.has(nodeId));
    if (!moving.length) return null;
    const newCluster = createCluster({ graphId: cluster.graphId, label: label || `${cluster.label} (split)`, nodeIds: moving });
    for (const nodeId of moving) {
      stmt('DELETE FROM knowledge_cluster_members WHERE cluster_id = ? AND node_id = ?').run(id, nodeId);
    }
    const size = stmt('SELECT COUNT(*) AS n FROM knowledge_cluster_members WHERE cluster_id = ?').get(id).n;
    stmt("UPDATE knowledge_clusters SET size = ?, origin = 'user', updated_at = datetime('now') WHERE id = ?").run(size, id);
    logClusterEvent({
      clusterId: id,
      graphId: cluster.graphId,
      op: 'split',
      payload: { into: newCluster.id, members: moving.length }
    });
    return newCluster;
  }

  function assignMember(clusterId, nodeId, score = 1) {
    const cluster = clusterById(clusterId);
    if (!cluster) return null;
    stmt("INSERT OR REPLACE INTO knowledge_cluster_members (cluster_id, node_id, score, role) VALUES (?, ?, ?, 'member')")
      .run(String(clusterId), String(nodeId), Number(score) || 1);
    const size = stmt('SELECT COUNT(*) AS n FROM knowledge_cluster_members WHERE cluster_id = ?').get(clusterId).n;
    stmt("UPDATE knowledge_clusters SET size = ?, origin = 'user', updated_at = datetime('now') WHERE id = ?").run(size, clusterId);
    logClusterEvent({ clusterId, graphId: cluster.graphId, op: 'assign', payload: { nodeId } });
    return clusterById(clusterId);
  }

  function removeMember(clusterId, nodeId) {
    const cluster = clusterById(clusterId);
    if (!cluster) return null;
    const changed = stmt('DELETE FROM knowledge_cluster_members WHERE cluster_id = ? AND node_id = ?').run(clusterId, nodeId).changes > 0;
    const size = stmt('SELECT COUNT(*) AS n FROM knowledge_cluster_members WHERE cluster_id = ?').get(clusterId).n;
    stmt("UPDATE knowledge_clusters SET size = ?, origin = 'user', updated_at = datetime('now') WHERE id = ?").run(size, clusterId);
    if (changed) logClusterEvent({ clusterId, graphId: cluster.graphId, op: 'remove', payload: { nodeId } });
    return clusterById(clusterId);
  }

  function clusterEvents(graphId, limit = 50) {
    return stmt('SELECT * FROM knowledge_cluster_events WHERE graph_id = ? ORDER BY id DESC LIMIT ?')
      .all(String(graphId), Math.max(1, Math.min(200, Number(limit) || 50)))
      .map((row) => ({
        id: Number(row.id),
        clusterId: row.cluster_id,
        graphId: row.graph_id,
        op: row.op,
        payload: parseJson(row.payload_json, null),
        createdAt: row.created_at
      }));
  }

  // --------------------------------------------------------------- concepts --

  /** Upsert the registry; first_seen_at only ever moves earlier. */
  function saveConcepts(concepts) {
    const statement = stmt(`
      INSERT INTO knowledge_concepts (slug, label, kind, taxonomy, discipline, aliases_json, first_seen_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(slug) DO UPDATE SET
        label = excluded.label,
        kind = CASE WHEN excluded.kind = 'subject' THEN 'subject' ELSE knowledge_concepts.kind END,
        taxonomy = COALESCE(excluded.taxonomy, knowledge_concepts.taxonomy),
        discipline = COALESCE(excluded.discipline, knowledge_concepts.discipline),
        first_seen_at = CASE
          WHEN excluded.first_seen_at IS NULL THEN knowledge_concepts.first_seen_at
          WHEN knowledge_concepts.first_seen_at IS NULL THEN excluded.first_seen_at
          WHEN excluded.first_seen_at < knowledge_concepts.first_seen_at THEN excluded.first_seen_at
          ELSE knowledge_concepts.first_seen_at END,
        updated_at = datetime('now')
    `);
    const run = db.transaction(() => {
      for (const concept of concepts) {
        statement.run(
          concept.slug,
          concept.label || concept.slug,
          concept.kind || 'concept',
          concept.taxonomy || null,
          concept.discipline || null,
          JSON.stringify(concept.aliases || []),
          concept.firstSeenAt || null
        );
      }
    });
    run();
    return concepts.length;
  }

  function listConcepts(limit = 500) {
    return stmt('SELECT * FROM knowledge_concepts ORDER BY slug ASC LIMIT ?')
      .all(Math.max(1, Math.min(5000, Number(limit) || 500)))
      .map((row) => ({
        slug: row.slug,
        label: row.label,
        kind: row.kind,
        taxonomy: row.taxonomy,
        discipline: row.discipline,
        aliases: parseJson(row.aliases_json, []),
        firstSeenAt: row.first_seen_at
      }));
  }

  // -------------------------------------------------------------- pathways --

  function savePathway(pathway) {
    if (!pathway || !pathway.id) throw new Error('savePathway needs an id');
    const write = db.transaction(() => {
      stmt(`INSERT INTO knowledge_pathways (id, topic, subject_id, graph_id, confidence, rationale)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              topic = excluded.topic,
              subject_id = excluded.subject_id,
              graph_id = excluded.graph_id,
              confidence = excluded.confidence,
              rationale = excluded.rationale,
              updated_at = datetime('now')`).run(
        pathway.id, pathway.topic, pathway.subjectId || null, pathway.graphId || null,
        pathway.confidence == null ? null : Number(pathway.confidence), pathway.rationale || null
      );
      stmt('DELETE FROM knowledge_pathway_steps WHERE pathway_id = ?').run(pathway.id);
      for (const step of pathway.steps || []) {
        stmt(`INSERT INTO knowledge_pathway_steps (pathway_id, ordinal, subject_id, label, state, rationale, documents_json, concepts_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
          pathway.id,
          Number(step.ordinal) || 0,
          step.subjectId,
          step.label,
          step.state || 'missing',
          step.rationale || null,
          JSON.stringify(step.documents || []),
          JSON.stringify(step.concepts || [])
        );
      }
      return pathway.id;
    });
    return write();
  }

  function pathwayById(id) {
    const row = stmt('SELECT * FROM knowledge_pathways WHERE id = ?').get(String(id));
    if (!row) return null;
    return {
      id: row.id,
      topic: row.topic,
      subjectId: row.subject_id,
      graphId: row.graph_id,
      confidence: row.confidence == null ? null : Number(row.confidence),
      rationale: row.rationale,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      steps: stmt('SELECT * FROM knowledge_pathway_steps WHERE pathway_id = ? ORDER BY ordinal ASC').all(id).map((step) => ({
        ordinal: Number(step.ordinal),
        subjectId: step.subject_id,
        label: step.label,
        state: step.state,
        rationale: step.rationale,
        documents: parseJson(step.documents_json, []),
        concepts: parseJson(step.concepts_json, [])
      }))
    };
  }

  function listPathways(limit = 20) {
    return stmt('SELECT id FROM knowledge_pathways ORDER BY updated_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(100, Number(limit) || 20)))
      .map((row) => pathwayById(row.id))
      .filter(Boolean);
  }

  function removePathway(id) {
    return stmt('DELETE FROM knowledge_pathways WHERE id = ?').run(String(id)).changes > 0;
  }

  // -------------------------------------------------------------- identity --

  function listOverrides() {
    return stmt('SELECT * FROM knowledge_identity_overrides ORDER BY subject_slug ASC').all().map((row) => ({
      subjectSlug: row.subject_slug,
      action: row.action,
      label: row.label,
      note: row.note,
      createdAt: row.created_at
    }));
  }

  function setOverride({ subjectSlug, action, label = null, note = null }) {
    if (!IDENTITY_ACTIONS.has(action)) {
      throw Object.assign(new Error(`unknown identity action: ${action}`), { code: 'invalid' });
    }
    const slug = String(subjectSlug || '').trim();
    if (!slug) throw Object.assign(new Error('An override needs a subject.'), { code: 'invalid' });
    stmt(`INSERT INTO knowledge_identity_overrides (subject_slug, action, label, note)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(subject_slug, action) DO UPDATE SET label = excluded.label, note = excluded.note`).run(slug, action, label, note);
    return listOverrides();
  }

  function clearOverride({ subjectSlug, action = null }) {
    if (action) {
      stmt('DELETE FROM knowledge_identity_overrides WHERE subject_slug = ? AND action = ?').run(String(subjectSlug), String(action));
    } else {
      stmt('DELETE FROM knowledge_identity_overrides WHERE subject_slug = ?').run(String(subjectSlug));
    }
    return listOverrides();
  }

  /** Clear every correction and stamp the reset so the UI can explain a blank profile. */
  function resetIdentity() {
    const resetAt = nowIso();
    db.transaction(() => {
      stmt('DELETE FROM knowledge_identity_overrides').run();
      stmt(`INSERT INTO knowledge_identity_state (id, reset_at, updated_at) VALUES (1, ?, ?)
            ON CONFLICT(id) DO UPDATE SET reset_at = excluded.reset_at, updated_at = excluded.updated_at`).run(resetAt, resetAt);
    })();
    return { resetAt };
  }

  function identityState() {
    const row = stmt('SELECT reset_at, updated_at FROM knowledge_identity_state WHERE id = 1').get();
    return { resetAt: row ? row.reset_at : null, updatedAt: row ? row.updated_at : null };
  }

  // ---------------------------------------------------------------- events --

  function logEvent(kind, payload = null, nodeId = null) {
    stmt('INSERT INTO knowledge_events (kind, node_id, payload_json) VALUES (?, ?, ?)')
      .run(String(kind), nodeId, payload == null ? null : JSON.stringify(payload));
  }

  function listEvents(kind = null, limit = 50) {
    const rows = kind
      ? stmt('SELECT * FROM knowledge_events WHERE kind = ? ORDER BY id DESC LIMIT ?').all(String(kind), Number(limit) || 50)
      : stmt('SELECT * FROM knowledge_events ORDER BY id DESC LIMIT ?').all(Number(limit) || 50);
    return rows.map((row) => ({
      id: Number(row.id),
      kind: row.kind,
      nodeId: row.node_id,
      payload: parseJson(row.payload_json, null),
      createdAt: row.created_at
    }));
  }

  // --------------------------------------------------------------- summary --

  function stats() {
    const one = (sql) => {
      try {
        return Number(stmt(sql).get().n) || 0;
      } catch (_) {
        return 0;
      }
    };
    return {
      graphs: one('SELECT COUNT(*) AS n FROM knowledge_graphs'),
      snapshots: one('SELECT COUNT(*) AS n FROM knowledge_snapshots'),
      clusters: one('SELECT COUNT(*) AS n FROM knowledge_clusters'),
      concepts: one('SELECT COUNT(*) AS n FROM knowledge_concepts'),
      pathways: one('SELECT COUNT(*) AS n FROM knowledge_pathways'),
      overrides: one('SELECT COUNT(*) AS n FROM knowledge_identity_overrides'),
      lastSnapshot: getState(LAST_SNAPSHOT_KEY)
    };
  }

  /** Node id → cluster row, for "which cluster is this document in?" */
  /**
   * Move the reader's own clusters onto a rebuilt graph.
   *
   * Clusters hang off a graph id, so a rebuild would otherwise strand every
   * rename, merge and split on the previous graph - the edits would still be in
   * the table and invisible in the panel. Automatic clusters are not adopted:
   * they describe a graph that no longer exists.
   */
  function adoptUserClusters(graphId) {
    if (!graphId) return 0;
    const rows = stmt("SELECT id FROM knowledge_clusters WHERE origin = 'user' AND graph_id != ?").all(String(graphId));
    for (const row of rows) {
      // The key is unique per graph, and an adopted cluster can describe the
      // same members as a freshly computed one. Namespacing the key by the
      // cluster id keeps the insert legal; the service drops the duplicate
      // automatic cluster so the panel shows one row per group.
      stmt("UPDATE knowledge_clusters SET graph_id = ?, key = 'user:' || id, updated_at = datetime('now') WHERE id = ?")
        .run(String(graphId), row.id);
    }
    return rows.length;
  }

  function clustersForNode(nodeId) {
    const parsed = parseNodeId(nodeId);
    if (!parsed) return [];
    return stmt(`
      SELECT c.* FROM knowledge_cluster_members m JOIN knowledge_clusters c ON c.id = m.cluster_id
      WHERE m.node_id = ? ORDER BY c.size DESC
    `).all(String(nodeId)).map(mapClusterRow);
  }

  return {
    db,
    getState,
    setState,
    saveGraph,
    getGraph,
    graphExists,
    recordSnapshot,
    latestSnapshot,
    snapshotById,
    snapshotAsOf,
    listSnapshots,
    trimSnapshots,
    listClusters,
    clusterById,
    clusterMembers,
    replaceClusters,
    adoptUserClusters,
    createCluster,
    renameCluster,
    mergeClusters,
    splitCluster,
    assignMember,
    removeMember,
    clusterEvents,
    logClusterEvent,
    saveConcepts,
    listConcepts,
    savePathway,
    pathwayById,
    listPathways,
    removePathway,
    listOverrides,
    setOverride,
    clearOverride,
    resetIdentity,
    identityState,
    logEvent,
    listEvents,
    stats,
    clustersForNode,
    IDENTITY_ACTIONS
  };
}

module.exports = { createKnowledgeStore, CLUSTER_ACTIONS, IDENTITY_ACTIONS, newId, nowIso };
