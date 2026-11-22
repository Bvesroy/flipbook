/* ============================================================================
   Research workspace schema.

   Additive only. Every table here is new, no existing table is altered, and the
   whole file is idempotent (`IF NOT EXISTS`), so an older Flipbook database is
   upgraded in place the first time this build runs, and an older build opening
   the same file afterwards simply ignores the extra tables.

   The version marker is written into `library_state` rather than `PRAGMA
   user_version` because main/store.js already owns that pragma for its own
   migrations; two modules bumping one counter would fight.

   Division of storage, stated once so it is not re-litigated elsewhere:

     workspace.json (main/session.js)
         the live tab/workspace/layout session. The renderer owns it and writes
         it atomically with a rotating backup. It is the single authority for
         "what is open", because a tab move must never wait on SQLite and a
         crash mid-drag must not leave half a workspace.

     this database
         everything durable that outlives a session and must be queryable:
         collections, relationships, notes, page history, undo trail, and named
         workspace snapshots. None of it is rewritten on every tab switch.

   No table here duplicates the session, so there is no second authority to
   disagree with the first.
   ========================================================================== */

const SCHEMA_VERSION = 1;

const DDL = `
-- Named, restorable copies of a workspace. The workspace itself lives in the
-- session file; a snapshot is a frozen copy the reader asked for.
CREATE TABLE IF NOT EXISTS workspace_snapshots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  workspace_name TEXT,
  name TEXT NOT NULL,
  state_json TEXT NOT NULL,
  tab_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_workspace_snapshots_ws ON workspace_snapshots(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS research_collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT,
  cover_path TEXT,
  folder_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS collection_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per membership. A document belongs to as many collections as the
-- reader wants and no file is duplicated: the item points at the library row.
CREATE TABLE IF NOT EXISTS collection_items (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES research_collections(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'book',
  ref_id TEXT,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  title TEXT,
  page INTEGER,
  note TEXT,
  snapshot_json TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (collection_id, kind, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_collection_items_col ON collection_items(collection_id, position);
CREATE INDEX IF NOT EXISTS idx_collection_items_book ON collection_items(book_id);

-- Document relationships. The source column says whether a person drew the
-- edge or the engine proposed it. An engine edge is only stored when it carries the
-- explanation and the evidence it was derived from; the store rejects one that
-- does not, so the panel can never show an unexplained "related".
CREATE TABLE IF NOT EXISTS document_links (
  id TEXT PRIMARY KEY,
  from_book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  to_book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'related',
  source TEXT NOT NULL DEFAULT 'manual',
  explanation TEXT,
  evidence_json TEXT,
  confidence REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (from_book_id, to_book_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_document_links_from ON document_links(from_book_id);
CREATE INDEX IF NOT EXISTS idx_document_links_to ON document_links(to_book_id);

CREATE TABLE IF NOT EXISTS research_notes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  page INTEGER,
  title TEXT,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_research_notes_ws ON research_notes(workspace_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_research_notes_book ON research_notes(book_id, page);

CREATE VIRTUAL TABLE IF NOT EXISTS research_notes_fts USING fts5(
  note_id UNINDEXED,
  title,
  body,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS research_note_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER,
  snippet TEXT,
  kind TEXT NOT NULL DEFAULT 'reference',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_note_refs_note ON research_note_refs(note_id);
CREATE INDEX IF NOT EXISTS idx_note_refs_book ON research_note_refs(book_id);

-- Page-level reading history. reading_history already records one row per
-- opened session; this records the pages a reader actually settled on, which is
-- what the timeline shows and what "recently visited pages" means.
CREATE TABLE IF NOT EXISTS page_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  workspace_id TEXT,
  visited_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_page_visits_book ON page_visits(book_id, visited_at DESC);
CREATE INDEX IF NOT EXISTS idx_page_visits_time ON page_visits(visited_at DESC);

-- Recently closed tabs/groups/workspaces, so closing something is undoable.
CREATE TABLE IF NOT EXISTS workspace_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  workspace_id TEXT,
  payload_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_workspace_events_kind ON workspace_events(kind, created_at DESC);
`;

/** Additive migration. Safe to call on every start. */
function ensureWorkspaceSchema(db) {
  db.exec(DDL);
  try { db.exec('ALTER TABLE research_collections ADD COLUMN cover_path TEXT'); } catch (_) {}
  try { db.exec('ALTER TABLE research_collections ADD COLUMN folder_id TEXT'); } catch (_) {}
  const row = db.prepare("SELECT value FROM library_state WHERE key = 'workspace.schema'").get();
  if (!row) {
    db.prepare("INSERT OR REPLACE INTO library_state (key, value) VALUES ('workspace.schema', ?)")
      .run(String(SCHEMA_VERSION));
  }
  return SCHEMA_VERSION;
}

module.exports = { ensureWorkspaceSchema, SCHEMA_VERSION, DDL };
