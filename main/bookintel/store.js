'use strict';

const C = require('./contracts');
const { ensureBookIntelSchema } = require('./schema');

// One shared store over the app's existing better-sqlite3 connection. Feature
// modules get `db` from here and add their own additive schema in their factory.
function createBookIntelStore({ db, now = () => new Date() } = {}) {
  if (!db) throw new Error('createBookIntelStore needs a database');
  ensureBookIntelSchema(db);

  const statements = new Map();
  function stmt(sql) {
    let hit = statements.get(sql);
    if (!hit) {
      hit = db.prepare(sql);
      statements.set(sql, hit);
    }
    return hit;
  }
  const tx = (fn) => db.transaction(fn)();
  const nowIso = () => now().toISOString();
  const J = (v, f) => C.json(v, f);

  function getDocument(bookId) {
    const row = stmt('SELECT * FROM bi_documents WHERE book_id = ?').get(Number(bookId));
    if (!row) return null;
    return {
      ...row,
      metadata: J(row.metadata_json, {}),
      originalMetadata: J(row.original_metadata_json, {}),
      userOverrides: J(row.user_overrides_json, {}),
      fingerprint: row.fingerprint || null
    };
  }

  function upsertDocument(input = {}) {
    const bookId = Number(input.bookId);
    if (!Number.isFinite(bookId) || bookId <= 0) throw new Error('upsertDocument needs a bookId');
    const existing = stmt('SELECT * FROM bi_documents WHERE book_id = ?').get(bookId);
    if (!existing) {
      stmt(`INSERT INTO bi_documents
        (book_id, fingerprint, doc_type, language, scan_status, scan_confidence,
         metadata_json, original_metadata_json, user_overrides_json, scanned_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        bookId, input.fingerprint || null, input.docType || 'unknown', input.language || null,
        input.scanStatus || 'pending', C.clamp01(input.scanConfidence || 0),
        JSON.stringify(input.metadata || {}), JSON.stringify(input.originalMetadata || input.metadata || {}),
        JSON.stringify(input.userOverrides || {}), input.scannedAt || nowIso(), nowIso()
      );
    } else {
      // Never overwrite originals or user edits. Only refresh derived fields.
      stmt(`UPDATE bi_documents SET fingerprint = COALESCE(?, fingerprint),
        doc_type = COALESCE(?, doc_type), language = COALESCE(?, language),
        scan_status = COALESCE(?, scan_status), scan_confidence = ?, scanned_at = COALESCE(?, scanned_at),
        updated_at = ? WHERE book_id = ?`).run(
        input.fingerprint || null, input.docType || null, input.language || null,
        input.scanStatus || null, C.clamp01(input.scanConfidence || 0),
        input.scannedAt || null, nowIso(), bookId
      );
    }
    return getDocument(bookId);
  }

  function setMetadata(bookId, metadata, { original = false } = {}) {
    const bookIdN = Number(bookId);
    const row = stmt('SELECT * FROM bi_documents WHERE book_id = ?').get(bookIdN);
    if (!row) return null;
    stmt(`UPDATE bi_documents SET metadata_json = ?, original_metadata_json = ?, updated_at = ? WHERE book_id = ?`).run(
      JSON.stringify(metadata || {}),
      original ? JSON.stringify(metadata || {}) : row.original_metadata_json,
      nowIso(), bookIdN
    );
    return getDocument(bookIdN);
  }

  function correctMetadata(bookId, patch = {}) {
    const doc = getDocument(bookId);
    if (!doc) return null;
    const merged = { ...doc.userOverrides, ...patch };
    stmt('UPDATE bi_documents SET user_overrides_json = ?, metadata_json = ?, updated_at = ? WHERE book_id = ?').run(
      JSON.stringify(merged), JSON.stringify({ ...doc.metadata, ...patch }), nowIso(), Number(bookId)
    );
    return getDocument(bookId);
  }

  function addSource(input = {}) {
    const reliability = input.reliability != null
      ? C.clamp01(input.reliability)
      : C.clamp01(C.RELIABILITY[input.source] || 0.5);
    stmt(`INSERT INTO bi_metadata_sources
      (document_id, field, value, source, reliability, confidence, observed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      Number(input.documentId), String(input.field || ''), input.value == null ? null : String(input.value),
      String(input.source || 'unknown'), reliability, C.clamp01(input.confidence != null ? input.confidence : reliability),
      input.observedAt || nowIso()
    );
  }

  function getSources(documentId, field) {
    if (field) return stmt('SELECT * FROM bi_metadata_sources WHERE document_id = ? AND field = ? ORDER BY reliability DESC').all(Number(documentId), String(field));
    return stmt('SELECT * FROM bi_metadata_sources WHERE document_id = ? ORDER BY field, reliability DESC').all(Number(documentId));
  }

  function addEvidence(input = {}) {
    stmt(`INSERT INTO bi_evidence
      (entity_type, entity_id, quote, source_location, explanation, confidence)
      VALUES (?, ?, ?, ?, ?, ?)`).run(
      String(input.entityType || 'unknown'), String(input.entityId || ''),
      input.quote == null ? null : String(input.quote).slice(0, 4000),
      input.sourceLocation == null ? null : String(input.sourceLocation),
      input.explanation == null ? null : String(input.explanation),
      C.clamp01(input.confidence || 0)
    );
  }

  function getEvidence(entityType, entityId) {
    return stmt('SELECT * FROM bi_evidence WHERE entity_type = ? AND entity_id = ? ORDER BY confidence DESC').all(String(entityType), String(entityId));
  }

  function logEvent(input = {}) {
    stmt(`INSERT INTO bi_reading_events
      (book_id, node_id, concept_key, event_type, page, duration_ms, source, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      Number(input.bookId) || 0, input.nodeId == null ? null : Number(input.nodeId),
      input.conceptKey == null ? null : String(input.conceptKey),
      String(input.eventType || 'open'), input.page == null ? null : Number(input.page),
      input.durationMs == null ? null : Number(input.durationMs),
      String(input.source || 'local'), input.occurredAt || nowIso()
    );
  }

  function getSetting(key, fallback = null) {
    const row = stmt('SELECT value_json FROM bi_settings WHERE key = ?').get(String(key));
    return row ? J(row.value_json, fallback) : fallback;
  }

  function setSetting(key, value) {
    stmt(`INSERT INTO bi_settings (key, value_json) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`).run(String(key), JSON.stringify(value));
    return value;
  }

  function touchCache(key, value, ttlMs = 0) {
    const expires = ttlMs > 0 ? Date.now() + ttlMs : null;
    stmt(`INSERT INTO bi_cache (key, value_json, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, expires_at = excluded.expires_at`)
      .run(String(key), JSON.stringify(value), expires);
    return value;
  }

  function readCache(key) {
    const row = stmt('SELECT value_json, expires_at FROM bi_cache WHERE key = ?').get(String(key));
    if (!row) return null;
    if (row.expires_at && Number(row.expires_at) < Date.now()) return null;
    return J(row.value_json, null);
  }

  function listDocuments({ status, limit = 200 } = {}) {
    if (status) return stmt('SELECT * FROM bi_documents WHERE scan_status = ? LIMIT ?').all(String(status), Number(limit));
    return stmt('SELECT * FROM bi_documents LIMIT ?').all(Number(limit));
  }

  return {
    db, stmt, tx, nowIso, J,
    getDocument, upsertDocument, setMetadata, correctMetadata,
    addSource, getSources, addEvidence, getEvidence, logEvent,
    getSetting, setSetting, touchCache, readCache, listDocuments
  };
}

module.exports = { createBookIntelStore };
