// test/explorer-organize.test.js
// The only part of the Library Explorer that changes anything: collection moves,
// batch edits, renames, filesystem moves, and the Trash.
//
// The promises under test are the ones a user would notice being broken:
// a cloud document is never touched on disk, a rename keeps the document's
// identity, and something moved to the Trash comes back with its tags.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../main/store.js');
const { migrateExplorer } = require('../main/explorer/schema.js');
const { createIndexService } = require('../main/explorer/index-service.js');
const { createOrganizeService } = require('../main/explorer/organize-service.js');
const { createQueryService } = require('../main/explorer/query-service.js');

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-explorer-org-'));
  const trashDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-explorer-trash-'));
  const store = createStore(':memory:');
  migrateExplorer(store._db);
  const index = createIndexService({ store, booksDir: root });
  const organize = createOrganizeService({
    store,
    booksDir: root,
    indexService: index,
    // The platform's Trash is injected in the app; here it is a directory, which
    // keeps the test honest about *moving* a file and never deleting one.
    trash: async (target) => {
      const destination = path.join(trashDir, path.basename(target));
      fs.renameSync(target, destination);
      return destination;
    },
    trashDirs: [trashDir]
  });
  return { root, trashDir, store, index, organize, query: createQueryService({ store }) };
}

function write(file, bytes = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return file;
}

async function seeded() {
  const context = workspace();
  const file = write(path.join(context.root, 'Papers', 'paper.pdf'), Buffer.alloc(400, 1));
  write(path.join(context.root, 'Papers', 'notes.md'), '# notes');
  await context.index.scan({});
  const doc = context.store.listAll({}).find((row) => row.format === 'pdf');
  return { ...context, file, doc };
}

test('a collection move changes the row and no file', async () => {
  const { store, organize, doc, file } = await seeded();
  const before = fs.statSync(file).mtimeMs;
  const folder = organize.createFolder({ name: 'Reading List' }).folder;

  const report = await organize.move({ ids: [doc.id], folderId: folder.id });

  assert.equal(report.ok, true);
  assert.deepEqual(report.moved, [doc.id]);
  assert.equal(store.getBook(doc.id).folder_id, folder.id);
  assert.equal(fs.statSync(file).mtimeMs, before, 'the file is untouched');

  const cleared = await organize.move({ ids: [doc.id], folderId: null });
  assert.equal(cleared.ok, true);
  assert.equal(store.getBook(doc.id).folder_id, null);
});

test('a document cannot be moved into a folder link by mistake', async () => {
  const { store, organize, doc, root } = await seeded();
  const link = store.addFolderLink({ name: 'Papers', path: path.join(root, 'Papers'), kind: 'local' });
  assert.ok(link.id, 'the link was created');
  await assert.rejects(
    () => organize.move({ ids: [doc.id], folderId: link.id }),
    /not a collection/
  );
});

test('batch operations apply to every selected document', async () => {
  const { store, organize, doc } = await seeded();
  const note = store.listAll({}).find((row) => row.format === 'md');
  const ids = [doc.id, note.id];

  await organize.batch({ ids, op: 'favorite' });
  assert.equal(store.getBook(doc.id).is_favorite, 1);
  assert.equal(store.getBook(note.id).is_favorite, 1);

  await organize.batch({ ids, op: 'addTag', value: 'control' });
  assert.deepEqual(store.listBookTags(doc.id), ['control']);

  await organize.batch({ ids, op: 'addTag', value: 'control' });
  assert.deepEqual(store.listBookTags(doc.id), ['control'], 'adding the same tag twice is idempotent');

  await organize.batch({ ids, op: 'removeTag', value: 'control' });
  assert.deepEqual(store.listBookTags(doc.id), []);

  await organize.batch({ ids, op: 'markUnread' });
  assert.equal(store.getBook(doc.id).reading_state, 'unread');

  await organize.batch({ ids, op: 'markRead' });
  assert.equal(store.getBook(doc.id).reading_state, 'completed');

  await organize.batch({ ids, op: 'archive' });
  assert.equal(store.getBook(doc.id).reading_state, 'archived');

  await organize.batch({ ids, op: 'restoreReading' });
  assert.equal(store.getBook(doc.id).reading_state, null);

  await assert.rejects(() => organize.batch({ ids, op: 'explode' }), /Unknown batch operation/);
});

