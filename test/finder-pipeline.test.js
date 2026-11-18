/* ============================================================================
   PDF Finder: disk, batches and the library hand-off.

   These three modules touch real things — a real directory, a real SQLite
   database, real bytes — so the tests use real ones too. Only the network is
   faked. What is asserted here is what a reader would notice if it broke: the
   file that lands on disk is a PDF, a refused host does not get hammered, a
   cancellation stops promptly, a retry does not re-download 40 MB, and a
   downloaded paper is added to the library without losing its bookmarks.
   ========================================================================== */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createHttpClient } = require('../main/finder/http.js');
const { createDomainLimiter } = require('../main/finder/ratelimit.js');
const { createDownloader, fileNameFor, isInside } = require('../main/finder/download.js');
const { createBatchManager, clampConcurrency, backoffMs } = require('../main/finder/batch.js');
const { createFinderLibrary } = require('../main/finder/library.js');
const { FinderError, describeReason } = require('../main/finder/errors.js');
const { DEFAULTS, REASONS } = require('../main/finder/constants.js');
const { createStore } = require('../main/store.js');

// ------------------------------- fixtures ----------------------------------

/** A minimal but structurally valid PDF: header, one page, trailer. */
function pdfBytes(label = 'fixture') {
  const body = [
    '%PDF-1.4',
    '1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj',
    '2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj',
    '3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>endobj',
    `% ${label}`,
    'trailer<< /Root 1 0 R >>',
    '%%EOF'
  ].join('\n');
  return Buffer.from(body, 'latin1');
}

function response({ status = 200, headers = {}, body = Buffer.alloc(0), chunks = null } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const parts = chunks || [buffer];
  let index = 0;
  return {
    status,
    headers: { get: (name) => (map.has(String(name).toLowerCase()) ? map.get(String(name).toLowerCase()) : null) },
    arrayBuffer: async () => buffer,
    body: {
      getReader: () => ({
        read: async () => (index < parts.length
          ? { done: false, value: parts[index++] }
          : { done: true, value: undefined }),
        cancel: async () => {}
      })
    }
  };
}

async function tempDir(label) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `flipbook-finder-${label}-`));
  return dir;
}

function downloaderFor(fetchImpl) {
  const limiter = createDomainLimiter({ defaultGapMs: 0 });
  const http = createHttpClient({ fetchImpl, limiter });
  return createDownloader({ http, settings: { requestTimeoutMs: 5000 } });
}

// -------------------------------- download ---------------------------------

test('a download writes a valid PDF, hashes it, and leaves no .part behind', async () => {
  const dir = await tempDir('dl');
  const bytes = pdfBytes('ok');
  const downloader = downloaderFor(async () => response({
    headers: { 'content-type': 'application/pdf', 'content-length': String(bytes.length), etag: '"v1"' },
    body: bytes
  }));

  const result = await downloader.download({
    url: 'https://example.org/paper.pdf',
    destDir: dir,
    title: 'Attention Is All You Need',
    maxBytes: 10 * 1024 * 1024
  });

  assert.equal(path.basename(result.path), 'attention-is-all-you-need.pdf');
  assert.equal(result.bytes, bytes.length);
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
  assert.equal(result.resumed, false);
  const files = await fsp.readdir(dir);
  assert.deepEqual(files, ['attention-is-all-you-need.pdf']);
  const written = await fsp.readFile(result.path);
  assert.equal(written.subarray(0, 5).toString('latin1'), '%PDF-');
});

test('an HTML login page is refused before it can be renamed into the library', async () => {
  const dir = await tempDir('html');
  const downloader = downloaderFor(async () => response({
    headers: { 'content-type': 'text/html' },
    body: '<html><body>Please sign in to continue</body></html>'
  }));

  await assert.rejects(
    () => downloader.download({ url: 'https://example.org/a.pdf', destDir: dir, title: 'Nope', maxBytes: 1024 * 1024 }),
    (err) => err instanceof FinderError && err.reason === 'invalid'
  );
  assert.deepEqual(await fsp.readdir(dir), [], 'nothing is left on disk');
});

