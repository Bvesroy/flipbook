'use strict';

// Additive-only Batch 4 schema. Every statement is CREATE TABLE IF NOT EXISTS.
// Existing Flipbook tables and rows are never touched, altered or dropped.
const VERSION = 1;

function ensureBookIntelSchema(db) {
  if (!db) throw new Error('ensureBookIntelSchema needs a database');
  db.exec(`
    CREATE TABLE IF NOT EXISTS bi_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL UNIQUE,
      fingerprint TEXT,
      doc_type TEXT NOT NULL DEFAULT 'unknown',
      language TEXT,
      scan_status TEXT NOT NULL DEFAULT 'pending',
      scan_confidence REAL NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      original_metadata_json TEXT NOT NULL DEFAULT '{}',
      user_overrides_json TEXT NOT NULL DEFAULT '{}',
      version INTEGER NOT NULL DEFAULT 1,
      scanned_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bi_doc_status ON bi_documents(scan_status);

    CREATE TABLE IF NOT EXISTS bi_metadata_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      field TEXT NOT NULL,
      value TEXT,
      source TEXT NOT NULL,
      reliability REAL NOT NULL DEFAULT 0.5,
      confidence REAL NOT NULL DEFAULT 0.5,
      observed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bi_src_doc ON bi_metadata_sources(document_id, field);

    CREATE TABLE IF NOT EXISTS bi_relations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_a INTEGER NOT NULL,
      document_b INTEGER NOT NULL,
      relation_type TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0,
      evidence_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'inferred',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (document_a, document_b, relation_type)
    );

    CREATE TABLE IF NOT EXISTS bi_book_dna (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL UNIQUE,
      extracted_json TEXT NOT NULL DEFAULT '{}',
      interpreted_json TEXT NOT NULL DEFAULT '{}',
      corrections_json TEXT NOT NULL DEFAULT '{}',
      confidence REAL NOT NULL DEFAULT 0,
      model_version TEXT NOT NULL DEFAULT '1',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bi_structure_nodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      parent_id INTEGER,
      kind TEXT NOT NULL,
      title TEXT,
      page_start INTEGER,
      page_end INTEGER,
      order_index INTEGER NOT NULL DEFAULT 0,
      level INTEGER NOT NULL DEFAULT 0,
      confidence REAL NOT NULL DEFAULT 0,
      evidence_json TEXT NOT NULL DEFAULT '[]',
      summary TEXT,
      concepts_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS idx_bi_struct_doc ON bi_structure_nodes(document_id, parent_id, order_index);

    CREATE TABLE IF NOT EXISTS bi_passages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      node_id INTEGER,
      page INTEGER,
      kind TEXT NOT NULL DEFAULT 'paragraph',
      text TEXT NOT NULL,
      text_hash TEXT,
      concepts_json TEXT NOT NULL DEFAULT '[]',
      embedding BLOB,
      confidence REAL NOT NULL DEFAULT 0,
      UNIQUE (document_id, node_id, page, kind, text_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_bi_pass_doc ON bi_passages(document_id, page);

    CREATE TABLE IF NOT EXISTS bi_figures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      page INTEGER,
      node_id INTEGER,
      kind TEXT NOT NULL DEFAULT 'illustration',
      image_path TEXT,
      caption TEXT,
      nearby_text TEXT,
      ocr_text TEXT,
      table_json TEXT,
      concepts_json TEXT NOT NULL DEFAULT '[]',
      confidence REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bi_fig_doc ON bi_figures(document_id, page);

    CREATE TABLE IF NOT EXISTS bi_equations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      page INTEGER,
      node_id INTEGER,
      kind TEXT NOT NULL DEFAULT 'math',
      name TEXT,
      latex TEXT,
      mathml TEXT,
      plain TEXT,
      variables_json TEXT NOT NULL DEFAULT '[]',
      constants_json TEXT NOT NULL DEFAULT '[]',
      units_json TEXT NOT NULL DEFAULT '[]',
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      context_text TEXT,
      confidence REAL NOT NULL DEFAULT 0,
      UNIQUE (document_id, page, plain)
    );
    CREATE INDEX IF NOT EXISTS idx_bi_eq_doc ON bi_equations(document_id, page);

    CREATE TABLE IF NOT EXISTS bi_citations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_document_id INTEGER NOT NULL,
      page INTEGER,
      raw_text TEXT,
      target_type TEXT NOT NULL DEFAULT 'unknown',
      target_title TEXT,
      authors_json TEXT NOT NULL DEFAULT '[]',
      year INTEGER,
      doi TEXT,
      url TEXT,
      venue TEXT,
      external_id TEXT,
      verified INTEGER NOT NULL DEFAULT 0,
      match_confidence REAL NOT NULL DEFAULT 0,
      resolved_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_bi_cite_doc ON bi_citations(source_document_id, page);

    CREATE TABLE IF NOT EXISTS bi_citation_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      citing_document_id INTEGER NOT NULL,
      citation_id INTEGER NOT NULL,
      context_page INTEGER
    );

    CREATE TABLE IF NOT EXISTS bi_reading_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      node_id INTEGER,
      concept_key TEXT,
      event_type TEXT NOT NULL,
      page INTEGER,
      duration_ms INTEGER,
      source TEXT NOT NULL DEFAULT 'local',
      occurred_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bi_events_time ON bi_reading_events(occurred_at);

    CREATE TABLE IF NOT EXISTS bi_comparisons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'books',
      document_a INTEGER NOT NULL,
      document_b INTEGER NOT NULL,
      node_a INTEGER,
      node_b INTEGER,
      result_json TEXT NOT NULL DEFAULT '{}',
      saved_to_notebook INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bi_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      document_id INTEGER,
      status TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 1,
      message TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT,
      error TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      idempotency_key TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bi_jobs_status ON bi_jobs(status, type);

    CREATE TABLE IF NOT EXISTS bi_cache (
      key TEXT PRIMARY KEY,
      value_json TEXT,
      expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS bi_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT
    );
    CREATE TABLE IF NOT EXISTS bi_meta (
      key TEXT PRIMARY KEY,
      value_json TEXT
    );
    CREATE TABLE IF NOT EXISTS bi_evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      quote TEXT,
      source_location TEXT,
      explanation TEXT,
      confidence REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_bi_evidence_entity ON bi_evidence(entity_type, entity_id);
  `);

  // Full-text search is a progressive enhancement: some sqlite builds omit it.
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS bi_passages_fts USING fts5(
        text, content='bi_passages', content_rowid='id', tokenize='unicode61 remove_diacritics 2'
      );
    `);
  } catch (_) {
    /* LIKE-based fallback lives in queries.js */
  }

  try {
    const row = db.prepare("SELECT value_json FROM bi_meta WHERE key = 'schema_version'").get();
    if (!row) {
      db.prepare("INSERT INTO bi_meta (key, value_json) VALUES ('schema_version', ?)").run(JSON.stringify(VERSION));
    }
  } catch (_) { /* non-fatal */ }
  return VERSION;
}

function hasFts(db) {
  try {
    return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bi_passages_fts'").get();
  } catch (_) {
    return false;
  }
}

module.exports = { ensureBookIntelSchema, hasFts, VERSION };
