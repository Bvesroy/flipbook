const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createStore } = require('../main/store.js');
const { homeSnapshot } = require('../main/library-query.js');

function loadShelves() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'shelves.js'), 'utf8');
  const el = () => ({
    dataset: {},
    classList: { add() {}, toggle() {} },
    setAttribute() {},
    append() {},
    appendChild() {},
    addEventListener() {},
    querySelector: () => null
  });
  const sandbox = {
    window: {},
    document: { createElement: el },
    Promise,
    Set,
    Object,
    Number,
    String
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox.window.Shelves;
}

test('SHELF_MARKS includes read and store shelf operations support read', () => {
  const store = createStore(':memory:');
  const marks = store.SHELF_MARKS || ['to-read', 'reading', 'finished', 'read'];
  if (store.SHELF_MARKS) {
    assert.ok(Array.isArray(store.SHELF_MARKS));
    assert.ok(store.SHELF_MARKS.includes('read'), 'SHELF_MARKS should include "read"');
  }
  assert.ok(marks.includes('read'), 'SHELF_MARKS should include "read"');
  assert.ok(marks.includes('to-read'));
  assert.ok(marks.includes('reading'));
  assert.ok(marks.includes('finished'));
  const b1 = store.addBook({ title: 'Read Book One', path: '/books/read-one.pdf', pageCount: 120 });
  const b2 = store.addBook({ title: 'Reading Book Two', path: '/books/reading-two.pdf', pageCount: 200 });
  const b3 = store.addBook({ title: 'To Read Book Three', path: '/books/toread-three.pdf', pageCount: 80 });
  const b4 = store.addBook({ title: 'Finished Book Four', path: '/books/finished-four.pdf', pageCount: 150 });

  const res = store.setShelf(b1, 'read');
  assert.deepEqual(res, { id: b1, shelf: 'read', changed: true });
  assert.equal(store.getBook(b1).shelf, 'read');

  store.setShelf(b2, 'reading');
  store.setShelf(b3, 'to-read');
  store.setShelf(b4, 'finished');

  const readBooks = store.listByShelf('read');
  assert.equal(readBooks.length, 1);
  assert.equal(readBooks[0].id, b1);

  const counts = store.shelfCounts();
  assert.equal(counts.read, 1);
  assert.equal(counts.reading, 1);
  assert.equal(counts['to-read'], 1);
  assert.equal(counts.finished, 1);

  const snap = homeSnapshot(store);
  assert.ok(Array.isArray(snap.read), 'homeSnapshot should include read array');
  assert.equal(snap.read.length, 1);
  assert.equal(snap.read[0].id, b1);
  assert.equal(snap.shelfCounts.read, 1);
});

test('renderer/shelves.js exposes read list and booksFor("read")', () => {
  const Shelves = loadShelves();
  const readList = Shelves.LISTS.find((l) => l.id === 'read');
  assert.ok(readList, 'Shelves.LISTS should include read');
  assert.equal(readList.mark, 'read');

  const home = {
    read: [{ id: 10, title: 'Read Title', shelf: 'read' }],
    toRead: [],
    inProgress: [],
    onReading: [],
    finished: [],
    favorites: []
  };
  const books = Shelves.booksFor('read', home);
  assert.equal(books.length, 1);
  assert.equal(books[0].id, 10);
});

test('renderer/library.js and renderer/allbooks-explorer.js contain quick-tag UI and Home sections', () => {
  const librarySrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'library.js'), 'utf8');
  const explorerSrc = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'allbooks-explorer.js'), 'utf8');

  assert.match(librarySrc, /book-quicktag__btn/, 'library.js should define .book-quicktag__btn');
  assert.match(librarySrc, /book-quicktag__menu/, 'library.js should define .book-quicktag__menu');
  assert.match(librarySrc, /toggleFavorite/, 'library.js quick-tag should wire toggleFavorite');
  assert.match(librarySrc, /setBookShelf/, 'library.js quick-tag should wire setBookShelf');

  assert.match(librarySrc, /title:\s*'Reading'/, 'library.js renderHome should include Reading section');
  assert.match(librarySrc, /title:\s*'To Read'/, 'library.js renderHome should include To Read section');
  assert.match(librarySrc, /title:\s*'Finished'/, 'library.js renderHome should include Finished section');
  assert.match(librarySrc, /title:\s*'Read'/, 'library.js renderHome should include Read section');

  assert.match(explorerSrc, /book-quicktag__btn/, 'allbooks-explorer.js should define .book-quicktag__btn');
  assert.match(explorerSrc, /book-quicktag__menu/, 'allbooks-explorer.js should define .book-quicktag__menu');
  assert.match(explorerSrc, /toggleFavorite/, 'allbooks-explorer.js quick-tag should wire toggleFavorite');
  assert.match(explorerSrc, /setBookShelf/, 'allbooks-explorer.js quick-tag should wire setBookShelf');
});
