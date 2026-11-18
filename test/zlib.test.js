// test/zlib.test.js
//
// Z-Library is four independent pieces, and each can be wrong on its own:
// a parser that reads a field the EAPI does not use, a client that sends a
// credential somewhere it should not, a limiter that ignores a 429, and a
// service that turns bytes into library state without checking them. Each is
// tested where it lives, against fixtures and fakes — no network, no Keychain,
// no real library.
//
// The live mirror is opt-in elsewhere (`ZLIB_LIVE=1`); nothing in the default
// run touches it, so the suite is deterministic and offline.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createZlibClient, ZlibError } = require('../main/zlib/client.js');
const { createZlibService, encodeCredentials, decodeCredentials } = require('../main/zlib/service.js');
const { createZlibSource } = require('../main/research/sources/zlib.js');
const { createSourceRegistry } = require('../main/research/sources/index.js');
const sanitize = require('../main/zlib/sanitize.js');
const parse = require('../main/zlib/parse.js');
const { normalize } = require('../main/research/normalizer.js');
const { createStore } = require('../main/store.js');

const BOOK_ID = '115066162';
const BOOK_HASH = 'e9f13b';

function tmpDir(prefix = 'flipbook-zlib-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A fetch that routes on URL and records every call. */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init, method: (init && init.method) || 'GET' });
    const route = routes.find((r) => (typeof r.match === 'function' ? r.match(target, init) : target.includes(r.match)));
    if (!route) throw Object.assign(new Error(`unexpected request: ${target}`), { code: 'ENOTROUTE' });
    const spec = typeof route.respond === 'function' ? await route.respond(target, init) : route.respond;
    if (spec && spec.throws) throw Object.assign(new Error(spec.throws), { name: spec.name || 'TypeError' });
    const headers = new Map(Object.entries(spec.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const get = Map.prototype.get.bind(headers);
    const body = spec.body;
    const buffer = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? ''));
    return {
      ok: spec.status == null || (spec.status >= 200 && spec.status < 300),
      status: spec.status || 200,
      headers: { get: (k) => get(String(k).toLowerCase()) ?? null },
      text: async () => buffer.toString('utf8'),
      json: async () => JSON.parse(buffer.toString('utf8')),
      arrayBuffer: async () => buffer,
      body: {
        getReader() {
          let done = false;
          return {
            read: async () => {
              if (done) return { done: true, value: undefined };
              done = true;
              return { done: false, value: buffer };
            }
          };
        }
      }
    };
  };
  impl.calls = calls;
  impl.urlFor = (needle) => calls.find((c) => c.url.includes(needle));
  return impl;
}

/** A minimal but real one-page PDF: header, one page, trailer. */
function makePdf() {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>\nendobj\n',
    '4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (const object of objects) {
    offsets.push(out.length);
    out += object;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A secret store held in memory: tests never touch the Keychain. */
function fakeSecrets(initial = null) {
  let key = initial;
  return {
    async get() { return key; },
    async set(value) {
      if (!value || typeof value !== 'string' || value.length < 8) return { ok: false, message: 'too short' };
      key = value;
      return { ok: true, stored: 'memory', message: null };
    },
    async remove() { const had = !!key; key = null; return { ok: true, removed: had }; },
    async describe() {
      return { backend: 'memory', service: 'test', account: 'test', configured: !!key, hint: null, warning: null };
    },
    supported: true
  };
}

const jsonOf = (value, status = 200, headers = {}) => ({
  status,
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(value)
});

const LOGIN_OK = {
  success: 1,
  user: { id: 424242, remix_userkey: 'key-abcdef-123456', email: 'reader@example.com', name: 'Reader', downloads_today: 2, download_limit: 10 }
};

const SEARCH_OK = {
  success: 1,
  books: [
    {
      id: Number(BOOK_ID),
      hash: BOOK_HASH,
      title: 'Numerical Python',
      author: 'Robert Johansson',
      year: '2019',
      publisher: 'Apress',
      language: 'english',
      extension: 'pdf',
      filesize: '23.46 MB',
      cover: 'https://covers.z-library.sk/1.jpg',
      description: 'Leverage the numerical and mathematical modules in Python.',
      isbn: '9781484245059',
      pages: 497
    },
    {
      id: 999,
      hash: 'aabbcc',
      title: 'Numerical Python',
      author: 'Robert Johansson',
      year: '2019',
      publisher: 'Apress',
      language: 'english',
      extension: 'pdf',
      filesize: 1024
    }
  ],
  pagination: { current_page: 1, total_pages: 3, total_items: 45 }
};

/** The routes a working mirror answers: login, profile, search, file. */
function workingRoutes({ pdf = makePdf() } = {}) {
  return [
    { match: '/eapi/user/login', respond: jsonOf(LOGIN_OK) },
    { match: '/eapi/user/profile', respond: jsonOf(LOGIN_OK) },
    { match: '/eapi/book/search', respond: jsonOf(SEARCH_OK) },
    { match: '/eapi/book/115066162/e9f13b/file', respond: { status: 302, headers: { location: 'https://z-library.sk/dl/115066162/e9f13b/book.pdf' } } },
    { match: '/dl/115066162/e9f13b/book.pdf', respond: { status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.length) }, body: pdf } },
    { match: (url) => url.endsWith('/eapi/book/115066162/e9f13b'), respond: jsonOf({ success: 1, book: { ...SEARCH_OK.books[0] } }) }
  ];
}

