// test/offline.test.js
// Covers the offline download lifecycle: storage location, dedupe, cancellation,
// failure and retry, integrity checks, persistence across restarts, and removal
// that leaves the cloud original alone.
//
// No network: every fetch is a stub, so these describe our behaviour rather than
// any one host's.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../main/store');
const { describeStorage, resolveReadPath } = require('../main/storage');
const offline = require('../main/offline');

// ------------------------------- fixtures ----------------------------------

/** A payload that passes validation: PDF header, body, trailer. */
function pdfPayload(size = 2048) {
  const head = Buffer.from('%PDF-1.4\n');
  const tail = Buffer.from('\n%%EOF\n');
  const middle = Buffer.alloc(Math.max(0, size - head.length - tail.length), 0x41);
  return Buffer.concat([head, middle, tail]);
}

function makeFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-offline-'));
  const store = createStore(path.join(tmp, 'flipbook.db'));
  const dir = path.join(tmp, 'offline');
  offline.ensureOfflineDir(dir);
  return { tmp, store, dir, dbPath: path.join(tmp, 'flipbook.db') };
}

/** Add a cloud book the way the streaming path does. */
function addCloudBook(store, title = 'Cloud Book', url = 'https://example.com/book.pdf') {
  const id = store.addBook({ title, path: url });
  store.updateBook(id, { source: 'remote', origin: 'remote', remoteUrl: url });
  return id;
}

/** A fetch stub that streams `payload` in chunks. */
function streamFetch(payload, { chunkSize = 512, headers = {} } = {}) {
  return async () => {
    let offset = 0;
    const body = {
      getReader() {
        return {
          async read() {
            if (offset >= payload.length) return { done: true, value: undefined };
            const value = new Uint8Array(payload.subarray(offset, offset + chunkSize));
            offset += value.length;
            return { done: false, value };
          }
        };
      }
    };
    return {
      ok: true,
      headers: new Map([
        ['content-type', 'application/pdf'],
        ['content-length', String(payload.length)],
        ...Object.entries(headers)
      ]),
      body,
      arrayBuffer: async () => payload
    };
  };
}

function cleanup(fixture) {
  try {
    fixture.store.close?.();
  } catch (err) {
    /* already closed */
  }
  fs.rmSync(fixture.tmp, { recursive: true, force: true });
}

// ---------------------------- storage location -----------------------------

test('the offline directory lives inside the project, apart from books and code', () => {
  const dir = offline.offlineDirFor('/Users/someone/Projects/flipbook');
  assert.equal(dir, path.join('/Users/someone/Projects/flipbook', '.flipbook', 'offline'));
});

test('the offline directory is created when it is needed', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-mkdir-'));
  const dir = path.join(tmp, '.flipbook', 'offline');
  assert.equal(fs.existsSync(dir), false);
  offline.ensureOfflineDir(dir);
  assert.equal(fs.existsSync(dir), true);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('offline copies are git-ignored so they can never be committed', () => {
  const gitignore = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
  const lines = gitignore.split('\n').map((l) => l.trim());
  assert.ok(lines.includes('.flipbook/'), '.flipbook/ must be ignored');
});

// ------------------------- the download lifecycle --------------------------

test('a cloud book is online-only until a download completes', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    assert.equal(describeStorage(fx.store.getBook(id)).availability, 'online-only');
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl: streamFetch(pdfPayload()) });
    await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(describeStorage(fx.store.getBook(id)).availability, 'offline');
  } finally {
    cleanup(fx);
  }
});

test('the downloaded file lands in the offline directory and maps to the entry', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl: streamFetch(pdfPayload()) });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(path.dirname(row.offline_copy_path), fx.dir);
    assert.equal(fs.existsSync(row.offline_copy_path), true);
    // The mapping is the row itself: the library entry knows its own copy.
    assert.equal(row.offline_state, 'complete');
    assert.ok(row.offline_copy_bytes > 0);
    assert.ok(row.offline_copy_at);
  } finally {
    cleanup(fx);
  }
});

test('reading takes the offline copy when one exists, and never a hybrid', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl: streamFetch(pdfPayload()) });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    const readPath = resolveReadPath(row);
    assert.equal(readPath.via, 'offline-copy');
    assert.equal(readPath.path, row.offline_copy_path);
  } finally {
    cleanup(fx);
  }
});

