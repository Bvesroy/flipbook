/* ============================================================================
   Research Ingest schema.

   Additive only, exactly like `workspace/schema.js`: every statement is
   `CREATE ... IF NOT EXISTS`, no existing table is altered, and the file is
   idempotent, so an older Flipbook database gains these tables on first start
   and an older build opening the same file afterwards simply ignores them.

   Why these tables exist at all, when discovery already has `research_papers`:

     `research_papers` is a *catalogue*: everything a source ever reported,
     including papers that were never retrieved. This module records what the
     reader actually has — a file on disk, a verification verdict, a reading
     position — and those facts must survive a restart without being rewritten
     every time a panel repaints.

   The version marker goes into `library_state` rather than `PRAGMA
   user_version`, because main/store.js owns that pragma for its own migrations
   and two modules bumping one counter would fight.
   ========================================================================== */

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'research.ingest.schema';

const DDL = `
-- One row per research session: the original paper, the settings it ran with,
-- and the counters the dashboard reads after a restart.
CREATE TABLE IF NOT EXISTS ingest_sessions (
  id TEXT PRIMARY KEY,
  book_id INTEGER,
  anchor_key TEXT,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  stage TEXT,
  settings_json TEXT,
  summary_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ingest_sessions_book ON ingest_sessions(book_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ingest_sessions_status ON ingest_sessions(status);

-- One row per paper the session considered. canonical_key is the same identity
-- the discovery deduplicator uses, so a DOI and its preprint are one row here
-- too, and a re-run of the same session cannot create a second copy.
CREATE TABLE IF NOT EXISTS ingest_documents (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  canonical_key TEXT NOT NULL,
  book_id INTEGER,
  title TEXT,
  authors_json TEXT,
  year INTEGER,
  venue TEXT,
  doi TEXT,
  arxiv_id TEXT,
  abstract TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  acquisition TEXT NOT NULL DEFAULT 'none',
  source TEXT,
  source_label TEXT,
  source_url TEXT,
  pdf_url TEXT,
  landing_url TEXT,
  file_path TEXT,
  sha256 TEXT,
  bytes INTEGER,
  mime TEXT,
  page_count INTEGER,
  verification_json TEXT,
  candidates_json TEXT,
  versions_json TEXT,
  evidence_json TEXT,
  reject_reason TEXT,
  reject_detail TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  stage TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  verified INTEGER NOT NULL DEFAULT 0,
  categories_json TEXT,
  relevance REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (session_id, canonical_key)
);
CREATE INDEX IF NOT EXISTS idx_ingest_documents_session ON ingest_documents(session_id, position);
CREATE INDEX IF NOT EXISTS idx_ingest_documents_key ON ingest_documents(canonical_key);
CREATE INDEX IF NOT EXISTS idx_ingest_documents_book ON ingest_documents(book_id);
CREATE INDEX IF NOT EXISTS idx_ingest_documents_sha ON ingest_documents(sha256);

-- The import log. Every resolution attempt, in order, with the reason it ended.
-- This is what makes "why isn't this paper here?" answerable months later.
CREATE TABLE IF NOT EXISTS ingest_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL,
  session_id TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  source TEXT,
  url TEXT,
  method TEXT,
  outcome TEXT NOT NULL,
  reason TEXT,
  http_status INTEGER,
  bytes INTEGER,
  detail TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ingest_attempts_document ON ingest_attempts(document_id, id);
CREATE INDEX IF NOT EXISTS idx_ingest_attempts_session ON ingest_attempts(session_id, id);

-- The Research Reading Queue. A queue row points at a library book; it never
-- copies the file. stage and rationale_json are the order engine's output,
-- position is the reader's own order (a drag rewrites positions, nothing else),
-- and status/last_page are the reader's progress.
CREATE TABLE IF NOT EXISTS ingest_queue (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  book_id INTEGER,
  stage TEXT NOT NULL DEFAULT 'core',
  position INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unread',
  last_page INTEGER,
  page_count INTEGER,
  note TEXT,
  rationale_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  opened_at TEXT,
  completed_at TEXT,
  UNIQUE (document_id)
);
CREATE INDEX IF NOT EXISTS idx_ingest_queue_session ON ingest_queue(session_id, position);
CREATE INDEX IF NOT EXISTS idx_ingest_queue_book ON ingest_queue(book_id);
CREATE INDEX IF NOT EXISTS idx_ingest_queue_status ON ingest_queue(status);

-- Cross-paper answers, cached per session so an expensive grounded answer is not
-- recomputed on every panel repaint. key is the hash of (kind, question).
CREATE TABLE IF NOT EXISTS ingest_insights (
  key TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  question TEXT,
  answer_json TEXT NOT NULL,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ingest_insights_session ON ingest_insights(session_id, created_at DESC);
`;

/**
 * Apply the schema. Safe to call on every construction: every statement is
 * guarded, and the version marker is written once per version.
 *
 * @param {object} db - a better-sqlite3 handle (store.getDb())
 * @param {object} [options]
 * @param {object} [options.store] - the library store, used only for the marker
 * @returns {{version: number, applied: boolean}}
 */
function ensureIngestSchema(db, options = {}) {
  if (!db || typeof db.exec !== 'function') throw new Error('ensureIngestSchema needs a database handle');

  let current = 0;
  try {
    const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(VERSION_KEY);
    current = row ? Number(row.value) || 0 : 0;
  } catch (_) {
    // A database without `library_state` (a hand-built test database) is fine:
    // the tables below are the contract, the marker is a convenience.
    current = 0;
  }

  db.exec(DDL);

  if (current < SCHEMA_VERSION) {
    db.prepare(
      'INSERT INTO library_state (key, value) VALUES (?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(VERSION_KEY, String(SCHEMA_VERSION));
    return { version: SCHEMA_VERSION, applied: true };
  }

  return { version: current, applied: false };
}

module.exports = { ensureIngestSchema, SCHEMA_VERSION, VERSION_KEY, DDL };
