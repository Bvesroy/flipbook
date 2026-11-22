/* ============================================================================
   Reading intelligence schema.

   Additive and idempotent, exactly like `workspace/schema.js` and
   `ingest/schema.js`: every statement is `CREATE ... IF NOT EXISTS`, no existing
   table is altered, and the whole file can run on every start. An older copy of
   Flipbook opening the same database afterwards simply ignores these tables.

   The version marker lives in `library_state` under `reading.schema`, not in
   `PRAGMA user_version`, because `main/store.js` owns that pragma for its own
   migrations and two modules bumping one counter would fight. Version 1 is the
   initial layout; later versions append to MIGRATIONS and only ever add.

   Retention is deliberate: `reading_events` is the detailed audit log and is
   pruned after a configurable window, while the aggregates derived from it
   (`reading_sessions`, `reading_session_pages`, `reading_page_stats`,
   `reading_day_stats`, `reading_document_stats`) are permanent history.
   ========================================================================== */

'use strict';

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'reading.schema';

/**
 * Analytics authority. This is the one line the rest of the app should cite:
 * every duration, page count, streak, average and timeline entry is derived
 * from these tables, never from `reading_history` or `page_visits`.
 *
 * `reading_history` (main/store.js) and `page_visits` (main/workspace/schema.js)
 * remain navigation and resume logs. They answer "where was I?" and are not
 * read as reading time by any analytic. The only thing borrowed from
 * `reading_history` is a resume position, once, when a pre-tracker library gets
 * its first `reading_document_stats` row; that row is labelled source='history'
 * and carries zero duration.
 */
const ANALYTICS_AUTHORITY = Object.freeze({
  sessions: 'reading_sessions',
  days: 'reading_day_stats',
  pages: 'reading_page_stats',
  documents: 'reading_document_stats',
  never: Object.freeze(['reading_history', 'page_visits'])
});

