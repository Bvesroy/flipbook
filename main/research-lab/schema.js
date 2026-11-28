/* ============================================================================
   Research Lab: additive storage.

   Every statement here is `IF NOT EXISTS`. No existing table is altered, no
   existing column is renamed, and an older build opening the same library
   simply ignores these tables. This is the same expand-only discipline the
   Knowledge Evolution feature uses (see main/knowledge/schema.js).

   Division of storage:

     library tables (books, pages, research_papers, annotations, ...)
         Read-only from this module. Every passage and every citation is
         resolved from the existing indexes, never copied into a second one.

     lab_* tables
         Session state, agent tasks, evidence records, notebooks, reports,
         projects and a citation cache. All rows are owned by this feature.

   The schema version marker lives in `library_state` under `research-lab.schema`
   rather than in `PRAGMA user_version`, which main/store.js already owns.
   ========================================================================== */

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'research-lab.schema';

const DDL = `
-- A research session. The payload column holds the decomposed objective, plan and
-- counters; the canonical row state lives in the scalar columns so a UI list
-- never has to parse JSON to sort by status or date.
CREATE TABLE IF NOT EXISTS lab_sessions (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'detailed',
  status TEXT NOT NULL DEFAULT 'queued',
  stage TEXT NOT NULL DEFAULT 'objective',
  progress REAL NOT NULL DEFAULT 0,
  project_id TEXT,
  payload_json TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lab_sessions_status ON lab_sessions(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_lab_sessions_project ON lab_sessions(project_id);

-- One row per specialist in a swarm. Findings are stored as structured
-- evidence ids, never as a free-standing essay.
CREATE TABLE IF NOT EXISTS lab_agents (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES lab_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  label TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  task_json TEXT,
  findings_json TEXT,
  evidence_json TEXT,
  progress REAL NOT NULL DEFAULT 0,
  error_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lab_agents_session ON lab_agents(session_id);

-- Source-grounded evidence. The quote column is populated only when the exact
-- text was retrieved; a source abstract lives in abstract. Both carry a location.
CREATE TABLE IF NOT EXISTS lab_evidence (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  session_id TEXT REFERENCES lab_sessions(id) ON DELETE CASCADE,
  agent_id TEXT REFERENCES lab_agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'passage',
  source_type TEXT NOT NULL DEFAULT 'library',
  source_id TEXT,
  document_id TEXT,
  title TEXT,
  authors TEXT,
  year TEXT,
  url TEXT,
  doi TEXT,
  identifier TEXT,
  location_json TEXT,
  quote TEXT,
  abstract TEXT,
  analysis TEXT,
  metadata_json TEXT,
  score REAL NOT NULL DEFAULT 0,
  confidence REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lab_evidence_session ON lab_evidence(session_id);
CREATE INDEX IF NOT EXISTS idx_lab_evidence_agent ON lab_evidence(agent_id);
CREATE INDEX IF NOT EXISTS idx_lab_evidence_key ON lab_evidence(key);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lab_evidence_unique ON lab_evidence(session_id, key);

-- Notebook entries. The links column holds book ids, graph node ids and evidence
-- ids; version supports the version history the brief asks for.
CREATE TABLE IF NOT EXISTS lab_notes (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES lab_projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'note',
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'markdown',
  tags_json TEXT,
  links_json TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lab_notes_project ON lab_notes(project_id, updated_at DESC);

-- A project groups questions, notes and reports.
CREATE TABLE IF NOT EXISTS lab_projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Reports stay editable: the generated document is stored as plain text plus
-- a structured payload, so a later edit never has to regenerate the report.
CREATE TABLE IF NOT EXISTS lab_reports (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES lab_projects(id) ON DELETE CASCADE,
  session_id TEXT REFERENCES lab_sessions(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'markdown',
  content TEXT NOT NULL DEFAULT '',
  payload_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lab_reports_project ON lab_reports(project_id, updated_at DESC);

-- Version history for notes and reports.
CREATE TABLE IF NOT EXISTS lab_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lab_versions_entity ON lab_versions(entity_type, entity_id, version DESC);

-- A cache of verified external metadata, keyed by identifier. Cache entries
-- carry fetched_at so a caller can decide whether to revalidate.
CREATE TABLE IF NOT EXISTS lab_citations (
  id TEXT PRIMARY KEY,
  source_key TEXT NOT NULL,
  identifier TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  UNIQUE (source_key, identifier)
);
CREATE INDEX IF NOT EXISTS idx_lab_citations_identifier ON lab_citations(identifier);

-- Progress events. Append-only; the UI reads a tail and never mutates a row.
CREATE TABLE IF NOT EXISTS lab_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT REFERENCES lab_sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lab_events_session ON lab_events(session_id, id DESC);
`;

/**
 * Create all research-lab tables on the database the app already owns.
 * @param {object} db better-sqlite3 handle
 */
function ensureSchema(db) {
  if (!db || typeof db.exec !== 'function') {
    throw new TypeError('Research Lab schema needs a SQLite database handle');
  }
  db.exec(DDL);
  const version = String(SCHEMA_VERSION);
  try {
    const existing = db.prepare('SELECT value FROM library_state WHERE key = ?').get(VERSION_KEY);
    if (!existing) {
      db.prepare('INSERT INTO library_state (key, value) VALUES (?, ?)').run(VERSION_KEY, version);
    } else if (Number(existing.value) < SCHEMA_VERSION) {
      db.prepare('UPDATE library_state SET value = ? WHERE key = ?').run(version, VERSION_KEY);
    }
  } catch (_) {
    // library_state is owned by main/store.js; if it is not available in a
    // minimal test harness the tables are still valid and usable.
  }
  return { version: SCHEMA_VERSION, key: VERSION_KEY };
}

/** Round-trip check used by the quality gate. */
function tables() {
  return [
    'lab_sessions', 'lab_agents', 'lab_evidence', 'lab_notes', 'lab_projects',
    'lab_reports', 'lab_versions', 'lab_citations', 'lab_events'
  ];
}

module.exports = { SCHEMA_VERSION, VERSION_KEY, DDL, ensureSchema, tables };