test('categories can be assigned and removed in a batch', async () => {
  const { store, organize, doc } = await seeded();
  const category = store.addCategory({ name: 'Physics' });

  await organize.batch({ ids: [doc.id], op: 'assignCategory', value: category.id });
  assert.deepEqual(store.getBookCategories(doc.id).map((entry) => entry.id), [category.id]);

  await organize.batch({ ids: [doc.id], op: 'removeCategory', value: category.id });
  assert.deepEqual(store.getBookCategories(doc.id), []);
});

test('renaming a document title does not rename the file', async () => {
  const { store, organize, doc, file } = await seeded();
  const report = await organize.rename({ id: doc.id, title: 'A Better Title' });

  assert.equal(report.ok, true);
  assert.equal(store.getBook(doc.id).title, 'A Better Title');
  assert.equal(path.basename(store.getBook(doc.id).path), 'paper.pdf');
  assert.ok(fs.existsSync(file));
});

test('renaming the file keeps the extension and follows the row', async () => {
  const { store, organize, doc, root } = await seeded();
  const report = await organize.renameFile({ id: doc.id, name: 'renamed' });

  assert.equal(report.ok, true);
  assert.ok(report.book.path.endsWith('renamed.pdf'));
  assert.ok(fs.existsSync(report.book.path));
  assert.ok(!fs.existsSync(path.join(root, 'Papers', 'paper.pdf')));
  assert.equal(report.book.id, doc.id);

  await assert.rejects(() => organize.renameFile({ id: doc.id, name: 'bad/name' }), /path separator/);
});

test('moving a file to another directory moves the file and the row together', async () => {
  const { store, organize, doc, root } = await seeded();
  const destination = path.join(root, 'Archive');
  fs.mkdirSync(destination);

  const report = await organize.moveToDirectory({ ids: [doc.id], directory: destination });

  assert.equal(report.ok, true);
  assert.equal(report.moved.length, 1);
  assert.equal(path.dirname(store.getBook(doc.id).path), destination);
  assert.ok(fs.existsSync(path.join(destination, 'paper.pdf')));
});

test('a file move never overwrites an existing file', async () => {
  const { organize, doc, root } = await seeded();
  const destination = path.join(root, 'Archive');
  write(path.join(destination, 'paper.pdf'), 'someone else');

  const report = await organize.moveToDirectory({ ids: [doc.id], directory: destination });

  assert.equal(report.moved.length, 0);
  assert.equal(report.refused.length, 1);
  assert.match(report.refused[0].reason, /already exists/);
  assert.equal(fs.readFileSync(path.join(destination, 'paper.pdf'), 'utf8'), 'someone else');
});

test('a cloud document is never moved or trashed on disk', async () => {
  const { store, organize } = workspace();
  const id = store.addBook({ title: 'Cloud Paper', path: 'gdrive:/papers/cloud.pdf' });
  store.updateBook(id, { origin: 'remote', source: 'remote', remoteProvider: 'google-drive' });
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-explorer-dest-'));

  const move = await organize.moveToDirectory({ ids: [id], directory: destination });
  assert.equal(move.moved.length, 0);
  assert.match(move.refused[0].reason, /cloud document is never moved/i);

  const trashed = await organize.trash({ ids: [id] });
  assert.equal(trashed.trashed.length, 0);
  assert.match(trashed.refused[0].reason, /never deleted/i);
  assert.equal(store.getBook(id).deleted_at, null);

  // Metadata is still allowed: the reader's own facts are not the provider's.
  const batch = await organize.batch({ ids: [id], op: 'favorite' });
  assert.equal(batch.changed.length, 1);
});

