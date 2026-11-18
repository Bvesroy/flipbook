// test/layout-sorting-bookmarks.test.js
// Tests for layout options, sorting & arrangement (asc/desc), and PDF bookmarks.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');

test('Feature 2: sorting with ascending and descending order across fields', () => {
  const store = createStore(':memory:');

  const b1 = store.addBook({
    title: 'Zeta Handbook',
    author: 'Alice Cooper',
    path: '/books/zeta.pdf',
    pageCount: 150,
    sizeBytes: 2048,
    format: 'pdf'
  });
  const b2 = store.addBook({
    title: 'Alpha Guide',
    author: 'Bob Dylan',
    path: '/books/alpha.epub',
    pageCount: 300,
    sizeBytes: 1024,
    format: 'epub'
  });
  const b3 = store.addBook({
    title: 'Beta Manual',
    author: 'Charles Darwin',
    path: '/books/beta.pdf',
    pageCount: 75,
    sizeBytes: 4096,
    format: 'pdf'
  });

  // Set modified and opened dates
  store.updateBook(b1, {
    modified_at: '2026-01-01T10:00:00Z',
    last_opened_at: '2026-01-03T10:00:00Z'
  });
  store.updateBook(b2, {
    modified_at: '2026-01-03T10:00:00Z',
    last_opened_at: '2026-01-01T10:00:00Z'
  });
  store.updateBook(b3, {
    modified_at: '2026-01-02T10:00:00Z',
    last_opened_at: '2026-01-02T10:00:00Z'
  });

  // 1. Title ASC and DESC
  const titleAsc = store.listAll({ sort: 'title', order: 'asc' }).map((b) => b.title);
  assert.deepEqual(titleAsc, ['Alpha Guide', 'Beta Manual', 'Zeta Handbook']);

  const titleDesc = store.listAll({ sort: 'title', order: 'desc' }).map((b) => b.title);
  assert.deepEqual(titleDesc, ['Zeta Handbook', 'Beta Manual', 'Alpha Guide']);

  // 2. Author ASC and DESC
  const authorAsc = store.listAll({ sort: 'author', order: 'asc' }).map((b) => b.author);
  assert.deepEqual(authorAsc, ['Alice Cooper', 'Bob Dylan', 'Charles Darwin']);

  const authorDesc = store.listAll({ sort: 'author', order: 'desc' }).map((b) => b.author);
  assert.deepEqual(authorDesc, ['Charles Darwin', 'Bob Dylan', 'Alice Cooper']);

  // 3. Recently Opened ASC and DESC
  const openedDesc = store.listAll({ sort: 'last_opened_at', order: 'desc' }).map((b) => b.title);
  assert.deepEqual(openedDesc, ['Zeta Handbook', 'Beta Manual', 'Alpha Guide']);

  const openedAsc = store.listAll({ sort: 'last_opened_at', order: 'asc' }).map((b) => b.title);
  assert.deepEqual(openedAsc, ['Alpha Guide', 'Beta Manual', 'Zeta Handbook']);

  // 4. Last Modified ASC and DESC
  const modDesc = store.listAll({ sort: 'modified_at', order: 'desc' }).map((b) => b.title);
  assert.deepEqual(modDesc, ['Alpha Guide', 'Beta Manual', 'Zeta Handbook']);

  const modAsc = store.listAll({ sort: 'modified_at', order: 'asc' }).map((b) => b.title);
  assert.deepEqual(modAsc, ['Zeta Handbook', 'Beta Manual', 'Alpha Guide']);

  // 5. File Type (format) ASC and DESC
  const formatAsc = store.listAll({ sort: 'format', order: 'asc' }).map((b) => b.title);
  assert.equal(formatAsc[0], 'Alpha Guide'); // epub comes before pdf

  const formatDesc = store.listAll({ sort: 'format', order: 'desc' }).map((b) => b.title);
  assert.notEqual(formatDesc[0], 'Alpha Guide'); // pdf comes first in desc

  // 6. Favorites sort with order
  store.toggleFavorite(b1);
  store.toggleFavorite(b2);
  const favAsc = store.listFavorites({ sort: 'title', order: 'asc' }).map((b) => b.title);
  assert.deepEqual(favAsc, ['Alpha Guide', 'Zeta Handbook']);

  const favDesc = store.listFavorites({ sort: 'title', order: 'desc' }).map((b) => b.title);
  assert.deepEqual(favDesc, ['Zeta Handbook', 'Alpha Guide']);
});

