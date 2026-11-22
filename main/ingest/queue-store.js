/* ============================================================================
   Research Ingest store.

   This file is the only writer of the five ingest tables — ingest_sessions,
   ingest_documents, ingest_attempts, ingest_queue and ingest_insights — and the
   only place their columns turn into the camelCase objects the rest of the
   module speaks. Service, download manager, ordering, intelligence, export and
   IPC all go through it, so a column name is spelled in exactly one place: the
   whitelist maps below, and nowhere else.

   Two facts about the queue have to be stated before the code:

     * a queue row's `position` is *durable reader state*, not UI state. The
       reader's drag rewrites it and nothing else, and no reordering pass, no
       restart and no re-run of the order engine may quietly undo it. That is
       why `reorderQueue` is the only writer of positions and why `addQueueItem`
       returns an existing row instead of re-slotting it;
     * `stage` and `rationale` are the order engine's output; `status`,
       `last_page` and `note` are the reader's. Neither side writes the other's
       columns, so a recomputed order cannot erase reading progress and a page
       turn cannot disturb the plan.

   House rules, as in workspace/store.js: prepared statements only with every
   value bound, multi-row mutations inside db.transaction(...), mappers that
   return camelCase and never a raw row, and JSON columns parsed defensively — a
   corrupt blob becomes null or [] with one line in the log, never an exception
   in the middle of a panel repaint. Nothing here touches Electron, the network
   or the DOM, so the whole model runs against an in-memory database.
   ========================================================================== */

const crypto = require('node:crypto');

const { ensureIngestSchema } = require('./schema');
const { ACQUISITION, DOC_STATUS, QUEUE_STATUS, QUEUE_STATUSES, READING_STAGE_IDS, stageById } = require('./contracts');

const newId = (prefix) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;

const QUEUE_STATUS_IDS = QUEUE_STATUSES.map((status) => status.id);
const DOC_STATUS_IDS = Object.values(DOC_STATUS);

