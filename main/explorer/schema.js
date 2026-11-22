/* ============================================================================
   Library Explorer — database additions.

   These are *added columns on `books`* and four small tables. They are applied
   here rather than in `main/store.js` so the Explorer's storage is versioned,
   reviewable and idempotent on its own, and so two features can ship schema in
   the same release without editing the same CREATE TABLE block.

   Nothing in this file creates a document. `books` remains the only document
   table; every column below either describes how a row was indexed, how it is
   being read, or how it was removed.

   The migration is safe to run on every start:
     - `PRAGMA table_info` decides whether a column exists;
     - every CREATE carries IF NOT EXISTS;
     - backfills are single UPDATEs guarded by `IS NULL`, so they are no-ops
       once the rows have values.
   ========================================================================== */

const { SEED_SMART_COLLECTIONS, validateRule } = require('./contracts');

/** Bumped when this module's DDL changes. Stored in `library_state`. */
const EXPLORER_SCHEMA_VERSION = 1;
const SCHEMA_STATE_KEY = 'explorer.schema';

/**
 * Columns added to `books`.
 *
 * `doc_uid`         stable public id (see contracts.docUid)
 * `reading_state`   explicit override; null means "derive from progress"
 * `sync_state`      explicit override; null means "derive from storage columns"
 * `doc_type`        explicit override; null means "derive from format + metadata"
 * `content_hash`    sha256 of the bytes, computed lazily for dedupe only
 * `content_key`     size:mtimeMs fingerprint used to skip unchanged files
 * `indexed_at`      when the indexer last confirmed this row against its file
 * `index_error`     why the last index attempt failed, verbatim
 * `deleted_at`      soft delete marker for rows whose file is in the Trash
 */
const BOOK_COLUMNS = [
  ['doc_uid', 'TEXT'],
  ['reading_state', 'TEXT'],
  ['sync_state', 'TEXT'],
  ['doc_type', 'TEXT'],
  ['content_hash', 'TEXT'],
  ['content_key', 'TEXT'],
  ['indexed_at', 'TEXT'],
  ['index_error', 'TEXT'],
  ['deleted_at', 'TEXT']
];

const TABLES = `
-- A saved, rule-driven view. Not a category and not a folder: resolving one
-- produces a query, and the query is the only thing stored.
CREATE TABLE IF NOT EXISTS explorer_smart_collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  icon TEXT,
  color TEXT,
  rule_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_seed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);

-- One row per scanned root. cursor is reserved for a resumable walk; today it
-- records the last path visited so a cancelled scan can say where it was.
CREATE TABLE IF NOT EXISTS explorer_index_state (
  root_key TEXT PRIMARY KEY,
  root_path TEXT,
  kind TEXT NOT NULL DEFAULT 'directory',
  last_scan_at TEXT,
  last_full_scan_at TEXT,
  scanned_files INTEGER NOT NULL DEFAULT 0,
  indexed_files INTEGER NOT NULL DEFAULT 0,
  skipped_files INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  cursor TEXT,
  last_error TEXT
);

-- An append-only log of what the Explorer changed. Used by the Recently
-- Deleted surface and by the tests that assert a move did not rewrite a path.
CREATE TABLE IF NOT EXISTS explorer_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL,
  book_id INTEGER,
  doc_uid TEXT,
  path TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_explorer_events_at ON explorer_events(at DESC);
CREATE INDEX IF NOT EXISTS idx_explorer_events_book ON explorer_events(book_id);

-- Items the user deleted through the Explorer. The bytes are in the macOS
-- Trash by the time a row lands here; this table is the receipt that makes
-- "recoverable" a real promise instead of a menu item.
CREATE TABLE IF NOT EXISTS explorer_trash (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER,
  doc_uid TEXT,
  title TEXT,
  original_path TEXT,
  trash_path TEXT,
  size_bytes INTEGER,
  trashed_at TEXT NOT NULL DEFAULT (datetime('now')),
  restored_at TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_explorer_trash_at ON explorer_trash(trashed_at DESC);
`;

/*
  Every insert path — the importer, a restored backup, the arXiv save button,
  a cloud sync — goes through the same `books` table, and only some of them know
  the Explorer exists. A trigger gives the row its public id regardless of who
  wrote it, so `doc_uid` is an invariant of the table rather than a rule each
  caller has to remember.
*/
const TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS trg_books_doc_uid_after_insert
AFTER INSERT ON books
WHEN NEW.doc_uid IS NULL
BEGIN
  UPDATE books
     SET doc_uid = 'fbk-' || substr('00000000' || lower(hex(NEW.id)), -8)
   WHERE id = NEW.id;
END;
`;

const INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_books_doc_uid ON books(doc_uid) WHERE doc_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_books_doc_type ON books(doc_type);
CREATE INDEX IF NOT EXISTS idx_books_reading_state ON books(reading_state);
CREATE INDEX IF NOT EXISTS idx_books_content_hash ON books(content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_books_content_key ON books(content_key) WHERE content_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_books_path ON books(path);
CREATE INDEX IF NOT EXISTS idx_books_deleted_at ON books(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_books_origin ON books(origin);
CREATE INDEX IF NOT EXISTS idx_books_folder ON books(folder_id);
CREATE INDEX IF NOT EXISTS idx_books_created ON books(created_at DESC);
`;

