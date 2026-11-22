// test/shelves.test.js
// Coverage for the reader's shelves (Favourites / To Read / Reading /
// Finished): the store's manual mark, the home payload the chip bar reads, and
// the pure selection logic in renderer/shelves.js.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createStore } = require('../main/store.js');
const { homeSnapshot } = require('../main/library-query.js');

function seed() {
  const store = createStore(':memory:');
  const a = store.addBook({ title: 'Atlas of Small Things', path: '/books/atlas.pdf', pageCount: 96 });
  const b = store.addBook({ title: 'Signal and Noise', path: '/books/signal.pdf', pageCount: 210 });
  const c = store.addBook({ title: 'The Quiet Architect', path: '/books/quiet.pdf', pageCount: 320 });
  return { store, a, b, c };
}

/** Load renderer/shelves.js in a sandbox with just enough browser to boot. */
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

test('the shelf column exists on a fresh database', () => {
  const { store } = seed();
  const cols = store.getDb().prepare('PRAGMA table_info(books)').all().map((c) => c.name);
  assert.ok(cols.includes('shelf'));
});

test('setShelf stores a mark and reports the value it kept', () => {
  const { store, a } = seed();
  const result = store.setShelf(a, 'to-read');
  assert.deepEqual(result, { id: a, shelf: 'to-read', changed: true });
  assert.equal(store.getBook(a).shelf, 'to-read');
});

test('an unknown shelf clears the mark instead of storing it', () => {
  const { store, a } = seed();
  store.setShelf(a, 'to-read');
  const result = store.setShelf(a, 'someday');
  assert.equal(result.shelf, null);
  assert.equal(store.getBook(a).shelf, null);
  store.setShelf(a, 'finished');
  assert.equal(store.setShelf(a, null).shelf, null);
  assert.equal(store.getBook(a).shelf, null);
});

test('listByShelf returns only that shelf, title-ordered', () => {
  const { store, a, b, c } = seed();
  store.setShelf(c, 'to-read');
  store.setShelf(a, 'to-read');
  store.setShelf(b, 'finished');
  assert.deepEqual(store.listByShelf('to-read').map((x) => x.id), [a, c]);
  assert.deepEqual(store.listByShelf('finished').map((x) => x.id), [b]);
  assert.deepEqual(store.listByShelf('reading'), []);
  assert.deepEqual(store.listByShelf('../etc/passwd'), []);
});

test('shelfCounts counts each shelf and ignores books with no mark', () => {
  const { store, a, b, c } = seed();
  store.setShelf(a, 'to-read');
  store.setShelf(b, 'to-read');
  store.setShelf(c, 'reading');
  assert.deepEqual(store.shelfCounts(), { 'to-read': 2, reading: 1, finished: 0 });
});

test('the home payload carries the shelves and their counts', () => {
  const { store, a, b } = seed();
  store.setShelf(a, 'to-read');
  store.setShelf(b, 'finished');
  store.toggleFavorite(b);
  const home = homeSnapshot(store);
  assert.deepEqual(home.toRead.map((x) => x.id), [a]);
  assert.deepEqual(home.finished.map((x) => x.id), [b]);
  assert.deepEqual(home.onReading, []);
  assert.equal(home.shelfCounts['to-read'], 1);
  assert.equal(home.shelfCounts.finished, 1);
  assert.equal(home.favoriteCount, 1);
});

test('shelves survive a reopen of the same database', () => {
  const file = path.join(require('node:os').tmpdir(), `flipbook-shelves-${process.pid}.db`);
  try {
    const first = createStore(file);
    const id = first.addBook({ title: 'Persisted', path: '/books/p.pdf' });
    first.setShelf(id, 'reading');
    first.close();
    const second = createStore(file);
    assert.equal(second.getBook(id).shelf, 'reading');
    second.close();
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(file + suffix);
      } catch (_) {}
    }
  }
});

