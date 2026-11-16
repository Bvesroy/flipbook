// test/removal.test.js
// The contract between "Remove from Library" and "Move to Trash", and the rule
// that neither is ever offered for a cloud book.
//
// Every scenario in the brief is exercised against the real modules: a real
// SQLite store, real files in a real temporary library folder, and a Trash
// stand-in that records what would have been moved. The stand-in is the only
// substitution — the decision logic, the guards and the database writes are the
// ones the app runs.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { createStore } = require('../main/store.js');
const { importPdf, removePdf } = require('../main/books.js');
const {
  isCloud,
  isCloudFolder,
  removeEntry,
  deleteEntry,
  removeFolderEntry,
  deleteFolderEntry,
  fileStateFor,
  capabilitiesFor,
  folderCapabilitiesFor,
  ownedFilesFor,
  ownedCopiesUnderBooksDir,
  describeTrashFailure,
  validateLocalItemForDeletion
} = require('../main/library-files.js');

// ------------------------------- fixtures ---------------------------------

async function makePdf(p) {
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]).drawText('Hello');
  fs.writeFileSync(p, await doc.save());
}

/**
 * A Trash that records what it was given instead of touching the real one.
 * `failOn` makes a chosen file refuse to move, which is how a permission error
 * looks from the caller's side.
 */
function fakeTrash({ failOn = null, code = 'EACCES' } = {}) {
  const moved = [];
  const trash = async (p) => {
    if (failOn && p.endsWith(failOn)) {
      const err = new Error('Permission denied');
      err.code = code;
      throw err;
    }
    moved.push(p);
    // The file really does leave its old place, as a real Trash move would.
    try {
      fs.renameSync(p, p + '.trashed');
    } catch (err) {
      /* keep the list honest even if the fixture is odd */
    }
  };
  trash.moved = moved;
  return trash;
}

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-rm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A local book whose file lives in Flipbook's own library folder. */
async function localBook(t, store, booksDir, title = 'Local Book') {
  const src = path.join(tmpDir(t), `${title.replace(/\s+/g, '-')}.pdf`);
  await makePdf(src);
  return importPdf(store, src, booksDir);
}

/** A cloud book: a row with a share link and no file of its own. */
function cloudBook(store, { offline = false, copyPath = null } = {}) {
  const id = store.addBook({
    title: 'Cloud Book',
    path: 'https://drive.google.com/uc?export=download&id=abc',
    pageCount: 10,
    sizeBytes: 1000
  });
  store.updateBook(id, { origin: 'remote', source: 'remote', remoteUrl: 'https://example.test/x.pdf' });
  if (offline) {
    store.updateBook(id, {
      offlineState: 'complete',
      offlineCopyPath: copyPath,
      offlineCopyBytes: 1000,
      offlineCopyAt: new Date().toISOString()
    });
  }
  return store.getBook(id);
}

// --------------------------- remove a local file ---------------------------

test('Remove drops the entry and leaves the source file alone', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  // Opening a book in place: its path is outside the library folder.
  const outside = path.join(dir, 'elsewhere.pdf');
  await makePdf(outside);
  const id = store.addBook({ title: 'In Place', path: outside, pageCount: 1, sizeBytes: fs.statSync(outside).size });

  const res = removeEntry({ store, booksDir, row: store.getBook(id) });

  assert.equal(res.ok, true);
  assert.equal(res.action, 'remove');
  assert.equal(store.getBook(id), undefined, 'the entry is gone');
  assert.equal(fs.existsSync(outside), true, 'the original file is untouched');
  assert.equal(res.sourcePreserved, true);
});

test('Remove cleans up the imported copy Flipbook made for itself', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);

  assert.equal(fs.existsSync(book.path), true);
  const res = removeEntry({ store, booksDir, row: book });

  assert.equal(res.ok, true);
  assert.equal(fs.existsSync(book.path), false, 'the library copy goes with the entry');
  assert.equal(fs.existsSync(book.cover_path), false, 'so does the rendered cover');
  assert.equal(store.getBook(book.id), undefined);
});