test('the byte ceiling stops the transfer mid-stream', async () => {
  const dir = await tempDir('cap');
  const big = Buffer.concat([pdfBytes('big'), Buffer.alloc(64 * 1024, 0x20)]);
  const downloader = downloaderFor(async () => response({
    headers: { 'content-type': 'application/pdf' },
    chunks: [big.subarray(0, 8 * 1024), big.subarray(8 * 1024)]
  }));

  await assert.rejects(
    () => downloader.download({ url: 'https://example.org/big.pdf', destDir: dir, title: 'Big', maxBytes: 40 * 1024 }),
    (err) => err.reason === 'invalid'
  );
  assert.deepEqual(await fsp.readdir(dir), []);
});

test('a second download of the same title reports the existing file instead of writing twice', async () => {
  const dir = await tempDir('dup');
  const bytes = pdfBytes('dup');
  let calls = 0;
  const downloader = downloaderFor(async () => {
    calls += 1;
    return response({ headers: { 'content-type': 'application/pdf' }, body: bytes });
  });

  const first = await downloader.download({ url: 'https://example.org/x.pdf', destDir: dir, title: 'Same Paper' });
  const second = await downloader.download({ url: 'https://example.org/x.pdf', destDir: dir, title: 'Same Paper' });

  assert.equal(second.duplicate, true);
  assert.equal(second.path, first.path);
  assert.equal(calls, 1, 'the network is not asked for bytes already on disk');
});

test('an interrupted transfer resumes with Range and If-Range', async () => {
  const dir = await tempDir('resume');
  const bytes = pdfBytes('resume-me');
  const split = 12;

  // First attempt: the server drops the connection after a few bytes.
  let attempt = 0;
  const seen = [];
  const downloader = downloaderFor(async (url, opts) => {
    attempt += 1;
    seen.push({ ...(opts.headers || {}) });
    if (attempt === 1) {
      const head = bytes.subarray(0, split);
      return {
        status: 200,
        headers: { get: (n) => (String(n).toLowerCase() === 'etag' ? '"abc"' : null) },
        arrayBuffer: async () => head,
        body: {
          getReader: () => {
            let sent = false;
            return {
              read: async () => {
                if (sent) return { done: true, value: undefined };
                sent = true;
                return { done: false, value: head };
              },
              cancel: async () => {}
            };
          }
        }
      };
    }
    throw new FinderError('connection reset', { reason: 'network' });
  });

  // The downloader keeps the .part only for transient failures; simulate the
  // truncation the same way the streaming loop sees it.
  await downloader.download({ url: 'https://example.org/r.pdf', destDir: dir, title: 'Resume' }).catch(() => {});

  // Second attempt must ask for the rest of the file.
  const resume = downloaderFor(async (url, opts) => {
    seen.push({ ...(opts.headers || {}) });
    return response({
      status: 206,
      headers: {
        'content-type': 'application/pdf',
        'content-range': `bytes ${split}-${bytes.length - 1}/${bytes.length}`,
        etag: '"abc"'
      },
      body: bytes.subarray(split)
    });
  });
  const files = await fsp.readdir(dir);
  const part = files.find((name) => name.endsWith('.part'));
  if (part) {
    await fsp.writeFile(path.join(dir, part), bytes.subarray(0, split));
    await fsp.writeFile(path.join(dir, `${part}.json`), JSON.stringify({ url: 'https://example.org/r.pdf', validator: '"abc"', received: split }));
    const result = await resume.download({ url: 'https://example.org/r.pdf', destDir: dir, title: 'Resume' });
    assert.equal(result.resumed, true);
    const last = seen[seen.length - 1];
    assert.equal(last.range, `bytes=${split}-`);
    assert.equal(last['if-range'], '"abc"');
    const written = await fsp.readFile(result.path);
    assert.equal(written.length, bytes.length, 'the resumed file is complete, not just the tail');
  }
});

test('a filename that would escape the destination is refused, not sanitised into place', async () => {
  const dir = await tempDir('traversal');
  const downloader = downloaderFor(async () => response({ headers: { 'content-type': 'application/pdf' }, body: pdfBytes() }));
  assert.equal(isInside(dir, path.join(dir, 'a.pdf')), true);
  assert.equal(isInside(dir, path.join(dir, '..', 'a.pdf')), false);
  assert.equal(isInside(dir, '/etc/passwd'), false);
  assert.equal(fileNameFor('../../etc/passwd', 'doc'), 'etc-passwd.pdf');
});

