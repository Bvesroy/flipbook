const Database = require('better-sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  author TEXT,
  path TEXT NOT NULL,
  cover_path TEXT,
  page_count INTEGER,
  size_bytes INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_opened_at TEXT,
  last_page INTEGER,
  folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
  format TEXT NOT NULL DEFAULT 'pdf',
  paginated_path TEXT,
  paginated_at TEXT,
  series_index REAL,
  publisher TEXT,
  published_at TEXT,
  description TEXT,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  genre TEXT,
  source TEXT NOT NULL DEFAULT 'local',
  remote_url TEXT,
  remote_id TEXT,
  remote_provider TEXT,
  remote_etag TEXT,
  origin TEXT NOT NULL DEFAULT 'local',
  storage_status TEXT NOT NULL DEFAULT 'unknown',
  storage_checked_at TEXT,
  offline_copy_path TEXT,
  offline_copy_at TEXT,
  offline_copy_bytes INTEGER,
  offline_validator TEXT,
  offline_state TEXT NOT NULL DEFAULT 'none',
  offline_error TEXT
);
CREATE TABLE IF NOT EXISTS book_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  path TEXT NOT NULL,
  size_bytes INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (book_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_assets_book ON book_assets(book_id);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'collection',
  path TEXT,
  bookmark TEXT,
  provider TEXT,
  remote_id TEXT,
  added_at TEXT,
  last_opened_at TEXT
);
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS book_tags (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, tag_id)
);
CREATE TABLE IF NOT EXISTS bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  type TEXT NOT NULL,
  data_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS reading_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  session_started_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS library_state (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE INDEX IF NOT EXISTS idx_books_folder ON books(folder_id);
CREATE INDEX IF NOT EXISTS idx_books_recent ON books(last_opened_at);
CREATE INDEX IF NOT EXISTS idx_history_book ON reading_history(book_id, recorded_at DESC);
`;

const COLUMN_MAP = {
  title: 'title',
  author: 'author',
  path: 'path',
  cover_path: 'cover_path',
  coverPath: 'cover_path',
  page_count: 'page_count',
  pageCount: 'page_count',
  size_bytes: 'size_bytes',
  sizeBytes: 'size_bytes',
  last_opened_at: 'last_opened_at',
  last_page: 'last_page',
  folder_id: 'folder_id',
  folderId: 'folder_id',
  format: 'format',
  paginatedPath: 'paginated_path',
  paginatedAt: 'paginated_at',
  seriesIndex: 'series_index',
  isFavorite: 'is_favorite',
  source: 'source',
  remoteUrl: 'remote_url',
  remoteId: 'remote_id',
  remoteProvider: 'remote_provider',
  remoteEtag: 'remote_etag',
  publisher: 'publisher',
  publishedAt: 'published_at',
  description: 'description',
  genre: 'genre',
  origin: 'origin',
  storageStatus: 'storage_status',
  storageCheckedAt: 'storage_checked_at',
  offlineCopyPath: 'offline_copy_path',
  offlineCopyAt: 'offline_copy_at',
  offlineCopyBytes: 'offline_copy_bytes',
  offlineValidator: 'offline_validator',
  offlineState: 'offline_state',
  // Why the last offline download stopped (network, disk, integrity). Additive
  // to the storage contract: it is what lets a failed download still read as
  // "Download failed" after a restart, instead of silently reverting.
  offlineError: 'offline_error'
};

const SORTS = {
  title: 'ORDER BY title COLLATE NOCASE ASC',
  created_at: 'ORDER BY created_at DESC',
  size_bytes: 'ORDER BY size_bytes DESC',
  last_opened_at: "ORDER BY (last_opened_at IS NULL), last_opened_at DESC, title COLLATE NOCASE ASC",
  author: "ORDER BY (author IS NULL OR author = ''), author COLLATE NOCASE ASC, title COLLATE NOCASE ASC",
  page_count: 'ORDER BY page_count DESC'
};

function migrate(db) {
  const hasBooks = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'books'").all().length > 0;
  if (!hasBooks) return;
  const cols = db.prepare('PRAGMA table_info(books)').all().map((c) => c.name);
  const addIfMissing = (name, type) => {
    if (!cols.includes(name)) db.exec(`ALTER TABLE books ADD COLUMN ${name} ${type}`);
  };
  addIfMissing('author', 'TEXT');
  addIfMissing('cover_path', 'TEXT');
  addIfMissing('size_bytes', 'INTEGER');
  addIfMissing('last_opened_at', 'TEXT');
  addIfMissing('last_page', 'INTEGER');
  addIfMissing('folder_id', 'INTEGER REFERENCES folders(id) ON DELETE SET NULL');
  addIfMissing('paginated_path', 'TEXT');
  addIfMissing('paginated_at', 'TEXT');
  addIfMissing('series_index', 'REAL');
  addIfMissing('publisher', 'TEXT');
  addIfMissing('published_at', 'TEXT');
  addIfMissing('description', 'TEXT');
  addIfMissing('genre', 'TEXT');
  addIfMissing('is_favorite', 'INTEGER NOT NULL DEFAULT 0');
  // Cloud-streamed books: `source` is 'local' or 'remote'. Remote rows keep a
  // share URL instead of a file on disk and are never materialised locally.
  addIfMissing('source', "TEXT NOT NULL DEFAULT 'local'");
  addIfMissing('remote_url', 'TEXT');
  addIfMissing('remote_id', 'TEXT');
  addIfMissing('remote_provider', 'TEXT');
  addIfMissing('remote_etag', 'TEXT');
  // Storage model (docs/flipbook-feature-contract.md): `origin` is where the
  // canonical bytes live; the offline_* columns describe a cached copy of a
  // remote book. Existing remote rows become origin='remote'; everything else
  // stays a managed local file.
  addIfMissing('origin', "TEXT NOT NULL DEFAULT 'local'");
  addIfMissing('storage_status', "TEXT NOT NULL DEFAULT 'unknown'");
  addIfMissing('storage_checked_at', 'TEXT');
  addIfMissing('offline_copy_path', 'TEXT');
  addIfMissing('offline_copy_at', 'TEXT');
  addIfMissing('offline_copy_bytes', 'INTEGER');
  addIfMissing('offline_validator', 'TEXT');
  addIfMissing('offline_state', "TEXT NOT NULL DEFAULT 'none'");
  addIfMissing('offline_error', 'TEXT');
  db.exec("UPDATE books SET origin = 'remote' WHERE source = 'remote' AND origin != 'remote'");

  // Folders gained a real directory identity: kind, absolute path, the
  // security-scoped bookmark needed to reopen it across launches, and the
  // provider id for cloud folders. Rows created before this change are
  // collections (a named group of books) and keep behaving exactly as before,
  // because every new column stays null and `kind` defaults to 'collection'.
  const hasFolders = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'folders'").all().length > 0;
  if (hasFolders) {
    const fcols = db.prepare('PRAGMA table_info(folders)').all().map((c) => c.name);
    const addFolderIfMissing = (name, type) => {
      if (!fcols.includes(name)) db.exec(`ALTER TABLE folders ADD COLUMN ${name} ${type}`);
    };
    addFolderIfMissing('kind', "TEXT NOT NULL DEFAULT 'collection'");
    addFolderIfMissing('path', 'TEXT');
    addFolderIfMissing('bookmark', 'TEXT');
    addFolderIfMissing('provider', 'TEXT');
    addFolderIfMissing('remote_id', 'TEXT');
    addFolderIfMissing('added_at', 'TEXT');
    addFolderIfMissing('last_opened_at', 'TEXT');
  }
}

function createStore(dbPath) {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  db.exec(SCHEMA);

  const insertBook = db.prepare(`
    INSERT INTO books (title, author, path, cover_path, page_count, size_bytes, folder_id, format, paginated_path, paginated_at, series_index)
    VALUES (@title, @author, @path, @coverPath, @pageCount, @sizeBytes, @folderId, @format, @paginatedPath, @paginatedAt, @seriesIndex)
  `);
  const selectBook = db.prepare('SELECT * FROM books WHERE id = ?');
  const deleteBook = db.prepare('DELETE FROM books WHERE id = ?');
  const insertFolder = db.prepare('INSERT INTO folders (name, parent_id) VALUES (?, ?)');
  const selectFolders = db.prepare('SELECT * FROM folders ORDER BY name COLLATE NOCASE ASC');
  const selectRecent = db.prepare(`
    SELECT * FROM books
    WHERE last_opened_at IS NOT NULL
    ORDER BY last_opened_at DESC
    LIMIT ?
  `);
  const updateProgress = db.prepare('UPDATE books SET last_opened_at = ?, last_page = ? WHERE id = ?');
  const insertBookmark = db.prepare('INSERT INTO bookmarks (book_id, page, label) VALUES (?, ?, ?)');
  const selectBookmarks = db.prepare('SELECT * FROM bookmarks WHERE book_id = ? ORDER BY page ASC, id ASC');
  const deleteBookmark = db.prepare('DELETE FROM bookmarks WHERE id = ?');
  const insertNote = db.prepare('INSERT INTO notes (book_id, page, content) VALUES (?, ?, ?)');
  const selectNotes = db.prepare('SELECT * FROM notes WHERE book_id = ? ORDER BY created_at DESC, id DESC');
  const selectTagByName = db.prepare('SELECT id FROM tags WHERE name = ?');
  const insertTag = db.prepare('INSERT INTO tags (name) VALUES (?)');
  const insertBookTag = db.prepare('INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)');
  const selectBookTags = db.prepare('SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ? ORDER BY t.name COLLATE NOCASE');
  const insertHistory = db.prepare('INSERT INTO reading_history (book_id, page, session_started_at) VALUES (?, ?, ?)');  const selectHistory = db.prepare(`
    SELECT * FROM reading_history
    WHERE book_id = ?
    ORDER BY recorded_at DESC, id DESC
    LIMIT ?
  `);
  const selectHistoryLatest = db.prepare(`
    SELECT * FROM reading_history WHERE book_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1
  `);

  // Collections reuse the existing folders table, so nothing in the shape of the
  // user's data changes: a collection is a named group of books, as before.
  const selectCollectionCounts = db.prepare(`
    SELECT folder_id, COUNT(*) AS count FROM books WHERE folder_id IS NOT NULL GROUP BY folder_id
  `);
  const selectInProgress = db.prepare(`
    SELECT * FROM books
    WHERE last_opened_at IS NOT NULL
      AND (last_page IS NULL OR page_count IS NULL OR last_page < page_count)
    ORDER BY last_opened_at DESC
    LIMIT ?
  `);
  const selectFavorites = db.prepare(`
    SELECT * FROM books WHERE is_favorite = 1 ORDER BY title COLLATE NOCASE ASC
  `);
  const selectAllBySort = db.prepare('SELECT * FROM books');

  return {
    addBook({ title, author = null, path, coverPath = null, pageCount = null, sizeBytes = null, folderId = null, format = 'pdf', seriesIndex = null, paginatedPath = null, paginatedAt = null }) {
      const info = insertBook.run({ title, author, path, coverPath, pageCount, sizeBytes, folderId, format, paginatedPath, paginatedAt, seriesIndex });
      return Number(info.lastInsertRowid);
    },

    listBooks({ folderId, sort } = {}) {
      const orderBy = SORTS[sort] || SORTS.created_at;
      const sql = folderId == null
        ? `SELECT * FROM books ${orderBy}`
        : `SELECT * FROM books WHERE folder_id = ? ${orderBy}`;
      const stmt = db.prepare(sql);
      return folderId == null ? stmt.all() : stmt.all(folderId);
    },

    getBook(id) {
      return selectBook.get(id);
    },

    updateBook(id, patch) {
      const cols = [];
      const params = {};
      for (const [key, value] of Object.entries(patch)) {
        const col = COLUMN_MAP[key];
        if (col) {
          cols.push(`${col} = @${col}`);
          params[col] = value;
        }
      }
      if (cols.length === 0) return undefined;
      params.id = id;
      db.prepare(`UPDATE books SET ${cols.join(', ')} WHERE id = @id`).run(params);
      return selectBook.get(id);
    },

    /** Flip the favorite flag and report the value it now holds. */
    toggleFavorite(id) {
      const row = selectBook.get(id);
      if (!row) return false;
      const next = row.is_favorite ? 0 : 1;
      db.prepare('UPDATE books SET is_favorite = ? WHERE id = ?').run(next, id);
      return next === 1;
    },

    removeBook(id) {
      return deleteBook.run(id).changes > 0;
    },

    /**
     * Clear everything that hung off a book row.
     *
     * The foreign keys declare ON DELETE CASCADE, but a database file written
     * by an older build may predate them, and a stray bookmark or reading
     * session would then outlive its book. Removing the dependants explicitly
     * makes the promise independent of how the file was created.
     */
    forgetBookRelations(id) {
      const tables = ['book_tags', 'bookmarks', 'notes', 'annotations', 'reading_history'];
      const run = db.transaction((bookId) => {
        for (const t of tables) db.prepare(`DELETE FROM ${t} WHERE book_id = ?`).run(bookId);
      });
      run(id);
    },

    // ---------- small key/value store ----------
    // Used for facts about the library that are not about a single column, such
    // as where the offline copy of a streamed book was cached.
    setState(key, value) {
      if (value == null || value === '') {
        db.prepare('DELETE FROM library_state WHERE key = ?').run(String(key));
        return null;
      }
      db.prepare(
        'INSERT INTO library_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(String(key), String(value));
      return String(value);
    },

    getState(key) {
      const row = db.prepare('SELECT value FROM library_state WHERE key = ?').get(String(key));
      return row ? row.value : null;
    },

    /** Every key starting with a prefix, as a plain object. */
    statePrefix(prefix) {
      const rows = db.prepare("SELECT key, value FROM library_state WHERE key LIKE ? ESCAPE '\\'").all(
        String(prefix).replace(/[%_]/g, (m) => '\\' + m) + '%'
      );
      return Object.fromEntries(rows.map((r) => [r.key, r.value]));
    },

    listFolders() {
      return selectFolders.all();
    },

    getRecent(limit = 10) {
      return selectRecent.all(limit);
    },

    saveProgress(id, page) {
      return updateProgress.run(new Date().toISOString(), page, id).changes > 0;
    },

    /**
     * Record a reading position in the history log.
     * Skips the write when the page is unchanged from the newest entry, so the
     * log captures movement through the book rather than every save tick.
     */
    recordReading(bookId, page, sessionStartedAt = new Date().toISOString()) {
      const latest = selectHistoryLatest.get(bookId);
      if (latest && latest.page === page && latest.session_started_at === sessionStartedAt) return null;
      const info = insertHistory.run(bookId, page, sessionStartedAt);
      return Number(info.lastInsertRowid);
    },

    listReadingHistory(bookId, limit = 100) {
      return selectHistory.all(bookId, limit);
    },

    latestReading(bookId) {
      return selectHistoryLatest.get(bookId);
    },

    /**
     * Reconstruct a resume point: the most recent logged page for the book.
     * Falls back to books.last_page, then page 1.
     */
    resumePoint(bookId) {
      const latest = selectHistoryLatest.get(bookId);
      if (latest) return { page: latest.page, from: 'history', recordedAt: latest.recorded_at };
      const row = selectBook.get(bookId);
      if (row && row.last_page) return { page: row.last_page, from: 'last_page', recordedAt: row.last_opened_at };
      return { page: 1, from: 'default', recordedAt: null };
    },

    addBookmark(bookId, page, label = null) {
      return Number(insertBookmark.run(bookId, page, label).lastInsertRowid);
    },

    listBookmarks(bookId) {
      return selectBookmarks.all(bookId);
    },

    removeBookmark(id) {
      return deleteBookmark.run(id).changes > 0;
    },

    addNote(bookId, page = null, content) {
      return Number(insertNote.run(bookId, page, content).lastInsertRowid);
    },

    listNotes(bookId) {
      return selectNotes.all(bookId);
    },

    ensureTag(name) {
      const row = selectTagByName.get(name);
      if (row) return row.id;
      return Number(insertTag.run(name).lastInsertRowid);
    },

    tagBook(bookId, tagId) {
      return insertBookTag.run(bookId, tagId).changes > 0;
    },

    listBookTags(bookId) {
      return selectBookTags.all(bookId).map((r) => r.name);
    },

    // ---------- collections ----------
    addFolder(name, parentId = null) {
      const info = insertFolder.run(name, parentId);
      return Number(info.lastInsertRowid);
    },

    /**
     * Register a real directory as a browseable folder.
     *
     * A folder is stored once per absolute path (or per cloud folder id) so
     * adding the same directory twice focuses the existing entry instead of
     * creating a duplicate. Re-adding also refreshes the bookmark, which is
     * what keeps access alive when macOS rotates it.
     */
    addFolderLink({ name, path, bookmark = null, provider = null, remoteId = null, kind = 'local', parentId = null }) {
      const cleanName = String(name || '').trim() || 'Folder';
      const existing = provider
        ? db.prepare('SELECT * FROM folders WHERE provider = ? AND remote_id = ?').get(provider, remoteId)
        : db.prepare('SELECT * FROM folders WHERE kind = ? AND path = ?').get(kind, path);
      if (existing) {
        db.prepare('UPDATE folders SET bookmark = COALESCE(?, bookmark), name = ? WHERE id = ?')
          .run(bookmark, cleanName, existing.id);
        return { id: existing.id, created: false };
      }
      const info = db.prepare(`
        INSERT INTO folders (name, parent_id, kind, path, bookmark, provider, remote_id, added_at)
        VALUES (@name, @parentId, @kind, @path, @bookmark, @provider, @remoteId, @addedAt)
      `).run({
        name: cleanName,
        parentId,
        kind,
        path: path || null,
        bookmark: bookmark || null,
        provider: provider || null,
        remoteId: remoteId || null,
        addedAt: new Date().toISOString()
      });
      return { id: Number(info.lastInsertRowid), created: true };
    },

    getFolder(id) {
      return db.prepare('SELECT * FROM folders WHERE id = ?').get(id);
    },

    /** Root-level folders only: those with no parent to climb to. */
    listRootFolders() {
      return db.prepare("SELECT * FROM folders WHERE parent_id IS NULL ORDER BY name COLLATE NOCASE ASC").all();
    },

    listChildFolders(parentId) {
      if (parentId == null) return this.listRootFolders();
      return db.prepare('SELECT * FROM folders WHERE parent_id = ? ORDER BY name COLLATE NOCASE ASC').all(parentId);
    },

    updateFolder(id, patch) {
      const allowed = { name: 'name', path: 'path', bookmark: 'bookmark', provider: 'provider', remote_id: 'remote_id', kind: 'kind', parent_id: 'parent_id' };
      const cols = [];
      const params = { id };
      for (const [k, v] of Object.entries(patch || {})) {
        if (allowed[k]) {
          cols.push(`${allowed[k]} = @${allowed[k]}`);
          params[allowed[k]] = v;
        }
      }
      if (!cols.length) return this.getFolder(id);
      db.prepare(`UPDATE folders SET ${cols.join(', ')} WHERE id = @id`).run(params);
      return this.getFolder(id);
    },

    touchFolder(id) {
      db.prepare('UPDATE folders SET last_opened_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    },

    /**
     * The chain from the root folder down to `id`, inclusive.
     * Used for breadcrumbs; guarded against a parent cycle so a corrupt row can
     * never hang the renderer.
     */
    folderTrail(id) {
      const trail = [];
      const seen = new Set();
      let cur = id == null ? null : this.getFolder(id);
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        trail.unshift(cur);
        cur = cur.parent_id == null ? null : this.getFolder(cur.parent_id);
      }
      return trail;
    },

    renameFolder(id, name) {
      return db.prepare('UPDATE folders SET name = ? WHERE id = ?').run(name, id).changes > 0;
    },

    deleteFolder(id) {
      // Books survive; they simply stop belonging to the collection.
      db.prepare('UPDATE books SET folder_id = NULL WHERE folder_id = ?').run(id);
      return db.prepare('DELETE FROM folders WHERE id = ?').run(id).changes > 0;
    },

    listFoldersWithCounts() {
      const counts = new Map(selectCollectionCounts.all().map((r) => [r.folder_id, r.count]));
      return selectFolders.all().map((f) => ({ ...f, count: counts.get(f.id) || 0 }));
    },

    setBookFolders(bookId, folderId) {
      return db.prepare('UPDATE books SET folder_id = ? WHERE id = ?').run(folderId, bookId).changes > 0;
    },

    // ---------- home / browsing ----------
    listInProgress(limit = 12) {
      return selectInProgress.all(limit);
    },

    listFavorites() {
      return selectFavorites.all();
    },

    listAll({ sort = 'created_at' } = {}) {
      const orderBy = SORTS[sort] || SORTS.created_at;
      return db.prepare(`SELECT * FROM books ${orderBy}`).all();
    },

    /**
     * Full-library search across the fields a person would actually type:
     * title, author, publisher, genre, description and the stored file name.
     */
    search(query = '', { limit = 200 } = {}) {
      const q = String(query || '').trim();
      if (!q) return db.prepare('SELECT * FROM books ORDER BY title COLLATE NOCASE').all();
      const like = `%${q.replace(/[%_]/g, (m) => '\\' + m)}%`;
      return db.prepare(`
        SELECT * FROM books
        WHERE title LIKE @like ESCAPE '\\'
           OR IFNULL(author, '') LIKE @like ESCAPE '\\'
           OR IFNULL(publisher, '') LIKE @like ESCAPE '\\'
           OR IFNULL(genre, '') LIKE @like ESCAPE '\\'
           OR IFNULL(description, '') LIKE @like ESCAPE '\\'
           OR path LIKE @like ESCAPE '\\'
        ORDER BY
          CASE WHEN title LIKE @like ESCAPE '\\' THEN 0 ELSE 1 END,
          title COLLATE NOCASE
        LIMIT @limit
      `).all({ like, limit });
    },

    /** Progress through a book, 0..1, from the resume point or last page. */
    progressFor(row) {
      const total = row.page_count || 0;
      if (!total) return 0;
      const latest = selectHistoryLatest.get(row.id);
      const page = latest ? latest.page : row.last_page;
      if (!page) return 0;
      return Math.max(0, Math.min(1, page / total));
    },

    totals() {
      const r = db.prepare(`
        SELECT COUNT(*) AS books, IFNULL(SUM(size_bytes), 0) AS bytes, IFNULL(SUM(page_count), 0) AS pages
        FROM books
      `).get();
      return r;
    }
  };
}

module.exports = { createStore };
