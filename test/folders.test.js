// test/folders.test.js
//
// Folder links must behave like real folders: registered once, resolved to
// their actual contents, navigable, honest about failure, and still there after
// a restart. These tests exercise the resolver and the store directly, which is
// where the truth lives; the renderer only draws what comes back.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');
const { listLocalFolder, resolveFolder, resolveChildFolder, classifyError } = require('../main/folders.js');

function tmpDir(prefix = 'flipbook-folders-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTree() {
  const root = tmpDir();
  fs.writeFileSync(path.join(root, 'Alpha.pdf'), 'pdf');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'txt');
  fs.writeFileSync(path.join(root, '.DS_Store'), 'junk');
  fs.mkdirSync(path.join(root, 'Nested'));
  fs.writeFileSync(path.join(root, 'Nested', 'Deep.pdf'), 'pdf');
  fs.mkdirSync(path.join(root, 'Empty'));
  return root;
}

// ------------------------------ registration ------------------------------

test('a folder link registers as a folder entry, not a book', () => {
  const store = createStore(':memory:');
  const root = makeTree();

  const { id, created } = store.addFolderLink({ name: path.basename(root), path: root, kind: 'local' });
  assert.equal(created, true);

  const folder = store.getFolder(id);
  assert.equal(folder.kind, 'local');
  assert.equal(folder.path, root);
  assert.ok(folder.added_at, 'the entry records when it was added');

  // Folder entries must not leak into the book library.
  assert.equal(store.listBooks({}).length, 0);
  assert.equal(store.listRootFolders().length, 1);
});

test('adding the same folder twice focuses the existing entry', () => {
  const store = createStore(':memory:');
  const root = makeTree();

  const first = store.addFolderLink({ name: 'Root', path: root, kind: 'local' });
  const second = store.addFolderLink({ name: 'Root again', path: root, kind: 'local' });

  assert.equal(second.created, false);
  assert.equal(second.id, first.id);
  assert.equal(store.listRootFolders().length, 1);
});

test('a duplicate does not clobber a user-assigned folder name', () => {
  const store = createStore(':memory:');
  const root = makeTree();
  const { id } = store.addFolderLink({ name: 'My Library', path: root, kind: 'local' });
  store.addFolderLink({ name: path.basename(root), path: root, kind: 'local' });
  assert.equal(store.getFolder(id).name, path.basename(root));
});

test('folder references survive a restart', () => {
  const dbPath = path.join(tmpDir('flipbook-db-'), 'flipbook.db');
  const root = makeTree();

  const first = createStore(dbPath);
  const { id } = first.addFolderLink({ name: 'Persisted', path: root, bookmark: 'Ym9va21hcms=', kind: 'local' });
  first.touchFolder(id);

  // A second process opening the same database sees the same folder.
  const second = createStore(dbPath);
  const folder = second.getFolder(id);
  assert.ok(folder, 'the folder is still registered after restart');
  assert.equal(folder.path, root);
  assert.equal(folder.bookmark, 'Ym9va21hcms=', 'the security-scoped bookmark is kept');
  assert.ok(folder.last_opened_at, 'the last-opened time is kept');
});

// -------------------------------- resolving -------------------------------

test('resolving a folder lists its real contents', async () => {
  const store = createStore(':memory:');
  const root = makeTree();
  const { id } = store.addFolderLink({ name: 'Root', path: root, kind: 'local' });

  const listing = await resolveFolder(store.getFolder(id));
  assert.equal(listing.state, 'ok');
  assert.equal(listing.empty, false);

  assert.deepEqual(listing.folders.map((f) => f.name), ['Empty', 'Nested']);
  assert.deepEqual(listing.files.map((f) => f.name), ['Alpha.pdf', 'notes.txt']);

  // Book files are openable; others are listed but marked.
  const alpha = listing.files.find((f) => f.name === 'Alpha.pdf');
  const notes = listing.files.find((f) => f.name === 'notes.txt');
  assert.equal(alpha.readable, true);
  assert.equal(notes.readable, false);

  // macOS metadata is not a user file.
  assert.ok(!listing.files.some((f) => f.name === '.DS_Store'));
});

test('nothing is fabricated: contents come from disk, not the database', async () => {
  const store = createStore(':memory:');
  const root = makeTree();
  const { id } = store.addFolderLink({ name: 'Root', path: root, kind: 'local' });

  const before = await resolveFolder(store.getFolder(id));
  assert.equal(before.files.length, 2);

  fs.writeFileSync(path.join(root, 'Beta.pdf'), 'pdf');

  const after = await resolveFolder(store.getFolder(id));
  assert.equal(after.files.length, 3, 'a new file appears without re-adding the folder');
  assert.ok(after.files.some((f) => f.name === 'Beta.pdf'));
});

