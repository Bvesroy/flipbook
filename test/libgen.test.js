// test/libgen.test.js
// Unit tests for FlipBook's native Node.js LibGen engine (main/libgen/*).
// Offline and deterministic: all HTTP calls are mocked via fetchImpl.
//
// Run with:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/libgen.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseSearchHtml,
  parseAdsDownloadLink,
  createLibgenClient,
  createLibgenService,
  LibgenError
} = require('../main/libgen');
const { createStore } = require('../main/store.js');

const MD5_A = '976993b85e921f0e0d0f57424e29416f';
const MD5_B = '0123456789abcdef0123456789abcdef';

function tmpDir(prefix = 'flipbook-libgen-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePdf() {
  return Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
    'latin1'
  );
}

function mockResponse({ status = 200, url = '', headers = {}, body = '' } = {}) {
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: {
      get: (k) => headerMap.get(String(k).toLowerCase()) ?? null
    },
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf,
    body: {
      getReader() {
        let done = false;
        return {
          read: async () => {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: buf };
          }
        };
      }
    }
  };
}

test('parseSearchHtml parses #tablelibgen with cover column, strips <i> tags, preserves Unicode, and extracts MD5', () => {
  const html = `
    <html><body>
      <table id="tablelibgen">
        <tbody>
          <tr>
            <td><a href="/covers/1000/${MD5_A}.jpg"><img src="/covers/1000/${MD5_A}_small.jpg" alt="cover"></a></td>
            <td>
              <a href="edition.php?id=424242">Café &amp; Gödel&#8217;s Theorems — 日本語</a>
              <i>2nd ed. ISBN 978-0-12-345678-9</i>
              <span class="badge">new</span>
            </td>
            <td>Ada Lovelace, Alan Turing</td>
            <td>MIT Press</td>
            <td>2024</td>
            <td>English</td>
            <td>320</td>
            <td>4.2 MB</td>
            <td>PDF</td>
            <td><a href="/ads.php?md5=${MD5_A}">libgen.li</a></td>
          </tr>
        </tbody>
      </table>
    </body></html>
  `;

  const books = parseSearchHtml(html, 'https://libgen.li');
  assert.strictEqual(books.length, 1);
  const book = books[0];
  assert.strictEqual(book.id, '424242');
  assert.strictEqual(book.title, 'Café & Gödel’s Theorems — 日本語');
  assert.strictEqual(book.author, 'Ada Lovelace, Alan Turing');
  assert.strictEqual(book.publisher, 'MIT Press');
  assert.strictEqual(book.year, '2024');
  assert.strictEqual(book.language, 'English');
  assert.strictEqual(book.pages, '320');
  assert.strictEqual(book.size, '4.2 MB');
  assert.strictEqual(book.extension, 'pdf');
  assert.strictEqual(book.md5, MD5_A);
  assert.strictEqual(book.coverUrl, `https://libgen.li/covers/1000/${MD5_A}.jpg`);
  assert.deepStrictEqual(book.mirrors, [`https://libgen.li/ads.php?md5=${MD5_A}`]);
});

test('parseSearchHtml parses #tablelibgen without cover column and returns [] when table is absent', () => {
  const html = `
    <table id="tablelibgen">
      <tr>
        <td><a href="edition.php?id=99">Structure and Interpretation</a><i>3rd ed</i></td>
        <td>Harold Abelson</td>
        <td>MIT Press</td>
        <td>1996</td>
        <td>English</td>
        <td>657</td>
        <td>12 MB</td>
        <td>EPUB</td>
        <td><a href="ads.php?md5=${MD5_B.toUpperCase()}">mirror1</a></td>
      </tr>
    </table>
  `;

  const books = parseSearchHtml(html, 'https://libgen.vg/');
  assert.strictEqual(books.length, 1);
  assert.strictEqual(books[0].coverUrl, null);
  assert.strictEqual(books[0].id, '99');
  assert.strictEqual(books[0].title, 'Structure and Interpretation');
  assert.strictEqual(books[0].extension, 'epub');
  assert.strictEqual(books[0].md5, MD5_B);
  assert.deepStrictEqual(books[0].mirrors, [`https://libgen.vg/ads.php?md5=${MD5_B.toUpperCase()}`]);

  assert.deepStrictEqual(parseSearchHtml('<html><body>No results</body></html>'), []);
});