// ------------------------------------------------------------------ sanitize --

test('zlib sanitize: identifiers are the shape the API uses, not "any string"', () => {
  assert.equal(sanitize.safeBookId('115066162'), '115066162');
  assert.equal(sanitize.safeBookId('115066162/x'), null);
  assert.equal(sanitize.safeBookId('../etc'), null);
  assert.equal(sanitize.safeHash('E9F13B'), 'e9f13b');
  assert.equal(sanitize.safeHash('not-a-hash'), null);
});

test('zlib sanitize: a mirror must be a public https origin', () => {
  assert.equal(sanitize.safeDomain('z-library.sk', { official: ['z-library.sk'] }).origin, 'https://z-library.sk');
  assert.equal(sanitize.safeDomain('z-library.sk', { official: ['z-library.sk'] }).custom, false);
  const custom = sanitize.safeDomain('https://abc123.example.org', { official: ['z-library.sk'] });
  assert.equal(custom.custom, true, 'a personal domain is allowed and marked custom');
  for (const bad of [
    'http://z-library.sk',
    'https://user:pass@z-library.sk',
    'https://127.0.0.1',
    'https://192.168.1.4',
    'https://localhost',
    'https://z-library.sk/path',
    'ftp://z-library.sk'
  ]) {
    assert.equal(sanitize.safeDomain(bad, { official: ['z-library.sk'] }), null, `refused ${bad}`);
  }
});

// ------------------------------------------------------------------- parsing --

test('zlib parse: a search answer becomes records with a real size in bytes', () => {
  const result = parse.parseSearch(SEARCH_OK, { domain: 'z-library.sk' });
  assert.equal(result.ok, true);
  assert.equal(result.books.length, 2);
  const [first, second] = result.books;
  assert.equal(first.id, BOOK_ID);
  assert.equal(first.hash, BOOK_HASH);
  assert.equal(first.title, 'Numerical Python');
  assert.deepEqual(first.authors, ['Robert Johansson']);
  assert.equal(first.year, 2019);
  assert.equal(first.extension, 'pdf');
  assert.equal(first.sizeBytes, Math.round(23.46 * 1024 * 1024));
  assert.equal(first.landingUrl, 'https://z-library.sk/book/115066162');
  assert.equal(parse.sizeBytes(1024), 1024, 'a numeric size is already bytes');
  assert.equal(parse.sizeBytes(second.sizeBytes), 1024);
});

test('zlib parse: a failure sentence is classified, not shown as a result', () => {
  const quota = parse.parseSearch({ success: 0, error: 'Daily limit reached. Please try again tomorrow.' });
  assert.equal(quota.ok, false);
  assert.equal(quota.code, 'quota');

  const auth = parse.parseSearch({ success: 0, error: 'Authorization failed' });
  assert.equal(auth.code, 'auth');

  const html = parse.parseFileError('<!doctype html><title>DiamWall</title>verify you are human');
  assert.equal(html.code, 'blocked', 'a challenge page is reported, never solved');
});

test('zlib parse: the account answer keeps the credential and the quota apart', () => {
  const user = parse.parseUser(LOGIN_OK);
  assert.equal(user.ok, true);
  assert.equal(user.user.id, '424242');
  assert.equal(user.user.key, 'key-abcdef-123456');
  assert.equal(user.user.downloadsToday, 2);
  assert.equal(user.user.downloadLimit, 10);

  const refused = parse.parseUser({ success: 0, validationError: { email: 'Wrong email or password' } });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'auth');
});

// -------------------------------------------------------------------- client --

