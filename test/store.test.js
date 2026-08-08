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
