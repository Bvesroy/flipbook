/* ============================================================================
   Research Librarian: persistence.

   One module owns every SQL statement the librarian issues. The pipeline, the
   agents and the IPC layer talk in plain objects; only this file knows column
   names. That is what makes the rest of the subsystem testable without a
   database and what keeps a schema change from leaking into six call sites.

   Two conventions matter:

     - JSON columns are parsed defensively. A truncated row must degrade to an
       empty list, never throw while the library is opening.
     - Decisions are superseded, not deleted. A re-run replaces the pending
       proposal for a kind, and the old row stays for audit, because "the model
       said X yesterday and Y today" is exactly the history a reader may need.
   ========================================================================== */

const { DOC_STATUS, EDGE_STATUS, DECISION_STATUS } = require('./contracts');

function nowIso(now = Date.now()) {
  return new Date(now).toISOString();
}

function parse(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch (err) {
    return fallback;
  }
}

function stringify(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  try {
    return JSON.stringify(value);
  } catch (err) {
    return fallback;
  }
}

function mapDocument(row) {
  if (!row) return null;
  return {
    bookId: Number(row.book_id),
    contentHash: row.content_hash,
    status: row.status,
    stage: row.stage,
    attempts: Number(row.attempts) || 0,
    lastError: row.last_error,
    extractedTitle: row.extracted_title,
    extractedAuthors: parse(row.extracted_authors, []),
    abstract: row.abstract,
    summary: row.summary,
    docType: row.doc_type,
    language: row.language,
    primarySubject: row.primary_subject,
    secondarySubjects: parse(row.secondary_subjects, []),
    concepts: parse(row.concepts, []),
    keywords: parse(row.keywords, []),
    methodology: row.methodology,
    tags: parse(row.tags, []),
    metadata: parse(row.metadata, {}),
    gaps: parse(row.gaps, []),
    embedding: parse(row.embedding, null),
    embeddingModel: row.embedding_model,
    confidence: row.confidence === null ? null : Number(row.confidence),
    needsReview: Boolean(row.needs_review),
    provider: row.provider,
    model: row.model,
    promptVersion: row.prompt_version,
    textChars: Number(row.text_chars) || 0,
    pagesSampled: Number(row.pages_sampled) || 0,
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    processedAt: row.processed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // Joined book fields, when the query asked for them.
    title: row.title,
    author: row.author,
    format: row.format,
    year: row.year == null ? null : Number(row.year),
    authors: parse(row.extracted_authors, []),
    pageCount: row.page_count == null ? null : Number(row.page_count),
    lastOpenedAt: row.last_opened_at || null,
    lastPage: row.last_page == null ? null : Number(row.last_page),
    publishedAt: row.published_at || null
  };
}

function mapDecision(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    bookId: row.book_id === null ? null : Number(row.book_id),
    kind: row.kind,
    payload: parse(row.payload, {}),
    confidence: row.confidence === null ? null : Number(row.confidence),
    explanation: row.explanation,
    evidence: parse(row.evidence, []),
    provider: row.provider,
    model: row.model,
    promptVersion: row.prompt_version,
    status: row.status,
    reviewNote: row.review_note,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    supersededBy: row.superseded_by === null ? null : Number(row.superseded_by)
  };
}