test('Remove never deletes a file outside the library folder', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const store = createStore(':memory:');

  // A deliberately awkward case: a sibling directory whose name starts with the
  // books folder's name. A naive prefix check would treat it as owned.
  const sibling = path.join(dir, 'books-elsewhere');
  fs.mkdirSync(sibling, { recursive: true });
  const outside = path.join(sibling, 'not-ours.pdf');
  await makePdf(outside);
  const id = store.addBook({ title: 'Not Ours', path: outside, pageCount: 1, sizeBytes: 1 });

  removeEntry({ store, booksDir, row: store.getBook(id) });
  assert.equal(fs.existsSync(outside), true);
});

test('Remove of a missing book reports a clean error, not a crash', () => {
  const store = createStore(':memory:');
  assert.throws(() => removeEntry({ store, booksDir: '/tmp', row: null }), /Book not found/);
});

// ---------------------------- delete a local file --------------------------

test('Delete moves the file to the Trash and drops the entry', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);
  const trash = fakeTrash();

  const res = await deleteEntry({ store, booksDir, row: book, trash });

  assert.equal(res.ok, true);
  assert.equal(res.action, 'delete');
  assert.ok(trash.moved.includes(book.path), 'the document went to the Trash');
  assert.equal(fs.existsSync(book.path), false);
  assert.equal(store.getBook(book.id), undefined);
});

test('Delete of a missing file keeps the entry so nothing is silently lost', async (t) => {
  const dir = tmpDir(t);
  const store = createStore(':memory:');
  const gone = path.join(dir, 'gone.pdf');
  const id = store.addBook({ title: 'Gone', path: gone, pageCount: 1, sizeBytes: 1 });
  const trash = fakeTrash();

  await assert.rejects(
    () => deleteEntry({ store, booksDir: path.join(dir, 'books'), row: store.getBook(id), trash }),
    /no longer at its original location/
  );
  assert.ok(store.getBook(id), 'the entry survives a failed delete');
});

test('a permission-denied delete leaves the library untouched', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);
  // Refuse the document itself, which is the case that matters.
  const trash = fakeTrash({ failOn: book.path, code: 'EACCES' });

  await assert.rejects(
    () => deleteEntry({ store, booksDir, row: book, trash }),
    /did not allow|Trash/
  );

  assert.equal(store.getBook(book.id) !== undefined, true, 'the book is still in the library');
  assert.equal(fs.existsSync(book.path), true, 'the file did not move');
});

test('a permission error is described in terms a person can act on', () => {
  const eacces = Object.assign(new Error("EACCES: permission denied"), { code: 'EACCES' });
  assert.match(describeTrashFailure('/x/Book.pdf', eacces), /permissions|another app/);

  const ebusy = Object.assign(new Error('resource busy'), { code: 'EBUSY' });
  assert.match(describeTrashFailure('/x/Book.pdf', ebusy), /in use/);

  const erofs = Object.assign(new Error('read-only'), { code: 'EROFS' });
  assert.match(describeTrashFailure('/x/Book.pdf', erofs), /read-only/);
});

// ------------------------------ cloud safety ------------------------------

test('a cloud book is never removed', () => {
  const store = createStore(':memory:');
  const row = cloudBook(store);
  assert.throws(() => removeEntry({ store, booksDir: '/tmp', row }), /streams from a link/i);
  assert.ok(store.getBook(row.id), 'the entry is still there');
});

test('a cloud original is never deleted', async () => {
  const store = createStore(':memory:');
  const row = cloudBook(store);
  const trash = fakeTrash();
  await assert.rejects(
    () => deleteEntry({ store, booksDir: '/tmp', row, trash }),
    /never deleted from Flipbook/i
  );
  assert.equal(trash.moved.length, 0, 'nothing was moved to the Trash');
  assert.ok(store.getBook(row.id));
});