test('Feature 3: PDF Bookmarks - add, prevent duplicate, toggle, remove, persistence', () => {
  const tmpDb = path.join(os.tmpdir(), `flipbook-test-bm-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
  try {
    let store = createStore(tmpDb);
    const bookId = store.addBook({
      title: 'Operating Systems Concepts',
      author: 'Silberschatz',
      path: '/tmp/osc.pdf',
      pageCount: 900,
      sizeBytes: 15_000_000
    });

    // 1. Initial bookmarks list is empty
    assert.deepEqual(store.listBookmarks(bookId), []);

    // 2. Add bookmark for page 42
    const bm1 = store.addBookmark(bookId, 42, 'Memory Management');
    assert.ok(bm1 > 0);

    let list = store.listBookmarks(bookId);
    assert.equal(list.length, 1);
    assert.equal(list[0].page, 42);
    assert.equal(list[0].label, 'Memory Management');

    // 3. Prevent duplicate bookmarks on same page
    const bmDup = store.addBookmark(bookId, 42, 'Duplicate Page');
    assert.equal(bmDup, bm1, 'addBookmark on existing page should return existing bookmark id without duplicating');
    assert.equal(store.listBookmarks(bookId).length, 1);

    // 4. Query bookmark for page
    const fetched = store.getBookmarkByPage(bookId, 42);
    assert.ok(fetched);
    assert.equal(fetched.id, bm1);
    assert.equal(fetched.page, 42);

    assert.equal(store.getBookmarkByPage(bookId, 99), null);

    // 5. Add another bookmark on page 10
    const bm2 = store.addBookmark(bookId, 10, 'Introduction');
    assert.ok(bm2 > 0);

    // Verify ordering: bookmarks are ordered by page ASC
    list = store.listBookmarks(bookId);
    assert.equal(list.length, 2);
    assert.equal(list[0].page, 10);
    assert.equal(list[1].page, 42);

    // 6. Toggle bookmark: if exists, removes it
    const toggleRemove = store.toggleBookmark(bookId, 42);
    assert.equal(toggleRemove.action, 'removed');
    assert.equal(toggleRemove.page, 42);
    assert.equal(store.listBookmarks(bookId).length, 1);
    assert.equal(store.getBookmarkByPage(bookId, 42), null);

    // Toggle bookmark: if absent, adds it
    const toggleAdd = store.toggleBookmark(bookId, 42, 'Memory Restored');
    assert.equal(toggleAdd.action, 'added');
    assert.equal(toggleAdd.page, 42);
    assert.equal(store.listBookmarks(bookId).length, 2);

    // 7. Remove bookmark by ID
    const removedById = store.removeBookmark(bm2);
    assert.equal(removedById, true);
    assert.equal(store.listBookmarks(bookId).length, 1);
    assert.equal(store.listBookmarks(bookId)[0].page, 42);

    // 8. Remove bookmark by page
    const removedByPage = store.removeBookmarkByPage(bookId, 42);
    assert.equal(removedByPage, true);
    assert.deepEqual(store.listBookmarks(bookId), []);

    // 9. Re-add bookmarks and verify persistence across store reload
    store.addBookmark(bookId, 15, 'Chapter 1');
    store.addBookmark(bookId, 88, 'Chapter 4');

    // Close and reopen database
    store.close();
    store = createStore(tmpDb);

    const reloaded = store.listBookmarks(bookId);
    assert.equal(reloaded.length, 2);
    assert.equal(reloaded[0].page, 15);
    assert.equal(reloaded[0].label, 'Chapter 1');
    assert.equal(reloaded[1].page, 88);
    assert.equal(reloaded[1].label, 'Chapter 4');

    store.close();
  } finally {
    try { fs.unlinkSync(tmpDb); } catch (_) {}
  }
});

test('Feature 3: Bookmarks preserved when PDF is moved/resolved', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-moved-'));
  const origFile = path.join(tmpDir, 'OriginalDoc.pdf');
  const movedFile = path.join(tmpDir, 'RenamedDoc.pdf');
  const tmpDb = path.join(tmpDir, 'library.sqlite');

  try {
    fs.writeFileSync(origFile, '%PDF-1.4 dummy content');
    const store = createStore(tmpDb);

    const bookId = store.addBook({
      title: 'OriginalDoc',
      path: origFile,
      pageCount: 50,
      sizeBytes: fs.statSync(origFile).size
    });

    // Add bookmarks
    store.addBookmark(bookId, 5, 'Intro');
    store.addBookmark(bookId, 25, 'Midpoint');

    assert.equal(store.listBookmarks(bookId).length, 2);

    // Move file on disk
    fs.renameSync(origFile, movedFile);

    // Resolve book for the moved file
    const resolved = store.resolveBookForFile({
      path: movedFile,
      title: 'OriginalDoc',
      pageCount: 50,
      sizeBytes: fs.statSync(movedFile).size
    });

    assert.ok(resolved, 'resolveBookForFile should find the matching missing book');
    assert.equal(resolved.id, bookId, 'Resolved book must have the same ID');

    // Verify bookmarks are preserved on the resolved book!
    const preservedBookmarks = store.listBookmarks(resolved.id);
    assert.equal(preservedBookmarks.length, 2);
    assert.equal(preservedBookmarks[0].page, 5);
    assert.equal(preservedBookmarks[1].page, 25);

    store.close();
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('Feature 3: Notes - add, list, and remove', () => {
  const store = createStore(':memory:');
  const bookId = store.addBook({
    title: 'Note Test Book',
    path: '/tmp/note-test.pdf',
    pageCount: 100,
    sizeBytes: 1000
  });

  assert.deepEqual(store.listNotes(bookId), []);

  const n1 = store.addNote(bookId, 12, 'Important note on chapter 2');
  assert.ok(n1 > 0);

  const n2 = store.addNote(bookId, 45, 'Formula reference');
  assert.ok(n2 > 0);

  const list = store.listNotes(bookId);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, n2); // recent first
  assert.equal(list[1].id, n1);

  const removed = store.removeNote(n1);
  assert.equal(removed, true);

  const afterRemove = store.listNotes(bookId);
  assert.equal(afterRemove.length, 1);
  assert.equal(afterRemove[0].id, n2);
  store.close();
});

test('Feature 3: Bookmark validation rejects invalid page numbers', () => {
  const store = createStore(':memory:');
  const bookId = store.addBook({
    title: 'Val Test',
    path: '/tmp/val.pdf',
    pageCount: 50,
    sizeBytes: 500
  });

  assert.throws(() => store.addBookmark(bookId, 0), /Valid page number is required/);
  assert.throws(() => store.addBookmark(bookId, -5), /Valid page number is required/);
  assert.throws(() => store.addBookmark(bookId, 'invalid'), /Valid page number is required/);
  assert.throws(() => store.toggleBookmark(bookId, 0), /Valid page number is required/);

  // Valid string page works
  const bm = store.addBookmark(bookId, '12', 'String page');
  assert.ok(bm > 0);
  assert.equal(store.listBookmarks(bookId)[0].page, 12);
  store.close();
});

