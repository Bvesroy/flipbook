// test/library-views.test.js
// Coverage for the browsing, search, collection and progress queries that the
// redesigned library views depend on.
const { test } = require('node:test');
const assert = require('node:assert');
const { createStore } = require('../main/store.js');

function seed() {
  const store = createStore(':memory:');
  const a = store.addBook({
    title: 'The Quiet Architect',
    author: 'Ines Marchetti',
    path: '/books/quiet.pdf',
    pageCount: 320,
    sizeBytes: 5_000_000
  });
  const b = store.addBook({
    title: 'Signal and Noise',
    author: 'Tomas Rye',
    path: '/books/signal.pdf',
    pageCount: 210,
    sizeBytes: 3_200_000
  });
  const c = store.addBook({
    title: 'Atlas of Small Things',
    author: 'Ines Marchetti',
    path: '/books/atlas.pdf',
    pageCount: 96,
    sizeBytes: 1_100_000
  });
  return { store, a, b, c };
}

test('listAll returns every book', () => {
  const { store } = seed();
  assert.equal(store.listAll({}).length, 3);
});

test('listAll sorts by title, author and page count', () => {
  const { store } = seed();

  const byTitle = store.listAll({ sort: 'title' }).map((b) => b.title);
  assert.deepEqual(byTitle, ['Atlas of Small Things', 'Signal and Noise', 'The Quiet Architect']);

  const byAuthor = store.listAll({ sort: 'author' });
  assert.equal(byAuthor[0].author, 'Ines Marchetti');
  assert.equal(byAuthor[byAuthor.length - 1].author, 'Tomas Rye');

  // page_count sorts longest first.
  const byPages = store.listAll({ sort: 'page_count' }).map((b) => b.page_count);
  assert.deepEqual(byPages, [320, 210, 96]);
});

test('search matches title, author and path', () => {
  const { store } = seed();
  assert.equal(store.search('quiet').length, 1);
  assert.equal(store.search('quiet')[0].title, 'The Quiet Architect');

  assert.equal(store.search('Marchetti').length, 2);
  assert.equal(store.search('signal').length, 1);
});

test('search is case-insensitive and ranks title matches first', () => {
  const store = createStore(':memory:');
  store.addBook({ title: 'Novel', author: 'Signal Press', path: '/x/novel.pdf', pageCount: 1, sizeBytes: 1 });
  store.addBook({ title: 'Signal', author: 'Someone', path: '/x/signal.pdf', pageCount: 1, sizeBytes: 1 });

  const hits = store.search('signal');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].title, 'Signal', 'a title match should outrank an author match');
});

test('search with no matches returns an empty list', () => {
  const { store } = seed();
  assert.deepEqual(store.search('zzzznotpresent'), []);
});

test('search treats LIKE metacharacters literally', () => {
  const { store } = seed();
  // A bare % would match everything if it reached SQL unescaped.
  assert.deepEqual(store.search('%'), []);
  assert.deepEqual(store.search('_'), []);
});

test('an empty search falls back to the whole library', () => {
  const { store } = seed();
  assert.equal(store.search('').length, 3, 'the renderer relies on this to clear a search');
  assert.equal(store.search('   ').length, 3);
});

test('favorites can be toggled on and off', () => {
  const { store, a } = seed();
  assert.equal(store.listFavorites().length, 0);

  assert.equal(store.toggleFavorite(a), true);
  assert.equal(store.listFavorites().length, 1);
  assert.equal(store.listFavorites()[0].id, a);

  assert.equal(store.toggleFavorite(a), false);
  assert.equal(store.listFavorites().length, 0);
});

test('favorites survive a read back through getBook', () => {
  const { store, b } = seed();
  store.toggleFavorite(b);
  assert.equal(store.getBook(b).is_favorite, 1);
});

test('listInProgress only returns books that have been opened', () => {
  const { store, a, b } = seed();
  assert.equal(store.listInProgress().length, 0);

  store.saveProgress(a, 4);
  store.saveProgress(b, 1);
  const reading = store.listInProgress();
  assert.equal(reading.length, 2);
});

