/* ============================================================================
   Batch 1 — Knowledge Intelligence Foundation: storage.

   ADDITIVE ONLY. This module creates new `ki_*` tables on the single shared
   database handle from store.getDb(). It never modifies, renames or drops an
   existing table, and it never opens a second database. An older build opening
   the same file simply ignores these tables.

   Division of storage, stated once:

     library / knowledge / graph / search / intelligence tables
         are the evidence. This layer reads them and never writes them.

     ki_* tables
         hold only augmentations this batch produces: reviewed concepts with
         provenance, typed cross-source edges, reader feedback, interpretations,
         timeline events with an explicit personal-vs-historical scope, mastery
         state, and durable job state for restart recovery.

   The version marker lives in `library_state` under `kintel.schema`, matching
   the convention used by knowledge/schema.js and graph/schema.js. PRAGMA
   user_version belongs to main/store.js and is deliberately not touched.
   ========================================================================== */

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'kintel.schema';

const DDL = `
-- Stable concept records. A slug is the identity, shared with knowledge_concepts
-- where possible. Nothing here is asserted as fact: status and evidence decide
-- how a consumer may render the row.
CREATE TABLE IF NOT EXISTS ki_concepts (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'concept',
  book_id INTEGER,
  chapter TEXT,
  page INTEGER,
  quote TEXT,
  source TEXT NOT NULL DEFAULT 'local-extract',
  confidence REAL NOT NULL DEFAULT 0,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'unverified',
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ki_concepts_book ON ki_concepts(book_id);
CREATE INDEX IF NOT EXISTS idx_ki_concepts_kind ON ki_concepts(kind, status);

-- Typed edges between any two canonical node ids. One unique row per
-- (from,to,kind,origin) so an automatic derivation can be replaced but a user
-- edit is never silently overwritten by a rebuild.
CREATE TABLE IF NOT EXISTS ki_edges (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  origin TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0,
  explanation TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'unverified',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (from_id, to_id, kind, origin)
);
CREATE INDEX IF NOT EXISTS idx_ki_edges_from ON ki_edges(from_id, kind);
CREATE INDEX IF NOT EXISTS idx_ki_edges_to ON ki_edges(to_id, kind);

-- Reader feedback. Append-only: "not interested" must not erase the earlier
-- "save", so ranking can see the whole history of a decision.
CREATE TABLE IF NOT EXISTS ki_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'subject',
  action TEXT NOT NULL,
  context_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ki_feedback_item ON ki_feedback(item_id, created_at DESC);

-- Query history, saved searches and their interpretations.
CREATE TABLE IF NOT EXISTS ki_search_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  query TEXT NOT NULL,
  interpretation_json TEXT NOT NULL DEFAULT '{}',
  result_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ki_saved_searches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  filters_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Timeline events. scope is mandatory and is the only thing that separates
-- personal activity from subject history. historical_date may only be set on
-- a subject_history row; occurred_at is the personal-activity timestamp.
CREATE TABLE IF NOT EXISTS ki_events (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'personal',
  kind TEXT NOT NULL,
  ref_id TEXT,
  label TEXT NOT NULL,
  occurred_at TEXT,
  historical_date TEXT,
  date_precision TEXT NOT NULL DEFAULT 'unknown',
  source TEXT NOT NULL DEFAULT 'derived',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ki_events_scope_kind ON ki_events(scope, kind, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_ki_events_ref ON ki_events(ref_id);

-- Mastery is explicit reader state. Absence of a row means unexplored; it never
-- means mastered. Opening a book is not recorded here.
CREATE TABLE IF NOT EXISTS ki_mastery (
  concept_id TEXT NOT NULL,
  state TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (concept_id)
);

-- Durable job state for restart recovery, following sx_status semantics.
CREATE TABLE IF NOT EXISTS ki_jobs (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ki_jobs_state ON ki_jobs(state, updated_at);
`;

/** Create all additive tables and stamp the version. Safe to call repeatedly. */
function ensureKintelSchema(db) {
  if (!db || typeof db.exec !== 'function') throw new Error('kintel schema needs a database handle');
  db.exec(DDL);
  const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(VERSION_KEY);
  if (!row) {
    db.prepare('INSERT OR REPLACE INTO library_state (key, value) VALUES (?, ?)')
      .run(VERSION_KEY, String(SCHEMA_VERSION));
  }
  return SCHEMA_VERSION;
}

module.exports = { ensureKintelSchema, SCHEMA_VERSION, VERSION_KEY, DDL };
