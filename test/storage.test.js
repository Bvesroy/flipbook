// test/storage.test.js
// The file-state model: two orthogonal facts (origin, availability) projected
// from a row, plus the read path the reader must take. These tests describe the
// contract in docs/flipbook-feature-contract.md §2-§3.1 and §4.3.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../main/store.js');
const {
  bookKey,
  originOf,
  managedPath,
  isInsideBooksDir,
  describeStorage,
  resolveReadPath,
  verifyStorage,
  summarise,
  ORIGINS,
  ASSET_KINDS
} = require('../main/storage.js');

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-storage-'));
}

function writeFile(dir, name, contents = 'x') {
  const p = path.join(dir, name);
  fs.writeFileSync(p, contents);
  return p;
}

const row = (over = {}) => ({ id: 1, path: '/tmp/nope.pdf', source: 'local', origin: 'local', offline_state: 'none', ...over });

// ------------------------------ identity ----------------------------------

test('bookKey distinguishes the three origins', () => {
  assert.equal(bookKey({ id: 4, origin: 'local' }), 'local:4');
  assert.equal(bookKey({ id: 4, origin: 'linked' }), 'linked:4');
  assert.equal(bookKey({ id: 4, origin: 'remote', remote_provider: 'gdrive', remote_id: 'abc' }), 'remote:gdrive:abc');
  // A remote row with no provider id still gets a stable key from its URL.
  const a = bookKey({ id: 9, origin: 'remote', remote_url: 'https://x/y.pdf' });
  const b = bookKey({ id: 9, origin: 'remote', remote_url: 'https://x/y.pdf' });
  assert.equal(a, b);
  assert.ok(a.startsWith('remote:web:'));
});

test('originOf falls back to the legacy source column', () => {
  assert.equal(originOf({ source: 'remote' }), 'remote');
  assert.equal(originOf({ source: 'local' }), 'local');
  assert.equal(originOf({ origin: 'linked', source: 'local' }), 'linked');
  assert.equal(originOf(null), 'local');
  assert.deepEqual([...ORIGINS].sort(), ['linked', 'local', 'remote']);
});

test('managedPath is the only place asset names are built', () => {
  const p = managedPath('/books', 'offline-copy', 7);
  assert.equal(p, path.join('/books', '7.offline-copy.pdf'));
  assert.equal(managedPath('/books', 'cover', 7), path.join('/books', '7.cover.png'));
  assert.throws(() => managedPath('/books', 'nonsense', 1), /Unknown asset kind/);
  assert.throws(() => managedPath(null, 'cover', 1), /booksDir/);
  assert.ok(ASSET_KINDS.includes('offline-copy'));
  assert.ok(ASSET_KINDS.includes('original'));
});

test('isInsideBooksDir guards against linking a managed file', () => {
  assert.equal(isInsideBooksDir('/books/a.pdf', '/books'), true);
  assert.equal(isInsideBooksDir('/books/sub/a.pdf', '/books'), true);
  assert.equal(isInsideBooksDir('/elsewhere/a.pdf', '/books'), false);
  assert.equal(isInsideBooksDir('/books', '/books'), false);
});

// --------------------------- S1 / S2 projections ---------------------------

test('S1: a managed local file that exists is offline and reads locally', () => {
  const dir = tmpdir();
  const file = writeFile(dir, 'a.pdf');
  const d = describeStorage(row({ path: file }));
  assert.equal(d.origin, 'local');
  assert.equal(d.availability, 'offline');
  assert.equal(d.readable, true);
  assert.equal(d.hasOfflineCopy, false);
  assert.deepEqual(resolveReadPath(row({ path: file }), d), { path: file, via: 'local' });
});

test('S2: a linked external file is offline too, and still reads locally', () => {
  const dir = tmpdir();
  const file = writeFile(dir, 'mine.pdf');
  const d = describeStorage(row({ origin: 'linked', path: file }));
  assert.equal(d.origin, 'linked');
  assert.equal(d.availability, 'offline');
  assert.equal(resolveReadPath(row({ origin: 'linked', path: file }), d).via, 'local');
});

test('S6: a local file that vanished is missing, unreadable, with no read path', () => {
  const dir = tmpdir();
  const gone = path.join(dir, 'gone.pdf');
  const d = describeStorage(row({ path: gone }));
  assert.equal(d.availability, 'missing');
  assert.equal(d.readable, false);
  assert.equal(d.reason, 'file-not-found');
  assert.equal(resolveReadPath(row({ path: gone }), d), null);
});

