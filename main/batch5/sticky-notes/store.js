/* ============================================================================
   Feature 44 — sticky notes: additive storage authority.

   Every record is normalized by ./model before it is held, and every read
   returns a defensive JSON clone. The process-local map is the authority for
   in-flight notes (the coordinator's shared core is deliberately NOT used:
   it is a generic JSON-table adapter that does not round-trip here). `migrate`
   only ever issues CREATE TABLE IF NOT EXISTS for b5_-prefixed tables, so it
   is idempotent and never touches a pre-existing table.
   ========================================================================== */
'use strict';

const c = require('../contract');
const model = require('./model');

const TABLES = Object.freeze(['b5_note', 'b5_note_checklist']);

function migrate(db) {
  if (!db || typeof db.exec !== 'function') return false;
  for (const table of TABLES) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER,
      page INTEGER,
      data_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT
    )`);
  }
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_b5_note_book_page ON b5_note(book_id, page)');
  } catch (_) { /* an injected minimal db may not implement indexes */ }
  return true;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function createStore(options = {}) {
  const rows = new Map();
  let seq = 0;
  const now = typeof options.now === 'function' ? options.now : c.now;

  function allocateId() {
    seq += 1;
    while (rows.has(seq)) seq += 1;
    return seq;
  }

  function list(filters) {
    // A bare book id is a supported shorthand for { bookId }.
    let f = {};
    if (filters && typeof filters === 'object') f = filters;
    else if (filters != null && (typeof filters === 'number' || typeof filters === 'string')) {
      f = { bookId: filters };
    }
    let out = Array.from(rows.values());
    if (f.bookId != null) out = out.filter((n) => String(n.bookId) === String(f.bookId));
    if (f.page != null) out = out.filter((n) => Number(n.page) === Number(f.page));
    if (typeof f.query === 'string' && f.query) {
      const q = f.query.toLowerCase();
      out = out.filter((n) => JSON.stringify(n).toLowerCase().includes(q));
    }
    return out.map(clone);
  }

  function get(id) {
    if (id == null) return null;
    const row = rows.get(Number(id));
    return row ? clone(row) : null;
  }

  function upsert(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw c.fail('a note object is required', 'EINVAL');
    }
    const id = input.id != null ? Number(input.id) : null;
    const existing = id != null && Number.isFinite(id) && rows.has(id) ? rows.get(id) : null;
    const note = model.normalizeNote(input, existing);
    // Identities are never invented for an unknown id: allocate from the
    // local sequence so sibling ids stay stable when one note is removed.
    if (note.id == null || !rows.has(Number(note.id))) note.id = allocateId();
    else note.id = Number(note.id);
    note.updatedAt = now();
    rows.set(Number(note.id), clone(note));
    return clone(note);
  }

  function remove(id) {
    if (id == null) throw c.fail('an id is required', 'EINVAL');
    const key = Number(id);
    if (!rows.has(key)) throw c.fail('note not found', 'ENOENT');
    rows.delete(key);
    return { removed: true, id: key };
  }

  return { list, get, upsert, remove, size: () => rows.size };
}

module.exports = { migrate, createStore, clone, TABLES };
