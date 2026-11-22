// main/intelligence/schema.js
//
// Analytics-owned storage. Additive only, created through the store's existing
// connection (`store.getDb()`), versioned in `library_state` rather than in
// PRAGMA user_version so it cannot collide with a migration in main/store.js or
// with any other feature team's schema.
//
// What lives here:
//   intelligence_quiz_sessions   one row per quiz run
//   intelligence_quiz_questions  the generated questions, each with its source
//   intelligence_quiz_answers    every response, right or wrong
//   intelligence_quiz_gaps       recurring concepts the reader misses
//   intelligence_settings        dashboard preferences that must outlive the
//                                renderer (export defaults, difficulty default)
//
// It deliberately does not store derived metrics. A dashboard number is a
// projection of activity and can always be recomputed; caching it in a table
// would create a second truth that goes stale the moment a book is deleted.
'use strict';

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'intelligence.schema';

const DDL = `
CREATE TABLE IF NOT EXISTS intelligence_quiz_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT NOT NULL,
  scope_json TEXT NOT NULL DEFAULT '{}',
  difficulty TEXT NOT NULL DEFAULT 'medium',
  adaptive INTEGER NOT NULL DEFAULT 0,
  state_json TEXT NOT NULL DEFAULT '{}',
  question_count INTEGER NOT NULL DEFAULT 0,
  answered_count INTEGER NOT NULL DEFAULT 0,
  correct_count INTEGER NOT NULL DEFAULT 0,
  score REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_iq_sessions_created ON intelligence_quiz_sessions(created_at DESC);

CREATE TABLE IF NOT EXISTS intelligence_quiz_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES intelligence_quiz_sessions(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL DEFAULT 0,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER,
  kind TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  prompt TEXT NOT NULL,
  answer TEXT NOT NULL,
  choices_json TEXT,
  rubric_json TEXT,
  evidence_quote TEXT,
  concept TEXT,
  source TEXT NOT NULL DEFAULT 'extractive',
  source_label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_iq_questions_session ON intelligence_quiz_questions(session_id, ordinal);

CREATE TABLE IF NOT EXISTS intelligence_quiz_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES intelligence_quiz_sessions(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES intelligence_quiz_questions(id) ON DELETE CASCADE,
  response TEXT,
  correct INTEGER,
  self_assessed INTEGER,
  latency_ms INTEGER,
  answered_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (session_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_iq_answers_session ON intelligence_quiz_answers(session_id);

CREATE TABLE IF NOT EXISTS intelligence_quiz_gaps (
  concept TEXT PRIMARY KEY,
  concept_label TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  misses INTEGER NOT NULL DEFAULT 0,
  last_missed_at TEXT,
  book_ids TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS intelligence_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

function hasTable(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name));
  } catch (_) {
    return false;
  }
}

function ensureIntelligenceSchema(db, { log = () => {} } = {}) {
  db.exec(DDL);
  // The table may predate a column added during development; ALTER is additive
  // and safe on an empty or populated table.
  try {
    const columns = db.prepare('PRAGMA table_info(intelligence_quiz_sessions)').all().map((row) => row.name);
    if (!columns.includes('state_json')) {
      db.exec("ALTER TABLE intelligence_quiz_sessions ADD COLUMN state_json TEXT NOT NULL DEFAULT '{}'");
    }
  } catch (err) {
    log('could not verify intelligence_quiz_sessions columns: ' + err.message);
  }
  const row = hasTable(db, 'library_state')
    ? db.prepare("SELECT value FROM library_state WHERE key = ?").get(VERSION_KEY)
    : null;
  if (!row) {
    try {
      db.prepare("INSERT OR REPLACE INTO library_state (key, value) VALUES (?, ?)").run(VERSION_KEY, String(SCHEMA_VERSION));
    } catch (err) {
      log('could not stamp intelligence schema version: ' + err.message);
    }
  } else {
    const current = Number(row.value) || 0;
    if (current < SCHEMA_VERSION) {
      try {
        db.prepare("UPDATE library_state SET value = ? WHERE key = ?").run(String(SCHEMA_VERSION), VERSION_KEY);
      } catch (err) {
        log('could not update intelligence schema version: ' + err.message);
      }
    }
  }
  return SCHEMA_VERSION;
}

module.exports = { ensureIntelligenceSchema, hasTable, SCHEMA_VERSION, VERSION_KEY };