const DDL = `
-- A marker table the rest of the app already has. Creating it here means a
-- bare test database and a real library behave the same way.
CREATE TABLE IF NOT EXISTS library_state (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- One row per continuous stretch of reading in one tab pane of one document.
-- active_ms is the only duration used by any analytic; idle_ms exists so
-- the difference between "open" and "read" can be shown instead of guessed.
CREATE TABLE IF NOT EXISTS reading_sessions (
  id TEXT PRIMARY KEY,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  tab_id TEXT,
  pane INTEGER,
  workspace_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  last_active_at TEXT NOT NULL,
  last_beat_at TEXT,
  last_beat_active INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  idle_ms INTEGER NOT NULL DEFAULT 0,
  start_page INTEGER,
  end_page INTEGER,
  page_count INTEGER,
  pages_visited INTEGER NOT NULL DEFAULT 0,
  page_turns INTEGER NOT NULL DEFAULT 0,
  progress_start REAL,
  progress_end REAL,
  completed INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active',
  close_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_book ON reading_sessions(book_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_day ON reading_sessions(day, book_id);
CREATE INDEX IF NOT EXISTS idx_reading_sessions_state ON reading_sessions(state, last_beat_at);

-- The raw event log. Small, structured facts with no page text, no keystrokes
-- and no application activity: kind, page, timestamp and the numbers the event
-- carried. This is what retention prunes.
CREATE TABLE IF NOT EXISTS reading_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  page INTEGER,
  at TEXT NOT NULL,
  active_ms INTEGER,
  value REAL,
  meta_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_reading_events_book ON reading_events(book_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_reading_events_session ON reading_events(session_id, at);
CREATE INDEX IF NOT EXISTS idx_reading_events_at ON reading_events(at);

-- Per-session, per-page aggregate. first_seq preserves reading order so a
-- session can be replayed (and skipped pages computed) without touching the raw
-- event log at all.
CREATE TABLE IF NOT EXISTS reading_session_pages (
  session_id TEXT NOT NULL,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  dwell_ms INTEGER NOT NULL DEFAULT 0,
  annotation_ms INTEGER NOT NULL DEFAULT 0,
  visits INTEGER NOT NULL DEFAULT 1,
  first_seq INTEGER NOT NULL DEFAULT 0,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (session_id, page)
);
CREATE INDEX IF NOT EXISTS idx_reading_session_pages_book ON reading_session_pages(book_id, page);

-- Lifetime page aggregate. Kept current on every beat so "most revisited page"
-- is one indexed read rather than a scan of every visit ever recorded.
CREATE TABLE IF NOT EXISTS reading_page_stats (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  active_ms INTEGER NOT NULL DEFAULT 0,
  annotation_ms INTEGER NOT NULL DEFAULT 0,
  annotation_views INTEGER NOT NULL DEFAULT 0,
  visits INTEGER NOT NULL DEFAULT 0,
  first_visited_at TEXT,
  last_visited_at TEXT,
  max_dwell_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (book_id, page)
);
CREATE INDEX IF NOT EXISTS idx_reading_page_stats_visits ON reading_page_stats(book_id, visits DESC);
CREATE INDEX IF NOT EXISTS idx_reading_page_stats_time ON reading_page_stats(book_id, active_ms DESC);

-- One durable reading state per document: the persistent answer to "where am I
-- in this?" that survives restarts, tabs and split views. manually_set marks
-- a progress or status the reader chose, so activity never silently reverses it.
CREATE TABLE IF NOT EXISTS reading_document_stats (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'unread',
  progress_percent REAL NOT NULL DEFAULT 0,
  progress_page INTEGER,
  total_active_ms INTEGER NOT NULL DEFAULT 0,
  idle_ms INTEGER NOT NULL DEFAULT 0,
  session_count INTEGER NOT NULL DEFAULT 0,
  pages_visited INTEGER NOT NULL DEFAULT 0,
  page_turns INTEGER NOT NULL DEFAULT 0,
  first_read_at TEXT,
  last_read_at TEXT,
  completed_at TEXT,
  archived_at TEXT,
  manually_set INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'recorded',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Day-level rollup, per document. Every timeline, heatmap and streak is a read
-- of this table; no dashboard query has to walk sessions or raw events.
CREATE TABLE IF NOT EXISTS reading_day_stats (
  day TEXT NOT NULL,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  active_ms INTEGER NOT NULL DEFAULT 0,
  idle_ms INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  pages_visited INTEGER NOT NULL DEFAULT 0,
  page_turns INTEGER NOT NULL DEFAULT 0,
  first_at TEXT,
  last_at TEXT,
  PRIMARY KEY (day, book_id)
);
CREATE INDEX IF NOT EXISTS idx_reading_day_stats_book ON reading_day_stats(book_id, day DESC);

-- Observed highlights, notes and bookmarks. The text itself is not duplicated:
-- it stays in the existing sidecar (main/highlights.js, main/annotations.js) and
-- is joined at read time, so there is exactly one copy and no content drift.
CREATE TABLE IF NOT EXISTS reading_annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  meta_json TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revisit_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (book_id, kind, source_id)
);
CREATE INDEX IF NOT EXISTS idx_reading_annotations_book ON reading_annotations(book_id, page);
CREATE INDEX IF NOT EXISTS idx_reading_annotations_created ON reading_annotations(created_at DESC);

CREATE TABLE IF NOT EXISTS reading_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL DEFAULT 'global',
  subject TEXT,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  metric TEXT NOT NULL DEFAULT 'minutes',
  period TEXT NOT NULL DEFAULT 'month',
  target REAL NOT NULL DEFAULT 0,
  starts_on TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_reading_goals_active ON reading_goals(active, period);

CREATE TABLE IF NOT EXISTS reading_milestones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  threshold REAL NOT NULL,
  achieved_at TEXT NOT NULL,
  meta_json TEXT,
  UNIQUE (kind, threshold)
);
CREATE INDEX IF NOT EXISTS idx_reading_milestones_achieved ON reading_milestones(achieved_at DESC);

CREATE TABLE IF NOT EXISTS reading_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATIONS = {
  // Version 1 is the DDL above. Future versions append here and run only the
  // statements above the stored version, so an old database is upgraded in
  // place and a new one is created in one pass.
  1: DDL
};

function readVersion(db) {
  try {
    const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(VERSION_KEY);
    if (!row || !row.value) return 0;
    const parsed = JSON.parse(row.value);
    return Number(parsed && parsed.version) || 0;
  } catch (_) {
    return 0;
  }
}

function writeVersion(db, version) {
  const payload = JSON.stringify({
    version,
    module: 'reading',
    appliedAt: new Date().toISOString()
  });
  db.prepare('INSERT INTO library_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(VERSION_KEY, payload);
}

/**
 * Apply every migration newer than the stored version. Re-running at the same
 * version is a no-op, which is what makes calling this on every process start
 * safe (and what a migration test asserts).
 */
function ensureReadingSchema(db) {
  if (!db || typeof db.exec !== 'function') throw new Error('a better-sqlite3 database is required');
  db.exec(MIGRATIONS[1]);
  const previous = readVersion(db);
  if (previous < SCHEMA_VERSION) {
    for (let version = previous + 1; version <= SCHEMA_VERSION; version += 1) {
      if (version > 1 && MIGRATIONS[version]) db.exec(MIGRATIONS[version]);
    }
    writeVersion(db, SCHEMA_VERSION);
  }
  return { version: SCHEMA_VERSION, previous };
}

module.exports = { SCHEMA_VERSION, VERSION_KEY, ANALYTICS_AUTHORITY, DDL, MIGRATIONS, ensureReadingSchema, readVersion };