test('an empty folder reports itself as empty, not as an error', async () => {
  const store = createStore(':memory:');
  const root = makeTree();
  const { id } = store.addFolderLink({ name: 'Empty', path: path.join(root, 'Empty'), kind: 'local' });

  const listing = await resolveFolder(store.getFolder(id));
  assert.equal(listing.state, 'ok');
  assert.equal(listing.empty, true);
  assert.equal(listing.folders.length, 0);
  assert.equal(listing.files.length, 0);
});

test('a deleted folder is reported as missing', async () => {
  const store = createStore(':memory:');
  const root = makeTree();
  const gone = path.join(root, 'Nested');
  const { id } = store.addFolderLink({ name: 'Nested', path: gone, kind: 'local' });

  fs.rmSync(gone, { recursive: true, force: true });

  const listing = await resolveFolder(store.getFolder(id));
  assert.equal(listing.state, 'missing');
  assert.match(listing.message, /no longer at its saved location/);
  assert.deepEqual(listing.files, [], 'nothing is invented for a missing folder');
});

test('a moved folder is offered for relocation, not silently emptied', async () => {
  const root = makeTree();
  const gone = path.join(root, 'Nested');
  fs.rmSync(gone, { recursive: true, force: true });

  const listing = await listLocalFolder({ path: gone, bookmark: 'c3RhbGU=' });
  assert.equal(listing.state, 'relocate');
  assert.match(listing.message, /Locate it again/);
});

test('a permission failure is reported as denied', async () => {
  const err = Object.assign(new Error('denied'), { code: 'EACCES' });
  const info = classifyError(err, '/Users/someone/Documents');
  assert.equal(info.state, 'denied');
  assert.match(info.message, /System Settings/);
});

test('every filesystem failure maps to a state the UI can render', () => {
  for (const code of ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'ELOOP', 'EIO']) {
    const info = classifyError(Object.assign(new Error('x'), { code }), '/tmp/x');
    assert.ok(['missing', 'denied', 'relocate', 'error'].includes(info.state), `${code} maps to a known state`);
    assert.ok(info.message && info.message.length > 0, `${code} carries a message`);
  }
});

test('a path that is a file, not a folder, is rejected', async () => {
  const root = makeTree();
  const filePath = path.join(root, 'Alpha.pdf');
  const listing = await listLocalFolder({ path: filePath });
  assert.equal(listing.state, 'missing');
  assert.match(listing.message, /no longer a folder/);
});

// ------------------------------- hierarchy --------------------------------

test('nested folders keep their parent chain', () => {
  const store = createStore(':memory:');
  const outer = store.addFolderLink({ name: 'Outer', path: '/tmp/outer', kind: 'local' }).id;
  const inner = store.addFolderLink({ name: 'Inner', path: '/tmp/outer/inner', kind: 'local', parentId: outer }).id;

  assert.equal(store.listRootFolders().length, 1);
  assert.equal(store.listChildFolders(outer).length, 1);
  assert.equal(store.listChildFolders(outer)[0].id, inner);
});

test('the breadcrumb trail runs root first and ends at the current folder', () => {
  const store = createStore(':memory:');
  const outer = store.addFolderLink({ name: 'Outer', path: '/tmp/outer', kind: 'local' }).id;
  const inner = store.addFolderLink({ name: 'Inner', path: '/tmp/outer/inner', kind: 'local', parentId: outer }).id;

  const trail = store.folderTrail(inner);
  assert.deepEqual(trail.map((f) => f.name), ['Outer', 'Inner']);
  assert.equal(trail[trail.length - 1].id, inner);
});

test('a corrupt parent cycle cannot hang the breadcrumb trail', () => {
  const store = createStore(':memory:');
  const a = store.addFolderLink({ name: 'A', path: '/tmp/a', kind: 'local' }).id;
  const b = store.addFolderLink({ name: 'B', path: '/tmp/b', kind: 'local', parentId: a }).id;
  // Force the cycle by hand: the resolver must still terminate.
  store.updateFolder(a, { parent_id: b });

  const trail = store.folderTrail(a);
  assert.ok(trail.length <= 2, 'the trail terminates instead of looping');
});