function hasColumn(db, table, column) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all();
  return rows.some((row) => row.name === column);
}

function addColumnIfMissing(db, table, column, type) {
  if (hasColumn(db, table, column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  return true;
}

/**
 * Apply the Explorer schema.
 *
 * Returns a small report rather than throwing on a benign no-op, because the
 * caller (service start-up) logs it and must not fail a launch when, say, a
 * unique index cannot be created because an older build already wrote two rows
 * with the same `doc_uid`. That case is repaired, not fatal.
 */
function migrateExplorer(db) {
  if (!db || typeof db.exec !== 'function') throw new Error('migrateExplorer needs a database handle');

  const report = { version: EXPLORER_SCHEMA_VERSION, addedColumns: [], seeded: 0, repaired: 0 };

  const run = db.transaction(() => {
    for (const [column, type] of BOOK_COLUMNS) {
      if (addColumnIfMissing(db, 'books', column, type)) report.addedColumns.push(column);
    }
    db.exec(TABLES);

    // Backfill the public id for every row that predates it. Deterministic on
    // purpose: a backup restored into a fresh database keeps the same ids.
    db.exec(`
      UPDATE books
         SET doc_uid = 'fbk-' || substr('00000000' || lower(hex(id)), -8)
       WHERE doc_uid IS NULL AND id IS NOT NULL
    `);

    // A row whose path vanished between launches is not deleted; it is marked,
    // so the Explorer can offer "Locate…" instead of pretending it is readable.
    // This only touches rows the indexer has not checked yet this session.
    try {
      db.exec(`
        UPDATE books
           SET storage_status = 'missing'
         WHERE deleted_at IS NULL
           AND origin != 'remote'
           AND storage_status = 'unknown'
           AND indexed_at IS NOT NULL
      `);
    } catch (_) {
      /* an older build may not have the column combination; nothing to repair */
    }
  });
  run();

  // The unique index is created after the backfill, and defensively: if a
  // historical duplicate survived, repairing it beats failing the migration.
  try {
    db.exec(INDEXES);
  } catch (err) {
    report.repaired += repairDuplicateDocUids(db);
    try {
      db.exec(INDEXES);
    } catch (_) {
      report.indexError = err.message;
    }
  }
  db.exec(TRIGGERS);

  report.seeded = seedSmartCollections(db);
  try {
    db.prepare(
      "INSERT INTO library_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(SCHEMA_STATE_KEY, String(EXPLORER_SCHEMA_VERSION));
  } catch (_) {
    /* library_state is created by the store; a missing one costs only a marker */
  }

  return report;
}

/** Give a duplicate `doc_uid` a fresh suffix. Returns how many rows moved. */
function repairDuplicateDocUids(db) {
  let repaired = 0;
  const rows = db.prepare(`
    SELECT doc_uid, COUNT(*) AS n FROM books
     WHERE doc_uid IS NOT NULL GROUP BY doc_uid HAVING n > 1
  `).all();
  for (const row of rows) {
    const dupes = db.prepare('SELECT id FROM books WHERE doc_uid = ? ORDER BY id ASC').all(row.doc_uid);
    for (const dupe of dupes.slice(1)) {
      db.prepare('UPDATE books SET doc_uid = ? WHERE id = ?').run(
        `fbk-${Number(dupe.id).toString(16).padStart(8, '0')}`,
        dupe.id
      );
      repaired += 1;
    }
  }
  return repaired;
}

/**
 * Insert the seed smart collections exactly once.
 *
 * They are ordinary user-editable rows. `is_seed` records where they came from
 * so the UI can offer "restore defaults" without guessing, and a deleted seed is
 * not recreated on the next launch — the decision to delete it was the user's.
 */
function seedSmartCollections(db) {
  const marker = db.prepare("SELECT value FROM library_state WHERE key = 'explorer.seeded'").get();
  if (marker && marker.value === '1') return 0;
  if (db.prepare('SELECT COUNT(*) AS n FROM explorer_smart_collections').get().n > 0) {
    db.prepare(
      "INSERT INTO library_state (key, value) VALUES ('explorer.seeded', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
    ).run();
    return 0;
  }

  const insert = db.prepare(`
    INSERT INTO explorer_smart_collections (name, icon, color, rule_json, sort_order, is_seed)
    VALUES (@name, @icon, @color, @rule_json, @sort_order, 1)
  `);
  let seeded = 0;
  SEED_SMART_COLLECTIONS.forEach((collection, index) => {
    const checked = validateRule(collection.rule);
    if (!checked.ok) return;
    insert.run({
      name: collection.name,
      icon: collection.icon || null,
      color: collection.color || null,
      rule_json: JSON.stringify(checked.rule),
      sort_order: index
    });
    seeded += 1;
  });
  db.prepare(
    "INSERT INTO library_state (key, value) VALUES ('explorer.seeded', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  ).run();
  return seeded;
}

module.exports = { migrateExplorer, EXPLORER_SCHEMA_VERSION, SCHEMA_STATE_KEY, BOOK_COLUMNS };
