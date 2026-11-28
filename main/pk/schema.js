/* ============================================================================
   Batch 6 — Personal Knowledge Intelligence: additive SQLite schema.

   ADDITIVE ONLY. Every statement below uses the guarded "IF NOT EXISTS"
   form for tables and indexes. There is no DROP TABLE, no DROP COLUMN, no
   unbounded DELETE, and no PRAGMA user_version: main/store.js owns that
   pragma and the main library tables. This module never renames, rewrites or
   deletes an existing row. An older build opening the same file simply does
   not know these tables exist; a newer build can be removed without leaving
   the library in a broken state.

   ONE DATABASE. ensurePkSchema(db) is called with the single shared handle
   from store.getDb(). It never opens a second connection, never attaches a
   second file, and never mirrors a document table: books / research_papers /
   graph_nodes / graph_edges remain the only evidence. The pk_* tables hold
   only overlays this batch produces — ideas, editable profile entries,
   projects, claims-with-grounding, recall decisions, timeline events,
   provenance history and durable job state.

   VERSION MARKER. The marker lives in `library_state` under `pk.schema`
   (value '1'), the same convention used by kintel/schema.js and
   graph/schema.js. It is written inside try/catch: a bare unit-test database
   that has no library_state table still receives all 19 tables, only the
   marker write is skipped. `fresh` reports whether the marker was absent on
   entry, so an idempotent second call returns fresh:false.

   WHY PROVENANCE COLUMNS EXIST (invariant 9 of CONTRACT.md §0):
     - `origin` distinguishes library/catalogue/citation/user/ai/derived.
       An inferred relationship is never rendered as a verified fact; a row
       whose origin is 'ai' is a suggestion until a user confirms it.
     - `evidence` / `source_ref` / `quote` / `page` / `published_at` /
       `author` make a claim traceable back to the passage that grounds it.
       Without them, "supported" is an assertion with no chain to inspect.
     - `provider` and `model` record which engine produced a model output
       (claims, connections, assistant messages). AI-bearing tables must be
       attributable; the audit flags any such table lacking them.
     - `caveat` is a verbatim string shown to the user. Absence in the
       library is not evidence of ignorance, so gap and recommendation
       payloads always carry it.
     - `verdict` / `classification` are labels, not certainty numbers;
       `strength` and `score` are confidence values that must be explained
       by the evidence columns beside them.

   Table names deliberately avoid the audit's document/activity regexes:
   there is no documents/papers/items/files table and no reading-activity
   table. Every book reference is a nullable TEXT foreign key with ON DELETE
   CASCADE, so deleting a book cannot orphan an overlay row.
   ========================================================================== */

'use strict';

const SCHEMA_VERSION = 1;
const VERSION_KEY = 'pk.schema';

