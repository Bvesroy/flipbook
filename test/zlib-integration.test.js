// test/zlib-integration.test.js
//
// End-to-end integration and contract tests for the Z-Library search-to-import
// workflow across:
//   1. main/zlib/parse.js, main/zlib/sanitize.js, main/zlib/client.js
//   2. main/zlib/service.js (with real SQLite store + disk .part -> atomic rename)
//   3. renderer/discovery-hub.js + renderer/discovery-hub.css (Z-Library pane)
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const parse = require('../main/zlib/parse.js');
const sanitize = require('../main/zlib/sanitize.js');
const {
  createZlibClient,
  isBotProtectionResponse,
  ZlibError,
  OFFICIAL_HOSTS,
  DEFAULT_DOMAIN,
  MAX_COVER_BYTES
} = require('../main/zlib/client.js');
const { createZlibService, encodeCredentials } = require('../main/zlib/service.js');
const { registerZlibIpc } = require('../main/zlib/ipc.js');
const { createStore } = require('../main/store.js');

const ROOT = path.join(__dirname, '..');

function tmpDir(prefix = 'flipbook-zlib-int-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePdf(extraText = '') {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>\nendobj\n',
    `4 0 obj\n<< /Length ${extraText.length} >>\nstream\n${extraText}\nendstream\nendobj\n`
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (const obj of objects) {
    offsets.push(out.length);
    out += obj;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function makeEpub() {
  // Minimal ZIP header (PK\x03\x04) + mimetype entry so checkIntegrity recognizes EPUB
  const header = Buffer.from([
    0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00
  ]);
  const name = Buffer.from('mimetypeapplication/epub+zip', 'utf8');
  return Buffer.concat([header, name, Buffer.alloc(64, 0x20)]);
}

function fakeSecrets(initial = null) {
  let value = initial;
  return {
    supported: true,
    async get() { return value; },
    async set(next) { value = next; return { ok: true, stored: 'memory' }; },
    async remove() { value = null; return { ok: true }; },
    async describe() { return { backend: 'memory', warning: null }; }
  };
}

/**
 * Create a fetch mock that enforces single-read body semantics (throws if
 * arrayBuffer/text/json is consumed more than once) and records all calls.
 */
function strictFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init, method: (init && init.method) || 'GET', headers: init.headers || {} });
    const route = routes.find((r) => (typeof r.match === 'function' ? r.match(target, init) : target.includes(r.match)));
    if (!route) throw Object.assign(new Error(`unexpected request: ${target}`), { code: 'ENOTROUTE' });
    const spec = typeof route.respond === 'function' ? await route.respond(target, init, calls.length) : route.respond;
    if (spec && spec.throws) {
      throw Object.assign(new Error(spec.throws), { name: spec.name || 'TypeError' });
    }
    const headersMap = new Map(Object.entries(spec.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const body = spec.body;
    const buffer = Buffer.isBuffer(body)
      ? body
      : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? ''));
    let consumed = false;
    const consumeOnce = () => {
      if (consumed) throw new TypeError('Body has already been used');
      consumed = true;
    };

    let bodyStream = null;
    if (Array.isArray(spec.chunks)) {
      let idx = 0;
      bodyStream = {
        getReader() {
          return {
            async read() {
              if (consumed) throw new TypeError('Body has already been used');
              if (idx >= spec.chunks.length) {
                consumed = true;
                return { done: true, value: undefined };
              }
              const chunk = spec.chunks[idx++];
              if (typeof spec.onChunk === 'function') spec.onChunk(idx);
              return { done: false, value: Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk) };
            },
            async cancel() { consumed = true; }
          };
        }
      };
    }

    const res = {
      ok: spec.status == null || (spec.status >= 200 && spec.status < 300),
      status: spec.status || 200,
      headers: {
        get: (k) => headersMap.get(String(k).toLowerCase()) ?? null
      },
      async text() {
        consumeOnce();
        return buffer.toString('utf8');
      },
      async json() {
        consumeOnce();
        return JSON.parse(buffer.toString('utf8'));
      },
      async arrayBuffer() {
        consumeOnce();
        return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      }
    };
    if (bodyStream) res.body = bodyStream;
    return res;
  };
  impl.calls = calls;
  return impl;
}

// ============================================================================
// 1. Unit & integration tests: parse.js, sanitize.js, client.js
// ============================================================================