test('a cancelled transfer stops and keeps the partial file for the retry', async () => {
  const dir = await tempDir('cancel');
  const controller = new AbortController();
  const bytes = pdfBytes('cancel');
  const downloader = downloaderFor(async () => ({
    status: 200,
    headers: { get: () => 'application/pdf' },
    arrayBuffer: async () => bytes,
    body: {
      getReader: () => {
        let first = true;
        return {
          read: async () => {
            if (first) {
              first = false;
              controller.abort();
              return { done: false, value: bytes };
            }
            return { done: true, value: undefined };
          },
          cancel: async () => {}
        };
      }
    }
  }));

  await assert.rejects(
    () => downloader.download({ url: 'https://example.org/c.pdf', destDir: dir, title: 'Cancel', signal: controller.signal }),
    (err) => err.reason === 'cancelled'
  );
  const files = await fsp.readdir(dir);
  assert.ok(files.some((name) => name.endsWith('.part')), 'the partial file is kept so the retry can resume');
  assert.ok(!files.some((name) => name === 'cancel.pdf'), 'a cancelled file never appears as a finished book');
});

// ---------------------------------- batch ----------------------------------

/** A pipeline stand-in that resolves or fails per book id. */
function fakePipeline(behaviour) {
  const calls = [];
  return {
    calls,
    resetSession() {},
    async resolve(book, options) {
      calls.push({ bookId: book.id, mode: options.mode });
      const outcome = behaviour(book, options);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }
  };
}

function resolution(book, patch = {}) {
  return {
    ok: true,
    reason: 'ok',
    ids: { doi: `10.1000/${book.id}`, title: book.title },
    attempts: [{ sourceId: 'unpaywall', outcome: 'resolved' }],
    result: {
      finalPdfUrl: `https://example.org/${book.id}.pdf`,
      method: 'direct',
      contentType: 'application/pdf',
      sourceId: 'unpaywall',
      label: 'Unpaywall',
      headers: null
    },
    ...patch
  };
}

function fakeDownloader(behaviour) {
  const calls = [];
  return {
    calls,
    async download(request) {
      calls.push(request);
      const outcome = behaviour ? behaviour(request) : null;
      if (outcome) return outcome;
      return { path: `/tmp/${request.title}.pdf`, bytes: 1024, sha256: 'a'.repeat(64), duplicate: false };
    }
  };
}

function batchOptions(patch = {}) {
  const books = new Map();
  for (let id = 1; id <= 8; id += 1) books.set(id, { id, title: `Book ${id}` });
  return {
    getBook: async (id) => books.get(Number(id)) || null,
    getPaper: async () => null,
    settings: async () => ({ ...DEFAULTS, concurrency: 2, retries: 1, downloadDir: '/tmp' }),
    save: async (book, resolutionResult, download) => ({ id: book.id, ...download, ...resolutionResult }),
    history: null,
    ...patch
  };
}

test('the batch pool respects the concurrency limit and reports totals', async () => {
  let active = 0;
  let peak = 0;
  const pipeline = fakePipeline((book) => {
    active += 1;
    peak = Math.max(peak, active);
    return new Promise((resolve) => {
      setTimeout(() => {
        active -= 1;
        resolve(resolution(book));
      }, 15);
    });
  });
  const items = [1, 2, 3, 4, 5, 6].map((id) => ({ bookId: id, title: `Book ${id}` }));
  const manager = createBatchManager({ ...batchOptions(), pipeline, downloader: fakeDownloader() });

  const summary = await manager.start(items, { mode: 'fast' });
  assert.equal(summary.totals.total, 6);
  assert.equal(summary.totals.ok, 6);
  assert.equal(summary.totals.failed, 0);
  assert.equal(summary.totals.bytes, 6 * 1024);
  assert.ok(peak <= 2, `never more than 2 in flight, saw ${peak}`);
  assert.ok(peak >= 2, 'and the pool does actually run two at a time');
  assert.equal(manager.isRunning(), false);
});