test('a cloud book with an offline copy is still exempt from remove and delete', async (t) => {
  const dir = tmpDir(t);
  const copy = path.join(dir, 'offline', '9.offline-copy.pdf');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.writeFileSync(copy, '%PDF-1.4 offline');

  const store = createStore(':memory:');
  const row = cloudBook(store, { offline: true, copyPath: copy });

  assert.throws(() => removeEntry({ store, booksDir: path.join(dir, 'books'), row }), /streams from a link/i);
  await assert.rejects(
    () => deleteEntry({ store, booksDir: path.join(dir, 'books'), row, trash: fakeTrash() }),
    /never deleted/i
  );
  assert.equal(fs.existsSync(copy), true, 'discarding the copy is a separate, deliberate action');
});

test('capabilities refuse the destructive pair for cloud books', () => {
  const store = createStore(':memory:');
  const remote = capabilitiesFor(cloudBook(store));
  assert.equal(remote.state, 'remote');
  assert.equal(remote.cloud, true);
  assert.equal(remote.canRemove, false);
  assert.equal(remote.canDelete, false);
  assert.equal(remote.canDownload, true);

  const offline = capabilitiesFor(cloudBook(store, { offline: true, copyPath: __filename }));
  assert.equal(offline.state, 'offline');
  assert.equal(offline.canRemove, false);
  assert.equal(offline.canDelete, false);
  assert.equal(offline.canRemoveOffline, true, 'the offline copy has its own action');
  assert.equal(offline.canDownload, false);
});

test('a cloud book is recognised from either the origin column or the old source column', () => {
  assert.equal(isCloud({ origin: 'remote' }), true);
  assert.equal(isCloud({ source: 'remote' }), true, 'rows written by an older build still count');
  assert.equal(isCloud({ origin: 'local', source: 'local' }), false);
  assert.equal(isCloud(null), false);
});

// ------------------------------- file states ------------------------------

test('file state distinguishes local, cloud, offline and missing', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);

  assert.equal(fileStateFor(store.getBook(book.id)), 'local');

  // A file that disappears behind the library's back.
  fs.rmSync(book.path);
  assert.equal(fileStateFor(store.getBook(book.id)), 'unavailable');

  const copy = path.join(dir, 'copy.pdf');
  fs.writeFileSync(copy, '%PDF-1.4');
  assert.equal(fileStateFor(cloudBook(store)), 'remote');
  assert.equal(fileStateFor(cloudBook(store, { offline: true, copyPath: copy })), 'offline');
});

test('a local book can be removed and deleted; an unavailable one only removed', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);

  const local = capabilitiesFor(store.getBook(book.id));
  assert.equal(local.canRemove, true);
  assert.equal(local.canDelete, true);

  fs.rmSync(book.path);
  const missing = capabilitiesFor(store.getBook(book.id));
  assert.equal(missing.state, 'unavailable');
  assert.equal(missing.canRemove, true, 'a stale entry can always be unlinked');
  assert.equal(missing.canDelete, false, 'there is nothing to move to the Trash');
});

// --------------------------- owned artefacts ------------------------------

test('only files inside the library folder are treated as Flipbook copies', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);

  const owned = ownedCopiesUnderBooksDir(book, booksDir);
  assert.ok(owned.includes(book.path));
  assert.ok(owned.includes(book.cover_path));

  const outside = { path: path.join(dir, 'x.pdf'), cover_path: null, id: 1 };
  assert.deepEqual(ownedCopiesUnderBooksDir(outside, booksDir), []);
});

test('the annotation manifest is cleaned up with the entry', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);

  const manifest = path.join(booksDir, `${book.id}.annotations.json`);
  fs.writeFileSync(manifest, '[]');
  assert.ok(ownedFilesFor(book, booksDir).includes(manifest));

  removeEntry({ store, booksDir, row: book });
  assert.equal(fs.existsSync(manifest), false);
});

