// test/explorer-index.test.js
// The Library Explorer's indexing service, driven against a real directory.
//
// These assertions are about promises the feature makes to the user: a second
// scan does nothing, a renamed file is the same document, a missing file keeps
// its row, and a permission error is reported rather than thrown.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../main/store.js');
const { migrateExplorer } = require('../main/explorer/schema.js');
const { createIndexService } = require('../main/explorer/index-service.js');

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-explorer-index-'));
  const store = createStore(':memory:');
  migrateExplorer(store._db);
  const service = createIndexService({ store, booksDir: dir });
  return { dir, store, service };
}

function write(file, bytes = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return file;
}

test('a scan indexes supported documents and ignores everything else', async () => {
  const { dir, store, service } = workspace();
  write(path.join(dir, 'Papers', 'attention.pdf'), Buffer.alloc(900, 1));
  write(path.join(dir, 'Papers', 'notes.md'), '# notes');
  write(path.join(dir, 'Papers', 'cover.jpg'), 'not a document');

  const report = await service.scan({});

  assert.equal(report.ok, true);
  assert.equal(report.indexed, 2, 'the pdf and the note are indexed');
  assert.equal(report.errors.length, 0);
  const rows = store.listAll({});
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.format).sort(), ['md', 'pdf']);
  assert.equal(store.listAll({}).find((row) => row.format === 'pdf').storage_status, 'unknown');
});

test('a second scan of an unchanged tree does no per-file work', async () => {
  const { dir, store, service } = workspace();
  write(path.join(dir, 'a.pdf'), Buffer.alloc(100, 1));
  write(path.join(dir, 'b.pdf'), Buffer.alloc(200, 2));

  await service.scan({});
  const second = await service.scan({});

  assert.equal(second.indexed, 0);
  assert.equal(second.updated, 0);
  assert.equal(second.skipped, 2);
  assert.equal(store.listAll({}).length, 2);
});

test('an edited file is re-indexed, an untouched one is not', async () => {
  const { dir, store, service } = workspace();
  const changed = write(path.join(dir, 'changed.pdf'), Buffer.alloc(100, 1));
  write(path.join(dir, 'same.pdf'), Buffer.alloc(100, 2));
  await service.scan({});

  fs.writeFileSync(changed, Buffer.alloc(140, 3));
  const report = await service.scan({});

  assert.equal(report.updated, 1);
  assert.equal(report.skipped, 1);
  assert.equal(store.listAll({}).length, 2);
});

test('a renamed file updates the same document instead of inserting a new one', async () => {
  const { dir, store, service } = workspace();
  const original = write(path.join(dir, 'first.pdf'), Buffer.alloc(320, 7));
  await service.scan({});

  const before = store.listAll({})[0];
  const noteId = store.addNote(before.id, 4, 'a marginal note');
  assert.ok(noteId);

  fs.renameSync(original, path.join(dir, 'second.pdf'));
  const report = await service.scan({});

  const rows = store.listAll({});
  assert.equal(rows.length, 1, 'a rename is not a new document');
  assert.equal(rows[0].id, before.id, 'the id survives the rename');
  assert.equal(path.basename(rows[0].path), 'second.pdf');
  assert.equal(report.updated, 1);
  assert.equal(store.listNotes(before.id).length, 1, 'notes survive a rename');
});

test('a moved file across directories is still the same document', async () => {
  const { dir, store, service } = workspace();
  const original = write(path.join(dir, 'one', 'paper.pdf'), Buffer.alloc(512, 5));
  await service.scan({});
  const before = store.listAll({})[0];

  fs.mkdirSync(path.join(dir, 'two'), { recursive: true });
  fs.renameSync(original, path.join(dir, 'two', 'paper.pdf'));
  await service.scan({});

  const rows = store.listAll({});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, before.id);
  assert.ok(rows[0].path.endsWith(path.join('two', 'paper.pdf')));
});

test('a missing file is marked, not deleted', async () => {
  const { dir, store, service } = workspace();
  const file = write(path.join(dir, 'gone.pdf'), Buffer.alloc(64, 1));
  await service.scan({});
  const row = store.listAll({})[0];
  store.setBookTags(row.id, ['keep me']);

  fs.unlinkSync(file);
  const report = await service.scan({});

  assert.equal(report.missing, 1);
  const after = store.getBook(row.id);
  assert.ok(after, 'the row survives');
  assert.equal(after.storage_status, 'missing');
  assert.deepEqual(store.listBookTags(row.id), ['keep me']);
});

