// test/offline-acceptance.test.js
// The acceptance criterion, as one test:
//
//   download an online-only book, close Flipbook, disconnect, reopen Flipbook,
//   and read that book successfully.
//
// Driven through the same modules the app uses (store + storage + offline), with
// a fake network that is genuinely taken away before the reopen.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../main/store');
const { describeStorage, resolveReadPath } = require('../main/storage');
const offline = require('../main/offline');

function tinyPdf() {
  const body = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n'),
    Buffer.alloc(1024, 0x20),
    Buffer.from('\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')
  ]);
  return body;
}

test('a downloaded book is readable after a restart with no network', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-accept-'));
  const dbPath = path.join(tmp, 'flipbook.db');
  const dir = path.join(tmp, '.flipbook', 'offline');
  offline.ensureOfflineDir(dir);
  const payload = tinyPdf();

  // A network that can be switched off. Every byte comes through here, so
  // "disconnected" means the fetch throws exactly as it would offline.
  let online = true;
  const fetchImpl = async () => {
    if (!online) throw new Error('fetch failed: getaddrinfo ENOTFOUND');
    return {
      ok: true,
      headers: new Map([
        ['content-type', 'application/pdf'],
        ['content-length', String(payload.length)]
      ]),
      body: null,
      arrayBuffer: async () => payload
    };
  };

  let store = createStore(dbPath);
  const id = store.addBook({ title: 'Acceptance Book', path: 'https://example.com/a.pdf' });
  store.updateBook(id, { source: 'remote', origin: 'remote', remoteUrl: 'https://example.com/a.pdf' });

  // ---- 1. online only ----
  assert.equal(describeStorage(store.getBook(id)).availability, 'online-only');

  // ---- 2. make it available offline ----
  const dl = offline.createOfflineDownloader({ dir, fetchImpl });
  const downloaded = await dl.downloadOffline({ store, dir }, id);
  assert.equal(downloaded.offline_state, 'complete');

  // ---- 3. close Flipbook ----
  dl.shutdown();

  // ---- 4. disconnect ----
  online = false;

  // ---- 5. reopen Flipbook (fresh process, fresh store, same files) ----
  store = createStore(dbPath);
  try {
    // Startup reconciliation must not disturb a good copy.
    offline.revalidateAll({ store, dir, isDownloading: () => false });

    const row = store.getBook(id);
    assert.equal(describeStorage(row).availability, 'offline', 'the book is still available offline');

    // ---- 6. read it ----
    const readPath = resolveReadPath(row);
    assert.ok(readPath, 'the book has a readable path');
    assert.equal(readPath.via, 'offline-copy');
    const bytes = fs.readFileSync(readPath.path);
    assert.deepEqual(bytes, payload, 'the offline copy is byte-identical to the original');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('with no network and no copy, the book reports online-only rather than lying', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-accept2-'));
  const store = createStore(path.join(tmp, 'flipbook.db'));
  try {
    const id = store.addBook({ title: 'Never downloaded', path: 'https://example.com/b.pdf' });
    store.updateBook(id, { source: 'remote', origin: 'remote', remoteUrl: 'https://example.com/b.pdf' });
    const row = store.getBook(id);
    assert.equal(describeStorage(row).availability, 'online-only');
    const readPath = resolveReadPath(row);
    assert.equal(readPath.via, 'stream', 'a book with no copy must stream, not read a phantom file');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
