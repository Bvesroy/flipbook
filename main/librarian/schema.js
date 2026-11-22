/* ============================================================================
   Research Librarian: schema.

   The librarian owns its own tables and creates them itself, from the handle the
   store already exposes. That is deliberate: the store's SCHEMA is a single
   historical string that several features append to, and a background feature
   should not be able to break a library that opens fine today. Every statement
   here is idempotent, so opening an old database, a database written by a newer
   build, or a bare in-memory test database all end in the same shape.

   Identity: a document is `books.id`, exactly like every other feature. A
   relationship endpoint is a *node key* (`book:12`, `concept:kalman-filter`,
   `author:jane doe`, `paper:doi:...`) because a concept is not a row in any
   table and a paper may exist only in the discovery catalogue.

   Provenance: no row in these tables is anonymous. Every AI-produced decision
   carries a provider, a model, a prompt version and a timestamp, so an
   explanation can be audited after the model or the settings have changed.

   The cascade on `book_id` is the only cross-feature write: deleting a book
   removes what the librarian said about it. The librarian never writes to the
   book row, the PDF, the annotation sidecar, or a cloud provider.
   ========================================================================== */

const { SCHEMA_KEY } = require('./contracts');

const SCHEMA_VERSION = 1;

const DDL = `
CREATE TABLE IF NOT EXISTS librarian_documents (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  content_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  stage TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  extracted_title TEXT,
  extracted_authors TEXT,
  year INTEGER,
  abstract TEXT,
  summary TEXT,
  doc_type TEXT,
  language TEXT,
  primary_subject TEXT,
  secondary_subjects TEXT,
  concepts TEXT,
  keywords TEXT,
  methodology TEXT,
  tags TEXT,
  metadata TEXT,
  gaps TEXT,
  embedding TEXT,
  embedding_model TEXT,
  confidence REAL,
  needs_review INTEGER NOT NULL DEFAULT 0,
  provider TEXT,
  model TEXT,
  prompt_version TEXT,
  text_chars INTEGER NOT NULL DEFAULT 0,
  pages_sampled INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  processed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_librarian_documents_status ON librarian_documents(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_librarian_documents_subject ON librarian_documents(primary_subject COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_librarian_documents_review ON librarian_documents(needs_review, confidence);

CREATE TABLE IF NOT EXISTS librarian_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  confidence REAL,
  explanation TEXT,
  evidence TEXT,
  provider TEXT,
  model TEXT,
  prompt_version TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  review_note TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  superseded_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_librarian_decisions_book ON librarian_decisions(book_id, kind, status);
CREATE INDEX IF NOT EXISTS idx_librarian_decisions_status ON librarian_decisions(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_librarian_decisions_kind ON librarian_decisions(kind, created_at DESC);

CREATE TABLE IF NOT EXISTS librarian_edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_key TEXT NOT NULL,
  to_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 0,
  confidence REAL,
  explanation TEXT,
  evidence TEXT,
  source TEXT NOT NULL DEFAULT 'heuristic',
  status TEXT NOT NULL DEFAULT 'suggested',
  provider TEXT,
  model TEXT,
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_librarian_edges_identity ON librarian_edges(from_key, to_key, kind);
CREATE INDEX IF NOT EXISTS idx_librarian_edges_from ON librarian_edges(from_key, status);
CREATE INDEX IF NOT EXISTS idx_librarian_edges_to ON librarian_edges(to_key, status);
CREATE INDEX IF NOT EXISTS idx_librarian_edges_kind ON librarian_edges(kind, status);

CREATE TABLE IF NOT EXISTS librarian_recommendations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target_key TEXT,
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  score REAL,
  evidence TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  provider TEXT,
  model TEXT,
  prompt_version TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_librarian_recommendations_book ON librarian_recommendations(book_id, status);
CREATE INDEX IF NOT EXISTS idx_librarian_recommendations_kind ON librarian_recommendations(kind, status, score DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_librarian_recommendations_identity ON librarian_recommendations(book_id, kind, target_key);

CREATE TABLE IF NOT EXISTS librarian_interests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'subject',
  weight REAL NOT NULL DEFAULT 0,
  trend TEXT NOT NULL DEFAULT 'steady',
  evidence TEXT,
  document_count INTEGER NOT NULL DEFAULT 0,
  engagement REAL NOT NULL DEFAULT 0,
  last_documented_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_librarian_interests_weight ON librarian_interests(weight DESC);

CREATE TABLE IF NOT EXISTS librarian_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task TEXT NOT NULL,
  tier TEXT,
  provider TEXT,
  model TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 1,
  error_code TEXT,
  cached INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_librarian_usage_created ON librarian_usage(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_librarian_usage_provider ON librarian_usage(provider, created_at DESC);

CREATE TABLE IF NOT EXISTS librarian_cache (
  key TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  model TEXT,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_librarian_cache_expiry ON librarian_cache(expires_at);

CREATE TABLE IF NOT EXISTS librarian_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  counts TEXT,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_librarian_runs_started ON librarian_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS librarian_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_librarian_events_book ON librarian_events(book_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_librarian_events_kind ON librarian_events(kind, created_at DESC);
`;

/**
 * Create (or confirm) the librarian tables.
 *
 * @param {object} db better-sqlite3 handle from `store.getDb()`
 * @returns {{version:number, created:boolean}}
 */
function ensureSchema(db) {
  if (!db || typeof db.exec !== 'function') {
    throw new Error('ensureSchema requires a database handle');
  }
  const existed = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'librarian_documents'"
  ).get();
  db.exec(DDL);

  const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(SCHEMA_KEY);
  const stored = Number(row && row.value);
  if (!Number.isFinite(stored) || stored < SCHEMA_VERSION) {
    db.prepare(
      'INSERT INTO library_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(SCHEMA_KEY, String(SCHEMA_VERSION));
  }
  return { version: SCHEMA_VERSION, created: !existed };
}

module.exports = { ensureSchema, SCHEMA_VERSION, DDL };