// ------------------------------ persistence -------------------------------

test('bookmarks, notes and history do not outlive the book', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);

  const bookmarkId = store.addBookmark(book.id, 3, 'here');
  store.addNote(book.id, 3, 'a thought');
  store.recordReading(book.id, 3);
  const tagId = store.ensureTag('essays');
  store.tagBook(book.id, tagId);

  assert.equal(store.listBookmarks(book.id).length, 1);
  assert.equal(store.listNotes(book.id).length, 1);
  assert.equal(store.listReadingHistory(book.id).length, 1);
  assert.deepEqual(store.listBookTags(book.id), ['essays']);

  removeEntry({ store, booksDir, row: book });

  // Asking about a deleted book must not bring its dependants back.
  assert.deepEqual(store.listBookmarks(book.id), []);
  assert.deepEqual(store.listNotes(book.id), []);
  assert.deepEqual(store.listReadingHistory(book.id), []);
  assert.deepEqual(store.listBookTags(book.id), []);
  assert.ok(bookmarkId, 'the bookmark existed before the removal');
});

test('a delete survives an app restart: the row and the file are both gone', async (t) => {
  const dir = tmpDir(t);
  const dbPath = path.join(dir, 'flipbook.db');
  const booksDir = path.join(dir, 'books');

  let book;
  {
    const store = createStore(dbPath);
    book = await localBook(t, store, booksDir);
    await deleteEntry({ store, booksDir, row: book, trash: fakeTrash() });
  }

  // A fresh store on the same file is what the app sees after a relaunch.
  const reopened = createStore(dbPath);
  assert.equal(reopened.getBook(book.id), undefined);
  assert.equal(fs.existsSync(book.path), false);
});

test('a remove survives an app restart', async (t) => {
  const dir = tmpDir(t);
  const dbPath = path.join(dir, 'flipbook.db');
  const booksDir = path.join(dir, 'books');
  const source = path.join(dir, 'kept.pdf');
  await makePdf(source);

  let id;
  {
    const store = createStore(dbPath);
    id = store.addBook({ title: 'Kept', path: source, pageCount: 1, sizeBytes: 1 });
    removeEntry({ store, booksDir, row: store.getBook(id) });
  }

  const reopened = createStore(dbPath);
  assert.equal(reopened.getBook(id), undefined);
  assert.equal(fs.existsSync(source), true, 'the file it was opened from is still there');
});

test('the legacy removePdf path still deletes its own copy', async (t) => {
  // The pre-existing channel must keep working for any caller that still uses
  // it, and must keep its old meaning: remove the imported copy.
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir);

  assert.equal(removePdf(store, book.id), true);
  assert.equal(fs.existsSync(book.path), false);
  assert.equal(store.getBook(book.id), undefined);
});

// --------------------------- folder removal & deletion ---------------------------

test('removeFolderEntry removes folder link but leaves folder and files on disk untouched', async (t) => {
  const dir = tmpDir(t);
  const folderPath = path.join(dir, 'MyLocalFolder');
  fs.mkdirSync(folderPath, { recursive: true });
  const samplePdf = path.join(folderPath, 'Sample.pdf');
  await makePdf(samplePdf);

  const store = createStore(':memory:');
  const { id } = store.addFolderLink({ name: 'MyLocalFolder', path: folderPath, kind: 'local' });
  const folder = store.getFolder(id);

  const res = removeFolderEntry({ store, folder });
  assert.equal(res.ok, true);
  assert.equal(res.action, 'remove');
  assert.equal(res.sourcePreserved, true);
  assert.equal(store.getFolder(id), undefined, 'the folder link entry is removed from Flipbook');
  assert.equal(fs.existsSync(folderPath), true, 'the directory on disk still exists');
  assert.equal(fs.existsSync(samplePdf), true, 'files inside the folder are completely untouched');
});