test('zlib client: search posts the documented form and carries the session as headers', async () => {
  const fetchImpl = fakeFetch(workingRoutes());
  const client = createZlibClient({ fetchImpl, minGapMs: 0 });
  const result = await client.search({
    session: { userId: '424242', userKey: 'key-abcdef-123456' },
    domain: 'z-library.sk',
    query: 'numerical python',
    limit: 10
  });
  assert.equal(result.books.length, 2);

  const call = fetchImpl.urlFor('/eapi/book/search');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(call.init.headers['remix-userid'], '424242');
  assert.equal(call.init.headers['remix-userkey'], 'key-abcdef-123456');
  assert.match(String(call.init.body), /message=numerical\+python/);
  assert.match(String(call.init.body), /limit=10/);
});

test('zlib client: a 429 is retried once and then reported as rate limiting', async () => {
  let attempts = 0;
  const fetchImpl = fakeFetch([
    {
      match: '/eapi/book/search',
      respond: () => {
        attempts += 1;
        return attempts === 1
          ? { status: 429, headers: { 'retry-after': '0' }, body: 'too many requests' }
          : jsonOf(SEARCH_OK);
      }
    }
  ]);
  const client = createZlibClient({ fetchImpl, minGapMs: 0 });
  const result = await client.search({ domain: 'z-library.sk', query: 'python' });
  assert.equal(attempts, 2);
  assert.equal(result.books.length, 2);

  const alwaysLimited = createZlibClient({
    fetchImpl: fakeFetch([{ match: '/eapi/book/search', respond: { status: 429, headers: { 'retry-after': '0' }, body: 'nope' } }]),
    minGapMs: 0
  });
  await assert.rejects(
    () => alwaysLimited.search({ domain: 'z-library.sk', query: 'python' }),
    (err) => err instanceof ZlibError && err.code === 'blocked'
  );
});

test('zlib client: a redirect into the local network is refused before it is fetched', async () => {
  const fetchImpl = fakeFetch([
    {
      match: '/eapi/book/115066162/e9f13b/file',
      respond: { status: 302, headers: { location: 'http://192.168.1.5/secret.pdf' } }
    }
  ]);
  const client = createZlibClient({ fetchImpl, minGapMs: 0 });
  await assert.rejects(
    () => client.resolveFileUrl({ session: { userId: '1', userKey: 'key-abcdef' }, domain: 'z-library.sk', id: BOOK_ID, hash: BOOK_HASH }),
    (err) => err instanceof ZlibError && err.code === 'invalid'
  );
  // The hop was never requested: the check happens before the fetch.
  assert.equal(fetchImpl.calls.length, 1);
});

test('zlib client: a spent quota is a described failure, not an empty file', async () => {
  const fetchImpl = fakeFetch([
    {
      match: '/eapi/book/115066162/e9f13b/file',
      respond: jsonOf({ success: 0, error: 'Daily limit reached' })
    }
  ]);
  const client = createZlibClient({ fetchImpl, minGapMs: 0 });
  await assert.rejects(
    () => client.download({
      session: { userId: '1', userKey: 'key-abcdef' },
      domain: 'z-library.sk',
      id: BOOK_ID,
      hash: BOOK_HASH,
      targetPath: path.join(tmpDir(), 'book.pdf.part')
    }),
    (err) => err instanceof ZlibError && err.code === 'quota'
  );
});

test('zlib client: a download reports bytes actually written and lands in the .part path', async () => {
  const pdf = makePdf();
  const fetchImpl = fakeFetch(workingRoutes({ pdf }));
  const client = createZlibClient({ fetchImpl, minGapMs: 0 });
  const target = path.join(tmpDir(), 'book.pdf.part');
  const progress = [];
  const result = await client.download({
    session: { userId: '424242', userKey: 'key-abcdef-123456' },
    domain: 'z-library.sk',
    id: BOOK_ID,
    hash: BOOK_HASH,
    targetPath: target,
    onProgress: (payload) => progress.push(payload)
  });
  assert.equal(result.bytes, pdf.length);
  assert.equal(result.format, 'pdf');
  assert.equal(fs.readFileSync(target).length, pdf.length);
  assert.equal(progress[progress.length - 1].percent, 100);
  assert.equal(progress[progress.length - 1].received, pdf.length);
});

// ------------------------------------------------------------------- service --