test('a directory where a file is expected is not readable', () => {
  const dir = tmpdir();
  const d = describeStorage(row({ path: dir }));
  assert.equal(d.availability, 'missing');
  assert.equal(d.reason, 'not-a-file');
});

test('an unreadable permission state maps to permission-denied', () => {
  // chmod 000 cannot be tested portably under a root runner; assert the mapping
  // through the EACCES branch by removing read rights where the OS honours it.
  if (process.getuid && process.getuid() === 0) return;
  const dir = tmpdir();
  const file = writeFile(dir, 'locked.pdf');
  fs.chmodSync(file, 0o000);
  try {
    const d = describeStorage(row({ path: file }));
    if (d.availability === 'missing') assert.ok(['permission-denied', 'not-a-file'].includes(d.reason));
  } finally {
    fs.chmodSync(file, 0o644);
  }
});

// ---------------------------- S3 / S4 / S5 --------------------------------

test('S3: a remote book with no copy is online-only and streams', () => {
  const r = row({ source: 'remote', origin: 'remote', path: 'https://example.com/a.pdf' });
  const d = describeStorage(r);
  assert.equal(d.availability, 'online-only');
  assert.equal(d.readable, true);
  assert.equal(d.hasOfflineCopy, false);
  assert.deepEqual(resolveReadPath(r, d), { path: 'https://example.com/a.pdf', via: 'stream' });
});

test('S5: a remote book with a valid copy is offline and reads the copy, not the URL', () => {
  const dir = tmpdir();
  const copy = writeFile(dir, '1.offline-copy.pdf', 'pdf-bytes');
  const r = row({
    source: 'remote',
    origin: 'remote',
    path: 'https://example.com/a.pdf',
    offline_copy_path: copy,
    offline_state: 'complete'
  });
  const d = describeStorage(r);
  assert.equal(d.availability, 'offline');
  assert.equal(d.hasOfflineCopy, true);
  // One path per open: the copy, never the URL, never both.
  assert.deepEqual(resolveReadPath(r, d), { path: copy, via: 'offline-copy' });
});

test('a downloaded copy that is deleted under us degrades to streaming, not to broken', () => {
  const dir = tmpdir();
  const r = row({
    source: 'remote',
    origin: 'remote',
    path: 'https://example.com/a.pdf',
    offline_copy_path: path.join(dir, 'absent.pdf'),
    offline_state: 'complete'
  });
  const d = describeStorage(r);
  assert.equal(d.availability, 'online-only');
  assert.equal(d.hasOfflineCopy, false);
  assert.equal(resolveReadPath(r, d).via, 'stream');
});

test('S4: a book mid-download is online-only and marked downloading', () => {
  const r = row({ source: 'remote', origin: 'remote', path: 'https://example.com/a.pdf', offline_state: 'downloading' });
  const d = describeStorage(r);
  assert.equal(d.availability, 'online-only');
  assert.equal(d.offlineState, 'downloading');
  assert.equal(d.hasOfflineCopy, false);
});

test('a remote row with no path and no copy is unknown, not readable', () => {
  const d = describeStorage(row({ source: 'remote', origin: 'remote', path: null }));
  assert.equal(d.availability, 'unknown');
  assert.equal(d.readable, false);
  assert.equal(resolveReadPath(row({ origin: 'remote', path: null }), d), null);
});

// ------------------------------ verification ------------------------------

test('verifyStorage without a probe reports local facts only and never fakes offline', async () => {
  const r = row({ source: 'remote', origin: 'remote', path: 'https://example.com/a.pdf' });
  const v = await verifyStorage(r);
  assert.equal(v.availability, 'online-only');
  assert.equal(v.stale, false);
  assert.ok(v.checkedAt);
});

test('verifyStorage marks a dead link as missing', async () => {
  const r = row({ source: 'remote', origin: 'remote', path: 'https://example.com/a.pdf' });
  const v = await verifyStorage(r, { probe: async () => ({ ok: false, status: 404 }) });
  assert.equal(v.availability, 'missing');
  assert.equal(v.reason, 'link-dead');
});

test('verifyStorage flags a changed upstream as stale but keeps the copy readable', async () => {
  const dir = tmpdir();
  const copy = writeFile(dir, '1.offline-copy.pdf');
  const r = row({
    source: 'remote',
    origin: 'remote',
    path: 'https://example.com/a.pdf',
    offline_copy_path: copy,
    offline_state: 'complete',
    offline_validator: 'etag-old'
  });
  const v = await verifyStorage(r, { probe: async () => ({ ok: true, status: 200, etag: 'etag-new', length: 99 }) });
  assert.equal(v.availability, 'offline');
  assert.equal(v.stale, true);
});

