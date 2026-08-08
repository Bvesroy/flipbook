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
  format TEXT NOT NULL DEFAULT 'pdf'
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE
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
CREATE INDEX IF NOT EXISTS idx_books_folder ON books(folder_id);
CREATE INDEX IF NOT EXISTS idx_books_recent ON books(last_opened_at);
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
  format: 'format'
};

const SORTS = {
  title: 'ORDER BY title COLLATE NOCASE ASC',
  created_at: 'ORDER BY created_at DESC',
  size_bytes: 'ORDER BY size_bytes DESC'
};

function createStore(dbPath) {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);

  const insertBook = db.prepare(`
    INSERT INTO books (title, author, path, cover_path, page_count, size_bytes, folder_id, format)
    VALUES (@title, @author, @path, @coverPath, @pageCount, @sizeBytes, @folderId, @format)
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

  return {
    addBook({ title, author = null, path, coverPath = null, pageCount = null, sizeBytes = null, folderId = null, format = 'pdf' }) {
      const info = insertBook.run({ title, author, path, coverPath, pageCount, sizeBytes, folderId, format });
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

    removeBook(id) {
      return deleteBook.run(id).changes > 0;
    },

    addFolder(name, parentId = null) {
      const info = insertFolder.run(name, parentId);
      return Number(info.lastInsertRowid);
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
    }
  };
}

module.exports = { createStore };