function harness({ pdf = makePdf(), routes = null } = {}) {
  const dir = tmpDir();
  const store = createStore(path.join(dir, 'library.db'));
  const fetchImpl = fakeFetch(routes || workingRoutes({ pdf }));
  const secrets = fakeSecrets();
  const client = createZlibClient({ fetchImpl, minGapMs: 0 });
  const service = createZlibService({
    store,
    userData: dir,
    client,
    secrets,
    now: () => Date.now(),
    fetchImpl
  });
  return { dir, store, fetchImpl, secrets, client, service };
}

test('zlib service: credentials are stored opaquely and never read back', async () => {
  const { service, store } = harness();
  const saved = await service.credentials.set({ mode: 'token', userId: '424242', userKey: 'key-abcdef-123456' });
  assert.equal(saved.ok, true);
  assert.equal(saved.verified.ok, true, 'the session was proved against /eapi/user/profile');

  const status = await service.credentials.status();
  assert.equal(status.configured, true);
  assert.equal(status.mode, 'token');
  assert.equal(status.hint, 'account 424242');
  assert.equal(JSON.stringify(status).includes('key-abcdef-123456'), false, 'the credential is not in the payload');
  assert.equal((store.getState('flipbook.zlib.settings') || '').includes('key-abcdef'), false, 'nor in the settings row');

  const removed = await service.credentials.remove();
  assert.equal(removed.ok, true);
  assert.equal((await service.credentials.status()).configured, false);
});

test('zlib service: a downloaded book becomes one library row, and a second download reuses it', async () => {
  const { service, store, dir } = harness();
  await service.credentials.set({ mode: 'token', userId: '424242', userKey: 'key-abcdef-123456' });

  const first = await service.download({ id: BOOK_ID, hash: BOOK_HASH });
  assert.equal(first.ok, true);
  assert.equal(first.downloaded, true);
  assert.equal(first.format, 'pdf');
  assert.ok(fs.existsSync(first.path));
  assert.match(first.path, new RegExp(`${BOOK_ID}-Numerical-Python\\.pdf$`));
  assert.ok(first.bookId, 'a readable format is shelved');

  const row = store.getBook(first.bookId);
  assert.equal(row.title, 'Numerical Python');
  assert.equal(row.format, 'pdf');

  const second = await service.download({ id: BOOK_ID, hash: BOOK_HASH });
  assert.equal(second.reused, true);
  assert.equal(second.bookId, first.bookId);
  const count = store.listBooks({ limit: 100 }).filter((book) => book.path === first.path).length;
  assert.equal(count, 1, 'the same id never becomes two rows');

  const files = fs.readdirSync(path.dirname(first.path)).filter((entry) => entry.startsWith(`${BOOK_ID}-`));
  assert.equal(files.length, 1, 'and never two files');
  assert.ok(!fs.readdirSync(dir).some((entry) => entry.endsWith('.part')));
});

test('zlib service: bytes that are not a PDF are rejected and never shelved', async () => {
  const html = Buffer.from('<html><body>not a book</body></html>');
  const routes = [
    { match: '/eapi/user/profile', respond: jsonOf(LOGIN_OK) },
    { match: '/eapi/book/115066162/e9f13b/file', respond: { status: 302, headers: { location: 'https://z-library.sk/dl/115066162/e9f13b/book.pdf' } } },
    { match: '/eapi/book/115066162/e9f13b', respond: jsonOf({ success: 1, book: { ...SEARCH_OK.books[0] } }) },
    { match: '/dl/115066162/e9f13b/book.pdf', respond: { status: 200, headers: { 'content-type': 'application/pdf' }, body: html } }
  ];
  const { service, store } = harness({ routes });
  await service.credentials.set({ mode: 'token', userId: '424242', userKey: 'key-abcdef-123456' });
  await assert.rejects(
    () => service.download({ id: BOOK_ID, hash: BOOK_HASH }),
    (err) => err instanceof ZlibError && err.code === 'invalid'
  );
  assert.equal(store.listBooks({ limit: 100 }).length, 0, 'no book row for a file that failed validation');
});

test('zlib service: downloads stay off when the setting is off', async () => {
  const { service } = harness();
  service.updateSettings({ downloadsEnabled: false });
  await assert.rejects(
    () => service.download({ id: BOOK_ID, hash: BOOK_HASH }),
    (err) => err instanceof ZlibError && err.code === 'disabled'
  );
});

test('zlib service: an invalid id or hash never reaches the network', async () => {
  const { service, fetchImpl } = harness();
  await assert.rejects(
    () => service.download({ id: '1/../../etc', hash: BOOK_HASH }),
    (err) => err instanceof ZlibError && err.code === 'invalid'
  );
  assert.equal(fetchImpl.calls.length, 0);
});

