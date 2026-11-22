/* ============================================================================
   Knowledge Graph schema.

   Additive only, and idempotent. It is executed against `store.getDb()` at
   service construction, the same way main/workspace/schema.js and the other
   feature slices do it, so no other module owns these tables and the main
   library schema in main/store.js is not touched.

   The split between tables mirrors what changes at different rates:

     graph_nodes / graph_edges   the projection. Rebuilt when the library or a
                                 catalogue changes, incrementally: only rows whose
                                 signature moved are rewritten.
     graph_layout                positions computed in the renderer. A reopen
                                 loads these instead of re-running the whole
                                 simulation, which is what makes a 5,000-node
                                 graph appear instantly.
     graph_state                 the reader's filters, hidden kinds, pins and
                                 selected mode. Persisted so the graph opens
                                 where it was left.
     graph_builds                a short audit trail: what was rebuilt, how long
                                 it took, and whether it was a full or
                                 incremental pass. Without it, "why is this node
                                 missing" has no answer.

   Edges keep `origin` separate from `kind` on purpose. A user-created
   `shared-concept` edge and a metadata-derived `shared-concept` edge are the
   same claim with different authority, and the UI says so.
   ========================================================================== */

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'graph.schema';

const DDL = `
CREATE TABLE IF NOT EXISTS graph_nodes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  sublabel TEXT,
  ref TEXT,
  importance REAL NOT NULL DEFAULT 0,
  degree INTEGER NOT NULL DEFAULT 0,
  scope_mask INTEGER NOT NULL DEFAULT 3,
  meta TEXT NOT NULL DEFAULT '{}',
  source_sig TEXT,
  built_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_graph_nodes_kind ON graph_nodes(kind);
CREATE INDEX IF NOT EXISTS idx_graph_nodes_importance ON graph_nodes(importance DESC);
CREATE INDEX IF NOT EXISTS idx_graph_nodes_scope ON graph_nodes(scope_mask);

CREATE TABLE IF NOT EXISTS graph_edges (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'metadata',
  confidence REAL NOT NULL DEFAULT 1,
  evidence TEXT NOT NULL DEFAULT '',
  directed INTEGER NOT NULL DEFAULT 0,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (from_id, to_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_graph_edges_from ON graph_edges(from_id);
CREATE INDEX IF NOT EXISTS idx_graph_edges_to ON graph_edges(to_id);
CREATE INDEX IF NOT EXISTS idx_graph_edges_kind ON graph_edges(kind);
CREATE INDEX IF NOT EXISTS idx_graph_edges_origin ON graph_edges(origin);

CREATE TABLE IF NOT EXISTS graph_layout (
  node_id TEXT PRIMARY KEY,
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  z REAL NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS graph_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS graph_builds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL DEFAULT 'all',
  mode TEXT NOT NULL DEFAULT 'auto',
  signature TEXT,
  node_count INTEGER NOT NULL DEFAULT 0,
  edge_count INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  reused INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
`;

/**
 * Create the graph tables if they are absent.
 *
 * The version marker lives in `library_state`, not `PRAGMA user_version`,
 * because main/store.js already owns that pragma.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {{ version: number, fresh: boolean }}
 */
function ensureGraphSchema(db) {
  db.exec(DDL);
  let fresh = true;
  try {
    const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(VERSION_KEY);
    if (row) fresh = false;
    db.prepare(`
      INSERT INTO library_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(VERSION_KEY, String(SCHEMA_VERSION));
  } catch (_) {
    // `library_state` is created by the library schema. If this runs against a
    // database that does not have it yet (a unit test constructing a bare db),
    // the graph tables are still valid; only the version marker is skipped.
  }
  return { version: SCHEMA_VERSION, fresh };
}

module.exports = { ensureGraphSchema, SCHEMA_VERSION, VERSION_KEY };