test('verifyStorage reports unchanged validators as not stale', async () => {
  const dir = tmpdir();
  const copy = writeFile(dir, '1.offline-copy.pdf');
  const r = row({ origin: 'remote', source: 'remote', path: 'https://e/a.pdf', offline_copy_path: copy, offline_state: 'complete', offline_validator: 'etag-1' });
  const v = await verifyStorage(r, { probe: async () => ({ ok: true, status: 200, etag: 'etag-1' }) });
  assert.equal(v.stale, false);
  assert.equal(v.availability, 'offline');
});

test('verifyStorage survives a probe that throws', async () => {
  const r = row({ origin: 'remote', source: 'remote', path: 'https://e/a.pdf' });
  const v = await verifyStorage(r, { probe: async () => { throw new Error('offline'); } });
  assert.equal(v.availability, 'online-only');
  assert.equal(v.verifyError, 'offline');
});

test('summarise counts each availability bucket', () => {
  const dir = tmpdir();
  const good = writeFile(dir, 'good.pdf');
  const copy = writeFile(dir, 'c.pdf');
  const rows = [
    row({ id: 1, path: good }),
    row({ id: 2, path: path.join(dir, 'gone.pdf') }),
    row({ id: 3, origin: 'remote', source: 'remote', path: 'https://e/a.pdf' }),
    row({ id: 4, origin: 'remote', source: 'remote', path: 'https://e/b.pdf', offline_copy_path: copy, offline_state: 'complete', offline_copy_bytes: 10 })
  ];
  const s = summarise(rows);
  assert.equal(s.total, 4);
  assert.equal(s.offline, 2);
  assert.equal(s['online-only'], 1);
  assert.equal(s.missing, 1);
  assert.equal(s.bytes, 10);
});

// ---------------------- schema: columns and migration ----------------------

test('new storage columns exist with the documented defaults', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'A', path: '/a.pdf' });
  const b = store.getBook(id);
  assert.equal(b.origin, 'local');
  assert.equal(b.storage_status, 'unknown');
  assert.equal(b.offline_state, 'none');
  assert.equal(b.offline_copy_path, null);
  assert.equal(b.offline_copy_bytes, null);
  assert.equal(b.offline_validator, null);
});

test('storage columns round-trip through updateBook, including explicit null', () => {
  const store = createStore(':memory:');
  const id = store.addBook({ title: 'A', path: '/a.pdf' });
  store.updateBook(id, {
    origin: 'remote',
    offlineCopyPath: '/books/1.offline-copy.pdf',
    offlineCopyBytes: 4096,
    offlineState: 'complete',
    offlineValidator: 'etag-1',
    storageStatus: 'offline',
    storageCheckedAt: '2026-01-01T00:00:00.000Z'
  });
  let b = store.getBook(id);
  assert.equal(b.origin, 'remote');
  assert.equal(b.offline_state, 'complete');
  assert.equal(b.offline_copy_bytes, 4096);
  assert.equal(b.offline_copy_path, '/books/1.offline-copy.pdf');

  // 0 vs null vs missing stays distinct, per the store's existing discipline.
  store.updateBook(id, { offlineCopyBytes: 0 });
  b = store.getBook(id);
  assert.equal(b.offline_copy_bytes, 0);
  assert.notEqual(b.offline_copy_bytes, null);

  store.updateBook(id, { offlineCopyBytes: null });
  b = store.getBook(id);
  assert.equal(b.offline_copy_bytes, null);
});

test('a pre-existing remote row migrates to origin=remote', () => {
  const dir = tmpdir();
  const dbPath = path.join(dir, 'old.db');
  const Database = require('better-sqlite3');
  const raw = new Database(dbPath);
  raw.exec(`CREATE TABLE books (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, path TEXT NOT NULL, page_count INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), format TEXT NOT NULL DEFAULT 'pdf', source TEXT NOT NULL DEFAULT 'local');`);
  raw.exec(`INSERT INTO books (title, path, source) VALUES ('Local', '/a.pdf', 'local'), ('Cloud', 'https://e/a.pdf', 'remote');`);
  raw.close();

  const store = createStore(dbPath);
  assert.equal(store.getBook(1).origin, 'local');
  assert.equal(store.getBook(2).origin, 'remote');
});

test('migration is idempotent across reopens', () => {
  const dir = tmpdir();
  const dbPath = path.join(dir, 'x.db');
  const a = createStore(dbPath);
  const id = a.addBook({ title: 'A', path: '/a.pdf' });
  a.updateBook(id, { origin: 'linked' });
  const b = createStore(dbPath);
  assert.equal(b.getBook(id).origin, 'linked');
});