function mapEdge(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    fromKey: row.from_key,
    toKey: row.to_key,
    kind: row.kind,
    weight: Number(row.weight) || 0,
    confidence: row.confidence === null ? null : Number(row.confidence),
    explanation: row.explanation,
    evidence: parse(row.evidence, []),
    source: row.source,
    status: row.status,
    provider: row.provider,
    model: row.model,
    promptVersion: row.prompt_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapRecommendation(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    bookId: row.book_id === null ? null : Number(row.book_id),
    kind: row.kind,
    targetKey: row.target_key,
    title: row.title,
    reason: row.reason,
    score: row.score === null ? null : Number(row.score),
    evidence: parse(row.evidence, {}),
    status: row.status,
    provider: row.provider,
    model: row.model,
    promptVersion: row.prompt_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapInterest(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    label: row.label,
    kind: row.kind,
    weight: Number(row.weight) || 0,
    trend: row.trend,
    evidence: parse(row.evidence, []),
    documentCount: Number(row.document_count) || 0,
    engagement: Number(row.engagement) || 0,
    lastDocumentedAt: row.last_documented_at,
    updatedAt: row.updated_at
  };
}

function createRepository(db) {
  if (!db) throw new Error('createRepository requires a database handle');

  // ------------------------------------------------------------- documents --

  const selectDocument = db.prepare(`
    SELECT d.*, b.title, b.author, b.format, b.page_count, b.published_at,
           b.last_opened_at, b.last_page
    FROM librarian_documents d
    JOIN books b ON b.id = d.book_id
    WHERE d.book_id = ?
  `);
  const SELECT_DOCUMENTS = `
    SELECT d.*, b.title, b.author, b.format, b.page_count, b.published_at,
           b.last_opened_at, b.last_page
    FROM librarian_documents d
    JOIN books b ON b.id = d.book_id
  `;
  const insertDocument = db.prepare(`
    INSERT INTO librarian_documents (book_id, status, stage, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(book_id) DO NOTHING
  `);

  function ensureDocument(bookId, { status = DOC_STATUS.pending, stage = null } = {}) {
    const stamp = nowIso();
    insertDocument.run(Number(bookId), status, stage, stamp, stamp);
    return documentRow(bookId);
  }

  function documentRow(bookId) {
    return mapDocument(selectDocument.get(Number(bookId)));
  }

  const DOCUMENT_COLUMNS = {
    contentHash: 'content_hash',
    status: 'status',
    stage: 'stage',
    attempts: 'attempts',
    lastError: 'last_error',
    extractedTitle: 'extracted_title',
    extractedAuthors: 'extracted_authors',
    year: 'year',
    abstract: 'abstract',
    summary: 'summary',
    docType: 'doc_type',
    language: 'language',
    primarySubject: 'primary_subject',
    secondarySubjects: 'secondary_subjects',
    concepts: 'concepts',
    keywords: 'keywords',
    methodology: 'methodology',
    tags: 'tags',
    metadata: 'metadata',
    gaps: 'gaps',
    embedding: 'embedding',
    embeddingModel: 'embedding_model',
    confidence: 'confidence',
    needsReview: 'needs_review',
    provider: 'provider',
    model: 'model',
    promptVersion: 'prompt_version',
    textChars: 'text_chars',
    pagesSampled: 'pages_sampled',
    durationMs: 'duration_ms',
    processedAt: 'processed_at'
  };

  function updateDocument(bookId, patch = {}) {
    ensureDocument(bookId);
    const columns = [];
    const params = { book_id: Number(bookId), updated_at: nowIso() };
    for (const [key, value] of Object.entries(patch)) {
      const column = DOCUMENT_COLUMNS[key];
      if (!column) continue;
      columns.push(`${column} = @${column}`);
      params[column] = value === undefined ? null : value;
    }
    if (!columns.length) return documentRow(bookId);
    db.prepare(`UPDATE librarian_documents SET ${columns.join(', ')}, updated_at = @updated_at WHERE book_id = @book_id`).run(params);
    return documentRow(bookId);
  }

  function listDocuments({ status = null, needsReview = null, subject = null, limit = 200, offset = 0 } = {}) {
    const clauses = [];
    const params = [];
    if (status) {
      const list = Array.isArray(status) ? status : [status];
      clauses.push(`d.status IN (${list.map(() => '?').join(', ')})`);
      params.push(...list);
    }
    if (needsReview !== null) {
      clauses.push('d.needs_review = ?');
      params.push(needsReview ? 1 : 0);
    }
    if (subject) {
      clauses.push('d.primary_subject = ? COLLATE NOCASE');
      params.push(subject);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db.prepare(`${SELECT_DOCUMENTS} ${where} ORDER BY d.updated_at DESC LIMIT ? OFFSET ?`)
      .all(...params, Math.max(1, Math.min(1000, Number(limit) || 200)), Math.max(0, Number(offset) || 0));
    return rows.map(mapDocument);
  }

  function allDocuments({ limit = 5000 } = {}) {
    return db.prepare(`${SELECT_DOCUMENTS} ORDER BY d.updated_at DESC LIMIT ?`)
      .all(Math.max(1, Math.min(50000, Number(limit) || 5000)))
      .map(mapDocument);
  }

  /** Books that have never been processed, or whose content hash changed. */
  function booksNeedingWork({ limit = 12, includeFailed = false } = {}) {
    const statuses = includeFailed
      ? ['pending', 'queued', 'failed']
      : ['pending', 'queued'];
    const placeholders = statuses.map(() => '?').join(', ');
    return db.prepare(`
      SELECT b.*, d.status AS librarian_status, d.content_hash AS librarian_hash, d.attempts AS librarian_attempts
      FROM books b
      LEFT JOIN librarian_documents d ON d.book_id = b.id
      WHERE d.book_id IS NULL
         OR (d.status IN (${placeholders}) AND d.attempts < 5)
      ORDER BY COALESCE(b.created_at, '') ASC, b.id ASC
      LIMIT ?
    `).all(...statuses, Math.max(1, Math.min(500, Number(limit) || 12)));
  }

  function statusCounts() {
    const rows = db.prepare('SELECT status, COUNT(*) AS n FROM librarian_documents GROUP BY status').all();
    const counts = {};
    for (const row of rows) counts[row.status] = Number(row.n);
    const total = db.prepare('SELECT COUNT(*) AS n FROM books').get().n;
    const review = db.prepare('SELECT COUNT(*) AS n FROM librarian_documents WHERE needs_review = 1').get().n;
    const pendingDecisions = db.prepare("SELECT COUNT(*) AS n FROM librarian_decisions WHERE status = 'pending'").get().n;
    const suggestedEdges = db.prepare("SELECT COUNT(*) AS n FROM librarian_edges WHERE status = 'suggested'").get().n;
    return { total: Number(total), review: Number(review), pendingDecisions: Number(pendingDecisions), suggestedEdges: Number(suggestedEdges), byStatus: counts };
  }

  // ------------------------------------------------------------- decisions --

  function createDecision({ bookId = null, kind, payload, confidence = null, explanation = null, evidence = null, provider = null, model = null, promptVersion = null }) {
    const stamp = nowIso();
    const info = db.prepare(`
      INSERT INTO librarian_decisions
        (book_id, kind, payload, confidence, explanation, evidence, provider, model, prompt_version, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(
      bookId === null ? null : Number(bookId),
      String(kind),
      stringify(payload, '{}'),
      confidence === null ? null : Number(confidence),
      explanation,
      stringify(evidence, '[]'),
      provider,
      model,
      promptVersion,
      stamp
    );
    return mapDecision(db.prepare('SELECT * FROM librarian_decisions WHERE id = ?').get(info.lastInsertRowid));
  }

  /** Retire the pending proposal of a kind before writing the new one. */
  function supersedePending(bookId, kinds = null) {
    const list = kinds ? (Array.isArray(kinds) ? kinds : [kinds]) : null;
    const stamp = nowIso();
    if (list) {
      const placeholders = list.map(() => '?').join(', ');
      return db.prepare(`
        UPDATE librarian_decisions SET status = 'superseded', decided_at = ?
        WHERE book_id = ? AND status = 'pending' AND kind IN (${placeholders})
      `).run(stamp, Number(bookId), ...list).changes;
    }
    return db.prepare(`
      UPDATE librarian_decisions SET status = 'superseded', decided_at = ?
      WHERE book_id = ? AND status = 'pending'
    `).run(stamp, Number(bookId)).changes;
  }

  function listDecisions({ bookId = null, kind = null, status = null, limit = 100, offset = 0 } = {}) {
    const clauses = [];
    const params = [];
    if (bookId !== null) {
      clauses.push('d.book_id = ?');
      params.push(Number(bookId));
    }
    if (kind) {
      const list = Array.isArray(kind) ? kind : [kind];
      clauses.push(`d.kind IN (${list.map(() => '?').join(', ')})`);
      params.push(...list);
    }
    if (status) {
      const list = Array.isArray(status) ? status : [status];
      clauses.push(`d.status IN (${list.map(() => '?').join(', ')})`);
      params.push(...list);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return db.prepare(`
      SELECT d.*, b.title AS book_title
      FROM librarian_decisions d
      LEFT JOIN books b ON b.id = d.book_id
      ${where}
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, Math.max(1, Math.min(1000, Number(limit) || 100)), Math.max(0, Number(offset) || 0))
      .map((row) => ({ ...mapDecision(row), bookTitle: row.book_title }));
  }

  function getDecision(id) {
    const row = db.prepare('SELECT * FROM librarian_decisions WHERE id = ?').get(Number(id));
    return mapDecision(row);
  }

  function resolveDecision(id, { status, note = null, supersededBy = null, payload = null, confidence = null, provider = null, model = null }) {
    if (!Object.values(DECISION_STATUS).includes(status)) {
      throw new Error(`Unknown decision status: ${status}`);
    }
    const stamp = nowIso();
    db.prepare(`
      UPDATE librarian_decisions
      SET status = ?, review_note = COALESCE(?, review_note), decided_at = ?,
          payload = COALESCE(?, payload), superseded_by = COALESCE(?, superseded_by),
          confidence = COALESCE(?, confidence), provider = COALESCE(?, provider), model = COALESCE(?, model)
      WHERE id = ?
    `).run(status, note, stamp, payload ? stringify(payload) : null, supersededBy,
      confidence === null ? null : Number(confidence), provider, model, Number(id));
    return getDecision(id);
  }

  function pendingDecisionCount(bookId = null) {
    if (bookId === null) return Number(db.prepare("SELECT COUNT(*) AS n FROM librarian_decisions WHERE status = 'pending'").get().n);
    return Number(db.prepare("SELECT COUNT(*) AS n FROM librarian_decisions WHERE status = 'pending' AND book_id = ?").get(Number(bookId)).n);
  }

  // ----------------------------------------------------------------- edges --

  function upsertEdge(edge) {
    const stamp = nowIso();
    db.prepare(`
      INSERT INTO librarian_edges
        (from_key, to_key, kind, weight, confidence, explanation, evidence, source, status,
         provider, model, prompt_version, created_at, updated_at)
      VALUES
        (@fromKey, @toKey, @kind, @weight, @confidence, @explanation, @evidence, @source, @status,
         @provider, @model, @promptVersion, @createdAt, @updatedAt)
      ON CONFLICT(from_key, to_key, kind) DO UPDATE SET
        weight = excluded.weight,
        confidence = excluded.confidence,
        explanation = excluded.explanation,
        evidence = excluded.evidence,
        source = excluded.source,
        provider = excluded.provider,
        model = excluded.model,
        prompt_version = excluded.prompt_version,
        updated_at = excluded.updated_at,
        -- A suggestion must never overwrite a decision the reader already made.
        status = CASE WHEN librarian_edges.status = 'suggested' THEN excluded.status ELSE librarian_edges.status END
    `).run({
      fromKey: String(edge.fromKey || edge.from_key),
      toKey: String(edge.toKey || edge.to_key),
      kind: String(edge.kind),
      weight: Number(edge.weight) || 0,
      confidence: edge.confidence === null || edge.confidence === undefined ? null : Number(edge.confidence),
      explanation: edge.explanation || null,
      evidence: stringify(edge.evidence, '[]'),
      source: edge.source || 'heuristic',
      status: edge.status || EDGE_STATUS.suggested,
      provider: edge.provider || null,
      model: edge.model || null,
      promptVersion: edge.promptVersion || edge.prompt_version || null,
      createdAt: stamp,
      updatedAt: stamp
    });
    return mapEdge(db.prepare('SELECT * FROM librarian_edges WHERE from_key = ? AND to_key = ? AND kind = ?')
      .get(edge.fromKey || edge.from_key, edge.toKey || edge.to_key, edge.kind));
  }

  function listEdges({ fromKey = null, toKey = null, kind = null, status = null, limit = 200 } = {}) {
    const clauses = [];
    const params = [];
    if (fromKey) {
      clauses.push('(from_key = ? OR to_key = ?)');
      params.push(fromKey, fromKey);
    }
    if (toKey) {
      clauses.push('(from_key = ? OR to_key = ?)');
      params.push(toKey, toKey);
    }
    if (kind) {
      const list = Array.isArray(kind) ? kind : [kind];
      clauses.push(`kind IN (${list.map(() => '?').join(', ')})`);
      params.push(...list);
    }
    if (status) {
      const list = Array.isArray(status) ? status : [status];
      clauses.push(`status IN (${list.map(() => '?').join(', ')})`);
      params.push(...list);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM librarian_edges ${where} ORDER BY confidence DESC, updated_at DESC LIMIT ?`)
      .all(...params, Math.max(1, Math.min(2000, Number(limit) || 200)))
      .map(mapEdge);
  }

  function getEdge(id) {
    return mapEdge(db.prepare('SELECT * FROM librarian_edges WHERE id = ?').get(Number(id)));
  }

  function setEdgeStatus(id, status) {
    if (!Object.values(EDGE_STATUS).includes(status)) throw new Error(`Unknown edge status: ${status}`);
    db.prepare('UPDATE librarian_edges SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), Number(id));
    return getEdge(id);
  }

  function deleteEdge(id) {
    return db.prepare('DELETE FROM librarian_edges WHERE id = ?').run(Number(id)).changes > 0;
  }

  function edgeCounts() {
    const rows = db.prepare('SELECT status, COUNT(*) AS n FROM librarian_edges GROUP BY status').all();
    return Object.fromEntries(rows.map((row) => [row.status, Number(row.n)]));
  }

  // ------------------------------------------------------- recommendations --

  function replaceRecommendations(bookId, items, meta = {}) {
    const stamp = nowIso();
    const upsert = db.prepare(`
      INSERT INTO librarian_recommendations
        (book_id, kind, target_key, title, reason, score, evidence, status, provider, model, prompt_version, created_at, updated_at)
      VALUES
        (@bookId, @kind, @targetKey, @title, @reason, @score, @evidence, 'new', @provider, @model, @promptVersion, @createdAt, @updatedAt)
      ON CONFLICT(book_id, kind, target_key) DO UPDATE SET
        title = excluded.title,
        reason = excluded.reason,
        score = excluded.score,
        evidence = excluded.evidence,
        provider = excluded.provider,
        model = excluded.model,
        prompt_version = excluded.prompt_version,
        updated_at = excluded.updated_at
    `);
    const run = db.transaction(() => {
      for (const item of items) {
        upsert.run({
          bookId: Number(bookId),
          kind: item.kind,
          targetKey: item.target_key || item.targetKey || null,
          title: item.title || 'Untitled',
          reason: item.reason || '',
          score: item.score === null || item.score === undefined ? null : Number(item.score),
          evidence: stringify(item.evidence, '{}'),
          provider: meta.provider || null,
          model: meta.model || null,
          promptVersion: meta.promptVersion || null,
          createdAt: stamp,
          updatedAt: stamp
        });
      }
      const keys = items.map((item) => item.target_key || item.targetKey).filter(Boolean);
      // Only replace suggestions that have not been acted on. A saved
      // recommendation stays saved even if the next pass no longer produces it.
      if (keys.length) {
        const placeholders = keys.map(() => '?').join(', ');
        db.prepare(`DELETE FROM librarian_recommendations WHERE book_id = ? AND status = 'new' AND target_key NOT IN (${placeholders})`)
          .run(Number(bookId), ...keys);
      } else {
        db.prepare("DELETE FROM librarian_recommendations WHERE book_id = ? AND status = 'new'").run(Number(bookId));
      }
    });
    run();
    return listRecommendations({ bookId, limit: 100 });
  }

  function listRecommendations({ bookId = null, kind = null, status = null, limit = 100 } = {}) {
    const clauses = [];
    const params = [];
    if (bookId !== null) {
      clauses.push('r.book_id = ?');
      params.push(Number(bookId));
    }
    if (kind) {
      const list = Array.isArray(kind) ? kind : [kind];
      clauses.push(`r.kind IN (${list.map(() => '?').join(', ')})`);
      params.push(...list);
    }
    if (status) {
      const list = Array.isArray(status) ? status : [status];
      clauses.push(`r.status IN (${list.map(() => '?').join(', ')})`);
      params.push(...list);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return db.prepare(`
      SELECT r.*, b.title AS book_title
      FROM librarian_recommendations r
      LEFT JOIN books b ON b.id = r.book_id
      ${where}
      ORDER BY r.score DESC, r.updated_at DESC
      LIMIT ?
    `).all(...params, Math.max(1, Math.min(1000, Number(limit) || 100)))
      .map((row) => ({ ...mapRecommendation(row), bookTitle: row.book_title }));
  }

  function setRecommendationStatus(id, status) {
    if (!['new', 'saved', 'dismissed', 'expired'].includes(status)) throw new Error(`Unknown recommendation status: ${status}`);
    db.prepare('UPDATE librarian_recommendations SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), Number(id));
    return mapRecommendation(db.prepare('SELECT * FROM librarian_recommendations WHERE id = ?').get(Number(id)));
  }

  // ------------------------------------------------------------- interests --

  function listInterests() {
    return db.prepare('SELECT * FROM librarian_interests ORDER BY weight DESC').all().map(mapInterest);
  }

  // ---------------------------------------------------------------- events --

  function recordEvent({ bookId = null, kind, payload = null }) {
    db.prepare('INSERT INTO librarian_events (book_id, kind, payload, created_at) VALUES (?, ?, ?, ?)')
      .run(bookId === null ? null : Number(bookId), String(kind), stringify(payload), nowIso());
  }

  function listEvents({ bookId = null, limit = 50 } = {}) {
    const rows = bookId === null
      ? db.prepare('SELECT * FROM librarian_events ORDER BY id DESC LIMIT ?').all(Math.max(1, Math.min(500, Number(limit) || 50)))
      : db.prepare('SELECT * FROM librarian_events WHERE book_id = ? ORDER BY id DESC LIMIT ?').all(Number(bookId), Math.max(1, Math.min(500, Number(limit) || 50)));
    return rows.map((row) => ({
      id: Number(row.id),
      bookId: row.book_id === null ? null : Number(row.book_id),
      kind: row.kind,
      payload: parse(row.payload, null),
      createdAt: row.created_at
    }));
  }

  // ------------------------------------------------------------------ runs --

  function startRun(kind) {
    const info = db.prepare('INSERT INTO librarian_runs (kind, status, started_at) VALUES (?, ?, ?)')
      .run(String(kind), 'running', nowIso());
    return Number(info.lastInsertRowid);
  }

  function finishRun(id, { status = 'completed', counts = null, error = null } = {}) {
    db.prepare('UPDATE librarian_runs SET status = ?, counts = ?, error = ?, finished_at = ? WHERE id = ?')
      .run(status, stringify(counts), error, nowIso(), Number(id));
    return id;
  }

  function lastRuns(limit = 10) {
    return db.prepare('SELECT * FROM librarian_runs ORDER BY id DESC LIMIT ?').all(Math.max(1, Math.min(100, Number(limit) || 10)))
      .map((row) => ({
        id: Number(row.id),
        kind: row.kind,
        status: row.status,
        counts: parse(row.counts, {}),
        error: row.error,
        startedAt: row.started_at,
        finishedAt: row.finished_at
      }));
  }

  // ------------------------------------------------------------- book rows --

  function getBook(bookId) {
    return db.prepare('SELECT * FROM books WHERE id = ?').get(Number(bookId)) || null;
  }

  function bookTitles(keys = []) {
    const ids = keys
      .map((key) => String(key))
      .filter((key) => key.startsWith('book:'))
      .map((key) => Number(key.slice(5)))
      .filter((id) => Number.isFinite(id));
    if (!ids.length) return {};
    const placeholders = ids.map(() => '?').join(', ');
    const rows = db.prepare(`SELECT id, title FROM books WHERE id IN (${placeholders})`).all(...ids);
    return Object.fromEntries(rows.map((row) => [`book:${row.id}`, row.title]));
  }

  return {
    db,
    ensureDocument,
    documentRow,
    updateDocument,
    listDocuments,
    allDocuments,
    booksNeedingWork,
    statusCounts,
    createDecision,
    supersedePending,
    listDecisions,
    getDecision,
    resolveDecision,
    pendingDecisionCount,
    upsertEdge,
    listEdges,
    getEdge,
    setEdgeStatus,
    deleteEdge,
    edgeCounts,
    replaceRecommendations,
    listRecommendations,
    setRecommendationStatus,
    listInterests,
    recordEvent,
    listEvents,
    startRun,
    finishRun,
    lastRuns,
    getBook,
    bookTitles
  };
}

module.exports = {
  createRepository,
  mapDocument,
  mapDecision,
  mapEdge,
  mapRecommendation,
  mapInterest,
  parse,
  stringify,
  nowIso
};