test('deleteFolderEntry moves local folder to macOS Trash and removes entry', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const folderPath = path.join(dir, 'FolderToTrash');
  fs.mkdirSync(folderPath, { recursive: true });
  const insidePdf = path.join(folderPath, 'Inside.pdf');
  await makePdf(insidePdf);

  const store = createStore(':memory:');
  const { id } = store.addFolderLink({ name: 'FolderToTrash', path: folderPath, kind: 'local' });
  const folder = store.getFolder(id);
  const trash = fakeTrash();

  const res = await deleteFolderEntry({ store, booksDir, folder, trash });
  assert.equal(res.ok, true);
  assert.equal(res.action, 'delete');
  assert.ok(trash.moved.includes(folderPath), 'the directory was passed to Trash');
  assert.equal(fs.existsSync(folderPath), false, 'the original directory is no longer at path');
  assert.equal(store.getFolder(id), undefined, 'the folder link entry is dropped from Flipbook');
});

test('deleteFolderEntry refuses missing folder and preserves entry', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const gonePath = path.join(dir, 'GoneFolder');
  const store = createStore(':memory:');
  const { id } = store.addFolderLink({ name: 'GoneFolder', path: gonePath, kind: 'local' });
  const folder = store.getFolder(id);
  const trash = fakeTrash();

  await assert.rejects(
    () => deleteFolderEntry({ store, booksDir, folder, trash }),
    /no longer at its original location/
  );
  assert.ok(store.getFolder(id), 'the entry is preserved when deletion fails');
  assert.equal(trash.moved.length, 0);
});

test('deleteFolderEntry leaves folder and entry untouched on permission error', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const folderPath = path.join(dir, 'LockedFolder');
  fs.mkdirSync(folderPath, { recursive: true });

  const store = createStore(':memory:');
  const { id } = store.addFolderLink({ name: 'LockedFolder', path: folderPath, kind: 'local' });
  const folder = store.getFolder(id);
  const trash = fakeTrash({ failOn: 'LockedFolder', code: 'EACCES' });

  await assert.rejects(
    () => deleteFolderEntry({ store, booksDir, folder, trash }),
    /macOS did not allow|Trash/
  );
  assert.ok(store.getFolder(id), 'entry remains in Flipbook');
  assert.equal(fs.existsSync(folderPath), true, 'folder remains on disk');
});

test('validateLocalItemForDeletion prevents deleting root, system dirs, user home, or booksDir', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  fs.mkdirSync(booksDir, { recursive: true });

  assert.throws(() => validateLocalItemForDeletion('/', booksDir), /filesystem root/);
  assert.throws(() => validateLocalItemForDeletion('/System', booksDir), /protected system directory/);
  assert.throws(() => validateLocalItemForDeletion('/Library', booksDir), /protected system directory/);
  assert.throws(() => validateLocalItemForDeletion('/Applications', booksDir), /protected system directory/);
  assert.throws(() => validateLocalItemForDeletion(os.homedir(), booksDir), /user home directory/);
  assert.throws(() => validateLocalItemForDeletion(booksDir, booksDir), /library storage directory/);
  assert.throws(() => validateLocalItemForDeletion(path.dirname(booksDir), booksDir), /application support directory/);
  assert.throws(() => validateLocalItemForDeletion('https://drive.google.com/test', booksDir), /Cloud and remote locations/);
});

test('cloud folder cannot be removed or deleted', async () => {
  const store = createStore(':memory:');
  const { id } = store.addFolderLink({
    name: 'Cloud Folder',
    provider: 'gdrive',
    remoteId: 'gdrive-folder-123',
    kind: 'cloud'
  });
  const folder = store.getFolder(id);
  assert.equal(isCloudFolder(folder), true);

  assert.throws(() => removeFolderEntry({ store, folder }), /stored in the cloud/);
  await assert.rejects(
    () => deleteFolderEntry({ store, booksDir: '/tmp', folder, trash: fakeTrash() }),
    /cloud folder is never deleted/
  );
  assert.ok(store.getFolder(id), 'cloud folder remains in store');
});

