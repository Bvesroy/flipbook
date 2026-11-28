/* ============================================================================
   Feature 48 — Advanced bookmarks: persistence.

   All tables are new, prefixed `b5_`, and created with CREATE ... IF NOT
   EXISTS only. The legacy `bookmarks`, `reading_history` and `notes` tables
   are never written to by this module; the only legacy access is a read-only
   SELECT in listLegacyRows(), used by the bridge op.

   The handle is injected. Anything exposing better-sqlite3's prepare/run/
   get/all/exec surface works, including Node's built-in node:sqlite
   DatabaseSync (used by the tests so they run under plain `node --test`).
   ========================================================================== */
'use strict';

const { now: contractNow, fail } = require('../contract');

const DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS b5_bookmark_folder (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
     parent_id INTEGER REFERENCES b5_bookmark_folder(id) ON DELETE SET NULL,
     name TEXT NOT NULL,
     color TEXT,
     org_kind TEXT NOT NULL DEFAULT 'subject',
     org_id TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS b5_bookmark (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
     folder_id INTEGER REFERENCES b5_bookmark_folder(id) ON DELETE SET NULL,
     name TEXT NOT NULL,
     kind TEXT NOT NULL DEFAULT 'page',
     color TEXT,
     page INTEGER,
     chapter TEXT,
     section TEXT,
     quote TEXT,
     rect_json TEXT NOT NULL DEFAULT '{}',
     note TEXT,
     tags_json TEXT NOT NULL DEFAULT '[]',
     org_kind TEXT NOT NULL DEFAULT 'subject',
     org_id TEXT,
     legacy_bookmark_id INTEGER,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS b5_bookmark_visit (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
     bookmark_id INTEGER REFERENCES b5_bookmark(id) ON DELETE SET NULL,
     page INTEGER NOT NULL,
     visited_at TEXT NOT NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS b5_bookmark_position (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
     page INTEGER NOT NULL,
     chapter TEXT,
     section TEXT,
     bookmark_id INTEGER REFERENCES b5_bookmark(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT,
     UNIQUE (book_id)
   )`,
  `CREATE TABLE IF NOT EXISTS b5_bookmark_link (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     from_id INTEGER NOT NULL REFERENCES b5_bookmark(id) ON DELETE CASCADE,
     to_id INTEGER NOT NULL REFERENCES b5_bookmark(id) ON DELETE CASCADE,
     label TEXT,
     created_at TEXT NOT NULL DEFAULT (datetime('now')),
     updated_at TEXT,
     UNIQUE (from_id, to_id)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_b5_bookmark_book ON b5_bookmark(book_id)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_bookmark_folder ON b5_bookmark(folder_id)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_bookmark_kind ON b5_bookmark(kind)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_bookmark_org ON b5_bookmark(org_kind, org_id)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_bookmark_legacy ON b5_bookmark(legacy_bookmark_id)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_folder_parent ON b5_bookmark_folder(parent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_visit_book ON b5_bookmark_visit(book_id, visited_at)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_visit_bookmark ON b5_bookmark_visit(bookmark_id)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_link_from ON b5_bookmark_link(from_id)`,
  `CREATE INDEX IF NOT EXISTS idx_b5_link_to ON b5_bookmark_link(to_id)`
]);

function migrate(db) {
  if (!db || typeof db.exec !== 'function') throw fail('a database handle is required', 'EINVAL');
  for (const statement of DDL) db.exec(statement);
  return { tables: 5, indexes: 10, version: 1 };
}

function nz(value) {
  return value === undefined ? null : value;
}

function plain(row) {
  return row ? Object.assign({}, row) : null;
}

function bind(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array)) {
    return JSON.stringify(value);
  }
  return nz(value);
}

function all(db, sql, params) {
  return db.prepare(sql).all(...(params || []).map(bind)).map(plain);
}

function one(db, sql, params) {
  return plain(db.prepare(sql).get(...(params || []).map(bind)) || null);
}

function run(db, sql, params) {
  return db.prepare(sql).run(...(params || []).map(bind));
}

function createBookmarkStore({ db, now = contractNow, log = null } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw fail('a database handle is required', 'EINVAL');
  }
  const stamp = () => (typeof now === 'function' ? now() : contractNow());

  function insertBookmark(rec) {
    const at = stamp();
    const info = run(db, `INSERT INTO b5_bookmark
      (book_id, folder_id, name, kind, color, page, chapter, section, quote,
       rect_json, note, tags_json, org_kind, org_id, legacy_bookmark_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      rec.bookId, rec.folderId, rec.name, rec.kind, rec.color, rec.page, rec.chapter,
      rec.section, rec.quote, rec.rect || {}, rec.note, rec.tags || [], rec.orgKind,
      rec.orgId, rec.legacyBookmarkId, at, at
    ]);
    return Number(info.lastInsertRowid);
  }

  function updateBookmark(id, rec) {
    const current = one(db, 'SELECT * FROM b5_bookmark WHERE id = ?', [id]);
    if (!current) return null;
    const merged = Object.assign({}, current, {
      book_id: rec.bookId === undefined ? current.book_id : rec.bookId,
      folder_id: rec.folderId === undefined ? current.folder_id : rec.folderId,
      name: rec.name === undefined ? current.name : rec.name,
      kind: rec.kind === undefined ? current.kind : rec.kind,
      color: rec.color === undefined ? current.color : rec.color,
      page: rec.page === undefined ? current.page : rec.page,
      chapter: rec.chapter === undefined ? current.chapter : rec.chapter,
      section: rec.section === undefined ? current.section : rec.section,
      quote: rec.quote === undefined ? current.quote : rec.quote,
      rect_json: rec.rect === undefined ? current.rect_json : (rec.rect || {}),
      note: rec.note === undefined ? current.note : rec.note,
      tags_json: rec.tags === undefined ? current.tags_json : (rec.tags || []),
      org_kind: rec.orgKind === undefined ? current.org_kind : rec.orgKind,
      org_id: rec.orgId === undefined ? current.org_id : rec.orgId,
      legacy_bookmark_id: rec.legacyBookmarkId === undefined ? current.legacy_bookmark_id : rec.legacyBookmarkId,
      updated_at: stamp()
    });
    run(db, `UPDATE b5_bookmark SET
      book_id=?, folder_id=?, name=?, kind=?, color=?, page=?, chapter=?, section=?,
      quote=?, rect_json=?, note=?, tags_json=?, org_kind=?, org_id=?,
      legacy_bookmark_id=?, updated_at=? WHERE id=?`, [
      merged.book_id, merged.folder_id, merged.name, merged.kind, merged.color, merged.page,
      merged.chapter, merged.section, merged.quote, merged.rect_json, merged.note,
      merged.tags_json, merged.org_kind, merged.org_id, merged.legacy_bookmark_id,
      merged.updated_at, id
    ]);
    return getBookmark(id);
  }

  function getBookmark(id) {
    return one(db, 'SELECT * FROM b5_bookmark WHERE id = ?', [id]);
  }

  function deleteBookmark(id) {
    run(db, 'DELETE FROM b5_bookmark_link WHERE from_id = ? OR to_id = ?', [id, id]);
    run(db, 'UPDATE b5_bookmark_visit SET bookmark_id = NULL WHERE bookmark_id = ?', [id]);
    run(db, 'UPDATE b5_bookmark_position SET bookmark_id = NULL WHERE bookmark_id = ?', [id]);
    return run(db, 'DELETE FROM b5_bookmark WHERE id = ?', [id]).changes;
  }

  function listBookmarkRows(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.bookmarkId != null) { clauses.push('id = ?'); params.push(filters.bookmarkId); }
    if (filters.bookId != null) { clauses.push('book_id = ?'); params.push(filters.bookId); }
    if (filters.kind) { clauses.push('kind = ?'); params.push(filters.kind); }
    if (filters.orgKind) { clauses.push('org_kind = ?'); params.push(filters.orgKind); }
    if (filters.orgId) { clauses.push('org_id = ?'); params.push(filters.orgId); }
    if (Array.isArray(filters.folderIds)) {
      if (!filters.folderIds.length) return [];
      clauses.push(`folder_id IN (${filters.folderIds.map(() => '?').join(', ')})`);
      params.push(...filters.folderIds);
    } else if (filters.folderId != null) {
      clauses.push('folder_id = ?'); params.push(filters.folderId);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return all(db, `SELECT * FROM b5_bookmark${where} ORDER BY id ASC`, params);
  }

  function insertFolder(rec) {
    const at = stamp();
    const info = run(db, `INSERT INTO b5_bookmark_folder
      (book_id, parent_id, name, color, org_kind, org_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [
      rec.bookId, rec.parentId, rec.name, rec.color, rec.orgKind, rec.orgId, at, at
    ]);
    return Number(info.lastInsertRowid);
  }

  function updateFolder(id, rec) {
    const current = one(db, 'SELECT * FROM b5_bookmark_folder WHERE id = ?', [id]);
    if (!current) return null;
    run(db, `UPDATE b5_bookmark_folder SET book_id=?, parent_id=?, name=?, color=?,
      org_kind=?, org_id=?, updated_at=? WHERE id=?`, [
      rec.bookId === undefined ? current.book_id : rec.bookId,
      rec.parentId === undefined ? current.parent_id : rec.parentId,
      rec.name === undefined ? current.name : rec.name,
      rec.color === undefined ? current.color : rec.color,
      rec.orgKind === undefined ? current.org_kind : rec.orgKind,
      rec.orgId === undefined ? current.org_id : rec.orgId,
      stamp(), id
    ]);
    return getFolder(id);
  }

  function getFolder(id) {
    return one(db, 'SELECT * FROM b5_bookmark_folder WHERE id = ?', [id]);
  }

  function listFolderRows(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.bookId != null) { clauses.push('book_id = ?'); params.push(filters.bookId); }
    if (filters.parentId != null) { clauses.push('parent_id = ?'); params.push(filters.parentId); }
    if (filters.orgKind) { clauses.push('org_kind = ?'); params.push(filters.orgKind); }
    if (filters.orgId) { clauses.push('org_id = ?'); params.push(filters.orgId); }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    return all(db, `SELECT * FROM b5_bookmark_folder${where} ORDER BY id ASC`, params);
  }

  function deleteFolder(id) {
    return run(db, 'DELETE FROM b5_bookmark_folder WHERE id = ?', [id]).changes;
  }

  function clearBookmarkFolder(folderId) {
    run(db, 'UPDATE b5_bookmark SET folder_id = NULL, updated_at = ? WHERE folder_id = ?', [stamp(), folderId]);
  }

  function reparentChildren(parentId, newParentId) {
    run(db, 'UPDATE b5_bookmark_folder SET parent_id = ?, updated_at = ? WHERE parent_id = ?', [newParentId, stamp(), parentId]);
  }

  function insertVisit(rec) {
    const at = stamp();
    const info = run(db, `INSERT INTO b5_bookmark_visit
      (book_id, bookmark_id, page, visited_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`, [
      rec.bookId, rec.bookmarkId, rec.page, rec.visitedAt || at, at, at
    ]);
    return Number(info.lastInsertRowid);
  }

  function listVisitRows(filters = {}) {
    const clauses = [];
    const params = [];
    if (filters.bookId != null) { clauses.push('book_id = ?'); params.push(filters.bookId); }
    if (filters.bookmarkId != null) { clauses.push('bookmark_id = ?'); params.push(filters.bookmarkId); }
    if (filters.since) { clauses.push('visited_at >= ?'); params.push(filters.since); }
    const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
    const limit = filters.limit == null ? 500 : Number(filters.limit);
    return all(db, `SELECT * FROM b5_bookmark_visit${where} ORDER BY visited_at DESC, id DESC LIMIT ?`, [...params, limit]);
  }

  function getPositionRow(bookId) {
    return one(db, 'SELECT * FROM b5_bookmark_position WHERE book_id = ?', [bookId]);
  }

  function setPositionRow(rec) {
    const current = getPositionRow(rec.bookId);
    const at = stamp();
    if (current) {
      run(db, `UPDATE b5_bookmark_position SET page=?, chapter=?, section=?, bookmark_id=?, updated_at=? WHERE id=?`, [
        rec.page, rec.chapter, rec.section, rec.bookmarkId, at, current.id
      ]);
      return getPositionRow(rec.bookId);
    }
    const info = run(db, `INSERT INTO b5_bookmark_position
      (book_id, page, chapter, section, bookmark_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [
      rec.bookId, rec.page, rec.chapter, rec.section, rec.bookmarkId, at, at
    ]);
    return one(db, 'SELECT * FROM b5_bookmark_position WHERE id = ?', [Number(info.lastInsertRowid)]);
  }

  function getLinkRow(fromId, toId) {
    return one(db, 'SELECT * FROM b5_bookmark_link WHERE from_id = ? AND to_id = ?', [fromId, toId]);
  }

  function insertLinkRow(rec) {
    const existing = getLinkRow(rec.fromId, rec.toId);
    if (existing) {
      if (rec.label && rec.label !== existing.label) {
        run(db, 'UPDATE b5_bookmark_link SET label = ?, updated_at = ? WHERE id = ?', [rec.label, stamp(), existing.id]);
      }
      return getLinkRow(rec.fromId, rec.toId);
    }
    const at = stamp();
    const info = run(db, `INSERT INTO b5_bookmark_link
      (from_id, to_id, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`, [
      rec.fromId, rec.toId, rec.label, at, at
    ]);
    return one(db, 'SELECT * FROM b5_bookmark_link WHERE id = ?', [Number(info.lastInsertRowid)]);
  }

  function getLinkById(id) {
    return one(db, 'SELECT * FROM b5_bookmark_link WHERE id = ?', [id]);
  }

  function listLinkRows(filters = {}) {
    if (filters.bookmarkId != null) {
      return all(db, `SELECT * FROM b5_bookmark_link
        WHERE from_id = ? OR to_id = ? ORDER BY id ASC`, [filters.bookmarkId, filters.bookmarkId]);
    }
    if (filters.fromId != null && filters.toId != null) {
      return all(db, 'SELECT * FROM b5_bookmark_link WHERE from_id = ? AND to_id = ?', [filters.fromId, filters.toId]);
    }
    if (filters.fromId != null) {
      return all(db, 'SELECT * FROM b5_bookmark_link WHERE from_id = ? ORDER BY id ASC', [filters.fromId]);
    }
    if (filters.toId != null) {
      return all(db, 'SELECT * FROM b5_bookmark_link WHERE to_id = ? ORDER BY id ASC', [filters.toId]);
    }
    return all(db, 'SELECT * FROM b5_bookmark_link ORDER BY id ASC', []);
  }

  function deleteLinkById(id) {
    return run(db, 'DELETE FROM b5_bookmark_link WHERE id = ?', [id]).changes;
  }

  /** READ ONLY. The legacy table is owned by main/store.js and never modified. */
  function listLegacyRows(filters = {}) {
    try {
      const exists = one(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bookmarks'");
      if (!exists) return [];
      if (filters.bookId != null) {
        return all(db, 'SELECT * FROM bookmarks WHERE book_id = ? ORDER BY page ASC, id ASC', [filters.bookId]);
      }
      return all(db, 'SELECT * FROM bookmarks ORDER BY id ASC', []);
    } catch (err) {
      if (log && typeof log === 'function') log(`legacy bookmark bridge failed: ${err && err.message}`);
      return [];
    }
  }

  return {
    migrate: () => migrate(db),
    insertBookmark,
    updateBookmark,
    getBookmark,
    deleteBookmark,
    listBookmarkRows,
    insertFolder,
    updateFolder,
    getFolder,
    listFolderRows,
    deleteFolder,
    clearBookmarkFolder,
    reparentChildren,
    insertVisit,
    listVisitRows,
    getPositionRow,
    setPositionRow,
    getLinkRow,
    insertLinkRow,
    getLinkById,
    listLinkRows,
    deleteLinkById,
    listLegacyRows
  };
}

module.exports = { DDL, migrate, createBookmarkStore };