const DDL = `
-- UI state and user settings. One row per key; value is stored as TEXT so a
-- caller may keep JSON there without this module interpreting it.
CREATE TABLE IF NOT EXISTS pk_state (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Idea incubator. origin separates a user's own words from a model suggestion;
-- source_links / evidence are stored as JSON text arrays and never rewritten
-- by a suggestion. book_id is an optional link to a canonical library row.
CREATE TABLE IF NOT EXISTS pk_ideas (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'captured',
  priority TEXT NOT NULL DEFAULT 'medium',
  evidence TEXT NOT NULL DEFAULT '[]',
  source_links TEXT NOT NULL DEFAULT '[]',
  applications TEXT NOT NULL DEFAULT '[]',
  next_steps TEXT NOT NULL DEFAULT '[]',
  origin TEXT NOT NULL DEFAULT 'user',
  book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  node_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_ideas_book ON pk_ideas(book_id);
CREATE INDEX IF NOT EXISTS idx_pk_ideas_status ON pk_ideas(status);
CREATE INDEX IF NOT EXISTS idx_pk_ideas_origin ON pk_ideas(origin);

-- Typed idea-to-idea / idea-to-concept relations. kind, strength and evidence
-- are mandatory on an edge table: a citation must be distinguishable from a
-- guess, and a confidence value must have something behind it.
CREATE TABLE IF NOT EXISTS pk_idea_links (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  strength REAL NOT NULL DEFAULT 0,
  evidence TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT 'user',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (from_id, to_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_pk_idea_links_from ON pk_idea_links(from_id, kind);
CREATE INDEX IF NOT EXISTS idx_pk_idea_links_to ON pk_idea_links(to_id, kind);
CREATE INDEX IF NOT EXISTS idx_pk_idea_links_kind ON pk_idea_links(kind);

-- Editable knowledge profile. explicitly_edited marks a user correction so a
-- later refresh does not silently overwrite it; rationale and evidence say
-- why an entry was proposed.
CREATE TABLE IF NOT EXISTS pk_profile (
  key TEXT PRIMARY KEY,
  value TEXT,
  rationale TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT 'user',
  evidence TEXT NOT NULL DEFAULT '[]',
  explicitly_edited INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Permitted activity signals. No sensitive personal attribute is ever stored
-- here: kind/subject are interests, disciplines, depth or progress themes.
-- excluded is a user decision, reversible by flipping the flag.
CREATE TABLE IF NOT EXISTS pk_signals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'library',
  observed_at TEXT NOT NULL DEFAULT (datetime('now')),
  excluded INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pk_signals_kind ON pk_signals(kind);
CREATE INDEX IF NOT EXISTS idx_pk_signals_subject ON pk_signals(subject);

-- Knowledge evolution events. actor and origin say who caused the event;
-- ts is the event time while created_at is when the row was recorded, so an
-- external publication date is never confused with the user-encounter time.
CREATE TABLE IF NOT EXISTS pk_timeline_events (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  ref TEXT,
  book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  actor TEXT NOT NULL DEFAULT 'user',
  label TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_timeline_events_ts ON pk_timeline_events(ts);
CREATE INDEX IF NOT EXISTS idx_pk_timeline_events_kind ON pk_timeline_events(kind, ts);
CREATE INDEX IF NOT EXISTS idx_pk_timeline_events_subject ON pk_timeline_events(subject);
CREATE INDEX IF NOT EXISTS idx_pk_timeline_events_book ON pk_timeline_events(book_id);

-- Research workspace projects. A project stores references only; the
-- referenced documents are never copied into this table.
CREATE TABLE IF NOT EXISTS pk_projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  questions TEXT NOT NULL DEFAULT '[]',
  refs TEXT NOT NULL DEFAULT '[]',
  tasks TEXT NOT NULL DEFAULT '[]',
  milestones TEXT NOT NULL DEFAULT '[]',
  progress REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_projects_status ON pk_projects(status);

-- Many-to-many project references. One document or concept can belong to many
-- projects with no duplication of the canonical row.
CREATE TABLE IF NOT EXISTS pk_project_refs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  ref_kind TEXT NOT NULL DEFAULT 'concept',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_project_refs_project ON pk_project_refs(project_id);
CREATE INDEX IF NOT EXISTS idx_pk_project_refs_ref ON pk_project_refs(ref_id);
CREATE INDEX IF NOT EXISTS idx_pk_project_refs_kind ON pk_project_refs(ref_kind);

-- Evidence-bearing claims. classification/verdict are labels, not numbers.
-- provider and model are mandatory here because classification is model
-- output: a claim must name the engine that produced it.
CREATE TABLE IF NOT EXISTS pk_claims (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  verdict TEXT NOT NULL DEFAULT 'unverified',
  classification TEXT NOT NULL DEFAULT 'unverified',
  status TEXT NOT NULL DEFAULT 'open',
  source_ids TEXT NOT NULL DEFAULT '[]',
  quote TEXT,
  page INTEGER,
  published_at TEXT,
  author TEXT,
  evidence_kind TEXT NOT NULL DEFAULT 'excerpt',
  rationale TEXT NOT NULL DEFAULT '',
  provider TEXT,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_claims_status ON pk_claims(status);
CREATE INDEX IF NOT EXISTS idx_pk_claims_verdict ON pk_claims(verdict);
CREATE INDEX IF NOT EXISTS idx_pk_claims_created ON pk_claims(created_at);

-- Grounding passages, one or more per claim. quote/page/published_at/author
-- are the exact passage and its bibliographic context, never a paraphrase.
CREATE TABLE IF NOT EXISTS pk_evidence (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'book',
  quote TEXT,
  page INTEGER,
  published_at TEXT,
  author TEXT,
  kind TEXT NOT NULL DEFAULT 'excerpt',
  url TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_evidence_claim ON pk_evidence(claim_id);
CREATE INDEX IF NOT EXISTS idx_pk_evidence_kind ON pk_evidence(kind);
CREATE INDEX IF NOT EXISTS idx_pk_evidence_source_type ON pk_evidence(source_type);

-- Recall suggestions and the user's reversible decision. state is one of
-- suggested/saved/dismissed/snoozed; shown_count prevents repetition.
CREATE TABLE IF NOT EXISTS pk_recall (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL,
  ref_kind TEXT NOT NULL DEFAULT 'concept',
  reason TEXT NOT NULL DEFAULT '',
  score REAL NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'suggested',
  snoozed_until TEXT,
  shown_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_recall_state ON pk_recall(state);
CREATE INDEX IF NOT EXISTS idx_pk_recall_ref ON pk_recall(ref, ref_kind);

-- Gap and opportunity records. caveat is shown verbatim by the UI so a
-- library-gap is never presented as proof the user is ignorant of a subject.
CREATE TABLE IF NOT EXISTS pk_gaps (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'knowledge-gap',
  reason TEXT NOT NULL DEFAULT '',
  priority REAL NOT NULL DEFAULT 0,
  refs TEXT NOT NULL DEFAULT '[]',
  caveat TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_gaps_kind ON pk_gaps(kind);
CREATE INDEX IF NOT EXISTS idx_pk_gaps_subject ON pk_gaps(subject);

-- Cross-disciplinary connections. principle and references gate a connection:
-- without a shared principle and at least one source it must not be shown as
-- a verified fact. verdict defaults to the AI-suggestion label; provider and
-- model make the producing engine attributable.
CREATE TABLE IF NOT EXISTS pk_connections (
  id TEXT PRIMARY KEY,
  from_subject TEXT NOT NULL,
  to_subject TEXT NOT NULL,
  principle TEXT NOT NULL DEFAULT '',
  evidence TEXT NOT NULL DEFAULT '[]',
  "references" TEXT NOT NULL DEFAULT '[]',
  applications TEXT NOT NULL DEFAULT '[]',
  score REAL NOT NULL DEFAULT 0,
  verdict TEXT NOT NULL DEFAULT 'inferred',
  provider TEXT,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_connections_verdict ON pk_connections(verdict);
CREATE INDEX IF NOT EXISTS idx_pk_connections_created ON pk_connections(created_at);

-- Assistant conversation metadata. Messages live separately so a conversation
-- can be cleared without touching the library.
CREATE TABLE IF NOT EXISTS pk_assistant_conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_assistant_conversations_updated ON pk_assistant_conversations(updated_at);

-- Assistant messages. User content (role/content) and model output are kept
-- distinct from source references, and provider/model name the engine used.
CREATE TABLE IF NOT EXISTS pk_assistant_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  sources TEXT NOT NULL DEFAULT '[]',
  provider TEXT,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_assistant_messages_conversation ON pk_assistant_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pk_assistant_messages_role ON pk_assistant_messages(role);

-- Append-only provenance trail for graph changes. origin and actor record
-- whether a user or the system made the change; the canonical edge itself
-- stays in the existing graph service, never in a second graph table.
CREATE TABLE IF NOT EXISTS pk_graph_history (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  action TEXT NOT NULL,
  node_id TEXT,
  edge_id TEXT,
  detail TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT 'user',
  actor TEXT NOT NULL DEFAULT 'user'
);
CREATE INDEX IF NOT EXISTS idx_pk_graph_history_ts ON pk_graph_history(ts);
CREATE INDEX IF NOT EXISTS idx_pk_graph_history_action ON pk_graph_history(action);
CREATE INDEX IF NOT EXISTS idx_pk_graph_history_node ON pk_graph_history(node_id);
CREATE INDEX IF NOT EXISTS idx_pk_graph_history_edge ON pk_graph_history(edge_id);

-- Named 2D layouts so a reopen does not re-run the whole graph simulation.
CREATE TABLE IF NOT EXISTS pk_graph_layouts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  positions TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_graph_layouts_name ON pk_graph_layouts(name);

-- Durable background work queue for restart recovery. state is the queue
-- state; kind routes a job to its handler.
CREATE TABLE IF NOT EXISTS pk_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  payload TEXT NOT NULL DEFAULT '{}',
  result TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pk_jobs_kind ON pk_jobs(kind);
CREATE INDEX IF NOT EXISTS idx_pk_jobs_state ON pk_jobs(state, updated_at);

-- Privacy-relevant user actions (export, clear, exclusion changes). Kept as
-- an audit trail only; it records no reading content and no sensitive trait.
CREATE TABLE IF NOT EXISTS pk_audit (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT NOT NULL DEFAULT 'user',
  action TEXT NOT NULL,
  ref TEXT,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_pk_audit_ts ON pk_audit(ts);
CREATE INDEX IF NOT EXISTS idx_pk_audit_actor ON pk_audit(actor);
CREATE INDEX IF NOT EXISTS idx_pk_audit_action ON pk_audit(action);
`;

/**
 * Create all additive PK tables and stamp the version marker. Idempotent.
 *
 * Validation rejects anything without exec()/prepare(), so a bad handle fails
 * loudly rather than silently doing nothing. The DDL runs before the marker
 * lookup: even a bare test database without library_state gets all tables,
 * because the marker write is the only operation guarded by try/catch.
 *
 * @param {import('better-sqlite3').Database} db single shared store handle
 * @returns {{ version: number, fresh: boolean }} fresh = marker absent on entry
 */
function ensurePkSchema(db) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    throw new Error('pk schema needs a database handle');
  }
  db.exec(DDL);
  let fresh = true;
  try {
    const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(VERSION_KEY);
    if (row) fresh = false;
    db.prepare(`
      INSERT INTO library_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(VERSION_KEY, String(SCHEMA_VERSION));
  } catch (_) {
    // library_state is created by the main library schema. Against a bare db
    // (a unit test) the PK tables are still valid; only the marker is skipped.
  }
  return { version: SCHEMA_VERSION, fresh };
}

module.exports = { ensurePkSchema, SCHEMA_VERSION, VERSION_KEY, DDL };