test('progress is reported while downloading and again on completion', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  const phases = [];
  const received = [];
  try {
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: streamFetch(pdfPayload(8192), { chunkSize: 1024 }),
      onProgress: (p) => {
        phases.push(p.phase);
        received.push(p.received);
      }
    });
    await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.ok(phases.includes('download'));
    assert.ok(phases.includes('verify'));
    assert.equal(phases[phases.length - 1], 'commit');
    // Progress must be monotonic: the UI shows a bar, not a shuffle.
    const seen = received.filter((n) => n > 0);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1]);
  } finally {
    cleanup(fx);
  }
});

test('a second request does not download the same book twice', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  let calls = 0;
  try {
    const base = streamFetch(pdfPayload());
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: async (...args) => {
        calls++;
        return base(...args);
      }
    });
    const first = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    const second = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(calls, 1, 'the second request must reuse the existing copy');
    assert.equal(first.offline_copy_at, second.offline_copy_at);
  } finally {
    cleanup(fx);
  }
});

test('two concurrent requests join one download instead of racing', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  let calls = 0;
  try {
    const base = streamFetch(pdfPayload(16384), { chunkSize: 1024 });
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: async (...args) => {
        calls++;
        return base(...args);
      }
    });
    const [a, b] = await Promise.all([
      dl.downloadOffline({ store: fx.store, dir: fx.dir }, id),
      dl.downloadOffline({ store: fx.store, dir: fx.dir }, id)
    ]);
    assert.equal(calls, 1, 'one fetch for two concurrent requests');
    assert.equal(a.offline_state, 'complete');
    assert.equal(b.offline_state, 'complete');
  } finally {
    cleanup(fx);
  }
});

// ------------------------------ cancellation -------------------------------

test('cancelling a download leaves the book online-only with no partial file', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  const controller = new AbortController();
  try {
    // A slow stream so there is time to cancel mid-flight.
    const payload = pdfPayload(65536);
    let sent = 0;
    const fetchImpl = async () => ({
      ok: true,
      headers: new Map([['content-type', 'application/pdf'], ['content-length', String(payload.length)]]),
      body: {
        getReader() {
          return {
            async read() {
              if (sent >= payload.length) return { done: true, value: undefined };
              if (sent > 4096) controller.abort();
              const value = new Uint8Array(payload.subarray(sent, sent + 1024));
              sent += value.length;
              await new Promise((r) => setTimeout(r, 1));
              return { done: false, value };
            }
          };
        }
      }
    });
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id, { signal: controller.signal });
    assert.equal(row.offline_state, 'none');
    assert.equal(describeStorage(row).availability, 'online-only');
    assert.equal(fs.existsSync(offline.partPathFor(fx.dir, id)), false, 'no .part left behind');
    assert.equal(fs.existsSync(offline.copyPathFor(fx.dir, id)), false, 'no copy published');
  } finally {
    cleanup(fx);
  }
});

test('cancelDownload aborts the live job for a book', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const payload = pdfPayload(65536);
    let sent = 0;
    const fetchImpl = async () => ({
      ok: true,
      headers: new Map([['content-type', 'application/pdf'], ['content-length', String(payload.length)]]),
      body: {
        getReader() {
          return {
            async read() {
              if (sent >= payload.length) return { done: true, value: undefined };
              const value = new Uint8Array(payload.subarray(sent, sent + 1024));
              sent += value.length;
              await new Promise((r) => setTimeout(r, 1));
              return { done: false, value };
            }
          };
        }
      }
    });
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl });
    const promise = dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(dl.cancelDownload(id), true);
    const row = await promise;
    assert.equal(row.offline_state, 'none');
  } finally {
    cleanup(fx);
  }
});

// --------------------------- failure and retry -----------------------------

test('a network failure is recorded as failed and can be retried', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    let attempt = 0;
    const ok = streamFetch(pdfPayload());
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: async (...args) => {
        attempt++;
        if (attempt === 1) throw new Error('fetch failed');
        return ok(...args);
      }
    });

    const failed = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(failed.offline_state, 'none');
    assert.match(failed.offline_error, /connection dropped|network/i);
    assert.equal(describeStorage(failed).availability, 'online-only');

    // Retry succeeds and clears the error.
    const retried = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(retried.offline_state, 'complete');
    assert.equal(retried.offline_error, null);
  } finally {
    cleanup(fx);
  }
});

test('an HTTP error is reported rather than stored as a book', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: async () => ({ ok: false, status: 404, headers: new Map(), body: null })
    });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(row.offline_state, 'none');
    assert.match(row.offline_error, /404/);
  } finally {
    cleanup(fx);
  }
});

