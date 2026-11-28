/* ============================================================================
   Batch 5 / Feature 45 — SQLite store over an injected better-sqlite3 handle.

   Requires no module at load time: the db is supplied by the coordinator, so
   this file stays loadable by plain Node for unit tests and by `node --check`.
   ========================================================================== */
'use strict';

const { asJson, asId, clamp, now } = require('../contract');

const TABLE = 'b5_selection';
const ACTION_TABLE = 'b5_selection_action';

function migrate(db) {
  if (!db || typeof db.exec !== 'function') throw new Error('selection-toolbar store: a db handle is required');
  db.exec(`
    CREATE TABLE IF NOT EXISTS b5_selection (
      id TEXT PRIMARY KEY,
      book_id INTEGER,
      page INTEGER,
      chapter TEXT,
      section TEXT,
      quote TEXT NOT NULL,
      rect_json TEXT,
      method TEXT,
      confidence REAL,
      needs_review INTEGER,
      exact_quote INTEGER,
      source_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS b5_selection_book_page ON b5_selection(book_id, page);
    CREATE TABLE IF NOT EXISTS b5_selection_action (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      selection_id TEXT NOT NULL REFERENCES b5_selection(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      payload_json TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS b5_selection_action_selection ON b5_selection_action(selection_id);
  `);
  return { tables: [TABLE, ACTION_TABLE] };
}

function createStore({ db } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('selection-toolbar store: a db handle is required');

  const insertStmt = db.prepare(`
    INSERT INTO b5_selection
      (id, book_id, page, chapter, section, quote, rect_json, method, confidence,
       needs_review, exact_quote, source_json, created_at)
    VALUES
      (@id, @bookId, @page, @chapter, @section, @quote, @rectJson, @method, @confidence,
       @needsReview, @exactQuote, @sourceJson, @createdAt)
  `);
  const getStmt = db.prepare(`SELECT * FROM ${TABLE} WHERE id = ?`);
  const deleteStmt = db.prepare(`DELETE FROM ${TABLE} WHERE id = ?`);
  const insertActionStmt = db.prepare(`
    INSERT INTO ${ACTION_TABLE} (selection_id, action, payload_json, result_json, created_at)
    VALUES (@selectionId, @action, @payloadJson, @resultJson, @createdAt)
  `);

  function rowToRecord(row) {
    if (!row) return null;
    const source = asJson(row.source_json, {}) || {};
    const rect = asJson(row.rect_json, null);
    return {
      id: row.id,
      createdAt: row.created_at,
      quote: row.quote,
      source: Object.assign({}, source, {
        bookId: row.book_id,
        page: row.page,
        chapter: row.chapter,
        section: row.section,
        quote: row.quote,
        rect
      }),
      bookId: row.book_id,
      page: row.page,
      chapter: row.chapter,
      section: row.section,
      rect,
      method: row.method,
      confidence: row.confidence == null ? null : Number(row.confidence),
      needsReview: Boolean(row.needs_review),
      exactQuote: Boolean(row.exact_quote)
    };
  }

  function insert(record) {
    if (!record || typeof record.quote !== 'string' || !record.quote) throw new Error('selection-toolbar store: quote is required');
    const source = record.source && typeof record.source === 'object' ? record.source : {};
    const id = String(record.id || `sel_${Date.now().toString(36)}`);
    const params = {
      id,
      bookId: asId(source.bookId != null ? source.bookId : record.bookId, 'bookId'),
      page: asId(source.page != null ? source.page : record.page, 'page'),
      chapter: source.chapter != null ? source.chapter : (record.chapter || null),
      section: source.section != null ? source.section : (record.section || null),
      quote: record.quote,
      rectJson: JSON.stringify(source.rect != null ? source.rect : (record.rect || null)),
      method: record.method === 'ocr' ? 'ocr' : 'text',
      confidence: record.confidence == null ? null : clamp(record.confidence, 0, 1, null),
      needsReview: record.needsReview ? 1 : 0,
      exactQuote: record.exactQuote ? 1 : 0,
      sourceJson: JSON.stringify(source),
      createdAt: record.createdAt || now()
    };
    insertStmt.run(params);
    return get(id);
  }

  function get(id) {
    if (id == null || id === '') return null;
    return rowToRecord(getStmt.get(String(id)));
  }

  function list(filters = {}) {
    const f = filters && typeof filters === 'object' ? filters : {};
    const where = [];
    const params = {};
    if (f.bookId != null) { where.push('book_id = @bookId'); params.bookId = asId(f.bookId, 'bookId'); }
    if (f.page != null) { where.push('page = @page'); params.page = asId(f.page, 'page'); }
    if (f.method != null) { where.push('method = @method'); params.method = String(f.method); }
    if (f.needsReview != null) { where.push('needs_review = @needsReview'); params.needsReview = f.needsReview ? 1 : 0; }
    if (f.exactQuote != null) { where.push('exact_quote = @exactQuote'); params.exactQuote = f.exactQuote ? 1 : 0; }
    const limit = Math.max(1, Math.min(Number(f.limit) || 100, 1000));
    const sql = `SELECT * FROM ${TABLE}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT @limit`;
    params.limit = limit;
    return db.prepare(sql).all(params).map(rowToRecord);
  }

  function remove(id) {
    if (id == null || id === '') return false;
    return deleteStmt.run(String(id)).changes > 0;
  }

  function recordAction(selectionId, action, payload, result) {
    insertActionStmt.run({
      selectionId: String(selectionId),
      action: String(action),
      payloadJson: JSON.stringify(payload || {}),
      resultJson: JSON.stringify(result == null ? null : (result.ok === false ? { ok: false, reason: result.reason } : { ok: true })),
      createdAt: now()
    });
    return true;
  }

  function listActions(selectionId) {
    return db.prepare(`SELECT * FROM ${ACTION_TABLE} WHERE selection_id = ? ORDER BY id ASC`).all(String(selectionId)).map((row) => ({
      id: row.id,
      selectionId: row.selection_id,
      action: row.action,
      payload: asJson(row.payload_json, {}),
      result: asJson(row.result_json, null),
      createdAt: row.created_at
    }));
  }

  return { migrate, insert, get, list, remove, recordAction, listActions, table: TABLE, actionTable: ACTION_TABLE };
}

module.exports = { migrate, createStore, TABLE, ACTION_TABLE };
