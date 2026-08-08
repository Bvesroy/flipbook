// test/store.test.js
const { test } = require('node:test');
const assert = require('node:assert');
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