test('a link that returns a web page is refused, not saved as a PDF', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: async () => ({
        ok: true,
        headers: new Map([['content-type', 'text/html']]),
        body: null,
        arrayBuffer: async () => Buffer.from('<html>nope</html>')
      })
    });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(row.offline_state, 'none');
    assert.match(row.offline_error, /web page/i);
  } finally {
    cleanup(fx);
  }
});

test('a truncated download is rejected, so no book is ever called offline early', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    // Header present, trailer lost: this is what a dropped connection looks like.
    const broken = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1000, 0x41)]);
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: async () => ({
        ok: true,
        headers: new Map([['content-type', 'application/pdf'], ['content-length', String(broken.length)]]),
        body: null,
        arrayBuffer: async () => broken
      })
    });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(row.offline_state, 'none');
    assert.match(row.offline_error, /truncated|trailer/i);
    assert.equal(fs.existsSync(offline.copyPathFor(fx.dir, id)), false);
  } finally {
    cleanup(fx);
  }
});

test('insufficient disk space is caught before any bytes are written', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    // An impossible size: larger than any free space we could have.
    fx.store.updateBook(id, { sizeBytes: 1024 * 1024 * 1024 * 1024 * 8 });
    let fetched = false;
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: async () => {
        fetched = true;
        return { ok: true, headers: new Map(), body: null, arrayBuffer: async () => pdfPayload() };
      }
    });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    if (offline.freeSpace(fx.dir) != null) {
      assert.equal(fetched, false, 'the fetch must not start without room');
      assert.match(row.offline_error, /disk space/i);
    }
    assert.notEqual(row.offline_state, 'complete');
  } finally {
    cleanup(fx);
  }
});

test('a download larger than the offline limit is refused', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: async () => ({
        ok: true,
        headers: new Map([
          ['content-type', 'application/pdf'],
          ['content-length', String(offline.MAX_OFFLINE_BYTES + 1)]
        ]),
        body: null,
        arrayBuffer: async () => pdfPayload()
      })
    });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    assert.equal(row.offline_state, 'none');
    assert.match(row.offline_error, /larger than/i);
  } finally {
    cleanup(fx);
  }
});

// --------------------------- integrity checking ----------------------------

test('integrity accepts a complete PDF with a trailer', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-int-'));
  const file = path.join(tmp, 'a.pdf');
  fs.writeFileSync(file, pdfPayload());
  try {
    const v = offline.checkIntegrity(file);
    assert.equal(v.ok, true);
    assert.equal(v.sizeBytes, pdfPayload().length);
    assert.match(v.sha256, /^[0-9a-f]{64}$/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('integrity rejects a non-PDF, an empty file and a size mismatch', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-int-'));
  try {
    const notPdf = path.join(tmp, 'n.pdf');
    fs.writeFileSync(notPdf, Buffer.from('just some text%%%%EOF'));
    assert.equal(offline.checkIntegrity(notPdf).ok, false);

    const empty = path.join(tmp, 'e.pdf');
    fs.writeFileSync(empty, '');
    assert.equal(offline.checkIntegrity(empty).ok, false);

    const wrongSize = path.join(tmp, 'w.pdf');
    fs.writeFileSync(wrongSize, pdfPayload());
    assert.equal(offline.checkIntegrity(wrongSize, { expectedBytes: 999999 }).ok, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ------------------------ persistence across restarts ----------------------

test('offline availability survives an application restart', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl: streamFetch(pdfPayload()) });
    await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);

    // Reopen the same database, as a fresh launch would. No network anywhere.
    const reopened = createStore(fx.dbPath);
    try {
      const row = reopened.getBook(id);
      assert.equal(describeStorage(row).availability, 'offline');
      const readPath = resolveReadPath(row);
      assert.equal(readPath.via, 'offline-copy');
      assert.equal(fs.existsSync(readPath.path), true);
      // The bytes on disk are the original file, byte for byte.
      assert.deepEqual(fs.readFileSync(readPath.path), pdfPayload());
    } finally {
      reopened.close?.();
    }
  } finally {
    cleanup(fx);
  }
});

test('a copy deleted behind the app reverts to online-only at next start', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl: streamFetch(pdfPayload()) });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    fs.unlinkSync(row.offline_copy_path);

    offline.revalidateAll({ store: fx.store, dir: fx.dir, isDownloading: () => false });
    const after = fx.store.getBook(id);
    assert.equal(after.offline_state, 'none');
    assert.equal(describeStorage(after).availability, 'online-only');
  } finally {
    cleanup(fx);
  }
});