test('a database written before the shelves existed gains the column', () => {
  const file = path.join(require('node:os').tmpdir(), `flipbook-legacy-${process.pid}.db`);
  try {
    // A library from the build before this one: same table, one column fewer.
    // Reopening it has to migrate, not fail, and every existing row has to read
    // as "on no shelf" rather than as an error.
    const first = createStore(file);
    const id = first.addBook({ title: 'Old Book', path: '/books/old.pdf' });
    first.getDb().exec('DROP INDEX IF EXISTS idx_books_shelf');
    first.getDb().exec('ALTER TABLE books DROP COLUMN shelf');
    first.close();

    const store = createStore(file);
    const cols = store.getDb().prepare('PRAGMA table_info(books)').all().map((c) => c.name);
    assert.ok(cols.includes('shelf'));
    assert.equal(store.getBook(id).shelf, null);
    store.setShelf(id, 'to-read');
    assert.deepEqual(store.listByShelf('to-read').map((b) => b.title), ['Old Book']);
    store.close();
  } finally {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(file + suffix);
      } catch (_) {}
    }
  }
});

test('the lists are the five chips, in order, with one mark each', () => {
  const Shelves = loadShelves();
  assert.deepEqual(Shelves.LISTS.map((s) => s.id), ['all', 'favourites', 'toRead', 'reading', 'finished']);
  assert.deepEqual(Shelves.LISTS.filter((s) => s.mark).map((s) => s.mark), ['to-read', 'reading', 'finished']);
  assert.equal(Shelves.labelOf('toRead'), 'To Read');
  assert.equal(Shelves.markOf('finished'), 'finished');
  assert.equal(Shelves.markOf('favourites'), null);
  assert.equal(Shelves.idForMark('to-read'), 'toRead');
  assert.equal(Shelves.labelOf('nonsense'), 'All books');
});

test('booksFor answers each list from the home payload', () => {
  const Shelves = loadShelves();
  const book = (id, title = 'T' + id) => ({ id, title });
  const home = {
    inProgress: [book(1)],
    recent: [book(1), book(2)],
    added: [book(2), book(3)],
    favorites: [book(3)],
    toRead: [book(4)],
    onReading: [book(1), book(5)],
    finished: [book(6)],
    shelfCounts: { 'to-read': 1, reading: 2, finished: 1 },
    favoriteCount: 1,
    totals: { books: 6 }
  };
  assert.deepEqual(Shelves.booksFor('favourites', home).map((b) => b.id), [3]);
  assert.deepEqual(Shelves.booksFor('toRead', home).map((b) => b.id), [4]);
  // Reading is the tracked books first, then the ones marked by hand, deduped.
  assert.deepEqual(Shelves.booksFor('reading', home).map((b) => b.id), [1, 5]);
  assert.deepEqual(Shelves.booksFor('finished', home).map((b) => b.id), [6]);
  assert.deepEqual(Shelves.booksFor('all', home).map((b) => b.id), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(Shelves.booksFor('all', null), []);
});

test('countOf prefers the bounded counts and falls back to the rows', () => {
  const Shelves = loadShelves();
  const home = {
    inProgress: [{ id: 1 }],
    onReading: [],
    favorites: [{ id: 2 }],
    toRead: [{ id: 3 }],
    finished: [],
    shelfCounts: { 'to-read': 9, reading: 4, finished: 0 },
    favoriteCount: 7,
    totals: { books: 42 }
  };
  assert.equal(Shelves.countOf('all', home), 42);
  assert.equal(Shelves.countOf('favourites', home), 7);
  assert.equal(Shelves.countOf('toRead', home), 9);
  assert.equal(Shelves.countOf('reading', home), 4);
  assert.equal(Shelves.countOf('finished', home), 0);
  assert.equal(Shelves.countOf('toRead', { toRead: [{ id: 1 }] }), 1);
  assert.equal(Shelves.countOf('all', null), 0);
});

test('the context menu offers a toggle per manual shelf', () => {
  const Shelves = loadShelves();
  const onToRead = Shelves.menuItems({ id: 1, shelf: 'to-read' });
  assert.equal(onToRead.length, 3);
  assert.equal(onToRead[0].label, 'Take off To Read');
  assert.equal(onToRead[1].label, 'Put on Reading');
  assert.equal(onToRead[0].icon, 'bookmark');
  const bare = Shelves.menuItems({ id: 1, shelf: null });
  assert.equal(bare[0].label, 'Put on To Read');
});