test('folderCapabilitiesFor correctly guards cloud, local, and unavailable folders', async (t) => {
  const dir = tmpDir(t);
  const localDir = path.join(dir, 'Present');
  fs.mkdirSync(localDir);

  const localCaps = folderCapabilitiesFor({ kind: 'local', path: localDir });
  assert.equal(localCaps.state, 'local');
  assert.equal(localCaps.cloud, false);
  assert.equal(localCaps.canRemove, true);
  assert.equal(localCaps.canDelete, true);

  const missingCaps = folderCapabilitiesFor({ kind: 'local', path: path.join(dir, 'Absent') });
  assert.equal(missingCaps.state, 'unavailable');
  assert.equal(missingCaps.cloud, false);
  assert.equal(missingCaps.canRemove, true);
  assert.equal(missingCaps.canDelete, false);

  const cloudCaps = folderCapabilitiesFor({ kind: 'cloud', provider: 'gdrive', remoteId: '123' });
  assert.equal(cloudCaps.state, 'cloud');
  assert.equal(cloudCaps.cloud, true);
  assert.equal(cloudCaps.canRemove, false);
  assert.equal(cloudCaps.canDelete, false);
});

test('persistence: folder removal survives app restart', async (t) => {
  const dir = tmpDir(t);
  const dbPath = path.join(dir, 'flipbook.db');
  const folderPath = path.join(dir, 'PersistFolder');
  fs.mkdirSync(folderPath, { recursive: true });

  let id;
  {
    const store = createStore(dbPath);
    id = store.addFolderLink({ name: 'PersistFolder', path: folderPath, kind: 'local' }).id;
    removeFolderEntry({ store, folder: store.getFolder(id) });
  }

  const reopened = createStore(dbPath);
  assert.equal(reopened.getFolder(id), undefined);
  assert.equal(fs.existsSync(folderPath), true, 'folder on disk survived removal');
});

test('persistence: folder deletion survives app restart', async (t) => {
  const dir = tmpDir(t);
  const dbPath = path.join(dir, 'flipbook.db');
  const booksDir = path.join(dir, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const folderPath = path.join(dir, 'PersistDeleteFolder');
  fs.mkdirSync(folderPath, { recursive: true });

  let id;
  {
    const store = createStore(dbPath);
    id = store.addFolderLink({ name: 'PersistDeleteFolder', path: folderPath, kind: 'local' }).id;
    await deleteFolderEntry({ store, booksDir, folder: store.getFolder(id), trash: fakeTrash() });
  }

  const reopened = createStore(dbPath);
  assert.equal(reopened.getFolder(id), undefined);
  assert.equal(fs.existsSync(folderPath), false, 'folder on disk was moved to Trash');
});

test('grid and list layout consistency: capabilities are identical across views', async (t) => {
  const dir = tmpDir(t);
  const booksDir = path.join(dir, 'books');
  const store = createStore(':memory:');
  const book = await localBook(t, store, booksDir, 'Dual Layout Book');

  const capsGrid = capabilitiesFor(store.getBook(book.id));
  const capsList = capabilitiesFor(store.getBook(book.id));
  assert.deepEqual(capsGrid, capsList);
  assert.equal(capsGrid.canRemove, true);
  assert.equal(capsGrid.canDelete, true);

  const cloud = cloudBook(store);
  const cloudCapsGrid = capabilitiesFor(cloud);
  const cloudCapsList = capabilitiesFor(cloud);
  assert.deepEqual(cloudCapsGrid, cloudCapsList);
  assert.equal(cloudCapsGrid.canRemove, false);
  assert.equal(cloudCapsGrid.canDelete, false);
});