test('listInProgress excludes finished books', () => {
  const { store, a } = seed();
  // The Quiet Architect has 320 pages; reading to the end should drop it out.
  store.saveProgress(a, 320);
  const reading = store.listInProgress();
  assert.equal(reading.length, 0);
});

test('progressFor reports a fraction between 0 and 1', () => {
  const { store, b } = seed();
  assert.equal(store.progressFor(store.getBook(b)), 0);
  store.saveProgress(b, 105);
  const p = store.progressFor(store.getBook(b));
  assert.ok(p > 0.4 && p < 0.6, `expected about half, got ${p}`);
});

test('progressFor is safe for a book with no page count', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'Unknown', path: '/x/u.pdf' });
  assert.equal(store.progressFor(store.getBook(id)), 0);
});

test('totals sums books, pages and bytes', () => {
  const { store } = seed();
  const t = store.totals();
  assert.equal(t.books, 3);
  assert.equal(t.pages, 320 + 210 + 96);
  assert.equal(t.bytes, 5_000_000 + 3_200_000 + 1_100_000);
});

test('totals on an empty library is all zeroes', () => {
  const store = createStore(':memory:');
  assert.deepEqual(store.totals(), { books: 0, pages: 0, bytes: 0 });
});

test('folders can be created, renamed and deleted without touching books', () => {
  const { store, a } = seed();
  const folderId = store.addFolder('Essays');
  store.setBookFolders(a, folderId);
  assert.equal(store.getBook(a).folder_id, folderId);

  store.renameFolder(folderId, 'Long Form');
  assert.equal(store.listFolders()[0].name, 'Long Form');

  store.deleteFolder(folderId);
  assert.equal(store.listFolders().length, 0);
  assert.ok(store.getBook(a), 'deleting a collection must not delete its books');
  assert.equal(store.getBook(a).folder_id, null);
});

test('listFoldersWithCounts counts books per collection', () => {
  const { store, a, b } = seed();
  const one = store.addFolder('One');
  const two = store.addFolder('Two');
  store.setBookFolders(a, one);
  store.setBookFolders(b, one);

  const counts = store.listFoldersWithCounts();
  const byName = Object.fromEntries(counts.map((c) => [c.name, c.count]));
  assert.equal(byName.One, 2);
  assert.equal(byName.Two, 0);
});

test('a book belongs to at most one collection after reassignment', () => {
  const { store, a } = seed();
  const one = store.addFolder('One');
  const two = store.addFolder('Two');
  store.setBookFolders(a, one);
  store.setBookFolders(a, two);
  assert.equal(store.getBook(a).folder_id, two);
  const counts = store.listFoldersWithCounts();
  assert.equal(counts.find((c) => c.id === one).count, 0);
});

test('setBookFolders can clear a collection assignment', () => {
  const { store, a } = seed();
  const one = store.addFolder('One');
  store.setBookFolders(a, one);
  store.setBookFolders(a, null);
  assert.equal(store.getBook(a).folder_id, null);
});

test('metadata fields round-trip through updateBook', () => {
  const { store, a } = seed();
  store.updateBook(a, {
    publisher: 'Folio',
    publishedAt: '2021',
    description: 'A study of quiet buildings.',
    genre: 'Architecture'
  });
  const row = store.getBook(a);
  assert.equal(row.publisher, 'Folio');
  assert.equal(row.published_at, '2021');
  assert.equal(row.description, 'A study of quiet buildings.');
  assert.equal(row.genre, 'Architecture');
});

test('existing books keep working when the new columns are null', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'Legacy', path: '/x/legacy.pdf', pageCount: 10, sizeBytes: 10 });
  const row = store.getBook(id);
  assert.equal(row.publisher, null);
  assert.equal(row.genre, null);
  assert.equal(row.is_favorite, 0);
  assert.equal(store.progressFor(row), 0);
});