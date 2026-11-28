/* Up migration 001 — unified discovery federation layer.
 *
 * Strictly additive: every object below is new, ud_-prefixed and guarded by
 * IF NOT EXISTS, so re-application is inert. No legacy object is named here.
 * JSON-shaped payloads stay TEXT; JSON decoding is the store's concern.
 * `evidence` names the field path / text locator that grounds each record;
 * an edge without a resolvable evidence locator must not be inserted.
 */

CREATE TABLE IF NOT EXISTS ud_documents (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id          TEXT NOT NULL UNIQUE,
  fingerprint     TEXT,
  source          TEXT,
  title           TEXT,
  authors_json    TEXT NOT NULL DEFAULT '[]',
  publication_year INTEGER,
  raw_json        TEXT NOT NULL DEFAULT '{}',
  extracted_text  TEXT NOT NULL DEFAULT '',
  evidence        TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  meta            TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_documents_fingerprint_idx ON ud_documents(fingerprint);
CREATE INDEX IF NOT EXISTS ud_documents_source_idx ON ud_documents(source);
CREATE INDEX IF NOT EXISTS ud_documents_created_at_idx ON ud_documents(created_at);
CREATE INDEX IF NOT EXISTS ud_documents_evidence_idx ON ud_documents(evidence);

CREATE TABLE IF NOT EXISTS ud_entities (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id   TEXT NOT NULL UNIQUE,
  doc_id      TEXT,
  kind        TEXT NOT NULL DEFAULT 'topic',
  label       TEXT NOT NULL,
  fingerprint TEXT,
  source      TEXT,
  evidence    TEXT,
  props_json  TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  meta        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_entities_doc_id_idx ON ud_entities(doc_id);
CREATE INDEX IF NOT EXISTS ud_entities_kind_idx ON ud_entities(kind);
CREATE INDEX IF NOT EXISTS ud_entities_fingerprint_idx ON ud_entities(fingerprint);
CREATE INDEX IF NOT EXISTS ud_entities_source_idx ON ud_entities(source);
CREATE INDEX IF NOT EXISTS ud_entities_evidence_idx ON ud_entities(evidence);

CREATE TABLE IF NOT EXISTS ud_edges (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  edge_id     TEXT NOT NULL UNIQUE,
  src         TEXT NOT NULL,
  dst         TEXT NOT NULL,
  type        TEXT NOT NULL,
  weight      REAL NOT NULL DEFAULT 0,
  evidence    TEXT NOT NULL,
  doc_id      TEXT,
  fingerprint TEXT,
  source      TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  meta        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_edges_src_idx ON ud_edges(src);
CREATE INDEX IF NOT EXISTS ud_edges_dst_idx ON ud_edges(dst);
CREATE INDEX IF NOT EXISTS ud_edges_type_idx ON ud_edges(type);
CREATE INDEX IF NOT EXISTS ud_edges_doc_id_idx ON ud_edges(doc_id);
CREATE INDEX IF NOT EXISTS ud_edges_evidence_idx ON ud_edges(evidence);
CREATE INDEX IF NOT EXISTS ud_edges_fingerprint_idx ON ud_edges(fingerprint);
CREATE INDEX IF NOT EXISTS ud_edges_source_idx ON ud_edges(source);
CREATE INDEX IF NOT EXISTS ud_edges_created_at_idx ON ud_edges(created_at);

CREATE TABLE IF NOT EXISTS ud_notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id     TEXT NOT NULL UNIQUE,
  doc_id      TEXT,
  entity_id   TEXT,
  title       TEXT,
  body        TEXT NOT NULL DEFAULT '',
  fingerprint TEXT,
  source      TEXT,
  evidence    TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  meta        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_notes_doc_id_idx ON ud_notes(doc_id);
CREATE INDEX IF NOT EXISTS ud_notes_entity_id_idx ON ud_notes(entity_id);
CREATE INDEX IF NOT EXISTS ud_notes_fingerprint_idx ON ud_notes(fingerprint);
CREATE INDEX IF NOT EXISTS ud_notes_source_idx ON ud_notes(source);
CREATE INDEX IF NOT EXISTS ud_notes_created_at_idx ON ud_notes(created_at);

CREATE TABLE IF NOT EXISTS ud_views (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  view_id     TEXT NOT NULL UNIQUE,
  doc_id      TEXT,
  view_kind   TEXT NOT NULL DEFAULT 'graph',
  state_json  TEXT NOT NULL DEFAULT '{}',
  fingerprint TEXT,
  source      TEXT,
  evidence    TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  meta        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_views_doc_id_idx ON ud_views(doc_id);
CREATE INDEX IF NOT EXISTS ud_views_view_kind_idx ON ud_views(view_kind);
CREATE INDEX IF NOT EXISTS ud_views_fingerprint_idx ON ud_views(fingerprint);
CREATE INDEX IF NOT EXISTS ud_views_source_idx ON ud_views(source);
CREATE INDEX IF NOT EXISTS ud_views_created_at_idx ON ud_views(created_at);

CREATE TABLE IF NOT EXISTS ud_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id     TEXT NOT NULL UNIQUE,
  action       TEXT NOT NULL,
  target       TEXT,
  doc_id       TEXT,
  actor        TEXT NOT NULL DEFAULT 'default',
  fingerprint  TEXT,
  source       TEXT,
  evidence     TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ud_history_action_idx ON ud_history(action);
CREATE INDEX IF NOT EXISTS ud_history_doc_id_idx ON ud_history(doc_id);
CREATE INDEX IF NOT EXISTS ud_history_fingerprint_idx ON ud_history(fingerprint);
CREATE INDEX IF NOT EXISTS ud_history_source_idx ON ud_history(source);
CREATE INDEX IF NOT EXISTS ud_history_created_at_idx ON ud_history(created_at);

CREATE TABLE IF NOT EXISTS ud_feedback (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT,
  source      TEXT,
  signal      TEXT NOT NULL DEFAULT '',
  value       REAL,
  user_id     TEXT NOT NULL DEFAULT 'default',
  context     TEXT NOT NULL DEFAULT '{}',
  doc_id      TEXT,
  evidence    TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  meta        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ud_feedback_fingerprint_idx ON ud_feedback(fingerprint);
CREATE INDEX IF NOT EXISTS ud_feedback_source_idx ON ud_feedback(source);
CREATE INDEX IF NOT EXISTS ud_feedback_signal_idx ON ud_feedback(signal);
CREATE INDEX IF NOT EXISTS ud_feedback_doc_id_idx ON ud_feedback(doc_id);
CREATE INDEX IF NOT EXISTS ud_feedback_created_at_idx ON ud_feedback(created_at);