test('a download cut short by a crash is cleaned up at next start', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    // Simulate the crash: the row says downloading, a partial sits on disk.
    fx.store.updateBook(id, { offlineState: 'downloading' });
    fs.writeFileSync(offline.partPathFor(fx.dir, id), Buffer.from('%PDF-1.4 partial'));

    offline.revalidateAll({ store: fx.store, dir: fx.dir, isDownloading: () => false });

    const row = fx.store.getBook(id);
    assert.equal(row.offline_state, 'none');
    assert.equal(fs.existsSync(offline.partPathFor(fx.dir, id)), false);
    assert.equal(describeStorage(row).availability, 'online-only');
  } finally {
    cleanup(fx);
  }
});

// ------------------------------ removal ------------------------------------

test('removing an offline copy deletes only local bytes and keeps the cloud book', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl: streamFetch(pdfPayload()) });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    fx.store.addBookmark(id, 3, 'kept');

    const res = offline.removeOfflineCopy({ store: fx.store, dir: fx.dir }, id);
    assert.equal(res.ok, true);
    assert.ok(res.freed > 0);

    const after = fx.store.getBook(id);
    assert.ok(after, 'the library entry survives');
    assert.equal(after.remote_url, row.remote_url, 'the cloud original is untouched');
    assert.equal(after.offline_state, 'none');
    assert.equal(describeStorage(after).availability, 'online-only');
    assert.equal(fs.existsSync(row.offline_copy_path), false);
    // Anchors are not part of an offline copy.
    assert.equal(fx.store.listBookmarks(id).length, 1);
  } finally {
    cleanup(fx);
  }
});

test('an offline copy cannot be removed for a book that is stored locally', () => {
  const fx = makeFixture();
  try {
    const file = path.join(fx.tmp, 'local.pdf');
    fs.writeFileSync(file, pdfPayload());
    const id = fx.store.addBook({ title: 'Local', path: file });
    assert.throws(() => offline.removeOfflineCopy({ store: fx.store, dir: fx.dir }, id), /stored on this Mac/);
  } finally {
    cleanup(fx);
  }
});

test('a local book is refused as an offline download target', async () => {
  const fx = makeFixture();
  try {
    const file = path.join(fx.tmp, 'local.pdf');
    fs.writeFileSync(file, pdfPayload());
    const id = fx.store.addBook({ title: 'Local', path: file });
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl: streamFetch(pdfPayload()) });
    await assert.rejects(
      () => dl.downloadOffline({ store: fx.store, dir: fx.dir }, id),
      /already stored on this Mac/
    );
  } finally {
    cleanup(fx);
  }
});

// --------------------------------- usage -----------------------------------

test('usage reports the bytes held by offline copies', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl: streamFetch(pdfPayload()) });
    const row = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    const usage = offline.offlineUsage(fx.store);
    assert.equal(usage.count, 1);
    assert.equal(usage.bytes, row.offline_copy_bytes);
    assert.equal(usage.byBook[0].bookId, id);
  } finally {
    cleanup(fx);
  }
});

test('shutdown aborts live downloads and clears their partials', async () => {
  const fx = makeFixture();
  const id = addCloudBook(fx.store);
  try {
    const payload = pdfPayload(65536);
    let sent = 0;
    const fetchImpl = async () => ({
      ok: true,
      headers: new Map([['content-type', 'application/pdf'], ['content-length', String(payload.length)]]),
      body: {
        getReader() {
          return {
            async read() {
              if (sent >= payload.length) return { done: true, value: undefined };
              const value = new Uint8Array(payload.subarray(sent, sent + 1024));
              sent += value.length;
              await new Promise((r) => setTimeout(r, 1));
              return { done: false, value };
            }
          };
        }
      }
    });
    const dl = offline.createOfflineDownloader({ dir: fx.dir, fetchImpl });
    const promise = dl.downloadOffline({ store: fx.store, dir: fx.dir }, id);
    await new Promise((r) => setTimeout(r, 5));
    dl.shutdown();
    await promise;
    assert.equal(fs.existsSync(offline.partPathFor(fx.dir, id)), false);
  } finally {
    cleanup(fx);
  }
});

// -------------------- end-to-end offline lifecycle ------------------------