// ----------------------------------------------------------- discovery source --

test('zlib discovery: the source runs only when both the switch and the service exist', async () => {
  const client = { configured: () => true, search: async () => ({ ok: true, books: [] }) };
  const registry = createSourceRegistry({ zlibClient: client });
  const listed = (settings) => registry.list(settings, {}).find((source) => source.id === 'zlib');

  assert.equal(listed({ enableZlib: false }).enabled, false, 'off by default');
  assert.equal(listed({ enableZlib: true }).enabled, true);
  assert.equal(createSourceRegistry({}).list({ enableZlib: true }, {}).find((s) => s.id === 'zlib').enabled, false,
    'a switch with no service behind it does not pretend to be ready');
});

test('zlib discovery: a record carries a downloadable handle and no invented access claim', async () => {
  const client = {
    configured: () => true,
    search: async () => ({
      ok: true,
      books: [{
        id: BOOK_ID, hash: BOOK_HASH, title: 'Numerical Python', authors: ['Robert Johansson'],
        year: 2019, publisher: 'Apress', extension: 'pdf', sizeBytes: 1024, categories: ['Computers'],
        description: 'A book.', language: 'english', isbn: '9781484245059', landingUrl: null
      }]
    })
  };
  const source = createZlibSource({ client });
  const ctx = { settings: { enableZlib: true }, http: {} };
  const result = await source.search(ctx, { query: 'numerical python', limit: 10 });
  assert.equal(result.ok, true);
  assert.equal(result.records.length, 1);
  const record = result.records[0];
  assert.equal(record.isOpenAccess, false, 'a shadow-library copy is not an open-access claim');
  assert.deepEqual(record.zlib, { id: BOOK_ID, hash: BOOK_HASH, extension: 'pdf', sizeBytes: 1024, readOnlineUrl: null });
  assert.equal(record.kind, 'book');

  const off = await source.search({ settings: { enableZlib: false }, http: {} }, { query: 'x' });
  assert.equal(off.ok, false);
  assert.equal(off.reason, 'unsupported');
});

test('zlib discovery: the normaliser keeps a valid handle and drops a malformed one', () => {
  const kept = normalize({ title: 'A Book', zlib: { id: '115066162', hash: 'E9F13B', extension: 'PDF', sizeBytes: '4096' } }, { source: 'zlib' });
  assert.deepEqual(kept.zlib, { id: '115066162', hash: 'e9f13b', extension: 'pdf', sizeBytes: 4096, readOnlineUrl: null });

  const linked = normalize({ title: 'A Book', zlib: { id: '115066162', hash: 'e9f13b', readOnlineUrl: 'https://reader.z-library.biz/read/abc123' } }, { source: 'zlib' });
  assert.equal(linked.zlib.readOnlineUrl, 'https://reader.z-library.biz/read/abc123', 'the mirror reader link survives');
  const unsafe = normalize({ title: 'A Book', zlib: { id: '115066162', hash: 'e9f13b', readOnlineUrl: 'javascript:alert(1)' } }, { source: 'zlib' });
  assert.equal(unsafe.zlib.readOnlineUrl, null, 'a non-https link never becomes a button');

  const dropped = normalize({ title: 'A Book', zlib: { id: 'abc', hash: 'nope' } }, { source: 'zlib' });
  assert.equal(dropped.zlib, null);
});

// ---------------------------------------------------------------- credentials --

test('zlib credentials: the encoded blob is one printable string for the Keychain', () => {
  const encoded = encodeCredentials({ mode: 'password', email: 'reader@example.com', password: 'open sesame' });
  assert.equal(encoded.ok, true);
  assert.equal(/\s/.test(encoded.value), false, 'the Keychain store rejects whitespace');
  assert.match(encoded.value, /^[A-Za-z0-9+/=]+$/, 'one printable token');
  assert.deepEqual(decodeCredentials(encoded.value), { mode: 'password', email: 'reader@example.com', password: 'open sesame' });

  const token = encodeCredentials({ mode: 'token', userId: '424242', userKey: 'key-abcdef-123456' });
  assert.equal(token.ok, true);
  assert.deepEqual(decodeCredentials(token.value), { mode: 'token', userId: '424242', userKey: 'key-abcdef-123456' });

  assert.equal(encodeCredentials({ mode: 'password', email: 'nope', password: 'x' }).ok, false);
  assert.equal(decodeCredentials('{}'), null);
});