/** A column that is absent or blank is not a number; `0` is. */
function toNumber(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function toText(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  return typeof value === 'object' ? null : String(value);
}

/**
 * Writable session columns. `stageDetail` and the run's counters are deliberately
 * absent: they belong to ingest/session-store.js (the run file) and duplicating
 * them here would create a second answer to "what was it doing".
 */
const SESSION_PATCH = Object.freeze({
  bookId: { column: 'book_id', number: true },
  anchorKey: { column: 'anchor_key' },
  title: { column: 'title' },
  status: { column: 'status' },
  stage: { column: 'stage' },
  settings: { column: 'settings_json', json: true },
  summary: { column: 'summary_json', json: true },
  error: { column: 'error' },
  completedAt: { column: 'completed_at' }
});

/**
 * Writable document columns, keyed by the names the pipeline sends.
 *
 * `json` columns are serialised, `number` and `bool` columns are coerced, and
 * `protected` marks the three columns a merge must never empty: a blank sha256,
 * book id or file path is the *absence* of a value, never an instruction to
 * forget the one already recorded.
 */
const DOCUMENT_PATCH = Object.freeze({
  canonicalKey: { column: 'canonical_key' },
  bookId: { column: 'book_id', number: true, protected: true },
  title: { column: 'title' },
  authors: { column: 'authors_json', json: true },
  year: { column: 'year', number: true },
  venue: { column: 'venue' },
  doi: { column: 'doi' },
  arxivId: { column: 'arxiv_id' },
  abstract: { column: 'abstract' },
  status: { column: 'status' },
  acquisition: { column: 'acquisition' },
  source: { column: 'source' },
  sourceLabel: { column: 'source_label' },
  sourceUrl: { column: 'source_url' },
  pdfUrl: { column: 'pdf_url' },
  landingUrl: { column: 'landing_url' },
  filePath: { column: 'file_path', protected: true },
  sha256: { column: 'sha256', protected: true },
  bytes: { column: 'bytes', number: true },
  mime: { column: 'mime' },
  pageCount: { column: 'page_count', number: true },
  verification: { column: 'verification_json', json: true },
  candidates: { column: 'candidates_json', json: true },
  versions: { column: 'versions_json', json: true },
  evidence: { column: 'evidence_json', json: true },
  rejectReason: { column: 'reject_reason' },
  rejectDetail: { column: 'reject_detail' },
  attempts: { column: 'attempts', number: true },
  stage: { column: 'stage' },
  position: { column: 'position', number: true },
  verified: { column: 'verified', bool: true },
  categories: { column: 'categories_json', json: true },
  relevance: { column: 'relevance', number: true }
});

/** Writable queue columns: the engine's two, the reader's four, and the stamps. */
const QUEUE_PATCH = Object.freeze({
  stage: { column: 'stage' },
  position: { column: 'position', number: true },
  status: { column: 'status' },
  lastPage: { column: 'last_page', number: true },
  pageCount: { column: 'page_count', number: true },
  note: { column: 'note' },
  rationale: { column: 'rationale_json', json: true },
  openedAt: { column: 'opened_at' },
  completedAt: { column: 'completed_at' }
});

/**
 * @param {object} options
 * @param {object} options.db - a better-sqlite3 handle (store.getDb())
 * @param {Function} [options.log] - one line per recoverable surprise
 */
function createIngestStore({ db, log = () => {} } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('createIngestStore needs a database handle');

  // Statements are prepared once per SQL shape and reused. The dynamic shapes
  // come from the whitelists above, so the set of cached statements is bounded
  // by the number of column subsets this file can produce.
  const cache = new Map();
  const stmt = (sql) => {
    let prepared = cache.get(sql);
    if (!prepared) {
      prepared = db.prepare(sql);
      cache.set(sql, prepared);
    }
    return prepared;
  };

  const now = () => new Date().toISOString();

  /** A JSON column, or the fallback plus one log line. Never a throw. */
  function readJson(value, fallback, column) {
    if (value == null) return fallback;
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value);
    } catch (_) {
      log(`[ingest] ${column} held unreadable JSON; treated as empty`);
      return fallback;
    }
  }

  function encodeValue(entry, value, column) {
    if (entry.json) {
      if (value == null) return null;
      // A caller that already serialised its payload is trusted as-is.
      if (typeof value === 'string') return value;
      try {
        return JSON.stringify(value);
      } catch (err) {
        log(`[ingest] ${column} could not be serialised (${err && err.message}); stored empty`);
        return null;
      }
    }
    if (entry.bool) return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
    if (entry.number) return toNumber(value);
    if (value == null) return null;
    return toText(value);
  }

  /**
   * The one UPDATE builder.
   *
   * Only keys named in a whitelist map become columns, `undefined` means "not
   * part of this patch" rather than "clear it", and every value is bound. The
   * table name is always a literal from this file, never caller input; `extra`
   * carries the few assignments a caller computes itself (an attempt increment),
   * never a caller-supplied SQL fragment. `skip` names columns this caller must
   * not write at all, which is how a merge keeps its hands off the counters.
   */
  function writeRow(table, map, id, patch, { guardEmpty = false, extra = [], skip = null } = {}) {
    if (!patch || typeof patch !== 'object') return;
    const sets = [];
    const params = [];
    for (const key of Object.keys(map)) {
      if (patch[key] === undefined) continue;
      if (skip && skip.includes(key)) continue;
      const entry = map[key];
      const value = encodeValue(entry, patch[key], `${table}.${entry.column}`);
      if (guardEmpty && entry.protected && (value == null || value === '')) continue;
      sets.push(`${entry.column} = ?`);
      params.push(value);
    }
    for (const addition of extra) {
      if (!addition || !addition.sql) continue;
      sets.push(addition.sql);
      if (addition.params) params.push(...addition.params);
    }
    sets.push('updated_at = ?');
    params.push(now(), String(id));
    stmt(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  // ---------------------------------------------------------------- mappers --

  const mapSession = (row) => row && {
    id: row.id, bookId: toNumber(row.book_id), anchorKey: row.anchor_key || null,
    title: row.title || '', status: row.status || 'queued', stage: row.stage || null,
    settings: readJson(row.settings_json, null, 'ingest_sessions.settings_json'),
    summary: readJson(row.summary_json, null, 'ingest_sessions.summary_json'),
    error: row.error || null, createdAt: row.created_at, updatedAt: row.updated_at,
    completedAt: row.completed_at || null
  };

  const mapDocument = (row) => row && {
    id: row.id, sessionId: row.session_id, canonicalKey: row.canonical_key,
    bookId: toNumber(row.book_id), title: row.title || '',
    authors: readJson(row.authors_json, [], 'ingest_documents.authors_json') || [],
    year: toNumber(row.year), venue: row.venue || null, doi: row.doi || null,
    arxivId: row.arxiv_id || null, abstract: row.abstract || null,
    status: row.status || DOC_STATUS.PENDING, acquisition: row.acquisition || ACQUISITION.NONE,
    source: row.source || null, sourceLabel: row.source_label || null,
    sourceUrl: row.source_url || null, pdfUrl: row.pdf_url || null,
    landingUrl: row.landing_url || null, filePath: row.file_path || null,
    sha256: row.sha256 || null, bytes: toNumber(row.bytes), mime: row.mime || null,
    pageCount: toNumber(row.page_count),
    verification: readJson(row.verification_json, null, 'ingest_documents.verification_json'),
    candidates: readJson(row.candidates_json, [], 'ingest_documents.candidates_json') || [],
    versions: readJson(row.versions_json, [], 'ingest_documents.versions_json') || [],
    evidence: readJson(row.evidence_json, [], 'ingest_documents.evidence_json') || [],
    rejectReason: row.reject_reason || null, rejectDetail: row.reject_detail || null,
    attempts: toNumber(row.attempts) || 0, stage: row.stage || null,
    position: toNumber(row.position) || 0, verified: Number(row.verified) === 1,
    categories: readJson(row.categories_json, [], 'ingest_documents.categories_json') || [],
    relevance: toNumber(row.relevance),
    createdAt: row.created_at, updatedAt: row.updated_at
  };

  const mapAttempt = (row) => row && {
    id: Number(row.id), documentId: row.document_id, sessionId: row.session_id || null,
    attempt: toNumber(row.attempt) || 0, source: row.source || null,
    url: row.url || null, method: row.method || null, outcome: row.outcome,
    reason: row.reason || null, httpStatus: toNumber(row.http_status),
    bytes: toNumber(row.bytes), detail: row.detail || null, at: row.at
  };

  const mapQueue = (row) => row && {
    id: row.id, sessionId: row.session_id, documentId: row.document_id,
    bookId: toNumber(row.book_id), stage: row.stage || 'core',
    position: toNumber(row.position) || 0, status: row.status || QUEUE_STATUS.UNREAD,
    lastPage: toNumber(row.last_page), pageCount: toNumber(row.page_count),
    note: row.note || '',
    rationale: readJson(row.rationale_json, null, 'ingest_queue.rationale_json'),
    createdAt: row.created_at, updatedAt: row.updated_at,
    openedAt: row.opened_at || null, completedAt: row.completed_at || null
  };

  const mapInsight = (row) => row && {
    key: row.key, sessionId: row.session_id, kind: row.kind, question: row.question,
    answer: readJson(row.answer_json, null, 'ingest_insights.answer_json'),
    model: row.model || null, createdAt: row.created_at
  };

  // ----------------------------------------------------------------- schema --

  /** Apply the ingest DDL. Safe on every start and on an older database. */
  function ensure() {
    const result = ensureIngestSchema(db);
    return { version: result.version, applied: result.applied };
  }

  // --------------------------------------------------------------- sessions --

  function getSession(id) {
    if (id == null) return null;
    return mapSession(stmt('SELECT * FROM ingest_sessions WHERE id = ?').get(String(id)));
  }

  /**
   * Create a session, or hand back the one that already has this id. The caller
   * supplies the id (the run file and the database must agree on it), so the
   * insert is `OR IGNORE` and a second call cannot fork the history.
   */
  function createSession({ id, bookId = null, anchorKey = null, title = '', settings = null } = {}) {
    const sessionId = id == null ? newId('ses') : String(id);
    const existing = getSession(sessionId);
    if (existing) return existing;
    const at = now();
    stmt(`INSERT OR IGNORE INTO ingest_sessions (id, book_id, anchor_key, title, settings_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(sessionId, toNumber(bookId), toText(anchorKey),
        title == null ? '' : String(title), encodeValue(SESSION_PATCH.settings, settings, 'ingest_sessions.settings_json'),
        at, at);
    return getSession(sessionId);
  }

  function updateSession(id, patch = {}) {
    const sessionId = id == null ? null : String(id);
    if (!sessionId || !getSession(sessionId)) return null;
    writeRow('ingest_sessions', SESSION_PATCH, sessionId, patch);
    return getSession(sessionId);
  }

  function listSessions({ limit = 30 } = {}) {
    const cap = Math.max(1, Math.min(toNumber(limit) || 30, 500));
    return stmt('SELECT * FROM ingest_sessions ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(cap)
      .map(mapSession);
  }

  /**
   * Delete a session and every fact that hangs off it. Queue rows and insights
   * are keyed by session; attempts are keyed by document but also carry the
   * session, so both routes are swept — an orphan attempt row is exactly the
   * kind of residue that makes a restart look wrong.
   */
  function deleteSession(id) {
    if (id == null) return false;
    const sessionId = String(id);
    const docIds = stmt('SELECT id FROM ingest_documents WHERE session_id = ?').all(sessionId).map((row) => row.id);
    const remove = db.transaction(() => {
      stmt('DELETE FROM ingest_attempts WHERE session_id = ?').run(sessionId);
      if (docIds.length) {
        const holes = docIds.map(() => '?').join(',');
        stmt(`DELETE FROM ingest_attempts WHERE document_id IN (${holes})`).run(...docIds);
        stmt(`DELETE FROM ingest_queue WHERE document_id IN (${holes})`).run(...docIds);
      }
      stmt('DELETE FROM ingest_queue WHERE session_id = ?').run(sessionId);
      stmt('DELETE FROM ingest_insights WHERE session_id = ?').run(sessionId);
      stmt('DELETE FROM ingest_documents WHERE session_id = ?').run(sessionId);
      return stmt('DELETE FROM ingest_sessions WHERE id = ?').run(sessionId).changes;
    });
    return remove() > 0;
  }

  // -------------------------------------------------------------- documents --

  function getDocument(id) {
    if (id == null) return null;
    return mapDocument(stmt('SELECT * FROM ingest_documents WHERE id = ?').get(String(id)));
  }

  function findDocumentByKey(sessionId, canonicalKey) {
    if (sessionId == null || canonicalKey == null) return null;
    const row = stmt('SELECT * FROM ingest_documents WHERE session_id = ? AND canonical_key = ?')
      .get(String(sessionId), String(canonicalKey));
    return row ? mapDocument(row) : null;
  }

  function findDocumentBySha(sessionId, sha256) {
    if (sessionId == null || !sha256) return null;
    const row = stmt(`SELECT * FROM ingest_documents WHERE session_id = ? AND sha256 = ?
                      ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get(String(sessionId), String(sha256));
    return row ? mapDocument(row) : null;
  }

  /** The most recent document that points at a library book, whichever session. */
  function findByBookId(bookId) {
    const id = toNumber(bookId);
    if (id == null) return null;
    const row = stmt('SELECT * FROM ingest_documents WHERE book_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(id);
    return row ? mapDocument(row) : null;
  }

  function listDocuments(sessionId, { status = null } = {}) {
    if (sessionId == null) return [];
    const session = String(sessionId);
    const order = 'ORDER BY position ASC, year DESC, rowid ASC';
    const filter = status == null ? [] : [status].flat().filter((entry) => entry != null).map(String);
    if (!filter.length) {
      return stmt(`SELECT * FROM ingest_documents WHERE session_id = ? ${order}`).all(session).map(mapDocument);
    }
    const holes = filter.map(() => '?').join(',');
    return stmt(`SELECT * FROM ingest_documents WHERE session_id = ? AND status IN (${holes}) ${order}`)
      .all(session, ...filter)
      .map(mapDocument);
  }

  function updateDocument(id, patch = {}) {
    const documentId = id == null ? null : String(id);
    if (!documentId) return null;
    if (!stmt('SELECT id FROM ingest_documents WHERE id = ?').get(documentId)) return null;
    writeRow('ingest_documents', DOCUMENT_PATCH, documentId, patch);
    return getDocument(documentId);
  }

  /**
   * Merge a discovered paper into the session, keyed on (session_id,
   * canonical_key) so a re-run updates the row it already has instead of
   * stacking a second copy of the same work.
   *
   * The merge only overwrites columns this call actually carries, and never
   * blanks the three columns that record what the reader already holds
   * (sha256, book_id, file_path). `attempt` is the one counter that is
   * cumulative, and the only way this call may touch it: it increments, because
   * an attempt that is not counted is an attempt that cannot be used to prove
   * why a paper is missing. A caller's `attempts` value is ignored here — a
   * re-plan that resent it would silently erase the count; the pipeline sets it
   * directly through `updateDocument`.
   */
  function upsertDocument(sessionId, doc = {}) {
    if (sessionId == null) throw new Error('upsertDocument needs a sessionId');
    const session = String(sessionId);
    const canonicalKey = doc.canonicalKey == null ? '' : String(doc.canonicalKey).trim();
    if (!canonicalKey) throw new Error('upsertDocument needs a canonicalKey');
    const write = (id) => writeRow('ingest_documents', DOCUMENT_PATCH, id, doc, {
      guardEmpty: true,
      skip: ['attempts'],
      extra: doc.attempt === true ? [{ sql: 'attempts = attempts + 1' }] : []
    });
    const existing = findDocumentByKey(session, canonicalKey);
    if (existing) {
      write(existing.id);
      return getDocument(existing.id);
    }
    const id = doc.id == null ? newId('doc') : String(doc.id);
    const at = now();
    const position = toNumber(doc.position);
    stmt(`INSERT INTO ingest_documents
            (id, session_id, canonical_key, book_id, title, status, acquisition, attempts, position, verified, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)`)
      .run(id, session, canonicalKey, toNumber(doc.bookId), toText(doc.title),
        toText(doc.status) || DOC_STATUS.PENDING, toText(doc.acquisition) || ACQUISITION.NONE,
        position == null ? 0 : position, at, at);
    write(id);
    return getDocument(id);
  }

  // --------------------------------------------------------------- attempts --

  /**
   * Append one resolution attempt. The session is taken from the caller when it
   * knows it and from the document otherwise, so the session index stays useful
   * even for the download manager, which only tracks document ids.
   */
  function logAttempt(documentId, entry = {}) {
    if (documentId == null) throw new Error('logAttempt needs a documentId');
    const id = String(documentId);
    let sessionId = entry.sessionId == null ? null : String(entry.sessionId);
    if (sessionId == null) {
      const owner = stmt('SELECT session_id FROM ingest_documents WHERE id = ?').get(id);
      sessionId = owner ? owner.session_id : null;
    }
    const attempt = toNumber(entry.attempt);
    const inserted = stmt(`INSERT INTO ingest_attempts
            (document_id, session_id, attempt, source, url, method, outcome, reason, http_status, bytes, detail, at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, sessionId, attempt == null ? 1 : attempt, toText(entry.source), toText(entry.url),
        toText(entry.method), toText(entry.outcome) || 'unknown', toText(entry.reason),
        toNumber(entry.httpStatus), toNumber(entry.bytes), toText(entry.detail), now());
    return mapAttempt(stmt('SELECT * FROM ingest_attempts WHERE id = ?').get(inserted.lastInsertRowid));
  }

  /** The import log for one document, newest first: what the UI calls "history". */
  function listAttempts(documentId, { limit = 50 } = {}) {
    if (documentId == null) return [];
    const cap = Math.max(1, Math.min(toNumber(limit) || 50, 500));
    return stmt('SELECT * FROM ingest_attempts WHERE document_id = ? ORDER BY id DESC LIMIT ?')
      .all(String(documentId), cap)
      .map(mapAttempt);
  }

  // ------------------------------------------------------------------ queue --

  function getQueueItem(id) {
    if (id == null) return null;
    return mapQueue(stmt('SELECT * FROM ingest_queue WHERE id = ?').get(String(id)));
  }

  function listQueue(sessionId) {
    if (sessionId == null) return [];
    return stmt('SELECT * FROM ingest_queue WHERE session_id = ? ORDER BY position ASC, rowid ASC')
      .all(String(sessionId))
      .map(mapQueue);
  }

  /** The queue row for a library book, if it has one. */
  function queueItemForBook(bookId) {
    const id = toNumber(bookId);
    if (id == null) return null;
    const row = stmt('SELECT * FROM ingest_queue WHERE book_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(id);
    return row ? mapQueue(row) : null;
  }

  /**
   * Put a document in the queue. Idempotent on document_id: a queue row that is
   * already there is the reader's, so a second call hands it back untouched
   * rather than resetting a position the reader chose or a page they reached.
   */
  function addQueueItem({ sessionId, documentId, bookId = null, stage = 'core', position = null, rationale = null, pageCount = null } = {}) {
    if (sessionId == null || documentId == null) throw new Error('addQueueItem needs a sessionId and a documentId');
    const session = String(sessionId);
    const docId = String(documentId);
    const existing = stmt('SELECT * FROM ingest_queue WHERE document_id = ?').get(docId);
    if (existing) return mapQueue(existing);
    const asked = toNumber(position);
    const slot = asked == null
      ? (toNumber(stmt('SELECT IFNULL(MAX(position), -1) AS p FROM ingest_queue WHERE session_id = ?').get(session).p) || 0) + 1
      : asked;
    const id = newId('q');
    const at = now();
    stmt(`INSERT INTO ingest_queue
            (id, session_id, document_id, book_id, stage, position, status, page_count, rationale_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, session, docId, toNumber(bookId), stageById(stage).id, slot, QUEUE_STATUS.UNREAD,
        toNumber(pageCount), encodeValue(QUEUE_PATCH.rationale, rationale, 'ingest_queue.rationale_json'), at, at);
    return getQueueItem(id);
  }

  /**
   * Patch one queue item.
   *
   * `status` is checked against the vocabulary rather than trusted, the open and
   * completion stamps follow the status instead of being sent by the caller, and
   * `last_page` is clamped to the page count so a stale page number from another
   * copy of the document cannot point past its end.
   */
  function updateQueueItem(id, patch = {}) {
    const row = getQueueItem(id);
    if (!row) return null;
    const next = {};
    for (const key of Object.keys(QUEUE_PATCH)) {
      if (patch[key] !== undefined) next[key] = patch[key];
    }
    if (next.status !== undefined && !QUEUE_STATUS_IDS.includes(next.status)) delete next.status;

    if (next.pageCount !== undefined || next.lastPage !== undefined) {
      const pageCount = next.pageCount !== undefined ? toNumber(next.pageCount) : row.pageCount;
      const lastPage = next.lastPage !== undefined ? toNumber(next.lastPage) : row.lastPage;
      next.pageCount = pageCount;
      next.lastPage = lastPage == null || pageCount == null
        ? lastPage
        : Math.max(0, Math.min(lastPage, pageCount));
    }

    const status = next.status === undefined ? row.status : next.status;
    if ((status === QUEUE_STATUS.READING || status === QUEUE_STATUS.COMPLETED) && !row.openedAt) {
      next.openedAt = now();
    }
    if (status === QUEUE_STATUS.COMPLETED) {
      if (!row.completedAt) next.completedAt = now();
    } else {
      // Leaving `completed` clears its stamp; an item cannot be both.
      next.completedAt = null;
    }

    writeRow('ingest_queue', QUEUE_PATCH, row.id, next);
    return getQueueItem(row.id);
  }

  /**
   * Rewrite positions to 0..n-1 in the order the reader dragged them. Ids that
   * are not in this session are ignored, and duplicates simply land at their
   * last index, so a stale renderer payload can never corrupt the queue.
   */
  function reorderQueue(sessionId, orderedIds = []) {
    if (sessionId == null) return [];
    const session = String(sessionId);
    const ids = (Array.isArray(orderedIds) ? orderedIds : []).filter((id) => id != null).map(String);
    const apply = db.transaction((list) => {
      const at = now();
      list.forEach((id, index) => {
        stmt('UPDATE ingest_queue SET position = ?, updated_at = ? WHERE id = ? AND session_id = ?')
          .run(index, at, id, session);
      });
    });
    apply(ids);
    return listQueue(session);
  }

  function removeQueueItem(id) {
    if (id == null) return false;
    return stmt('DELETE FROM ingest_queue WHERE id = ?').run(String(id)).changes > 0;
  }

  /** Where "Continue reading" goes: the current paper, else the next unread one. */
  function nextQueueItem(sessionId) {
    if (sessionId == null) return null;
    const session = String(sessionId);
    const row = stmt('SELECT * FROM ingest_queue WHERE session_id = ? AND status = ? ORDER BY position ASC, rowid ASC LIMIT 1')
      .get(session, QUEUE_STATUS.READING)
      || stmt('SELECT * FROM ingest_queue WHERE session_id = ? AND status = ? ORDER BY position ASC, rowid ASC LIMIT 1')
        .get(session, QUEUE_STATUS.UNREAD);
    return row ? mapQueue(row) : null;
  }

  // --------------------------------------------------------------- insights --

  /** The cache key for one (kind, question) pair. NUL cannot appear in either. */
  function insightKey(kind, question) {
    const left = kind == null ? '' : String(kind);
    const right = question == null ? '' : String(question);
    return crypto.createHash('sha1').update(`${left}\u0000${right}`).digest('hex');
  }

  function saveInsight({ sessionId, kind, question = null, answer, model = null } = {}) {
    if (sessionId == null) throw new Error('saveInsight needs a sessionId');
    const key = insightKey(kind, question);
    let answerJson = 'null';
    try {
      answerJson = JSON.stringify(answer == null ? null : answer);
    } catch (err) {
      log(`[ingest] insight answer could not be serialised (${err && err.message}); stored empty`);
    }
    stmt(`INSERT INTO ingest_insights (key, session_id, kind, question, answer_json, model, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET
            session_id = excluded.session_id,
            kind = excluded.kind,
            question = excluded.question,
            answer_json = excluded.answer_json,
            model = excluded.model,
            created_at = excluded.created_at`)
      .run(key, String(sessionId), kind == null ? '' : String(kind), toText(question), answerJson, toText(model), now());
    return mapInsight(stmt('SELECT * FROM ingest_insights WHERE key = ?').get(key));
  }

  /** The cached answer for this session, or null. Scoped by session, because
   *  the key is shared by every session asking the same question. */
  function getInsight(sessionId, kind, question = null) {
    if (sessionId == null) return null;
    const row = stmt('SELECT * FROM ingest_insights WHERE key = ? AND session_id = ?')
      .get(insightKey(kind, question), String(sessionId));
    return row ? mapInsight(row) : null;
  }

  function listInsights(sessionId, { limit = 50 } = {}) {
    if (sessionId == null) return [];
    const cap = Math.max(1, Math.min(toNumber(limit) || 50, 200));
    return stmt('SELECT * FROM ingest_insights WHERE session_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(String(sessionId), cap)
      .map(mapInsight);
  }

  // ------------------------------------------------------------------ stats --

  /**
   * The counters the dashboard reads after a restart.
   *
   * `byStatus` is over documents (the retrieval pipeline's state), `byStage` is
   * over queue rows (what is left to read), and both carry every key in the
   * vocabulary at zero so a panel never has to guard for a missing stage.
   * `queued` is the unread remainder, not the queue size, so
   * queued + reading + completed + skipped equals the queue.
   */
  function stats(sessionId) {
    const session = sessionId == null ? null : String(sessionId);
    const empty = {
      documents: 0,
      imported: 0,
      metadataOnly: 0,
      failed: 0,
      duplicate: 0,
      queued: 0,
      reading: 0,
      completed: 0,
      verifiedBytes: 0,
      byStage: READING_STAGE_IDS.reduce((acc, id) => { acc[id] = 0; return acc; }, {}),
      byStatus: DOC_STATUS_IDS.reduce((acc, id) => { acc[id] = 0; return acc; }, {})
    };
    if (!session) return empty;

    let documents = 0;
    for (const row of stmt('SELECT status, COUNT(*) AS n FROM ingest_documents WHERE session_id = ? GROUP BY status').all(session)) {
      empty.byStatus[row.status] = Number(row.n) || 0;
      documents += Number(row.n) || 0;
    }
    for (const row of stmt('SELECT stage, COUNT(*) AS n FROM ingest_queue WHERE session_id = ? GROUP BY stage').all(session)) {
      const stage = row.stage || 'core';
      empty.byStage[stage] = (empty.byStage[stage] || 0) + (Number(row.n) || 0);
    }
    const queued = {};
    for (const row of stmt('SELECT status, COUNT(*) AS n FROM ingest_queue WHERE session_id = ? GROUP BY status').all(session)) {
      queued[row.status] = Number(row.n) || 0;
    }
    const bytes = stmt('SELECT IFNULL(SUM(bytes), 0) AS b FROM ingest_documents WHERE session_id = ? AND verified = 1').get(session);

    return {
      ...empty,
      documents,
      imported: empty.byStatus[DOC_STATUS.IMPORTED] || 0,
      metadataOnly: empty.byStatus[DOC_STATUS.METADATA_ONLY] || 0,
      failed: empty.byStatus[DOC_STATUS.FAILED] || 0,
      duplicate: empty.byStatus[DOC_STATUS.DUPLICATE] || 0,
      queued: queued[QUEUE_STATUS.UNREAD] || 0,
      reading: queued[QUEUE_STATUS.READING] || 0,
      completed: queued[QUEUE_STATUS.COMPLETED] || 0,
      verifiedBytes: Number(bytes && bytes.b) || 0
    };
  }

  return {
    ensure,
    // sessions
    createSession,
    updateSession,
    getSession,
    listSessions,
    deleteSession,
    // documents
    upsertDocument,
    updateDocument,
    getDocument,
    listDocuments,
    findDocumentByKey,
    findDocumentBySha,
    findByBookId,
    // attempts
    logAttempt,
    listAttempts,
    // queue
    addQueueItem,
    listQueue,
    getQueueItem,
    queueItemForBook,
    updateQueueItem,
    reorderQueue,
    removeQueueItem,
    nextQueueItem,
    // insights
    saveInsight,
    getInsight,
    listInsights,
    // counters
    stats
  };
}

module.exports = { createIngestStore };
