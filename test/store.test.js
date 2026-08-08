// test/store.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const Database = require('better-sqlite3');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');

test('add and list books', () => {
  const store = createStore(':memory:');
  store.addBook({ title: 'A', path: '/a.pdf', coverPath: '/a.png', pageCount: 3, sizeBytes: 100 });
  const books = store.listBooks({});
  assert.equal(books.length, 1);
  assert.equal(books[0].title, 'A');
});

test('recent returns most recently opened first', () => {
  const store = createStore(':memory:');
  const id1 = store.addBook({ title: 'A', path: '/a.pdf', pageCount: 1, sizeBytes: 1 });
  store.updateBook(id1, { last_opened_at: new Date().toISOString(), last_page: 4 });
  const recent = store.getRecent(5);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].last_page, 4);
});

test('saveProgress sets last page and open time', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'A', path: '/a.pdf', pageCount: 10, sizeBytes: 1 });
  const ok = store.saveProgress(id, 7);
  assert.equal(ok, true);
  const book = store.getBook(id);
  assert.equal(book.last_page, 7);
  assert.ok(book.last_opened_at, 'last_opened_at should be set');
  const recent = store.getRecent(5);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].id, id);
});

test('add bookmark then list contains it', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'A', path: '/a.pdf', pageCount: 3, sizeBytes: 1 });
  const bm = store.addBookmark(id, 2, 'Chapter start');
  assert.ok(bm > 0);
  const list = store.listBookmarks(id);
  assert.equal(list.length, 1);
  assert.equal(list[0].page, 2);
  assert.equal(list[0].label, 'Chapter start');
});

test('remove bookmark deletes only that bookmark', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'A', path: '/a.pdf', pageCount: 3, sizeBytes: 1 });
  const b1 = store.addBookmark(id, 1, 'one');
  const b2 = store.addBookmark(id, 2, 'two');
  assert.equal(store.removeBookmark(b1), true);
  const list = store.listBookmarks(id);
  assert.equal(list.length, 1);
  assert.equal(list[0].page, 2);
  assert.equal(store.removeBookmark(b1), false);
});

test('note roundtrip', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'A', path: '/a.pdf', pageCount: 3, sizeBytes: 1 });
  const n = store.addNote(id, 3, 'Remember this');
  assert.ok(n > 0);
  const notes = store.listNotes(id);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].page, 3);
  assert.equal(notes[0].content, 'Remember this');
});

test('new columns: defaults null and roundtrip', () => {
  const store = createStore(':memory:');
  const id = store.addBook({
    title: 'A', path: '/a.epub', pageCount: null, sizeBytes: 1, format: 'epub',
    seriesIndex: 1.5, paginatedPath: '/derived.pdf', paginatedAt: '2026-08-09T00:00:00.000Z'
  });
  const b = store.getBook(id);
  assert.equal(b.format, 'epub');
  assert.equal(b.series_index, 1.5);
  assert.equal(b.paginated_path, '/derived.pdf');
  assert.equal(b.paginated_at, '2026-08-09T00:00:00.000Z');
  const b2 = store.updateBook(id, { seriesIndex: 2.5, paginatedPath: '/x.pdf' });
  assert.equal(b2.series_index, 2.5);
  assert.equal(b2.paginated_path, '/x.pdf');
  assert.equal(store.listBooks({})[0].paginated_path, '/x.pdf');
  store.saveProgress(id, 1);
  assert.equal(store.getRecent(5)[0].series_index, 2.5);
});

test('migrates a pre-existing books table without new columns', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-store-'));
  const dbPath = path.join(dir, 'old.db');
  const raw = new Database(dbPath);
  raw.exec(`CREATE TABLE books (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, path TEXT NOT NULL, page_count INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), format TEXT NOT NULL DEFAULT 'pdf'); INSERT INTO books (title, path) VALUES ('Old', '/old.pdf');`);
  raw.close();
  const store = createStore(dbPath);
  const b = store.getBook(1);
  assert.equal(b.title, 'Old');
  assert.equal(b.paginated_path, null);
  const cols = new Database(dbPath).prepare('PRAGMA table_info(books)').all().map((c) => c.name);
  assert.ok(cols.includes('paginated_path'));
  assert.ok(cols.includes('paginated_at'));
  assert.ok(cols.includes('series_index'));
  assert.equal(store.updateBook(1, { seriesIndex: 3 }).series_index, 3);
});

test('ensureTag/tagBook/listBookTags', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'A', path: '/a.pdf', pageCount: 1, sizeBytes: 1 });
  const t1 = store.ensureTag('Series: X');
  const t2 = store.ensureTag('Series: X');
  assert.equal(t1, t2);
  assert.equal(store.tagBook(id, t1), true);
  assert.equal(store.tagBook(id, t1), false);
  store.tagBook(id, store.ensureTag('Philosophy'));
  assert.deepEqual(store.listBookTags(id).sort(), ['Philosophy', 'Series: X']);
  assert.deepEqual(store.listBookTags(999), []);
});