test('complete 8-step offline lifecycle: add online-only -> download -> progress -> location -> restart -> disconnect -> open offline -> remove copy', async () => {
  const fx = makeFixture();
  const pdfBytes = pdfPayload(16384);
  const cloudUrl = 'https://cloud.example.com/books/manual.pdf';

  let internetConnected = true;
  const simulatedFetch = async (url, opts) => {
    if (!internetConnected) {
      const netErr = new Error('getaddrinfo ENOTFOUND cloud.example.com');
      netErr.code = 'ENOTFOUND';
      throw netErr;
    }
    return streamFetch(pdfBytes, { chunkSize: 2048 })(url, opts);
  };

  try {
    // 1. Add an online-only file.
    const bookId = addCloudBook(fx.store, 'Handbook', cloudUrl);
    const initialRow = fx.store.getBook(bookId);
    assert.equal(describeStorage(initialRow).availability, 'online-only');
    assert.equal(initialRow.offline_state, 'none');

    // 2. Select Make Available Offline & 3. Verify download progress.
    const progressPhases = [];
    const progressBytes = [];
    const dl = offline.createOfflineDownloader({
      dir: fx.dir,
      fetchImpl: simulatedFetch,
      onProgress: (p) => {
        if (p.bookId === bookId) {
          progressPhases.push(p.phase);
          if (p.received != null) progressBytes.push(p.received);
        }
      }
    });

    const downloadedRow = await dl.downloadOffline({ store: fx.store, dir: fx.dir }, bookId);

    // Verify progress
    assert.ok(progressPhases.includes('download'), 'download phase reported');
    assert.ok(progressPhases.includes('verify'), 'verify phase reported');
    assert.ok(progressPhases.includes('commit'), 'commit phase reported');
    for (let i = 1; i < progressBytes.length; i++) {
      assert.ok(progressBytes[i] >= progressBytes[i - 1], 'progress monotonically increases');
    }

    // 4. Verify the downloaded file exists in .flipbook/offline/.
    assert.equal(downloadedRow.offline_state, 'complete');
    assert.ok(downloadedRow.offline_copy_path, 'offline copy path is set');
    assert.equal(fs.existsSync(downloadedRow.offline_copy_path), true, 'file exists on disk');
    assert.ok(downloadedRow.offline_copy_path.startsWith(fx.dir), 'file is stored inside dedicated offline directory');
    assert.match(path.basename(downloadedRow.offline_copy_path), new RegExp(`^${bookId}\\.offline-copy\\.pdf$`));
    assert.equal(fs.readFileSync(downloadedRow.offline_copy_path).length, pdfBytes.length);

    // 5. Close and reopen Flipbook.
    fx.store.close?.();
    const reopenedStore = createStore(fx.dbPath);

    try {
      // Reconcile on startup as Flipbook does
      offline.revalidateAll({ store: reopenedStore, dir: fx.dir, isDownloading: () => false });
      const reopenedRow = reopenedStore.getBook(bookId);
      assert.equal(reopenedRow.offline_state, 'complete', 'state survives restart');
      const storageState = describeStorage(reopenedRow);
      assert.equal(storageState.availability, 'offline', 'availability is offline after restart');

      // 6. Disconnect the internet.
      internetConnected = false;

      // 7. Open the downloaded file successfully.
      const readPath = resolveReadPath(reopenedRow, storageState);
      assert.equal(readPath.via, 'offline-copy', 'read resolves to offline-copy');
      assert.equal(fs.existsSync(readPath.path), true, 'resolved path exists');
      const readBytes = fs.readFileSync(readPath.path);
      assert.deepEqual(readBytes, pdfBytes, 'exact file content is read offline with no network');

      // 8. Remove the offline copy and verify that the cloud original remains intact.
      const removal = offline.removeOfflineCopy({ store: reopenedStore, dir: fx.dir }, bookId);
      assert.equal(removal.ok, true);
      assert.ok(removal.freed > 0, 'freed bytes reported');
      assert.equal(fs.existsSync(downloadedRow.offline_copy_path), false, 'offline file is deleted from disk');

      const survivingRow = reopenedStore.getBook(bookId);
      assert.ok(survivingRow, 'cloud book entry in database remains intact');
      assert.equal(survivingRow.remote_url, cloudUrl, 'cloud remote_url remains untouched');
      assert.equal(survivingRow.origin, 'remote', 'origin remains remote');
      assert.equal(survivingRow.offline_state, 'none', 'offline_state reverted to none');
      assert.equal(describeStorage(survivingRow).availability, 'online-only', 'reverts to online-only');
    } finally {
      reopenedStore.close?.();
    }
  } finally {
    cleanup(fx);
  }
});