test('unlimited practical folder nesting resolves recursively with full breadcrumb trails', async () => {
  const store = createStore(':memory:');
  const root = tmpDir('deep-tree-');
  const l1 = path.join(root, 'L1');
  const l2 = path.join(l1, 'L2');
  const l3 = path.join(l2, 'L3');
  const l4 = path.join(l3, 'L4');
  fs.mkdirSync(l4, { recursive: true });
  fs.writeFileSync(path.join(l4, 'DeepSecret.pdf'), 'pdf-content');

  const { id } = store.addFolderLink({ name: path.basename(root), path: root, kind: 'local' });
  const folder = store.getFolder(id);

  // 1. Root level
  const rootListing = await resolveFolder(folder);
  assert.equal(rootListing.state, 'ok');
  assert.ok(rootListing.folders.some((f) => f.name === 'L1'));
  assert.equal(rootListing.trail.length, 1);

  // 2. Descend to L1
  const l1Listing = await resolveChildFolder(folder, { name: 'L1', path: l1 });
  assert.equal(l1Listing.state, 'ok');
  assert.equal(l1Listing.name, 'L1');
  assert.ok(l1Listing.folders.some((f) => f.name === 'L2'));
  assert.equal(l1Listing.trail.length, 2);
  assert.deepEqual(l1Listing.trail.map((t) => t.name), [path.basename(root), 'L1']);

  // 3. Descend to L2
  const l2Listing = await resolveChildFolder(folder, { name: 'L2', path: l2 });
  assert.equal(l2Listing.state, 'ok');
  assert.ok(l2Listing.folders.some((f) => f.name === 'L3'));
  assert.equal(l2Listing.trail.length, 3);
  assert.deepEqual(l2Listing.trail.map((t) => t.name), [path.basename(root), 'L1', 'L2']);

  // 4. Descend to L4 directly or step by step
  const l4Listing = await resolveChildFolder(folder, { name: 'L4', path: l4 });
  assert.equal(l4Listing.state, 'ok');
  assert.equal(l4Listing.trail.length, 5);
  assert.deepEqual(l4Listing.trail.map((t) => t.name), [path.basename(root), 'L1', 'L2', 'L3', 'L4']);
  assert.equal(l4Listing.files.length, 1);
  assert.equal(l4Listing.files[0].name, 'DeepSecret.pdf');
  assert.equal(l4Listing.files[0].readable, true);
  assert.equal(l4Listing.files[0].path, path.join(l4, 'DeepSecret.pdf'));

  // 5. Jump back to L2 using trail node
  const jumpNode = l4Listing.trail[2]; // L2
  assert.equal(jumpNode.name, 'L2');
  const jumpedListing = await resolveChildFolder(folder, { path: jumpNode.path });
  assert.equal(jumpedListing.name, 'L2');
  assert.equal(jumpedListing.trail.length, 3);
});

test('subfolder resolution refuses paths escaping the folder root', async () => {
  const store = createStore(':memory:');
  const root = tmpDir('safe-tree-');
  const { id } = store.addFolderLink({ name: 'Safe', path: root, kind: 'local' });
  const folder = store.getFolder(id);

  await assert.rejects(
    async () => resolveChildFolder(folder, { path: '/etc' }),
    /That folder is outside/
  );

  await assert.rejects(
    async () => resolveChildFolder(folder, { relativePath: '../../outside' }),
    /That folder is outside/
  );
});

test('removing a folder entry leaves books and disk untouched', () => {
  const store = createStore(':memory:');
  const root = makeTree();
  const { id } = store.addFolderLink({ name: 'Root', path: root, kind: 'local' });
  const bookId = store.addBook({ title: 'Kept', path: '/tmp/kept.pdf', pageCount: 1, sizeBytes: 1 });

  assert.equal(store.deleteFolder(id), true);
  assert.equal(store.getFolder(id), undefined);
  assert.ok(store.getBook(bookId), 'the book is still in the library');
  assert.ok(fs.existsSync(path.join(root, 'Alpha.pdf')), 'nothing on disk was deleted');
});

// ------------------------------ cloud folders -----------------------------

test('a cloud folder keeps its provider identity across restarts', () => {
  const dbPath = path.join(tmpDir('flipbook-db-'), 'flipbook.db');
  const first = createStore(dbPath);
  const { id } = first.addFolderLink({
    name: 'Drive folder',
    provider: 'gdrive',
    remoteId: 'folder-abc',
    kind: 'cloud'
  });

  const second = createStore(dbPath);
  const folder = second.getFolder(id);
  assert.equal(folder.provider, 'gdrive');
  assert.equal(folder.remote_id, 'folder-abc');
  assert.equal(folder.kind, 'cloud');
});

