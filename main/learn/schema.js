/* ============================================================================
   Learn schema.

   Additive and idempotent, in the same shape as `reading/schema.js` and
   `workspace/schema.js`. Nothing here alters an existing table: Learn is a new
   layer of organisation that *references* library books by id, so a library
   written by an older build of Flipbook keeps working, and a database written
   by a newer build is ignored by an older one.

   The version marker lives in `learn_meta` instead of `PRAGMA user_version`,
   because `main/store.js` owns that pragma for its own migrations and two
   modules bumping one counter would fight.

   Referential integrity:
     * `learn_folder_books.book_id` and `learn_course_books.book_id` cascade on
       delete, so removing a book from the library drops the references but
       never the other way round.
     * `learn_folders.parent_id` cascades, so deleting a parent folder takes its
       sub-folders with it. It never touches a book: folder membership is a row
       in a join table, not an ownership claim.
   ========================================================================== */

'use strict';

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'learn.schema';

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS learn_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS learn_categories (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL,
     description TEXT,
     icon TEXT,
     color TEXT,
     sort_order INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now'))
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn_categories_order ON learn_categories(sort_order, id)`,

  `CREATE TABLE IF NOT EXISTS learn_folders (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL,
     parent_id INTEGER REFERENCES learn_folders(id) ON DELETE CASCADE,
     category_id INTEGER REFERENCES learn_categories(id) ON DELETE SET NULL,
     description TEXT,
     icon TEXT,
     color TEXT,
     cover_path TEXT,
     cover_kind TEXT NOT NULL DEFAULT 'preset',
     cover_preset TEXT,
     sort_order INTEGER NOT NULL DEFAULT 0,
     layout TEXT NOT NULL DEFAULT 'grid',
     sort_mode TEXT NOT NULL DEFAULT 'custom',
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     last_opened_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn_folders_parent ON learn_folders(parent_id)`,

  `CREATE TABLE IF NOT EXISTS learn_category_books (
     category_id INTEGER NOT NULL REFERENCES learn_categories(id) ON DELETE CASCADE,
     book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     position INTEGER NOT NULL DEFAULT 0,
     added_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (category_id, book_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn_category_books_book ON learn_category_books(book_id)`,

  `CREATE TABLE IF NOT EXISTS learn_folder_books (
     folder_id INTEGER NOT NULL REFERENCES learn_folders(id) ON DELETE CASCADE,
     book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     position INTEGER NOT NULL DEFAULT 0,
     added_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (folder_id, book_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn_folder_books_book ON learn_folder_books(book_id)`,

  `CREATE TABLE IF NOT EXISTS learn_courses (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     title TEXT NOT NULL,
     description TEXT,
     icon TEXT,
     color TEXT,
     category_id INTEGER REFERENCES learn_categories(id) ON DELETE SET NULL,
     cover_path TEXT,
     cover_kind TEXT NOT NULL DEFAULT 'preset',
     cover_preset TEXT,
     sort_order INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     last_opened_at TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn_courses_order ON learn_courses(sort_order, id)`,

  `CREATE TABLE IF NOT EXISTS learn_course_books (
     course_id INTEGER NOT NULL REFERENCES learn_courses(id) ON DELETE CASCADE,
     book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     section TEXT,
     position INTEGER NOT NULL DEFAULT 0,
     added_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (course_id, book_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn_course_books_book ON learn_course_books(book_id)`,

  `CREATE TABLE IF NOT EXISTS learn_progress (
     scope_type TEXT NOT NULL,
     scope_id INTEGER NOT NULL,
     book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     completed INTEGER NOT NULL DEFAULT 0,
     completed_at TEXT,
     last_page INTEGER,
     page_count INTEGER,
     percent REAL NOT NULL DEFAULT 0,
     updated_at TEXT NOT NULL DEFAULT (datetime('now')),
     PRIMARY KEY (scope_type, scope_id, book_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_learn_progress_book ON learn_progress(book_id)`,
  `CREATE INDEX IF NOT EXISTS idx_learn_progress_scope ON learn_progress(scope_type, scope_id)`
];

/**
 * Run the Learn schema on a database. Idempotent: every statement is
 * `CREATE ... IF NOT EXISTS`, so this can run on every app start.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {{ version: number, applied: number }}
 */
function ensureLearnSchema(db) {
  if (!db) throw new Error('ensureLearnSchema needs a database');
  for (const sql of STATEMENTS) db.exec(sql);
  const row = db.prepare('SELECT value FROM learn_meta WHERE key = ?').get(VERSION_KEY);
  if (!row) {
    db.prepare('INSERT INTO learn_meta (key, value) VALUES (?, ?)').run(VERSION_KEY, String(SCHEMA_VERSION));
  }
  return { version: SCHEMA_VERSION, applied: STATEMENTS.length };
}

module.exports = { SCHEMA_VERSION, VERSION_KEY, ensureLearnSchema, STATEMENTS };