test('parseAdsDownloadLink resolves GET link against adsUrl', () => {
  const adsHtml = `
    <html><body>
      <table><tr>
        <td><a href="get.php?md5=${MD5_A}&amp;key=NPD8QF9VQPT48NN5"><h2>GET</h2></a></td>
        <td><a href="https://ipfs.io/ipfs/abc">IPFS.io</a></td>
      </tr></table>
    </body></html>
  `;
  const resolved = parseAdsDownloadLink(adsHtml, `https://libgen.li/ads.php?md5=${MD5_A}`);
  assert.strictEqual(resolved, `https://libgen.li/get.php?md5=${MD5_A}&key=NPD8QF9VQPT48NN5`);

  const missing = parseAdsDownloadLink('<html><body><a href="/other">Mirror</a></body></html>', 'https://libgen.li/ads.php');
  assert.strictEqual(missing, null);
});

test('createLibgenClient fails over from 503/timeout mirror to healthy second mirror', async () => {
  const tableHtml = `
    <table id="tablelibgen"><tr>
      <td><a href="edition.php?id=1">Failover Book</a></td>
      <td>Author</td><td>Pub</td><td>2023</td><td>English</td><td>100</td><td>1 MB</td><td>PDF</td>
      <td><a href="/ads.php?md5=${MD5_A}">m</a></td>
    </tr></table>
  `;

  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.startsWith('https://mirror1.test')) {
      return mockResponse({ status: 503, url: target, body: 'Service Unavailable' });
    }
    if (target.startsWith('https://mirror2.test')) {
      return mockResponse({ status: 200, url: target, body: tableHtml });
    }
    throw new Error(`unexpected url: ${target}`);
  };

  const client = createLibgenClient({
    fetchImpl,
    mirrors: ['https://mirror1.test', 'https://mirror2.test']
  });

  const res = await client.search({ query: 'failover' });
  assert.strictEqual(res.mirror, 'https://mirror2.test');
  assert.strictEqual(res.books.length, 1);
  assert.strictEqual(res.books[0].title, 'Failover Book');
  assert.strictEqual(client.getActiveMirror(), 'https://mirror2.test');
  assert.strictEqual(calls.length, 2);

  // Also verify timeout/network error failover on first mirror
  const calls2 = [];
  const fetchTimeoutThenOk = async (url) => {
    const target = String(url);
    calls2.push(target);
    if (target.startsWith('https://mirror1.test')) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    return mockResponse({ status: 200, url: target, body: tableHtml });
  };
  const client2 = createLibgenClient({
    fetchImpl: fetchTimeoutThenOk,
    mirrors: ['https://mirror1.test', 'https://mirror2.test']
  });
  const res2 = await client2.search({ query: 'timeout' });
  assert.strictEqual(res2.mirror, 'https://mirror2.test');
  assert.strictEqual(calls2.length, 2);
});