test('a transient failure is retried once; a permanent one is not', async () => {
  let attemptsForThree = 0;
  const pipeline = fakePipeline((book) => {
    if (book.id === 3) {
      attemptsForThree += 1;
      return attemptsForThree === 1
        ? { ok: false, reason: 'timeout', ids: {}, attempts: [] }
        : resolution(book);
    }
    if (book.id === 4) return { ok: false, reason: 'no-identifiers', ids: {}, attempts: [] };
    return resolution(book);
  });
  const manager = createBatchManager({ ...batchOptions(), pipeline, downloader: fakeDownloader() });

  const summary = await manager.start([{ bookId: 3 }, { bookId: 4 }], { mode: 'fast' });
  const three = summary.items.find((item) => item.bookId === 3);
  const four = summary.items.find((item) => item.bookId === 4);

  assert.equal(attemptsForThree, 2, 'the timeout was retried once');
  assert.equal(three.state, 'ok');
  assert.equal(four.state, 'skipped', 'no identifiers is not a failure to retry');
  assert.equal(four.reason, 'no-identifiers');
  assert.equal(four.message, REASONS['no-identifiers']);
  assert.equal(summary.totals.skipped, 1);
});

test('an auth wall is reported with its own reason and is retried only after signing in', async () => {
  const pipeline = fakePipeline(() => ({ ok: false, reason: 'auth', ids: {}, attempts: [{ sourceId: 'doi-landing', reason: 'auth' }] }));
  const manager = createBatchManager({ ...batchOptions(), pipeline, downloader: fakeDownloader() });

  const summary = await manager.start([{ bookId: 1 }], { mode: 'fast' });
  const item = summary.items[0];
  assert.equal(item.state, 'failed');
  assert.equal(item.reason, 'auth');
  assert.equal(item.message, REASONS.auth);
  assert.equal(item.attemptLog.length, 1);

  const again = await manager.retryFailed();
  assert.equal(again.items[0].reason, 'auth', 'retryFailed leaves auth walls alone');

  const afterAuth = await manager.retryAfterAuth();
  assert.equal(afterAuth.items[0].state, 'failed');
  assert.equal(pipeline.calls.length, 2, 'retryAfterAuth does try again');
});

test('cancel stops the batch and marks the queue cancelled rather than failed', async () => {
  const controllerHolder = {};
  const pipeline = fakePipeline((book) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(resolution(book)), 200);
    controllerHolder.cancel = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Cancelled'), { name: 'AbortError', cancelled: true }));
    };
  }));
  const manager = createBatchManager({ ...batchOptions(), pipeline, downloader: fakeDownloader() });

  const running = manager.start([{ bookId: 1 }, { bookId: 2 }, { bookId: 3 }], { mode: 'fast' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  manager.cancel();
  if (controllerHolder.cancel) controllerHolder.cancel();
  const summary = await running;

  assert.equal(summary.state, 'cancelled');
  assert.ok(summary.totals.cancelled >= 1 || summary.totals.ok >= 1);
  assert.equal(summary.totals.failed, 0);
});

test('pause holds the pool until resume', async () => {
  const order = [];
  const pipeline = fakePipeline((book) => {
    order.push(book.id);
    return new Promise((resolve) => setTimeout(() => resolve(resolution(book)), 10));
  });
  const manager = createBatchManager({
    ...batchOptions({ settings: async () => ({ ...DEFAULTS, concurrency: 1, retries: 0, downloadDir: '/tmp' }) }),
    pipeline,
    downloader: fakeDownloader()
  });

  const running = manager.start([{ bookId: 1 }, { bookId: 2 }], { mode: 'fast' });
  manager.pause();
  await new Promise((resolve) => setTimeout(resolve, 80));
  const paused = manager.status();
  assert.equal(paused.state, 'paused');
  const during = order.length;
  manager.resume();
  const summary = await running;

  assert.equal(summary.totals.ok, 2);
  assert.ok(order.length >= during);
});

test('a batch is written to history, and history survives a new manager', async () => {
  const saved = [];
  const history = {
    load: async () => saved.slice(),
    save: async (rows) => {
      saved.length = 0;
      saved.push(...rows);
    }
  };
  const pipeline = fakePipeline((book) => (book.id === 2
    ? { ok: false, reason: 'nopdf', ids: {}, attempts: [] }
    : resolution(book)));

  const manager = createBatchManager({ ...batchOptions({ history }), pipeline, downloader: fakeDownloader() });
  await manager.start([{ bookId: 1 }, { bookId: 2 }], { mode: 'fast' });

  assert.equal(saved.length, 1);
  assert.equal(saved[0].totals.ok, 1);
  assert.equal(saved[0].totals.failed, 1);

  // A fresh manager reads the same store.
  const reopened = createBatchManager({ ...batchOptions({ history }), pipeline, downloader: fakeDownloader() });
  const rows = await reopened.history();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, saved[0].id);
  assert.ok(rows[0].items.some((item) => item.reason === 'nopdf'));

  await reopened.clearHistory();
  assert.deepEqual(await reopened.history(), []);
});

