/* ============================================================================
   Batch 1 — Knowledge Intelligence Foundation: SQL access.

   Thin, synchronous accessors over the single shared db handle. Every row that
   leaves this module is parsed and normalised; no caller receives a raw JSON
   column. Writes are idempotent where the domain allows it.
   ========================================================================== */

const { parseJson, REVIEW_STATES, FEEDBACK_ACTIONS, MASTERY_STATES, TIMELINE_SCOPES } = require('./contracts');

function json(value) {
  return JSON.stringify(value == null ? [] : value);
}

function createKintelStore(db) {
  if (!db || typeof db.prepare !== 'function') throw new Error('kintel store needs a database handle');

  /* --- concepts ------------------------------------------------------------ */

  function upsertConcept(record) {
    const slug = String(record.slug || '');
    if (!slug) return { ok: false, reason: 'missing-slug' };
    const status = REVIEW_STATES.includes(record.status) ? record.status : 'unverified';
    db.prepare(`
      INSERT INTO ki_concepts
        (slug, label, kind, book_id, chapter, page, quote, source, confidence, evidence_json, status, note, updated_at)
      VALUES
        (@slug, @label, @kind, @book_id, @chapter, @page, @quote, @source, @confidence, @evidence_json, @status, @note, datetime('now'))
      ON CONFLICT(slug) DO UPDATE SET
        label = CASE WHEN excluded.status = 'user-corrected' THEN excluded.label ELSE ki_concepts.label END,
        kind = CASE WHEN excluded.status = 'user-corrected' THEN excluded.kind ELSE ki_concepts.kind END,
        book_id = COALESCE(excluded.book_id, ki_concepts.book_id),
        chapter = COALESCE(excluded.chapter, ki_concepts.chapter),
        page = COALESCE(excluded.page, ki_concepts.page),
        quote = COALESCE(excluded.quote, ki_concepts.quote),
        source = COALESCE(excluded.source, ki_concepts.source),
        confidence = MAX(ki_concepts.confidence, excluded.confidence),
        evidence_json = CASE WHEN excluded.evidence_json <> '[]' THEN excluded.evidence_json ELSE ki_concepts.evidence_json END,
        status = CASE WHEN ki_concepts.status IN ('confirmed','user-corrected') THEN ki_concepts.status ELSE excluded.status END,
        note = COALESCE(excluded.note, ki_concepts.note),
        updated_at = datetime('now')
    `).run({
      slug,
      label: String(record.label || slug),
      kind: String(record.kind || 'concept'),
      book_id: record.bookId == null ? null : String(record.bookId),
      chapter: record.chapter == null ? null : String(record.chapter),
      page: Number.isInteger(record.page) ? record.page : null,
      quote: record.quote == null ? null : String(record.quote),
      source: String(record.source || 'local-extract'),
      confidence: Number.isFinite(record.confidence) ? Math.min(1, Math.max(0, record.confidence)) : 0,
      evidence_json: json(record.evidence),
      status,
      note: record.note == null ? null : String(record.note)
    });
    return { ok: true, slug };
  }

  function normaliseConcept(row) {
    if (!row) return null;
    return {
      slug: row.slug,
      label: row.label,
      kind: row.kind,
      bookId: row.book_id,
      chapter: row.chapter,
      page: row.page,
      quote: row.quote,
      source: row.source,
      confidence: row.confidence,
      evidence: parseJson(row.evidence_json, []),
      status: row.status,
      note: row.note,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function getConcept(slug) {
    return normaliseConcept(db.prepare('SELECT * FROM ki_concepts WHERE slug = ?').get(String(slug || '')));
  }

  function listConcepts(options = {}) {
    const where = [];
    const params = {};
    if (options.bookId) { where.push('book_id = @bookId'); params.bookId = String(options.bookId); }
    if (options.kind) { where.push('kind = @kind'); params.kind = String(options.kind); }
    if (options.status) { where.push('status = @status'); params.status = String(options.status); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(500, Number(options.limit) || 200));
    const rows = db.prepare(`SELECT * FROM ki_concepts ${clause} ORDER BY confidence DESC, updated_at DESC LIMIT @limit`)
      .all({ ...params, limit });
    return rows.map(normaliseConcept);
  }

  function reviewConcept(slug, options = {}) {
    const status = REVIEW_STATES.includes(options.status) ? options.status : null;
    if (!status) return { ok: false, reason: 'invalid-status' };
    if (!getConcept(slug)) return { ok: false, reason: 'not-found' };
    db.prepare(`UPDATE ki_concepts SET status = @status, note = @note,
      label = COALESCE(@label, label), kind = COALESCE(@kind, kind), updated_at = datetime('now')
      WHERE slug = @slug`).run({
      slug: String(slug),
      status,
      note: options.note == null ? null : String(options.note),
      label: options.label == null ? null : String(options.label),
      kind: options.kind == null ? null : String(options.kind)
    });
    return { ok: true, slug, concept: getConcept(slug) };
  }

  /* --- edges --------------------------------------------------------------- */

  function normaliseEdge(row) {
    if (!row) return null;
    return {
      id: row.id,
      fromId: row.from_id,
      toId: row.to_id,
      kind: row.kind,
      origin: row.origin,
      confidence: row.confidence,
      explanation: row.explanation,
      evidence: parseJson(row.evidence_json, []),
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  function upsertEdge(record) {
    const fromId = String(record.fromId || '');
    const toId = String(record.toId || '');
    const kind = String(record.kind || '');
    const origin = String(record.origin || 'derived');
    if (!fromId || !toId || !kind) return { ok: false, reason: 'incomplete-edge' };
    const id = record.id || `${origin}|${kind}|${fromId}|${toId}`;
    db.prepare(`
      INSERT INTO ki_edges
        (id, from_id, to_id, kind, origin, confidence, explanation, evidence_json, status)
      VALUES
        (@id, @from_id, @to_id, @kind, @origin, @confidence, @explanation, @evidence_json, @status)
      ON CONFLICT(from_id, to_id, kind, origin) DO UPDATE SET
        confidence = excluded.confidence,
        explanation = excluded.explanation,
        evidence_json = excluded.evidence_json,
        status = CASE WHEN ki_edges.status = 'user-corrected' THEN ki_edges.status ELSE excluded.status END,
        updated_at = datetime('now')
    `).run({
      id,
      from_id: fromId,
      to_id: toId,
      kind,
      origin,
      confidence: Number.isFinite(record.confidence) ? Math.min(1, Math.max(0, record.confidence)) : 0,
      explanation: String(record.explanation || ''),
      evidence_json: json(record.evidence),
      status: REVIEW_STATES.includes(record.status) ? record.status : 'unverified'
    });
    return { ok: true, id };
  }

  function listEdges(options = {}) {
    const where = [];
    const params = {};
    if (options.fromId) { where.push('from_id = @fromId'); params.fromId = String(options.fromId); }
    if (options.toId) { where.push('to_id = @toId'); params.toId = String(options.toId); }
    if (options.kind) { where.push('kind = @kind'); params.kind = String(options.kind); }
    if (options.origin) { where.push('origin = @origin'); params.origin = String(options.origin); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(1000, Number(options.limit) || 400));
    return db.prepare(`SELECT * FROM ki_edges ${clause} ORDER BY confidence DESC, updated_at DESC LIMIT @limit`)
      .all({ ...params, limit }).map(normaliseEdge);
  }

  function removeEdge(id) {
    return { ok: db.prepare('DELETE FROM ki_edges WHERE id = ?').run(String(id)).changes > 0 };
  }

  function addUserEdge(record) {
    return upsertEdge({ ...record, origin: 'user', status: 'confirmed', confidence: 1 });
  }

  function removeUserEdge(id) {
    const row = db.prepare('SELECT origin FROM ki_edges WHERE id = ?').get(String(id));
    if (!row) return { ok: false, reason: 'not-found' };
    if (row.origin !== 'user') return { ok: false, reason: 'not-user-edge' };
    return removeEdge(id);
  }

  /* --- feedback ------------------------------------------------------------ */

  function recordFeedback(record) {
    const action = String(record.action || '');
    if (!FEEDBACK_ACTIONS.includes(action)) return { ok: false, reason: 'invalid-action' };
    const info = db.prepare(`INSERT INTO ki_feedback (item_id, item_type, action, context_json)
      VALUES (?, ?, ?, ?)`).run(
      String(record.itemId || ''),
      String(record.itemType || 'subject'),
      action,
      JSON.stringify(record.context || {})
    );
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  function listFeedback(options = {}) {
    const where = [];
    const params = {};
    if (options.itemId) { where.push('item_id = @itemId'); params.itemId = String(options.itemId); }
    if (options.action) { where.push('action = @action'); params.action = String(options.action); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(500, Number(options.limit) || 200));
    return db.prepare(`SELECT * FROM ki_feedback ${clause} ORDER BY created_at DESC, id DESC LIMIT @limit`)
      .all({ ...params, limit })
      .map((row) => ({
        id: row.id,
        itemId: row.item_id,
        itemType: row.item_type,
        action: row.action,
        context: parseJson(row.context_json, {}),
        createdAt: row.created_at
      }));
  }

  /* --- search history / saved searches ------------------------------------- */

  function recordSearch(record) {
    const query = String(record.query || '').slice(0, 2000);
    if (!query.trim()) return { ok: false, reason: 'empty-query' };
    const info = db.prepare(`INSERT INTO ki_search_history (query, interpretation_json, result_count)
      VALUES (?, ?, ?)`).run(query, JSON.stringify(record.interpretation || {}), Number(record.resultCount) || 0);
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  function listSearchHistory(limit = 40) {
    const n = Math.max(1, Math.min(200, Number(limit) || 40));
    return db.prepare('SELECT * FROM ki_search_history ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(n)
      .map((row) => ({
        id: row.id,
        query: row.query,
        interpretation: parseJson(row.interpretation_json, {}),
        resultCount: row.result_count,
        createdAt: row.created_at
      }));
  }

  function clearSearchHistory() {
    return { ok: db.prepare('DELETE FROM ki_search_history').run().changes >= 0 };
  }

  function saveSearch(record) {
    const id = String(record.id || `saved-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    db.prepare(`INSERT INTO ki_saved_searches (id, name, query, filters_json)
      VALUES (@id, @name, @query, @filters)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, query = excluded.query,
        filters_json = excluded.filters_json, updated_at = datetime('now')`).run({
      id,
      name: String(record.name || record.query || 'Saved search'),
      query: String(record.query || ''),
      filters: JSON.stringify(record.filters || {})
    });
    return { ok: true, id };
  }

  function listSavedSearches() {
    return db.prepare('SELECT * FROM ki_saved_searches ORDER BY updated_at DESC').all().map((row) => ({
      id: row.id,
      name: row.name,
      query: row.query,
      filters: parseJson(row.filters_json, {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  }

  function removeSavedSearch(id) {
    return { ok: db.prepare('DELETE FROM ki_saved_searches WHERE id = ?').run(String(id)).changes > 0 };
  }

  /* --- timeline events ------------------------------------------------------ */

  function addEvent(record) {
    const scope = TIMELINE_SCOPES.includes(record.scope) ? record.scope : 'personal';
    const id = String(record.id || `ev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    // A historical date may never be attached to a personal event.
    const historicalDate = scope === 'subject_history' && record.historicalDate ? String(record.historicalDate) : null;
    const occurredAt = scope === 'personal' && record.occurredAt ? String(record.occurredAt) : null;
    db.prepare(`INSERT OR REPLACE INTO ki_events
      (id, scope, kind, ref_id, label, occurred_at, historical_date, date_precision, source, evidence_json)
      VALUES (@id, @scope, @kind, @ref_id, @label, @occurred_at, @historical_date, @precision, @source, @evidence)`).run({
      id,
      scope,
      kind: String(record.kind || 'event'),
      ref_id: record.refId == null ? null : String(record.refId),
      label: String(record.label || ''),
      occurred_at: occurredAt,
      historical_date: historicalDate,
      precision: String(record.datePrecision || 'unknown'),
      source: String(record.source || 'derived'),
      evidence: json(record.evidence)
    });
    return { ok: true, id };
  }

  function listEvents(options = {}) {
    const where = [];
    const params = {};
    if (options.scope) { where.push('scope = @scope'); params.scope = String(options.scope); }
    if (options.kind) { where.push('kind = @kind'); params.kind = String(options.kind); }
    if (options.refId) { where.push('ref_id = @refId'); params.refId = String(options.refId); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(500, Number(options.limit) || 240));
    const order = options.scope === 'subject_history' ? 'historical_date ASC' : 'occurred_at DESC';
    return db.prepare(`SELECT * FROM ki_events ${clause} ORDER BY ${order}, created_at DESC LIMIT @limit`)
      .all({ ...params, limit })
      .map((row) => ({
        id: row.id,
        scope: row.scope,
        kind: row.kind,
        refId: row.ref_id,
        label: row.label,
        occurredAt: row.occurred_at,
        historicalDate: row.historical_date,
        datePrecision: row.date_precision,
        source: row.source,
        evidence: parseJson(row.evidence_json, []),
        createdAt: row.created_at
      }));
  }

  /* --- mastery -------------------------------------------------------------- */

  function setMastery(conceptId, state, evidence = []) {
    if (!MASTERY_STATES.includes(state)) return { ok: false, reason: 'invalid-state' };
    db.prepare(`INSERT INTO ki_mastery (concept_id, state, evidence_json, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(concept_id) DO UPDATE SET state = excluded.state,
        evidence_json = excluded.evidence_json, updated_at = datetime('now')`)
      .run(String(conceptId), String(state), json(evidence));
    return { ok: true, conceptId, state };
  }

  function getMastery(conceptId) {
    const row = db.prepare('SELECT * FROM ki_mastery WHERE concept_id = ?').get(String(conceptId));
    return row ? { conceptId: row.concept_id, state: row.state, evidence: parseJson(row.evidence_json, []), updatedAt: row.updated_at } : null;
  }

  function listMastery() {
    return db.prepare('SELECT * FROM ki_mastery ORDER BY updated_at DESC').all().map((row) => ({
      conceptId: row.concept_id,
      state: row.state,
      evidence: parseJson(row.evidence_json, []),
      updatedAt: row.updated_at
    }));
  }

  /* --- durable jobs --------------------------------------------------------- */

  function setJob(record) {
    const key = String(record.key || '');
    if (!key) return { ok: false, reason: 'missing-key' };
    db.prepare(`INSERT INTO ki_jobs (key, kind, state, attempts, payload_json, error)
      VALUES (@key, @kind, @state, @attempts, @payload, @error)
      ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, state = excluded.state,
        attempts = excluded.attempts, payload_json = excluded.payload_json,
        error = excluded.error, updated_at = datetime('now')`).run({
      key,
      kind: String(record.kind || 'job'),
      state: String(record.state || 'pending'),
      attempts: Number(record.attempts) || 0,
      payload: JSON.stringify(record.payload || {}),
      error: record.error == null ? null : String(record.error)
    });
    return { ok: true, key };
  }

  function getJob(key) {
    const row = db.prepare('SELECT * FROM ki_jobs WHERE key = ?').get(String(key));
    return row ? {
      key: row.key, kind: row.kind, state: row.state, attempts: row.attempts,
      payload: parseJson(row.payload_json, {}), error: row.error,
      createdAt: row.created_at, updatedAt: row.updated_at
    } : null;
  }

  function listJobs(limit = 100) {
    const n = Math.max(1, Math.min(500, Number(limit) || 100));
    return db.prepare('SELECT * FROM ki_jobs ORDER BY updated_at DESC LIMIT ?').all(n).map((row) => ({
      key: row.key, kind: row.kind, state: row.state, attempts: row.attempts,
      payload: parseJson(row.payload_json, {}), error: row.error,
      createdAt: row.created_at, updatedAt: row.updated_at
    }));
  }

  /** Requeue interrupted jobs after a restart, matching sx_status semantics. */
  function resumeJobs() {
    const rows = db.prepare("SELECT key, attempts, payload_json FROM ki_jobs WHERE state IN ('running','pending')").all();
    for (const row of rows) {
      db.prepare("UPDATE ki_jobs SET state = 'pending', updated_at = datetime('now') WHERE key = ?").run(row.key);
    }
    return rows.map((row) => ({ key: row.key, attempts: row.attempts, payload: parseJson(row.payload_json, {}) }));
  }

  return {
    db,
    upsertConcept, getConcept, listConcepts, reviewConcept,
    upsertEdge, listEdges, removeEdge, addUserEdge, removeUserEdge,
    recordFeedback, listFeedback,
    recordSearch, listSearchHistory, clearSearchHistory,
    saveSearch, listSavedSearches, removeSavedSearch,
    addEvent, listEvents,
    setMastery, getMastery, listMastery,
    setJob, getJob, listJobs, resumeJobs
  };
}

module.exports = { createKintelStore };