test('createLibgenService downloads PDF, cleans .part, registers in store, rejects HTML error pages, and supports cancelDownload', async () => {
  const userData = tmpDir();
  const dbPath = path.join(userData, 'flipbook.db');
  const store = createStore(dbPath);
  const progressEvents = [];
  const changeEvents = [];
  const pdfBytes = makePdf();

  let mode = 'pdf';
  let abortSeen = false;

  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    if (target.includes('ads.php')) {
      return mockResponse({
        status: 200,
        url: target,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: `<a href="get.php?md5=${MD5_A}&key=TESTKEY">GET</a>`
      });
    }
    if (target.includes('get.php')) {
      if (mode === 'html-error') {
        return mockResponse({
          status: 200,
          url: target,
          headers: { 'content-type': 'text/html' },
          body: '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>'
        });
      }
      if (mode === 'hang-cancel') {
        return {
          ok: true,
          status: 200,
          url: target,
          headers: { get: () => null },
          body: {
            getReader() {
              return {
                read: () => new Promise((_resolve, reject) => {
                  const onAbort = () => {
                    abortSeen = true;
                    const err = new Error('aborted');
                    err.name = 'AbortError';
                    reject(err);
                  };
                  if (init.signal && init.signal.aborted) return onAbort();
                  if (init.signal) init.signal.addEventListener('abort', onAbort, { once: true });
                })
              };
            }
          }
        };
      }
      return mockResponse({
        status: 200,
        url: target,
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(pdfBytes.length)
        },
        body: pdfBytes
      });
    }
    throw new Error(`unexpected request: ${target}`);
  };

  const service = createLibgenService({
    store,
    userData,
    fetchImpl,
    onProgress: (p) => progressEvents.push(p),
    onChange: (c) => changeEvents.push(c)
  });

  // 1. Successful PDF download & store registration
  const okRes = await service.downloadBook({
    md5: MD5_A,
    title: 'Clean PDF Book',
    author: 'Ada Lovelace',
    publisher: 'MIT Press',
    year: '2024',
    pages: '120',
    extension: 'pdf',
    mirrors: [`https://libgen.li/ads.php?md5=${MD5_A}`]
  });

  assert.strictEqual(okRes.ok, true);
  assert.strictEqual(okRes.downloaded, true);
  assert.ok(okRes.bookId != null, 'bookId returned from store.addBook');
  assert.ok(fs.existsSync(okRes.path), 'final PDF file exists');
  assert.strictEqual(fs.existsSync(`${okRes.path}.part`), false, '.part file is cleaned up');

  const stored = store.getBook(okRes.bookId);
  assert.ok(stored, 'book exists in store');
  assert.strictEqual(stored.title, 'Clean PDF Book');
  assert.strictEqual(stored.author, 'Ada Lovelace');
  assert.strictEqual(stored.format, 'pdf');
  assert.strictEqual(stored.origin, 'local');
  assert.strictEqual(stored.source, 'local');
  assert.strictEqual(stored.storage_status || stored.storageStatus, 'available');
  assert.ok(progressEvents.some((e) => e.stage === 'done' && e.bookId === okRes.bookId));
  assert.ok(changeEvents.some((e) => e.action === 'imported' && e.bookId === okRes.bookId));

  // 2. Magic-byte rejection of HTML error page
  mode = 'html-error';
  await assert.rejects(
    () => service.downloadBook({
      md5: MD5_B,
      title: 'Broken HTML Book',
      extension: 'pdf',
      mirrors: [`https://libgen.li/ads.php?md5=${MD5_B}`]
    }),
    (err) => err instanceof LibgenError && err.code === 'invalid_file'
  );
  const brokenPart = path.join(service.libraryDir(), 'Broken HTML Book.pdf.part');
  const brokenFinal = path.join(service.libraryDir(), 'Broken HTML Book.pdf');
  assert.strictEqual(fs.existsSync(brokenPart), false, 'rejected .part file removed');
  assert.strictEqual(fs.existsSync(brokenFinal), false, 'rejected final file not created');
  assert.strictEqual(store.listBooks().length, 1, 'HTML error page was not added to store');

  // 3. cancelDownload aborts in-flight download & cleans .part
  mode = 'hang-cancel';
  const pending = service.downloadBook({
    md5: MD5_B,
    title: 'Cancelled Book',
    extension: 'pdf',
    mirrors: [`https://libgen.li/ads.php?md5=${MD5_B}`]
  });
  await new Promise((r) => setTimeout(r, 30));
  const cancelRes = await service.cancelDownload(MD5_B);
  assert.strictEqual(cancelRes.ok, true);
  assert.strictEqual(cancelRes.cancelled, true);

  await assert.rejects(
    () => pending,
    (err) => err instanceof LibgenError && err.code === 'cancelled'
  );
  assert.strictEqual(abortSeen, true);
  assert.strictEqual(fs.existsSync(path.join(service.libraryDir(), 'Cancelled Book.pdf.part')), false);

  const notFoundCancel = await service.cancelDownload('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  assert.strictEqual(notFoundCancel.ok, false);
  assert.strictEqual(notFoundCancel.code, 'not_found');

  if (store.close) store.close();
  fs.rmSync(userData, { recursive: true, force: true });
});