test('the Trash keeps the document, and restore brings it back with its tags', async () => {
  const { store, organize, index, doc, file, trashDir } = await seeded();
  store.setBookTags(doc.id, ['keep me']);
  store.addNote(doc.id, 7, 'a note worth keeping');

  const report = await organize.trash({ ids: [doc.id] });
  assert.equal(report.trashed.length, 1);
  assert.equal(report.trashed[0].restorable, true);
  assert.ok(!fs.existsSync(file), 'the file left its place');
  assert.ok(fs.existsSync(report.trashed[0].trashPath), 'the file is recoverable');

  const row = store.getBook(doc.id);
  assert.ok(row, 'the row survives');
  assert.ok(row.deleted_at, 'the row is marked deleted');
  assert.equal(row.storage_status, 'missing');

  const list = organize.trashList();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, doc.title);
  assert.equal(list[0].restorable, true);

  const restored = await organize.restore({ trashId: report.trashed[0].trashId });
  assert.equal(restored.ok, true);
  assert.ok(fs.existsSync(restored.path));
  assert.equal(store.getBook(doc.id).deleted_at, null);
  assert.deepEqual(store.listBookTags(doc.id), ['keep me']);
  assert.equal(store.listNotes(doc.id).length, 1);
  assert.equal(organize.trashList().length, 0);

  // The next scan confirms the file rather than inventing a second document.
  await index.scan({});
  assert.equal(store.listAll({}).length, 2);
  assert.equal(fs.existsSync(path.join(trashDir, path.basename(file))), false, 'the Trash copy is gone once restored');
});

test('restoring refuses to overwrite a file that came back on its own', async () => {
  const { organize, doc, file } = await seeded();
  const report = await organize.trash({ ids: [doc.id] });
  write(file, 'a different file at the same path');

  await assert.rejects(
    () => organize.restore({ trashId: report.trashed[0].trashId }),
    /already exists/
  );
  assert.equal(fs.readFileSync(file, 'utf8'), 'a different file at the same path');
});

test('trashed documents leave the list and the facets', async () => {
  const { store, organize, query, doc } = await seeded();
  assert.equal(query.snapshot({ scope: 'offline' }).total, 2);

  await organize.trash({ ids: [doc.id] });

  assert.equal(query.snapshot({ scope: 'offline' }).total, 1);
  assert.equal(query.facets({ scope: 'offline' }).totals.documents, 1);
  assert.equal(store.listAll({}).length, 2, 'the row is still there for restore');
});

test('smart collections can be created, edited and deleted', async () => {
  const { organize } = workspace();

  const created = organize.createSmartCollection({
    name: 'Physics reading',
    rule: { match: 'all', conditions: [{ field: 'tag', op: 'eq', value: 'physics' }] }
  });
  assert.equal(created.ok, true);
  assert.ok(created.collection.id);

  const updated = organize.updateSmartCollection(created.collection.id, { name: 'Physics' });
  assert.equal(updated.collection.name, 'Physics');

  const renamed = organize.smartCollections().find((entry) => entry.id === created.collection.id);
  assert.equal(renamed.name, 'Physics');

  const removed = organize.deleteSmartCollection(created.collection.id);
  assert.equal(removed.ok, true);
  assert.ok(!organize.smartCollections().some((entry) => entry.id === created.collection.id));
});

test('an unusable smart collection is rejected before it is stored', () => {
  const { organize } = workspace();
  assert.throws(
    () => organize.createSmartCollection({ name: 'Broken', rule: { match: 'all', conditions: [] } }),
    /at least one condition/
  );
  assert.throws(
    () => organize.createSmartCollection({ name: 'Broken', rule: { match: 'all', conditions: [{ field: 'wat', op: 'eq', value: 1 }] } }),
    /Unknown condition field/
  );
  assert.throws(() => organize.createSmartCollection({ name: '  ', rule: { match: 'all', conditions: [{ field: 'tag', op: 'eq', value: 'x' }] } }), /needs a name/);
});

test('duplicate detection is exposed through the organize service', async () => {
  const { organize, root, index } = workspace();
  write(path.join(root, 'a.pdf'), Buffer.alloc(220, 3));
  write(path.join(root, 'b.pdf'), Buffer.alloc(220, 3));
  await index.scan({});

  const groups = await organize.detectDuplicates();
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 2);
});

test('a batch operation reports ids it could not find instead of throwing', async () => {
  const { organize, doc } = await seeded();
  const report = await organize.batch({ ids: [doc.id, 999999], op: 'favorite' });
  assert.equal(report.ok, true);
  assert.equal(report.changed.length, 1);
  assert.equal(report.refused.length, 1);
  assert.match(report.refused[0].reason, /no longer in the library/);
});