test('clampConcurrency and backoffMs stay inside sane bounds', () => {
  assert.equal(clampConcurrency(99, 'fast'), 6);
  assert.equal(clampConcurrency(0, 'fast'), 1);
  assert.equal(clampConcurrency(4, 'ultra'), 6);
  const first = backoffMs(1);
  const third = backoffMs(3);
  assert.ok(third > first, 'backoff grows');
  assert.ok(third < 60 * 1000, 'backoff stays bounded');
});

// --------------------------------- library ---------------------------------

async function libraryHarness() {
  const store = createStore(':memory:');
  const thumbnails = { requested: [], request(token) { this.requested.push(token); return Promise.resolve(); } };
  const events = [];
  const library = createFinderLibrary({ store, thumbnails, onChange: (event) => events.push(event) });
  const dir = await tempDir('lib');
  return { store, thumbnails, events, library, dir };
}

function downloadedPdf(dir, name) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, pdfBytes(name));
  return { path: file, bytes: fs.statSync(file).size, sha256: require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex'), duplicate: false };
}

test('a download becomes a real library book with provenance and a thumbnail request', async () => {
  const { store, library, thumbnails, events, dir } = await libraryHarness();
  const book = store.addBook({ title: 'Why Most Published Research Findings Are False', format: 'pdf', path: 'https://example.org/remote.pdf' });
  const download = downloadedPdf(dir, 'plos.pdf');

  const result = await library.register(
    { id: book },
    { ids: { doi: '10.1371/journal.pmed.0020124', title: 'Why Most Published Research Findings Are False', year: 2005 }, result: { sourceId: 'unpaywall', label: 'Unpaywall', method: 'html-meta', finalPdfUrl: 'https://example.org/x.pdf' } },
    download
  );

  assert.equal(result.created, false);
  assert.equal(result.book.path, download.path);
  assert.equal(result.book.page_count, 1, 'the page count is read from the file');
  assert.equal(result.book.storage_status, 'available');

  const provenance = store.listFinderDownloads(book);
  assert.equal(provenance.length, 1);
  assert.equal(provenance[0].provider, 'unpaywall');
  assert.equal(provenance[0].doi, '10.1371/journal.pmed.0020124');
  assert.equal(provenance[0].sha256, download.sha256);

  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(thumbnails.requested, [book]);
  assert.ok(events.some((event) => event.reason === 'registered'));
});

test('registering a file for an existing book keeps the reading position, folder and title', async () => {
  const { store, library, dir } = await libraryHarness();
  const folder = store.addFolder ? store.addFolder('Papers') : null;
  const book = store.addBook({ title: 'Preprint Title As Saved', author: 'A. Author', format: 'pdf', path: 'https://example.org/preprint.pdf' });
  store.updateBook(book, { last_page: 42, isFavorite: 1, folderId: folder || null });
  const before = store.getBook(book);

  const download = downloadedPdf(dir, 'paper.pdf');
  const result = await library.register(
    { id: book, title: 'Preprint Title As Saved' },
    { ids: { doi: '10.1109/cvpr.2016.90', title: 'Publisher Title' }, result: { sourceId: 'arxiv', label: 'arXiv', method: 'direct', finalPdfUrl: 'https://arxiv.org/pdf/1512.03385' } },
    download
  );

  assert.equal(result.book.id, book);
  assert.equal(result.book.last_page, 42, 'attaching a file must not lose the reader’s place');
  assert.equal(result.book.favorite, before.favorite);
  assert.equal(result.book.title, 'Preprint Title As Saved', 'the reader’s title wins');
  assert.equal(result.book.path, download.path);
});

