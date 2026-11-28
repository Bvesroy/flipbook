/* ============================================================================
   main/search/schema.js — Persistent schema for the universal search engine.

   Everything here is additive. The reader's own tables (`books`,
   `book_page_texts`, `book_search_fts`) are untouched and keep working: the
   text engine, the find bar, the workspace store and the AI query engine all
   still read them. This schema is a second, richer index built *beside* them so
   that a failed or partial reindex can never break reading.

   Storage model
   -------------
     sx_doc          one row per indexed resource (book, note, highlight, ...)
     sx_chunk        the actual passage text, page-aware, one row per passage
     sx_chunk_fts    external-content FTS5 over sx_chunk (snippets read sx_chunk)
     sx_doc_fts      contentless-delete FTS5, field-separated for weighted BM25
     sx_term         our own term dictionary — df counts for fuzzy + embeddings
     sx_cooc         distributional co-occurrence, the offline "semantics"
     sx_status       per-document index state, crash-recoverable
     sx_history      recent searches
     sx_settings     persisted ranking / indexing knobs

   `contentless_delete=1` needs SQLite >= 3.43; better-sqlite3 11 ships 3.49,
   and the engine falls back to a contentless rebuild if the pragma is rejected.
   ========================================================================== */

'use strict';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sx_doc (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id       TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL DEFAULT 'book',
  book_id      INTEGER,
  path         TEXT,
  title        TEXT NOT NULL DEFAULT '',
  filename     TEXT NOT NULL DEFAULT '',
  author       TEXT NOT NULL DEFAULT '',
  folder       TEXT NOT NULL DEFAULT '',
  folder_path  TEXT NOT NULL DEFAULT '',
  format       TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT 'local',
  pages        INTEGER NOT NULL DEFAULT 0,
  chunk_count  INTEGER NOT NULL DEFAULT 0,
  chars        INTEGER NOT NULL DEFAULT 0,
  tokens       INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL DEFAULT '',
  mtime        REAL,
  size         INTEGER,
  modified_at  TEXT,
  extra        TEXT NOT NULL DEFAULT '{}',
  indexed_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS sx_doc_book ON sx_doc(book_id);
CREATE INDEX IF NOT EXISTS sx_doc_kind ON sx_doc(kind);
CREATE INDEX IF NOT EXISTS sx_doc_hash ON sx_doc(content_hash);
CREATE INDEX IF NOT EXISTS sx_doc_folder ON sx_doc(folder_path);

CREATE TABLE IF NOT EXISTS sx_chunk (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL,
  page   INTEGER,
  ord    INTEGER NOT NULL DEFAULT 0,
  kind   TEXT NOT NULL DEFAULT 'body',
  len    INTEGER NOT NULL DEFAULT 0,
  text   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sx_chunk_doc ON sx_chunk(doc_id, ord);

CREATE VIRTUAL TABLE IF NOT EXISTS sx_chunk_fts USING fts5(
  text,
  content='sx_chunk',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS sx_term (
  term TEXT PRIMARY KEY,
  df   INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sx_cooc (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (a, b)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sx_status (
  doc_id     TEXT PRIMARY KEY,
  status     TEXT NOT NULL DEFAULT 'pending',
  reason     TEXT,
  error      TEXT,
  attempts   INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS sx_status_status ON sx_status(status);

CREATE TABLE IF NOT EXISTS sx_history (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  query   TEXT NOT NULL,
  hits    INTEGER NOT NULL DEFAULT 0,
  took_ms INTEGER NOT NULL DEFAULT 0,
  at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS sx_history_at ON sx_history(at DESC);

CREATE TABLE IF NOT EXISTS sx_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;
`;

/** Field-separated document index. Created separately so the fallback can
 *  retry without `contentless_delete` on an older SQLite. */
const DOC_FTS_SQL = (contentlessDelete) => `
CREATE VIRTUAL TABLE IF NOT EXISTS sx_doc_fts USING fts5(
  title, headings, abstract, meta, body,
  ${contentlessDelete ? "content='', contentless_delete=1," : "content='',"}
  tokenize='unicode61 remove_diacritics 2'
);`;

/** Trigram index for sub-string and typo rescue on titles and folders. */
const TERM_AUX_SQL = `
CREATE INDEX IF NOT EXISTS sx_tokens_df ON sx_term(df DESC);
CREATE INDEX IF NOT EXISTS sx_cooc_b ON sx_cooc(b, n DESC);
`;

function applySchema(db, log = () => {}) {
  db.exec(SCHEMA_SQL);

  const exists = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sx_doc_fts'")
    .get();
  if (!exists) {
    try {
      db.exec(DOC_FTS_SQL(true));
    } catch (err) {
      log(`[search] contentless_delete unavailable (${err.message}); using contentless FTS`);
      db.exec(DOC_FTS_SQL(false));
    }
  }
  db.exec(TERM_AUX_SQL);
  return true;
}

module.exports = { applySchema, SCHEMA_SQL };