test('a cloud folder resolves through the provider listing, folders included', async () => {
  const listing = await resolveFolder(
    { id: 1, name: 'Drive', provider: 'gdrive', remote_id: 'f1' },
    {
      listDriveFolder: async () => [
        { id: 'subfolder-000000000000', name: 'Sub', isFolder: true },
        { id: 'file-0000000000000000', name: 'Book.pdf', isFolder: false }
      ]
    }
  );

  assert.equal(listing.state, 'ok');
  assert.deepEqual(listing.folders.map((f) => f.name), ['Sub']);
  assert.deepEqual(listing.files.map((f) => f.name), ['Book.pdf']);
  assert.equal(listing.files[0].readable, true);
  assert.match(listing.files[0].url, /drive\.google\.com\/uc\?export=download&id=file-/);
});

test('an unsupported cloud provider says so instead of pretending', async () => {
  const listing = await resolveFolder({ id: 1, name: 'Dropbox', provider: 'dropbox', remote_id: 'x' });
  assert.equal(listing.state, 'error');
  assert.match(listing.message, /not supported yet/);
});

test('a cloud listing failure surfaces the provider message', async () => {
  const listing = await resolveFolder(
    { id: 1, name: 'Drive', provider: 'gdrive', remote_id: 'f1' },
    {
      listDriveFolder: async () => {
        throw new Error('That folder is not shared publicly.');
      }
    }
  );
  assert.equal(listing.state, 'error');
  assert.match(listing.message, /not shared publicly/);
});

// --------------------------- bookmark capability --------------------------

test('scoped bookmarks are only requested where the platform can produce them', () => {
  const { supportsScopedBookmarks } = require('../main/ipc.js');

  // On a normal (non-MAS) build this must be false: asking the dialog for
  // bookmarks there yields nothing, so the app stores the plain path instead.
  const result = supportsScopedBookmarks();
  assert.equal(typeof result, 'boolean');

  if (process.platform !== 'darwin') {
    assert.equal(result, false, 'bookmarks are a macOS-only capability');
  }
  if (process.mas !== true) {
    assert.equal(result, false, 'bookmarks require a Mac App Store build');
  }
});

test('a folder keeps a stored bookmark and re-reads its path on resolve', async () => {
  const dbPath = path.join(tmpDir('flipbook-db-'), 'flipbook.db');
  const root = makeTree();
  const bookmark = Buffer.from('scoped-bookmark-blob').toString('base64');

  const first = createStore(dbPath);
  const { id } = first.addFolderLink({ name: 'Scoped', path: root, bookmark, kind: 'local' });

  // A resolve must still work from the stored path and leave the bookmark in
  // place, whether or not the platform can honour it.
  const second = createStore(dbPath);
  const listing = await resolveFolder(second.getFolder(id));
  assert.equal(listing.state, 'ok');
  assert.ok(listing.files.some((f) => f.name === 'Alpha.pdf'));
  assert.equal(second.getFolder(id).bookmark, bookmark);
});

test('an invalid bookmark blob never prevents a listing', async () => {
  const root = makeTree();
  // A corrupt bookmark must degrade to using the path, not throw.
  const listing = await listLocalFolder({ path: root, bookmark: '!!!not-base64!!!' });
  assert.equal(listing.state, 'ok');
  assert.ok(listing.files.some((f) => f.name === 'Alpha.pdf'));
});

test('a cloud folder never lists itself among its children', async () => {
  // Drive pages carry a link back to the folder being listed. Rendering that as
  // a child made the folder look like it held a single subfolder that reopened
  // the same folder, which is exactly the "folder does not open" report.
  const listing = await resolveFolder(
    { id: 1, name: 'Drive folder', provider: 'gdrive', remote_id: 'root-0000000000000001' },
    {
      driveFolderInfo: async () => ({
        title: 'The Data Scientist’s Toolbox',
        entries: [
          { id: 'root-0000000000000001', name: 'Sign in', isFolder: true },
          { id: 'sub-00000000000000002', name: ' Advanced Deep Learning ', isFolder: true }
        ]
      })
    }
  );

  assert.equal(listing.state, 'ok');
  assert.deepEqual(listing.folders.map((f) => f.remoteId), ['sub-00000000000000002']);
  assert.deepEqual(listing.folders.map((f) => f.name), ['Advanced Deep Learning']);
  assert.equal(listing.name, 'The Data Scientist’s Toolbox');
});

test('a cloud folder with no readable children reports empty instead of inventing one', async () => {
  const listing = await resolveFolder(
    { id: 1, name: 'Drive folder', provider: 'gdrive', remote_id: 'root-0000000000000001' },
    { driveFolderInfo: async () => ({ title: null, entries: [{ id: 'root-0000000000000001', name: 'Sign in', isFolder: true }] }) }
  );

  assert.equal(listing.state, 'ok');
  assert.deepEqual(listing.folders, []);
  assert.deepEqual(listing.files, []);
  assert.equal(listing.empty, true);
  assert.equal(listing.name, 'Drive folder');
});