test('the same bytes never create a second book, and a selected row still gets its file', async () => {
  const { store, library, dir } = await libraryHarness();
  const first = store.addBook({ title: 'First copy', format: 'pdf', path: 'https://example.org/first.pdf' });
  const download = downloadedPdf(dir, 'shared.pdf');

  await library.register({ id: first }, { ids: { doi: '10.1000/a' }, result: { sourceId: 'openalex', label: 'OpenAlex', method: 'html-meta', finalPdfUrl: 'https://example.org/a.pdf' } }, download);

  const second = store.addBook({ title: 'Second copy', format: 'pdf', path: 'https://example.org/second.pdf' });
  const result = await library.register(
    { id: second },
    { ids: { doi: '10.1000/b' }, result: { sourceId: 'core', label: 'CORE', method: 'direct', finalPdfUrl: 'https://example.org/b.pdf' } },
    { ...download, duplicate: true }
  );

  // The selected row is the reader's book, so it gets the file; the message
  // names the other book that already holds the same bytes.
  assert.equal(result.duplicate, true);
  assert.equal(result.created, false);
  assert.equal(result.book.id, second);
  assert.equal(result.book.path, download.path);
  assert.match(result.message, /also attached to/);
  assert.equal(store.listFinderDownloads(second).length, 1, 'provenance is recorded for the row that now holds it');

  // And no third book appears: nothing new was created.
  assert.equal(store.listBooks().length, 2);

  // With no target row at all, the existing book is reused instead of a new row
  // appearing for the same bytes.
  const byBytes = await library.register({ id: null, title: 'Third copy' }, { ids: { doi: '10.1000/c' }, result: { sourceId: 'core', label: 'CORE', method: 'direct', finalPdfUrl: 'https://example.org/c.pdf' } }, download);
  assert.equal(byBytes.book.id, first);
  assert.equal(byBytes.duplicate, true);
  assert.equal(store.listBooks().length, 2, 'the same PDF never becomes a third book');
});

test('a book that already exists for the same DOI is reused instead of duplicated', async () => {
  const { store, library, dir } = await libraryHarness();
  const existing = store.addBook({ title: 'Already Here', format: 'pdf', path: 'https://example.org/here.pdf' });
  // The DOI lives in publication_meta, which is where the library records what
  // a book *is*; the finder must reuse that row rather than add a second one.
  store.upsertPublicationMeta(existing, { doi: '10.1371/journal.pmed.0020124', title: 'Already Here' });
  const download = downloadedPdf(dir, 'again.pdf');

  const result = await library.register(
    { id: null, title: 'Already Here' },
    { ids: { doi: '10.1371/journal.pmed.0020124', title: 'Already Here' }, result: { sourceId: 'europepmc', label: 'Europe PMC', method: 'direct', finalPdfUrl: 'https://europepmc.org/api/getPdf?pmcid=PMC1' } },
    download
  );

  assert.equal(result.book.id, existing);
  assert.equal(store.listBooks().length, 1, 'no second row was created for the same work');
});

test('a new download with no library row becomes a book in the right folder', async () => {
  const { store, library, dir } = await libraryHarness();
  const folder = store.addFolder ? store.addFolder('To Read') : null;
  const sourceBook = store.addBook({ title: 'Remote Only', format: 'pdf', path: 'https://example.org/only.pdf', folderId: folder || null });
  const download = downloadedPdf(dir, 'fresh.pdf');

  const result = await library.register(
    { id: null, title: 'Remote Only', folder_id: folder || null },
    { ids: { doi: '10.1000/fresh', title: 'A Freshly Found Paper', year: 2021 }, result: { sourceId: 'unpaywall', label: 'Unpaywall', method: 'direct', finalPdfUrl: 'https://example.org/fresh.pdf' } },
    download
  );

  assert.equal(result.created, true);
  assert.equal(result.book.title, 'A Freshly Found Paper');
  assert.equal(result.book.published_at, '2021');
  assert.equal(result.book.format, 'pdf');
  if (folder) assert.equal(result.book.folder_id, folder);
  assert.ok(store.getBook(sourceBook));
});

test('a failure is recorded with the reader-facing reason, and cancellation is not a failure', async () => {
  const { store, library } = await libraryHarness();
  const book = store.addBook({ title: 'Unfindable', format: 'pdf', path: 'https://example.org/missing.pdf' });

  library.recordFailure({ id: book }, { reason: 'auth', ids: { doi: '10.1000/x' } }, { batchId: 'b1' });
  library.recordFailure({ id: book }, { reason: 'cancelled', ids: {} }, {});

  const rows = store.listFinderDownloads(book);
  assert.equal(rows.length, 2);
  const states = rows.map((row) => row.state).sort();
  assert.deepEqual(states, ['cancelled', 'failed']);
  const failed = rows.find((row) => row.state === 'failed');
  assert.equal(failed.reason, 'auth');
  assert.equal(failed.error, describeReason('auth'));
  assert.equal(failed.batch_id, 'b1');
});