test('a file that returns is restored without losing its id', async () => {
  const { dir, store, service } = workspace();
  const file = write(path.join(dir, 'returns.pdf'), Buffer.alloc(64, 1));
  await service.scan({});
  const row = store.listAll({})[0];

  fs.unlinkSync(file);
  await service.scan({});
  assert.equal(store.getBook(row.id).storage_status, 'missing');

  write(file, Buffer.alloc(64, 1));
  const report = await service.scan({});
  assert.equal(report.missing, 0);
  assert.equal(store.getBook(row.id).storage_status, 'unknown');
});

test('duplicate files are found by content, not by size alone', async () => {
  const { dir, service } = workspace();
  write(path.join(dir, 'one.pdf'), Buffer.alloc(300, 9));
  write(path.join(dir, 'two.pdf'), Buffer.alloc(300, 9));
  // Same byte length, different content: not a duplicate.
  write(path.join(dir, 'three.pdf'), Buffer.alloc(300, 4));
  await service.scan({});

  const groups = await service.duplicates({});
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].sizeBytes, 300);
  const names = groups[0].docs.map((doc) => path.basename(doc.path)).sort();
  assert.deepEqual(names, ['one.pdf', 'two.pdf']);
  assert.ok(groups[0].docs[0].contentHash);
});

test('an unreadable directory is reported and the scan continues', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('running as root, so permissions are not enforced');
    return;
  }
  const { dir, store, service } = workspace();
  write(path.join(dir, 'open', 'readable.pdf'), Buffer.alloc(80, 1));
  const locked = path.join(dir, 'locked');
  fs.mkdirSync(locked);
  write(path.join(locked, 'hidden.pdf'), Buffer.alloc(80, 2));
  fs.chmodSync(locked, 0o000);

  try {
    const report = await service.scan({});
    assert.equal(report.ok, true, 'the scan completes');
    assert.equal(report.indexed, 1, 'the readable document is indexed');
    assert.ok(report.errors.length >= 1, 'the unreadable directory is reported');
    assert.equal(store.listAll({}).length, 1);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test('a symlinked directory is not followed', async () => {
  const { dir, store, service } = workspace();
  write(path.join(dir, 'real', 'inside.pdf'), Buffer.alloc(50, 1));
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'loop'));

  const report = await service.scan({});
  assert.equal(report.ok, true);
  assert.equal(store.listAll({}).length, 1, 'the document is indexed once, not once per link');
});

test('the scan can be cancelled between files', async () => {
  const { dir, store, service } = workspace();
  for (let i = 0; i < 25; i += 1) write(path.join(dir, `doc-${i}.pdf`), Buffer.alloc(20 + i, 1));

  const controller = new AbortController();
  controller.abort();
  const report = await service.scan({ signal: controller.signal });

  assert.equal(report.ok, true);
  assert.equal(report.cancelled, true);
  assert.ok(store.listAll({}).length < 25, 'cancellation stops the walk');
});

test('status reports real counts and the roots it scanned', async () => {
  const { dir, store, service } = workspace();
  write(path.join(dir, 'a.pdf'), Buffer.alloc(10, 1));
  await service.scan({});

  const status = service.status();
  assert.equal(status.counts.total, 1);
  assert.equal(status.counts.offline, 1);
  assert.equal(status.counts.cloud, 0);
  assert.ok(status.roots.some((root) => root.path === dir));
  assert.ok(status.roots[0].lastScanAt);
  assert.equal(status.running, false);
  assert.ok(store.listAll({})[0].doc_uid.startsWith('fbk-'));
});

test('the indexer never writes to the filesystem', async () => {
  const { dir, service } = workspace();
  const file = write(path.join(dir, 'immutable.pdf'), 'original bytes');
  const before = fs.statSync(file).mtimeMs;

  await service.scan({});
  await service.scan({ full: true });

  assert.equal(fs.readFileSync(file, 'utf8'), 'original bytes');
  assert.equal(fs.statSync(file).mtimeMs, before);
});