describe('1. Z-Library parse, sanitize & client', () => {
  test('parse.js: ISBN-10 and ISBN-13 check-digit validation', () => {
    assert.equal(parse.validISBN10('0306406152'), true);
    assert.equal(parse.validISBN10('048665088X'), true);
    assert.equal(parse.validISBN10('0306406153'), false, 'bad ISBN-10 check digit');
    assert.equal(parse.validISBN10('12345'), false);

    assert.equal(parse.validISBN13('9780306406157'), true);
    assert.equal(parse.validISBN13('9780306406158'), false, 'bad ISBN-13 check digit');
    assert.equal(parse.validISBN13('978030640615X'), false);

    assert.equal(parse.normalizeISBN('978-0-306-40615-7'), '9780306406157');
    assert.equal(parse.normalizeISBN('0-486-65088-x'), '048665088X');
  });

  test('parse.js: ASIN filtering and normalizeBook fields (metadata, coverUrl, description)', () => {
    const book = parse.normalizeBook({
      id: '9876543',
      hash: 'A1B2C3D4',
      title: '  Distributed Systems\u0007  ',
      authors: [{ author: 'Tanenbaum' }, { name: 'Van Steen' }, { author: 'Tanenbaum' }],
      year: '2023-05-01',
      publisher: 'Pearson',
      language: 'English',
      extension: 'PDF',
      filesize: '12.5 MB',
      pages: '612',
      identifier: 'B07S7CCQGL, invalid-id, 978-0-306-40615-7',
      interestScore: 4.856,
      qualityScore: 4.2,
      description: '  A thorough introduction to distributed systems.\u0000  ',
      categories: { 1: 'Computer Science', 2: 'Networking' },
      cover: 'https://covers.z-lib.sk/ds.jpg',
      href: 'https://z-library.sk/book/9876543/a1b2c3d4',
      readOnlineUrl: 'http://insecure.example.com/read'
    }, { domain: 'z-library.sk' });

    assert.ok(book);
    assert.equal(book.id, '9876543');
    assert.equal(book.hash, 'a1b2c3d4');
    assert.equal(book.title, 'Distributed Systems');
    assert.deepEqual(book.authors, ['Tanenbaum', 'Van Steen']);
    assert.equal(book.year, 2023);
    assert.equal(book.publisher, 'Pearson');
    assert.equal(book.language, 'english');
    assert.equal(book.extension, 'pdf');
    assert.equal(book.filesize, '12.5 MB');
    assert.equal(book.filesizeBytes, Math.round(12.5 * 1024 * 1024));
    assert.equal(book.pages, 612);
    assert.equal(book.isbn13, '9780306406157');
    assert.equal(book.isbn10, '0306406152');
    assert.equal(book.isbn, '9780306406157');
    assert.equal(book.rating, 4.86);
    assert.equal(book.quality, 4.2);
    assert.equal(book.description, 'A thorough introduction to distributed systems.');
    assert.deepEqual(book.categories, ['Computer Science', 'Networking']);
    assert.equal(book.coverUrl, 'https://covers.z-lib.sk/ds.jpg');
    assert.equal(book.landingUrl, 'https://z-library.sk/book/9876543/a1b2c3d4');
    assert.equal(book.readOnlineUrl, null, 'non-https readOnlineUrl is dropped');

    // ASIN-only record produces null ISBNs
    const asinOnly = parse.normalizeBook({
      id: '111',
      title: 'Kindle Only',
      isbn: 'B07S7CCQGL',
      cover: 'http://127.0.0.1/cover.jpg'
    });
    assert.equal(asinOnly.isbn, null);
    assert.equal(asinOnly.isbn10, null);
    assert.equal(asinOnly.isbn13, null);
    assert.equal(asinOnly.coverUrl, null);
  });

  test('sanitize.js: sanitizeFilename path traversal, control chars, and Z-Library suffix stripping', () => {
    assert.equal(sanitize.sanitizeFilename('../../etc/passwd'), 'passwd');
    assert.equal(sanitize.sanitizeFilename('..\\..\\secret\\file.pdf'), 'file.pdf');
    assert.equal(sanitize.sanitizeFilename('Book\x00\u202eTitle<bad>.pdf'), 'BookTitle_bad_.pdf');
    assert.equal(sanitize.sanitizeFilename('CON.pdf'), '_CON.pdf');
    assert.equal(
      sanitize.sanitizeFilename('Designing Data-Intensive Applications (z-library.sk, 1lib.sk, z-lib.org).pdf'),
      'Designing Data-Intensive Applications.pdf'
    );
    assert.equal(
      sanitize.sanitizeFilename('Clean Code (z-lib.fm).epub'),
      'Clean Code.epub'
    );
    assert.equal(
      sanitize.sanitizeFilename('Linear Algebra (3rd ed.).pdf'),
      'Linear Algebra (3rd ed.).pdf'
    );
    assert.equal(sanitize.sanitizeFilename('...'), 'download');
  });

  test('sanitize.js: safeCoverUrl enforces https and rejects private/credentialed URLs', () => {
    assert.equal(sanitize.safeCoverUrl('https://covers.z-lib.sk/a.jpg'), 'https://covers.z-lib.sk/a.jpg');
    assert.equal(sanitize.safeCoverUrl('//covers.z-lib.sk/a.jpg'), 'https://covers.z-lib.sk/a.jpg');
    assert.equal(sanitize.safeCoverUrl('http://covers.z-lib.sk/a.jpg'), null);
    assert.equal(sanitize.safeCoverUrl('file:///etc/passwd'), null);
    assert.equal(sanitize.safeCoverUrl('https://user:pass@covers.z-lib.sk/a.jpg'), null);
    assert.equal(sanitize.safeCoverUrl('https://localhost/a.jpg'), null);
    assert.equal(sanitize.safeCoverUrl('https://127.0.0.1/a.jpg'), null);
    assert.equal(sanitize.safeCoverUrl('https://192.168.1.10/a.jpg'), null);
    assert.equal(sanitize.safeCoverUrl('https://10.0.0.5/a.jpg'), null);
    assert.equal(sanitize.safeCoverUrl('https://169.254.169.254/latest/meta-data/'), null);
    assert.equal(sanitize.safeCoverUrl('https://printer.local/a.jpg'), null);
  });

  test('client.js: resolveFileUrl surfaces errors without body-already-consumed bug', async () => {
    const cases = [
      { status: 401, body: 'Unauthorized', expectedCode: 'auth' },
      { status: 404, body: 'Not found', expectedCode: 'notfound' },
      { status: 429, body: 'Slow down', expectedCode: 'blocked' },
      { status: 500, body: JSON.stringify({ error: 'Mirror overloaded' }), expectedCode: 'network', expectedMsg: /Mirror overloaded/ },
      { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: 'Daily limit reached' }), expectedCode: 'quota' }
    ];

    for (const c of cases) {
      const fetchImpl = strictFetch([
        {
          match: '/eapi/book/12345/abcde/file',
          respond: { status: c.status, headers: c.headers || {}, body: c.body }
        }
      ]);
      const client = createZlibClient({ fetchImpl, minGapMs: 0 });
      await assert.rejects(
        () => client.resolveFileUrl({
          session: { userId: '1', userKey: 'secretkey123' },
          id: '12345',
          hash: 'abcde'
        }),
        (err) => {
          assert.ok(err instanceof ZlibError);
          assert.equal(err.code, c.expectedCode, `status ${c.status} -> ${c.expectedCode}`);
          assert.doesNotMatch(err.message, /already been used/i);
          if (c.expectedMsg) assert.match(err.message, c.expectedMsg);
          return true;
        }
      );
    }
  });

  test('client.js: isBotProtectionResponse detects DiamWall and Cloudflare', () => {
    assert.equal(isBotProtectionResponse(403, { get: (k) => (k === 'cf-mitigated' ? 'challenge' : '') }, ''), true);
    assert.equal(isBotProtectionResponse(200, { get: (k) => (k === 'x-diamwall' ? '1' : '') }, ''), true);
    assert.equal(isBotProtectionResponse(200, null, '<html>Just a moment... cf-browser-verification</html>'), true);
    assert.equal(isBotProtectionResponse(503, null, 'Please verify you are human before continuing'), true);
    assert.equal(isBotProtectionResponse(200, null, '{"success":1,"books":[]}'), false);
  });

  test('client.js: probeMirrors classifies mirrors and returns healthy list', async () => {
    const fetchImpl = strictFetch([
      {
        match: 'z-library.sk/eapi/info/domains',
        respond: { status: 200, body: { domains: ['z-library.sk', { domain: 'z-lib.gd' }] } }
      },
      {
        match: 'z-lib.gd/eapi/info/domains',
        respond: { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: 'Attention Required! | Cloudflare' }
      },
      {
        match: 'z-lib.gl/eapi/info/domains',
        respond: { throws: 'ECONNREFUSED' }
      }
    ]);
    const client = createZlibClient({ fetchImpl, minGapMs: 0 });
    const result = await client.probeMirrors({ domains: ['z-library.sk', 'z-lib.gd', 'z-lib.gl', 'bad host'] });

    assert.equal(result.ok, true);
    assert.deepEqual(result.healthy, ['z-library.sk']);
    assert.equal(result.mirrors[0].status, 'healthy');
    assert.deepEqual(result.mirrors[0].domains, ['z-library.sk', 'z-lib.gd']);
    assert.equal(result.mirrors[1].status, 'bot_protection');
    assert.equal(result.mirrors[2].status, 'network_error');
    assert.equal(result.mirrors[3].status, 'invalid_domain');
  });

  test('client.js: mirror failover retries on fallback official mirror for bot_protection/network', async () => {
    const fallbackHost = OFFICIAL_HOSTS.find((h) => h !== DEFAULT_DOMAIN);
    const fetchImpl = strictFetch([
      {
        match: `${DEFAULT_DOMAIN}/eapi/book/search`,
        respond: { status: 403, headers: { 'x-diamwall': '1' }, body: 'diamwall' }
      },
      {
        match: `${fallbackHost}/eapi/book/search`,
        respond: {
          status: 200,
          body: {
            success: 1,
            books: [{ id: '42', hash: 'abcde', title: 'Failover Book', extension: 'pdf' }]
          }
        }
      }
    ]);
    const client = createZlibClient({ fetchImpl, minGapMs: 0 });
    const res = await client.search({ query: 'failover', domain: DEFAULT_DOMAIN });
    assert.equal(res.ok, true);
    assert.equal(res.books.length, 1);
    assert.equal(res.books[0].title, 'Failover Book');
  });

  test('client.js: cross-origin credential stripping on redirects in resolveFileUrl and download', async () => {
    const dir = tmpDir();
    try {
      const pdf = makePdf('redirected');
      const fetchImpl = strictFetch([
        {
          match: (u) => u === 'https://z-library.sk/eapi/book/555/abcde/file',
          respond: { status: 302, headers: { location: 'https://cdn.files-example.net/book.pdf?token=xyz' }, body: '' }
        },
        {
          match: (u) => u === 'https://cdn.files-example.net/book.pdf?token=xyz',
          respond: (u, init) => {
            if (init.headers['content-type']) return { status: 500, body: '' };
            return {
              status: 200,
              headers: {
                'content-type': 'application/pdf',
                'content-length': String(pdf.length),
                'content-disposition': 'attachment; filename="Test Book (z-library.sk).pdf"'
              },
              body: pdf
            };
          }
        }
      ]);

      const client = createZlibClient({ fetchImpl, minGapMs: 0 });
      const targetPath = path.join(dir, '555-test.pdf.part');
      const dl = await client.download({
        session: { userId: '99', userKey: 'top-secret-key' },
        domain: 'z-library.sk',
        id: '555',
        hash: 'abcde',
        targetPath
      });

      assert.equal(dl.bytes, pdf.length);
      assert.equal(dl.filename, 'Test Book.pdf');
      assert.equal(dl.format, 'pdf');

      const originCalls = fetchImpl.calls.filter((c) => c.url.startsWith('https://z-library.sk/'));
      const cdnCalls = fetchImpl.calls.filter((c) => c.url.startsWith('https://cdn.files-example.net/'));
      assert.ok(originCalls.length >= 1);
      assert.ok(cdnCalls.length >= 2, 'both resolveFileUrl and download hit CDN');

      for (const call of originCalls) {
        assert.equal(call.headers['remix-userid'], '99');
        assert.equal(call.headers['remix-userkey'], 'top-secret-key');
        assert.ok(call.headers.cookie.includes('remix_userkey=top-secret-key'));
      }
      for (const call of cdnCalls) {
        assert.equal(call.headers['remix-userid'], undefined, 'remix-userid stripped on CDN');
        assert.equal(call.headers['remix-userkey'], undefined, 'remix-userkey stripped on CDN');
        assert.equal(call.headers.cookie, undefined, 'cookie stripped on CDN');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('client.js: fetchCover returns dataUrl and enforces 2MB cap', async () => {
    const imgBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bigChunk = Buffer.alloc(1024 * 1024 + 512, 0x41);
    const fetchImpl = strictFetch([
      {
        match: 'https://covers.z-lib.sk/ok.png',
        respond: { status: 200, headers: { 'content-type': 'image/png; charset=binary' }, body: imgBytes }
      },
      {
        match: 'https://covers.z-lib.sk/header-too-big.png',
        respond: {
          status: 200,
          headers: { 'content-type': 'image/png', 'content-length': String(MAX_COVER_BYTES + 1) },
          body: imgBytes
        }
      },
      {
        match: 'https://covers.z-lib.sk/stream-too-big.png',
        respond: {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
          chunks: [bigChunk, bigChunk] // > 2MB
        }
      },
      {
        match: 'https://covers.z-lib.sk/not-image.html',
        respond: { status: 200, headers: { 'content-type': 'text/html' }, body: '<html>nope</html>' }
      }
    ]);

    const client = createZlibClient({ fetchImpl, minGapMs: 0 });
    const ok = await client.fetchCover('https://covers.z-lib.sk/ok.png');
    assert.equal(ok.ok, true);
    assert.equal(ok.contentType, 'image/png');
    assert.equal(ok.bytes, imgBytes.length);
    assert.equal(ok.dataUrl, `data:image/png;base64,${imgBytes.toString('base64')}`);

    const tooBigHeader = await client.fetchCover('https://covers.z-lib.sk/header-too-big.png');
    assert.equal(tooBigHeader.ok, false);
    assert.match(tooBigHeader.error, /size limit/i);

    const tooBigStream = await client.fetchCover('https://covers.z-lib.sk/stream-too-big.png');
    assert.equal(tooBigStream.ok, false);
    assert.match(tooBigStream.error, /size limit/i);

    const notImage = await client.fetchCover('https://covers.z-lib.sk/not-image.html');
    assert.equal(notImage.ok, false);
    assert.match(notImage.error, /not an image/i);
  });

  test('client.js: streaming download emits incremental progress and writes .part', async () => {
    const dir = tmpDir();
    try {
      const pdf = makePdf('streaming-payload-data');
      const mid = Math.floor(pdf.length / 2);
      const c1 = pdf.subarray(0, mid);
      const c2 = pdf.subarray(mid);
      let clock = 1000;

      const fetchImpl = strictFetch([
        {
          match: '/eapi/book/777/abcde/file',
          respond: {
            status: 200,
            headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.length) },
            chunks: [c1, c2],
            onChunk: () => { clock += 300; } // exceed PROGRESS_INTERVAL_MS (250ms)
          }
        }
      ]);

      const client = createZlibClient({ fetchImpl, minGapMs: 0, now: () => clock });
      const events = [];
      const partPath = path.join(dir, '777-stream.pdf.part');
      const res = await client.download({
        session: { userId: '1', userKey: 'key12345678' },
        id: '777',
        hash: 'abcde',
        targetPath: partPath,
        onProgress: (p) => events.push(p)
      });

      assert.equal(res.bytes, pdf.length);
      assert.ok(events.length >= 2, 'at least one intermediate and final progress event');
      assert.ok(events[0].received === c1.length);
      assert.equal(events[events.length - 1].percent, 100);
      assert.equal(events[events.length - 1].received, pdf.length);
      assert.equal(fs.readFileSync(partPath).equals(pdf), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 2. Service & Library/Folder/Reader integration tests: main/zlib/service.js
// ============================================================================

describe('2. Z-Library service, store, folder & IPC integration', () => {
  test('searchKey differentiates on order, extensions, and formatsOnly', async () => {
    const dir = tmpDir();
    const store = createStore(path.join(dir, 'library.db'));
    try {
      let searchCalls = 0;
      const api = {
        async search(params) {
          searchCalls += 1;
          return {
            ok: true,
            books: [{ id: String(searchCalls), hash: 'abcde', title: `Book ${searchCalls}`, extension: 'pdf' }],
            page: 1,
            totalPages: 1,
            totalItems: 1
          };
        }
      };
      const service = createZlibService({ store, userData: dir, client: api, secrets: fakeSecrets() });

      const r1 = await service.search({ query: 'rust', order: 'popular', extensions: ['pdf'], formatsOnly: false });
      assert.equal(r1.books[0].title, 'Book 1');
      assert.equal(searchCalls, 1);

      // Identical call hits cache
      const r1Cached = await service.search({ query: 'rust', order: 'popular', extensions: ['pdf'], formatsOnly: false });
      assert.equal(r1Cached.cached, true);
      assert.equal(searchCalls, 1);

      // Different order -> new request
      const r2 = await service.search({ query: 'rust', order: 'newest', extensions: ['pdf'], formatsOnly: false });
      assert.equal(r2.books[0].title, 'Book 2');
      assert.equal(searchCalls, 2);

      // Different extensions -> new request
      const r3 = await service.search({ query: 'rust', order: 'popular', extensions: ['epub'], formatsOnly: false });
      assert.equal(r3.books[0].title, 'Book 3');
      assert.equal(searchCalls, 3);

      // formatsOnly true vs false (with no explicit extensions) -> separate cache keys
      await service.search({ query: 'rust', order: 'popular', formatsOnly: true });
      assert.equal(searchCalls, 4);
      await service.search({ query: 'rust', order: 'popular', formatsOnly: false });
      assert.equal(searchCalls, 5);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('complete search -> download -> detail enrichment -> atomic rename -> store/folder/hooks/library:changed', async () => {
    const dir = tmpDir();
    const store = createStore(path.join(dir, 'library.db'));
    try {
      const folderId = store.addFolder('Z-Library Imports');
      const pdf = makePdf('end-to-end');
      const epub = makeEpub();
      const creds = encodeCredentials({ mode: 'token', userId: '42', userKey: 'validtoken12345' });

      const fetchImpl = strictFetch([
        {
          match: '/eapi/user/profile',
          respond: { status: 200, body: { success: 1, user: { id: '42', remix_userkey: 'validtoken12345', downloads_today: 1, download_limit: 10 } } }
        },
        {
          match: '/eapi/book/search',
          respond: {
            status: 200,
            body: {
              success: 1,
              books: [
                {
                  id: '1001',
                  hash: 'aabbcc',
                  title: 'Systems Architecture',
                  author: 'A. Author',
                  extension: 'pdf',
                  description: 'Short...' // truncated -> triggers api.detail enrichment
                },
                {
                  id: '1002',
                  hash: 'ddeeff',
                  title: 'EPUB Novel',
                  author: 'B. Writer',
                  extension: 'epub',
                  description: 'A sufficiently long description that does not need detail enrichment.'
                }
              ]
            }
          }
        },
        {
          match: '/eapi/book/1001/aabbcc/file',
          respond: { status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.length) }, body: pdf }
        },
        {
          match: '/eapi/book/1001/aabbcc',
          respond: {
            status: 200,
            body: {
              success: 1,
              book: {
                id: '1001',
                hash: 'aabbcc',
                title: 'Systems Architecture',
                author: 'A. Author',
                publisher: 'MIT Press',
                pages: 320,
                year: 2024,
                extension: 'pdf',
                description: 'Full enriched description from /eapi/book/1001/aabbcc endpoint.'
              }
            }
          }
        },
        {
          match: '/eapi/book/1002/ddeeff/file',
          respond: { status: 200, headers: { 'content-type': 'application/epub+zip', 'content-length': String(epub.length) }, body: epub }
        }
      ]);

      const client = createZlibClient({ fetchImpl, minGapMs: 0 });
      const importedIds = [];
      const changes = [];
      const broadcasts = [];
      const progressEvents = [];

      const service = createZlibService({
        store,
        userData: dir,
        client,
        secrets: fakeSecrets(creds.value),
        onProgress: (p) => progressEvents.push(p),
        onChange: (payload) => {
          changes.push(payload);
          broadcasts.push('library:changed');
        },
        onImported: (bookId) => importedIds.push(bookId)
      });

      const searchRes = await service.search({ query: 'systems' });
      assert.equal(searchRes.ok, true);
      assert.equal(searchRes.books.length, 2);

      // Download PDF into folder
      const pdfRecord = searchRes.books[0];
      const dlPdf = await service.download({
        id: pdfRecord.id,
        hash: pdfRecord.hash,
        record: pdfRecord,
        folderId
      });

      assert.equal(dlPdf.ok, true);
      assert.equal(dlPdf.downloaded, true);
      assert.equal(dlPdf.readable, true, 'PDF is readable in Flipbook');
      assert.equal(dlPdf.format, 'pdf');
      assert.ok(dlPdf.bookId > 0);
      assert.equal(fs.existsSync(dlPdf.path), true);
      assert.equal(fs.existsSync(`${dlPdf.path}.part`), false, '.part file was atomically renamed');
      assert.equal(dlPdf.record.description, 'Full enriched description from /eapi/book/1001/aabbcc endpoint.');

      // Verify store book & folder assignment
      const storedBook = store.getBook(dlPdf.bookId);
      assert.ok(storedBook);
      assert.equal(storedBook.folder_id, folderId);
      assert.equal(storedBook.description, 'Full enriched description from /eapi/book/1001/aabbcc endpoint.');
      assert.equal(storedBook.publisher, 'MIT Press');
      assert.equal(storedBook.page_count, 320);

      // Flush microtask for onImported
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(importedIds, [dlPdf.bookId]);
      assert.ok(broadcasts.includes('library:changed'));
      assert.ok(changes.some((c) => c.reason === 'downloaded' && c.bookId === dlPdf.bookId));
      assert.ok(progressEvents.some((p) => p.phase === 'done' && p.percent === 100));

      // Download EPUB: readable should be false
      const epubRecord = searchRes.books[1];
      const dlEpub = await service.download({
        id: epubRecord.id,
        hash: epubRecord.hash,
        record: epubRecord
      });
      assert.equal(dlEpub.ok, true);
      assert.equal(dlEpub.format, 'epub');
      assert.equal(dlEpub.readable, false, 'EPUB is not directly readable as PDF');
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('cancelDownload emits phase:cancelled, downloadStatus reports active phase/percent, and getCover uses 100-item LRU', async () => {
    const dir = tmpDir();
    const store = createStore(path.join(dir, 'library.db'));
    try {
      const creds = encodeCredentials({ mode: 'token', userId: '42', userKey: 'validtoken12345' });
      let releaseChunk;
      const chunkGate = new Promise((resolve) => { releaseChunk = resolve; });

      const api = {
        async profile() { return { id: '42', key: 'validtoken12345', downloadsToday: 0, downloadLimit: 10 }; },
        async detail({ id, hash }) { return { id, hash, title: 'Slow Book', extension: 'pdf', description: 'Long enough description for test.' }; },
        async download({ onProgress, signal }) {
          onProgress({ received: 500, total: 1000, percent: 50 });
          await new Promise((resolve, reject) => {
            if (signal.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
            chunkGate.then(resolve);
          });
          throw new Error('unreachable');
        },
        coverCalls: [],
        async fetchCover(url) {
          this.coverCalls.push(url);
          if (url.includes('fail')) return { ok: false, error: 'Not found' };
          return { ok: true, dataUrl: `data:image/png;base64,${Buffer.from(url).toString('base64')}`, contentType: 'image/png', bytes: 8 };
        }
      };

      const progress = [];
      const service = createZlibService({
        store,
        userData: dir,
        client: api,
        secrets: fakeSecrets(creds.value),
        onProgress: (p) => progress.push(p)
      });

      // Start download and inspect downloadStatus while active
      const dlPromise = service.download({ id: '9001', hash: 'abcde', title: 'Slow Book' });
      await new Promise((r) => setTimeout(r, 20));

      const statusMid = service.downloadStatus();
      assert.equal(statusMid.ok, true);
      assert.equal(statusMid.active.length, 1);
      assert.equal(statusMid.active[0].id, '9001');
      assert.equal(statusMid.active[0].phase, 'downloading');
      assert.equal(statusMid.active[0].percent, 50);

      // Cancel download
      const cancelRes = service.cancelDownload('9001');
      assert.equal(cancelRes.ok, true);
      await assert.rejects(() => dlPromise, (err) => err.code === 'cancelled');
      assert.ok(progress.some((p) => p.id === '9001' && p.phase === 'cancelled'));
      assert.equal(service.downloadStatus().active.length, 0);
      assert.deepEqual(service.cancelDownload('9001'), { ok: false, reason: 'not-running' });

      releaseChunk();

      // Cover LRU cache (capacity 100)
      for (let i = 1; i <= 100; i += 1) {
        const res = await service.getCover(`https://covers.z-lib.sk/${i}.jpg`);
        assert.equal(res.ok, true);
      }
      assert.equal(api.coverCalls.length, 100);

      // Hit #1 to promote it as MRU, so #2 becomes LRU
      await service.getCover('https://covers.z-lib.sk/1.jpg');
      assert.equal(api.coverCalls.length, 100, 'cache hit did not fetch');

      // Insert #101 -> evicts #2
      await service.getCover('https://covers.z-lib.sk/101.jpg');
      assert.equal(api.coverCalls.length, 101);

      // #1 is still cached, #2 was evicted and must re-fetch
      await service.getCover('https://covers.z-lib.sk/1.jpg');
      assert.equal(api.coverCalls.length, 101);
      await service.getCover('https://covers.z-lib.sk/2.jpg');
      assert.equal(api.coverCalls.length, 102);

      // Failed cover is not cached
      const fail1 = await service.getCover('https://covers.z-lib.sk/fail.jpg');
      assert.equal(fail1.ok, false);
      await service.getCover('https://covers.z-lib.sk/fail.jpg');
      assert.equal(api.coverCalls.length, 104);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('registerZlibIpc guards errors without throwing across IPC boundary', async () => {
    const dir = tmpDir();
    const store = createStore(path.join(dir, 'library.db'));
    try {
      const handlers = new Map();
      const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
      const service = createZlibService({ store, userData: dir, client: { async search() { throw new ZlibError('Quota hit', { code: 'quota' }); } }, secrets: fakeSecrets() });
      const { CHANNELS } = registerZlibIpc({ ipcMain, service });

      const searchHandler = handlers.get(CHANNELS.search);
      const res = await searchHandler({}, { query: 'test' });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'quota');
      assert.match(res.error, /Quota hit/);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// 3. Discovery UI Z-Library section tests (renderer/discovery-hub.js + css)
// ============================================================================

function createDomEnv() {
  class FakeClassList {
    constructor(el) {
      this.el = el;
      this.set = new Set();
    }
    _sync(str) {
      this.set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...cls) {
      for (const c of cls) if (c) this.set.add(c);
      this.el._className = [...this.set].join(' ');
    }
    remove(...cls) {
      for (const c of cls) this.set.delete(c);
      this.el._className = [...this.set].join(' ');
    }
    toggle(c, force) {
      if (force === true) this.set.add(c);
      else if (force === false) this.set.delete(c);
      else if (this.set.has(c)) this.set.delete(c);
      else this.set.add(c);
      this.el._className = [...this.set].join(' ');
    }
    contains(c) { return this.set.has(c); }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this._className = '';
      this.classList = new FakeClassList(this);
      this._textContent = '';
      this.value = '';
      this.type = '';
      this.placeholder = '';
      this.disabled = false;
      this.selected = false;
      this.tabIndex = -1;
      this.src = '';
      this.alt = '';
      this.id = '';
    }
    get className() { return this._className; }
    set className(v) {
      this._className = String(v || '');
      this.classList._sync(this._className);
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get childElementCount() { return this.children.length; }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this._textContent = String(v == null ? '' : v);
      this.children = [];
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this.id = String(v);
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    removeAttribute(k) { this.attributes.delete(k); }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      if (this.tagName === 'SELECT' && child.tagName === 'OPTION' && child.selected) {
        this.value = child.value;
      }
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._textContent = '';
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(evt) {
      const e = evt || {};
      if (typeof e.preventDefault !== 'function') e.preventDefault = () => {};
      if (typeof e.stopPropagation !== 'function') e.stopPropagation = () => {};
      e.target = this;
      const list = this.listeners.get(e.type) || [];
      for (const fn of [...list]) fn(e);
      return true;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click' });
    }
    focus() { doc.activeElement = this; }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  function matchesSelector(el, selector) {
    const s = selector.trim();
    if (s.startsWith('#')) return el.id === s.slice(1);
    if (s.startsWith('.')) return el.classList.contains(s.slice(1));
    if (s === '[data-focus-key]') return el.dataset && el.dataset.focusKey !== undefined;
    const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(s);
    if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2];
    return el.tagName.toLowerCase() === s.toLowerCase();
  }

  const docListeners = new Map();
  const doc = {
    activeElement: null,
    documentElement: new FakeElement('html'),
    body: new FakeElement('body'),
    createElement(tag) { return new FakeElement(tag); },
    getElementById(id) { return this.body.querySelector(`#${id}`); },
    querySelector(sel) { return this.body.querySelector(sel); },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(evt) {
      for (const fn of [...(docListeners.get(evt.type) || [])]) fn(evt);
    }
  };
  doc.documentElement.appendChild(doc.body);
  const content = new FakeElement('main');
  content.id = 'content';
  doc.body.appendChild(content);

  return { doc, content };
}

describe('3. Discovery UI Z-Library section', () => {
  test('discovery-hub.css defines highlighted .hub-tab--zlib and .hub-top-nav__item--zlib styles', () => {
    const css = fs.readFileSync(path.join(ROOT, 'renderer', 'discovery-hub.css'), 'utf8');
    assert.match(css, /\.hub-tab--zlib\s*\{/);
    assert.match(css, /\.hub-top-nav__item--zlib\s*\{/);
    assert.match(css, /\.hub-zlib-card\s*\{/);
    assert.match(css, /\.hub-zlib-detail__body\s*\{/);
  });

  test('discovery-hub.js renders Z-Library pane, filters, folder-select, cards, actions, and detail modal', async () => {
    const { doc, content } = createDomEnv();
    const openedBooks = [];
    const assignedCollections = [];
    const searchCalls = [];
    const detailCalls = [];
    let progressHandler = null;

    const win = {
      document: doc,
      localStorage: {
        _m: new Map(),
        getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
        setItem(k, v) { this._m.set(k, String(v)); }
      },
      Library: {
        openBook: (arg) => openedBooks.push(arg),
        assignCollection: (arg) => assignedCollections.push(arg),
        refresh: () => {}
      },
      Settings: { open: () => {} },
      Icons: { svg: () => null },
      Toast: { show: () => {} },
      ResizeObserver: class { observe() {} disconnect() {} },
      flipbook: {
        listFolders: async () => ({
          folders: [
            { id: 10, name: 'Research' },
            { id: 20, name: 'Textbooks' }
          ]
        }),
        discoveryHub: {
          overview: async () => ({ ok: true, value: { settings: { concurrency: 2 }, history: [], searchHistory: [], downloads: { stats: {} } } }),
          browse: { hide: async () => {} },
          onDownloads: () => () => {},
          onBrowse: () => () => {},
          onAssistant: () => () => {}
        },
        zlib: {
          status: async () => ({
            ok: true,
            configured: true,
            domain: 'z-library.sk',
            downloadsLeft: 8,
            downloadsLimit: 10
          }),
          search: async (params) => {
            searchCalls.push(params);
            return {
              ok: true,
              items: [
                {
                  id: '2001',
                  hash: 'deadbeef',
                  title: 'Operating Systems',
                  authors: ['Arpaci-Dusseau'],
                  year: 2018,
                  language: 'english',
                  extension: 'pdf',
                  filesize: '14.2 MB',
                  description: 'Three easy pieces.',
                  coverUrl: 'https://covers.z-lib.sk/ostep.jpg'
                },
                {
                  id: '2002',
                  hash: 'cafebabe',
                  title: 'Failed Book',
                  authors: ['Nobody'],
                  extension: 'epub',
                  description: 'Will fail download.'
                }
              ],
              total: 2,
              hasMore: false
            };
          },
          cover: async (url) => ({ ok: true, dataUrl: `data:image/jpeg;base64,ZmFrZQ==#${url}` }),
          detail: async (params) => {
            detailCalls.push(params);
            return {
              ok: true,
              book: {
                id: params.id,
                description: 'Full detailed description loaded for modal.',
                categories: ['Systems', 'OS']
              }
            };
          },
          download: async (params) => {
            if (params.id === '2002') return { ok: false, error: 'Quota exceeded', code: 'quota' };
            return { ok: true, bookId: 501, format: 'pdf', bytes: 1024, filePath: '/tmp/ostep.pdf' };
          },
          onProgress: (cb) => {
            progressHandler = cb;
            return () => {};
          },
          onChanged: () => () => {}
        }
      }
    };

    const source = fs.readFileSync(path.join(ROOT, 'renderer', 'discovery-hub.js'), 'utf8');
    const context = vm.createContext({
      window: win,
      document: doc,
      localStorage: win.localStorage,
      ResizeObserver: win.ResizeObserver,
      console,
      setTimeout,
      clearTimeout,
      Promise,
      Map,
      Set,
      URL
    });
    vm.runInContext(source, context);

    assert.ok(win.DiscoveryHub, 'DiscoveryHub attached to window');
    assert.ok(win.DiscoveryHub.panes().includes('zlib'), 'zlib pane is in PANES');

    await win.DiscoveryHub.activate('zlib');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(win.DiscoveryHub.state.pane, 'zlib');
    assert.equal(win.DiscoveryHub.state.subview, 'zlib');
    assert.ok(content.querySelector('.hub-tab--zlib'), 'highlighted rail tab .hub-tab--zlib rendered');
    assert.ok(content.querySelector('.hub-top-nav__item--zlib'), 'highlighted top nav .hub-top-nav__item--zlib rendered');

    // Select filters and target folder
    const extSel = content.querySelector('[aria-label="Format filter"]');
    const orderSel = content.querySelector('[aria-label="Sort order"]');
    const folderSel = content.querySelector('[aria-label="Target folder"]');
    const searchInput = content.querySelector('[aria-label="Search Z-Library"]');
    const form = content.querySelector('.hub-bar');

    extSel.value = 'pdf';
    extSel.dispatchEvent({ type: 'change' });
    orderSel.value = 'newest';
    orderSel.dispatchEvent({ type: 'change' });
    folderSel.value = '20';
    folderSel.dispatchEvent({ type: 'change' });

    assert.equal(win.DiscoveryHub.state.zlib.filters.extensions, 'pdf');
    assert.equal(win.DiscoveryHub.state.zlib.filters.order, 'newest');
    assert.equal(win.DiscoveryHub.state.zlib.targetFolderId, '20');

    // Submit search
    searchInput.value = 'operating systems';
    form.dispatchEvent({ type: 'submit' });
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(searchCalls.length, 1);
    assert.equal(searchCalls[0].query, 'operating systems');
    assert.deepEqual([...searchCalls[0].extensions], ['pdf']);
    assert.equal(searchCalls[0].order, 'newest');

    const cards = content.querySelectorAll('.hub-zlib-card');
    assert.equal(cards.length, 2);
    assert.match(cards[0].textContent, /Operating Systems/);
    assert.match(cards[0].textContent, /Three easy pieces\./);
    assert.ok(cards[0].querySelector('.hub-zlib-card__cover-img'), 'cover <img> rendered from dataUrl');

    // Simulate live progress update via onProgress
    assert.equal(typeof progressHandler, 'function');
    progressHandler({ id: '2001', hash: 'deadbeef', phase: 'downloading', received: 512, total: 1024, percent: 50 });
    const progFill = content.querySelector('.hub-zlib-progress__fill');
    assert.ok(progFill);
    assert.equal(progFill.style.width, '50%');

    // Trigger Download & Import on PDF card -> renders Open in Reader + Add to Folder
    const dlBtn = cards[0].querySelectorAll('button').find((b) => b.textContent.includes('Download & Import'));
    assert.ok(dlBtn);
    dlBtn.click();
    await new Promise((r) => setTimeout(r, 25));

    const updatedCards = content.querySelectorAll('.hub-zlib-card');
    const openBtn = updatedCards[0].querySelectorAll('button').find((b) => b.textContent.includes('Open in Reader'));
    const folderBtn = updatedCards[0].querySelectorAll('button').find((b) => b.textContent.includes('Add to Folder'));
    assert.ok(openBtn, 'Open in Reader rendered for imported PDF');
    assert.ok(folderBtn, 'Add to Folder rendered for imported book');

    openBtn.click();
    folderBtn.click();
    assert.equal(openedBooks.length, 1);
    assert.equal(openedBooks[0].id, 501);
    assert.equal(assignedCollections.length, 1);
    assert.equal(assignedCollections[0].id, 501);
    assert.equal(assignedCollections[0].title, 'Operating Systems');

    // Trigger failed download on second card -> renders .hub-zlib-card__error
    const failBtn = updatedCards[1].querySelectorAll('button').find((b) => b.textContent.includes('Download & Import'));
    failBtn.click();
    await new Promise((r) => setTimeout(r, 25));

    const errBox = content.querySelector('.hub-zlib-card__error');
    assert.ok(errBox, 'error box rendered for failed download');
    assert.match(errBox.textContent, /Quota exceeded/);

    // Click Details -> opens .hub-sheet detail modal and loads detail description
    const detailsBtn = content.querySelectorAll('.hub-zlib-card')[0].querySelectorAll('button').find((b) => b.textContent.includes('Details'));
    assert.ok(detailsBtn);
    detailsBtn.click();
    await new Promise((r) => setTimeout(r, 25));

    const sheet = doc.getElementById('hubZlibDetailSheet');
    assert.ok(sheet, '.hub-sheet detail modal opened');
    assert.ok(sheet.classList.contains('hub-sheet'));
    assert.equal(sheet.getAttribute('role'), 'dialog');
    assert.equal(sheet.getAttribute('aria-modal'), 'true');
    assert.equal(detailCalls.length, 1);
    assert.match(sheet.querySelector('.hub-zlib-detail__desc').textContent, /Full detailed description loaded for modal\./);

    // Escape closes detail modal
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', stopPropagation: () => {} });
    assert.equal(doc.getElementById('hubZlibDetailSheet'), null, 'Escape closes .hub-sheet modal');
  });
});
