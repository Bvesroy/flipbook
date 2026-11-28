'use strict';

/**
 * Additive SQLite schema for the unified discovery layer (FDE).
 * Source of truth: reports/flipbook-discovery-swarm-1795584574/contracts/INTERFACE.md
 *
 * Design rules, enforced by createUnifiedStore().applySchema()/assertAdditiveSql():
 *  1. Every statement is `CREATE ... IF NOT EXISTS`, so re-applying is a no-op.
 *  2. Every created object is prefixed `ud_`. No legacy `sx_` or `graph_`
 *     object, and no other pre-existing object, is named, reshaped or removed.
 *  3. The SQL string contains only object creation — no row-mutating or
 *     structure-removing statements of any kind.
 *  4. Only portable SQLite syntax is used: available in Electron's SQLite,
 *     better-sqlite3 11 (SQLite 3.49) and node:sqlite alike. No FTS, no
 *     generated columns, no partial indexes.
 *
 * `fingerprint`, `source` and `created_at` are present on all seven tables and
 * indexed, so dedupe, source-filtering and time-range scans never need a full
 * table walk. JSON-shaped payloads are stored as TEXT and parsed defensively
 * by the store (the repo's established pattern: main/learn/store.js).
 */

const UD_TABLES = Object.freeze([
  'ud_cache',
  'ud_search_history',
  'ud_saved_search',
  'ud_feedback',
  'ud_graph_cache',
  'ud_interest_profile',
  'ud_import_job'
]);

const UD_SCHEMA_SQL = `
/* ud_cache — keyed response/metadata cache with an optional ISO TTL. */
CREATE TABLE IF NOT EXISTS ud_cache (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  namespace   TEXT NOT NULL DEFAULT 'default',
  cache_key   TEXT NOT NULL,
  value       TEXT NOT NULL DEFAULT '{}',
  fingerprint TEXT,
  source      TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT,
  meta        TEXT NOT NULL DEFAULT '{}',
  UNIQUE (namespace, cache_key)
);
CREATE INDEX IF NOT EXISTS ud_cache_fingerprint_idx ON ud_cache(fingerprint);
CREATE INDEX IF NOT EXISTS ud_cache_source_idx ON ud_cache(source);
CREATE INDEX IF NOT EXISTS ud_cache_created_at_idx ON ud_cache(created_at);
CREATE INDEX IF NOT EXISTS ud_cache_namespace_idx ON ud_cache(namespace);

/* ud_search_history — append-only record of every federated search. */
CREATE TABLE IF NOT EXISTS ud_search_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  search_id    TEXT,
  query        TEXT NOT NULL,
  query_json   TEXT NOT NULL DEFAULT '{}',
  fingerprint  TEXT,
  source       TEXT,
  result_count INTEGER NOT NULL DEFAULT 0,
  elapsed_ms   INTEGER NOT NULL DEFAULT 0,
  partial      INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'done',
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  meta         TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_search_history_fingerprint_idx ON ud_search_history(fingerprint);
CREATE INDEX IF NOT EXISTS ud_search_history_source_idx ON ud_search_history(source);
CREATE INDEX IF NOT EXISTS ud_search_history_created_at_idx ON ud_search_history(created_at);

/* ud_saved_search — a named, reusable Query model (INTERFACE.md §4). */
CREATE TABLE IF NOT EXISTS ud_saved_search (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL UNIQUE,
  query_json  TEXT NOT NULL DEFAULT '{}',
  fingerprint TEXT,
  source      TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  meta        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_saved_search_fingerprint_idx ON ud_saved_search(fingerprint);
CREATE INDEX IF NOT EXISTS ud_saved_search_source_idx ON ud_saved_search(source);
CREATE INDEX IF NOT EXISTS ud_saved_search_created_at_idx ON ud_saved_search(created_at);

/* ud_feedback — per-document signals from recommendations/UI. */
CREATE TABLE IF NOT EXISTS ud_feedback (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL,
  source      TEXT,
  signal      TEXT NOT NULL,
  value       REAL,
  user_id     TEXT NOT NULL DEFAULT 'default',
  context     TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ud_feedback_fingerprint_idx ON ud_feedback(fingerprint);
CREATE INDEX IF NOT EXISTS ud_feedback_source_idx ON ud_feedback(source);
CREATE INDEX IF NOT EXISTS ud_feedback_created_at_idx ON ud_feedback(created_at);

/* ud_graph_cache — serialized node/edge sets keyed by graph scope signature. */
CREATE TABLE IF NOT EXISTS ud_graph_cache (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  graph_key   TEXT NOT NULL UNIQUE,
  fingerprint TEXT,
  source      TEXT,
  nodes_json  TEXT NOT NULL DEFAULT '[]',
  edges_json  TEXT NOT NULL DEFAULT '[]',
  node_count  INTEGER NOT NULL DEFAULT 0,
  edge_count  INTEGER NOT NULL DEFAULT 0,
  signature   TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  meta        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_graph_cache_fingerprint_idx ON ud_graph_cache(fingerprint);
CREATE INDEX IF NOT EXISTS ud_graph_cache_source_idx ON ud_graph_cache(source);
CREATE INDEX IF NOT EXISTS ud_graph_cache_created_at_idx ON ud_graph_cache(created_at);

/* ud_interest_profile — one weighted interest token per (user, kind, key). */
CREATE TABLE IF NOT EXISTS ud_interest_profile (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL DEFAULT 'default',
  kind        TEXT NOT NULL DEFAULT 'topic',
  key         TEXT NOT NULL,
  weight      REAL NOT NULL DEFAULT 0,
  fingerprint TEXT,
  source      TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  meta        TEXT NOT NULL DEFAULT '{}',
  UNIQUE (user_id, kind, key)
);
CREATE INDEX IF NOT EXISTS ud_interest_profile_fingerprint_idx ON ud_interest_profile(fingerprint);
CREATE INDEX IF NOT EXISTS ud_interest_profile_source_idx ON ud_interest_profile(source);
CREATE INDEX IF NOT EXISTS ud_interest_profile_created_at_idx ON ud_interest_profile(created_at);

/* ud_import_job — lifecycle of an import plan (INTERFACE.md §9). */
CREATE TABLE IF NOT EXISTS ud_import_job (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id        TEXT NOT NULL UNIQUE,
  fingerprint   TEXT,
  source        TEXT,
  status        TEXT NOT NULL DEFAULT 'planned',
  path          TEXT,
  document_json TEXT NOT NULL DEFAULT '{}',
  duplicate     INTEGER NOT NULL DEFAULT 0,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  error         TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ud_import_job_fingerprint_idx ON ud_import_job(fingerprint);
CREATE INDEX IF NOT EXISTS ud_import_job_source_idx ON ud_import_job(source);
CREATE INDEX IF NOT EXISTS ud_import_job_created_at_idx ON ud_import_job(created_at);
`;

/** @returns {string} */
function describeSchema() {
  return UD_SCHEMA_SQL;
}

module.exports = { UD_SCHEMA_SQL, UD_TABLES, describeSchema };
