/* ============================================================================
   Knowledge Evolution: storage.

   Additive only. Nothing in `main/store.js` is altered, no existing table is
   touched, and every statement here is `IF NOT EXISTS`, so an older build
   opening the same database simply ignores these tables.

   Division of storage, stated once so it is not re-litigated:

     library tables (books, notes, annotations, reading_history, research_*)
         the evidence. This module reads them and never writes them.

     knowledge_graphs
         an immutable, content-addressed graph. `id` is the sha256 of the graph
         content, so rebuilding an unchanged library returns the same row and
         two snapshots that describe the same state share one payload. This is
         what makes history cheap and tamper-evident at the same time: a stored
         graph can never be silently rewritten, because its id would change.

     knowledge_snapshots
         a pointer into that table plus a timestamp and a reason. History is the
         ordered list of pointers. It is append-only; `DELETE` exists only for
         the retention trim, which removes the oldest pointers and any graph no
         snapshot references.

     knowledge_clusters / knowledge_cluster_members / knowledge_cluster_events
         the inspectable clusters and every edit a reader makes to them. The
         event rows are the audit trail: renaming a cluster does not erase the
         automatic result it replaced.

     knowledge_concepts
         the stable concept registry. A slug is derived from the label, so the
         same concept keeps one identity across rebuilds even if the label's
         capitalisation changes. `first_seen_at` is what the timeline uses.

     knowledge_pathways / knowledge_pathway_steps
         generated research paths, stored so a path can be reopened without
         regenerating it, and so the documents it pointed at stay citable even
         after the library changes.

     knowledge_identity_overrides / knowledge_identity_state
         the reader's corrections to the inferred profile. An override is an
         explicit row; clearing it returns the inferred value, which is why the
         inferred profile itself is never edited in place.

   The version marker lives in `library_state` under `knowledge.schema`, not in
   `PRAGMA user_version`, because main/store.js already owns that pragma and two
   modules bumping one counter would fight.
   ========================================================================== */

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'knowledge.schema';
const LAST_SNAPSHOT_KEY = 'knowledge.lastSnapshot';

const DDL = `
-- Content-addressed graph payloads. nodes_json / edges_json are the canonical
-- serialisation produced by build.js, so the hash is reproducible.
CREATE TABLE IF NOT EXISTS knowledge_graphs (
  id TEXT PRIMARY KEY,
  nodes_json TEXT NOT NULL,
  edges_json TEXT NOT NULL,
  node_count INTEGER NOT NULL DEFAULT 0,
  edge_count INTEGER NOT NULL DEFAULT 0,
  as_of TEXT,
  built_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- History. Append-only except for retention trimming.
CREATE TABLE IF NOT EXISTS knowledge_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  graph_id TEXT NOT NULL REFERENCES knowledge_graphs(id) ON DELETE CASCADE,
  as_of TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'manual',
  label TEXT,
  source_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_knowledge_snapshots_asof ON knowledge_snapshots(as_of DESC);
CREATE INDEX IF NOT EXISTS idx_knowledge_snapshots_graph ON knowledge_snapshots(graph_id);

-- Clusters belong to a graph. A rebuild produces a new graph id, and the old
-- cluster rows stay attached to the old graph so a historical view is still
-- inspectable instead of losing its labels.
CREATE TABLE IF NOT EXISTS knowledge_clusters (
  id TEXT PRIMARY KEY,
  graph_id TEXT NOT NULL REFERENCES knowledge_graphs(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'auto',
  color TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  cohesion REAL,
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (graph_id, key)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_clusters_graph ON knowledge_clusters(graph_id);

CREATE TABLE IF NOT EXISTS knowledge_cluster_members (
  cluster_id TEXT NOT NULL REFERENCES knowledge_clusters(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0,
  role TEXT NOT NULL DEFAULT 'member',
  PRIMARY KEY (cluster_id, node_id)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_cluster_members_node ON knowledge_cluster_members(node_id);

-- Every structural edit, kept so "who renamed this" has an answer and so a
-- merge can be undone.
CREATE TABLE IF NOT EXISTS knowledge_cluster_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cluster_id TEXT,
  graph_id TEXT,
  op TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_knowledge_cluster_events_graph ON knowledge_cluster_events(graph_id, created_at DESC);

-- The concept registry. 'kind' separates a curated subject from a keyword the
-- metadata happened to supply; they are not the same claim.
CREATE TABLE IF NOT EXISTS knowledge_concepts (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'concept',
  taxonomy TEXT,
  discipline TEXT,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  first_seen_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Generated research paths. 'graph_id' records the state the path was built
-- against, so a later reader can tell whether the library has moved since.
CREATE TABLE IF NOT EXISTS knowledge_pathways (
  id TEXT PRIMARY KEY,
  topic TEXT NOT NULL,
  subject_id TEXT,
  graph_id TEXT,
  confidence REAL,
  rationale TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS knowledge_pathway_steps (
  pathway_id TEXT NOT NULL REFERENCES knowledge_pathways(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  subject_id TEXT NOT NULL,
  label TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'missing',
  rationale TEXT,
  documents_json TEXT NOT NULL DEFAULT '[]',
  concepts_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (pathway_id, ordinal)
);

-- Reader corrections to the inferred identity. Three actions only; anything
-- else is rejected by the store so the profile cannot be corrupted by a typo.
CREATE TABLE IF NOT EXISTS knowledge_identity_overrides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_slug TEXT NOT NULL,
  action TEXT NOT NULL,
  label TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (subject_slug, action)
);

CREATE TABLE IF NOT EXISTS knowledge_identity_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  reset_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Local activity log for knowledge-level events (rebuild requested, cluster
-- merged, pathway generated). Evidence timestamps come from the library tables;
-- this log records assertions made in this module.
CREATE TABLE IF NOT EXISTS knowledge_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  node_id TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_knowledge_events_kind ON knowledge_events(kind, created_at DESC);
`;

/**
 * Create the tables and stamp the version.
 *
 * @param {object} db - better-sqlite3 handle from store.getDb()
 * @returns {number} schema version
 */
function ensureKnowledgeSchema(db) {
  if (!db || typeof db.exec !== 'function') throw new Error('knowledge schema needs a database handle');
  db.exec(DDL);
  const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(VERSION_KEY);
  if (!row) {
    db.prepare('INSERT OR REPLACE INTO library_state (key, value) VALUES (?, ?)')
      .run(VERSION_KEY, String(SCHEMA_VERSION));
  }
  return SCHEMA_VERSION;
}

module.exports = { ensureKnowledgeSchema, SCHEMA_VERSION, VERSION_KEY, LAST_SNAPSHOT_KEY, DDL };
