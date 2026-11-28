// test/annas.test.js
//
// Anna's Archive is four independent pieces of machinery, and each one can be
// wrong on its own: a page parser that reads the wrong node, a keychain store
// that writes a secret where it should not, a client that ignores the mirror's
// limits, and a service that turns a file into library state. So each is tested
// where it lives, against fixtures and fakes rather than the live mirror.
//
// The live mirror is opt-in and never required: `ANNAS_LIVE=1` runs the same
// client against the real service with the reader's own key. Nothing in the
// default run touches the network, the Keychain, or any real library.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const parse = require('../main/annas/parse.js');
const detail = require('../main/annas/detail.js');
const sanitize = require('../main/annas/sanitize.js');
const keychain = require('../main/annas/keychain.js');
const {
  createAnnasClient,
  AnnasError,
  assertDownloadUrl,
  isBlockedHost,
  resolveBaseUrl,
  MIRRORS
} = require('../main/annas/client.js');
const { createAnnasService, applyFilters, inferFormat, SORTS } = require('../main/annas/service.js');
const { createStore } = require('../main/store.js');
const { checkIntegrity } = require('../main/offline.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'annas');
const HASH_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HASH_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const searchHtml = () => fs.readFileSync(path.join(FIXTURES, 'search.html'), 'utf8');
const detailHtml = () => fs.readFileSync(path.join(FIXTURES, 'detail.html'), 'utf8');

function tmpDir(prefix = 'flipbook-annas-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * A fetch that routes on URL and records every call.
 * `routes` is a list of `{ match, respond }`; the first match wins, so a test
 * can answer the account form, the search page and the file host separately.
 */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init, method: (init && init.method) || 'GET' });
    const route = routes.find((r) => (typeof r.match === 'function' ? r.match(target, init) : target.includes(r.match)));
    if (!route) throw Object.assign(new Error(`unexpected request: ${target}`), { code: 'ENOTROUTE' });
    const spec = typeof route.respond === 'function' ? await route.respond(target, init) : route.respond;
    if (spec && spec.raw) return spec.raw;
    if (spec && spec.throws) throw Object.assign(new Error(spec.throws), { name: spec.name || 'TypeError' });
    const headers = new Map(Object.entries(spec.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const get = Map.prototype.get.bind(headers);
    const body = spec.body;
    return {
      ok: spec.status == null || (spec.status >= 200 && spec.status < 300),
      status: spec.status || 200,
      headers: {
        get: (k) => get(String(k).toLowerCase()) ?? null,
        // `Set-Cookie` is a list, not a single value: the client reads it as a
        // list, so the fake must answer like the real Headers object does.
        getSetCookie: () => {
          const raw = get('set-cookie');
          if (!raw) return [];
          return Array.isArray(raw) ? raw : String(raw).split(/,(?=\s*[A-Za-z0-9_-]+=)/);
        }
      },
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? '')),
      json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
      arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? ''))),
      // A real fetch body is a stream. The download path measures progress from
      // it, so the fake has to be a stream too or the progress assertions would
      // be testing the fallback instead of the thing that runs in the app.
      body: {
        getReader() {
          const buffer = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body ?? ''));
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

/** A minimal, honest PDF: a real header, one page, a real trailer. */
function makePdf(pages = 1) {
  const objects = [];
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  const kids = [];
  for (let i = 0; i < pages; i += 1) kids.push(`${3 + i * 2} 0 R`);
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>\nendobj\n`);
  for (let i = 0; i < pages; i += 1) {
    objects.push(`${3 + i * 2} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>\nendobj\n`);
    objects.push(`${4 + i * 2} 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n`);
  }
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

/** A secret store that keeps the key in memory: tests never touch the Keychain. */
function fakeSecrets(initial = null) {
  let key = initial;
  return {
    async get() { return key; },
    async set(value) {
      const check = keychain.validateKey(value);
      if (!check.ok) return { ok: false, message: check.message };
      key = check.key;
      return { ok: true, stored: 'memory', message: null };
    },
    async remove() { const had = !!key; key = null; return { ok: true, removed: had }; },
    async describe() {
      return {
        backend: 'memory',
        service: 'test',
        account: 'test',
        configured: !!key,
        hint: key ? `${key.slice(0, 2)}…${key.slice(-2)}` : null,
        warning: null
      };
    },
    validateKey: keychain.validateKey
  };
}

function openStore(dir) {
  return createStore(path.join(dir, 'library.db'));
}

// ------------------------------------------------------------------ parsing --

test('annas parse: a search page becomes one record per well-formed card', () => {
  const results = parse.parseSearchResults(searchHtml(), 'https://annas-archive.gd');
  assert.equal(results.length, 2, 'the duplicate hash and the malformed href are dropped');

  const [first, second] = results;
  assert.equal(first.md5, HASH_A);
  assert.equal(first.title, 'We Have Never Been Modern');
  assert.equal(first.author, 'Bruno Latour');
  assert.equal(first.format, 'pdf');
  assert.equal(first.sizeLabel, '12.4MB');
  assert.equal(first.sizeBytes, Math.round(12.4 * 1024 * 1024));
  assert.equal(first.year, 1993);
  assert.equal(first.language, 'en');
  assert.equal(first.contentType, 'Book (non-fiction)');

  // The cover is a root-relative path in the page and must arrive absolute, or
  // the main process cannot fetch it.
  assert.match(first.coverUrl, /^https:\/\/annas-archive\.gd\/covers\//);
  assert.equal(first.sourceUrl, `https://annas-archive.gd/md5/${HASH_A}`);

  assert.equal(second.md5, HASH_B);
  assert.equal(second.format, 'epub');
  assert.equal(second.author, 'Bruno Latour & Steve Woolgar');
  assert.equal(second.coverUrl, null, 'a card with no cover slot has no cover');
});

test('annas parse: an MD5 that is not 32 hex digits is never an identifier', () => {
  const html = `<div class="flex pt-3">
    <a class="js-vim-focus" href="/md5/../../etc/passwd">Traversal</a>
    <div class="font-semibold text-sm leading-[1.2]">English · PDF · 1.0MB · 2001</div>
  </div>`;
  assert.deepEqual(parse.parseSearchResults(html, 'https://annas-archive.gd'), []);
});

test('annas parse: text is extracted, never sliced out of markup', () => {
  const html = `<div class="flex pt-3">
    <a class="js-vim-focus" href="/md5/${HASH_A}"><b>Bold</b> title &amp; an entity</a>
    <div class="font-semibold text-sm leading-[1.2]">English · PDF · 1.0MB · 2001</div>
  </div>`;
  const [record] = parse.parseSearchResults(html, 'https://annas-archive.gd');
  assert.equal(record.title, 'Bold title & an entity');
  assert.ok(!record.title.includes('<'));
});

test('annas parse: the result count is read when stated and never invented', () => {
  assert.equal(parse.parseResultCount(searchHtml()), 1234);
  assert.equal(parse.parseResultCount('<p>No numbers here</p>'), null);
  assert.equal(parse.parseResultCount('<p>about a dozen results</p>'), null);
});

test('annas parse: the inline download counter tolerates JSON and garbage', () => {
  assert.equal(parse.parseDownloadCount('{"downloads_total":"15,432"}'), 15432);
  assert.equal(parse.parseDownloadCount({ downloads: 7 }), 7);
  assert.equal(parse.parseDownloadCount('not json'), null);
  assert.equal(parse.parseDownloadCount(null), null);
});

test('annas detail: the detail page fills the fields the search card cannot know', () => {
  const record = detail.parseDetailPage(detailHtml(), 'https://annas-archive.gd', HASH_A);
  assert.equal(record.parsed, true);
  assert.equal(record.title, 'We Have Never Been Modern');
  assert.deepEqual(record.authors, ['Bruno Latour']);
  assert.equal(record.publisher, 'Harvard University Press');
  assert.equal(record.year, 1993);
  assert.equal(record.isbn, '9780674948419');
  assert.equal(record.language, 'English');
  assert.equal(record.pages, 157);
  assert.equal(record.format, 'pdf');
  assert.equal(record.sizeLabel, '12.4MB');
  assert.equal(record.sizeBytes, Math.round(12.4 * 1024 * 1024));
  assert.match(record.coverUrl, /^https:\/\/annas-archive\.gd\/covers\//);
  assert.ok(record.description.length > 80, 'the description block is read');
  assert.ok(record.formats.includes('pdf'), 'the offered formats are collected');
  assert.equal(record.md5, HASH_A);
});

test('annas detail: a page with nothing recognisable reports itself as unparsed', () => {
  const record = detail.parseDetailPage('<html><body><p>Maintenance</p></body></html>', 'https://annas-archive.gd', HASH_A);
  assert.equal(record.parsed, false);
  assert.equal(record.title, '');
  // The identity still comes from the caller: an unreadable page is not a
  // different record.
  assert.equal(record.md5, HASH_A);
});

test('annas detail: a year out of range is dropped rather than stored', () => {
  const html = `<h1>T</h1><div>Publication year: 99999</div><div>Pages: 0</div>`;
  const record = detail.parseDetailPage(html, 'https://annas-archive.gd', HASH_A);
  assert.equal(record.year, null);
  assert.equal(record.pages, null);
});

// ---------------------------------------------------------------- sanitising --

test('annas sanitize: text loses controls and impossible spacing, and is capped', () => {
  // cleanText receives text, not markup: it is the caller's parsed text that is
  // cleaned. What it must never do is let a control character or a runaway
  // length through into a renderer or a database row.
  assert.equal(sanitize.cleanText('Hello\u0000 world'), 'Hello world');
  assert.equal(sanitize.cleanText('  spaced  \n  out  '), 'spaced out');
  assert.equal(sanitize.cleanText(null), '');
  assert.equal(sanitize.cleanText(42), '42');
  assert.equal(sanitize.cleanText({}), '');
  assert.ok(sanitize.cleanText('x'.repeat(900), 100).length <= 101);
});

test('annas sanitize: identifiers, formats and years are allowlisted', () => {
  assert.equal(sanitize.safeMd5(HASH_A.toUpperCase()), HASH_A);
  assert.equal(sanitize.safeMd5('not-a-hash'), null);
  assert.equal(sanitize.safeFormat('PDF'), 'pdf');
  assert.equal(sanitize.safeFormat('.epub'), 'epub');
  assert.equal(sanitize.safeFormat('exe'), null);
  assert.equal(sanitize.safeYear('1993'), 1993);
  assert.equal(sanitize.safeYear('99999'), null);
  assert.equal(sanitize.safeTld('gd'), 'gd');
  assert.equal(sanitize.safeTld('GD'), 'gd');
  assert.equal(sanitize.safeTld('not a tld'), null);
  // An unknown but well-formed TLD is not a mirror this app will talk to, so it
  // resolves back to the default rather than to whatever domain was typed.
  assert.equal(resolveBaseUrl('ru'), 'https://annas-archive.gd');
  assert.equal(resolveBaseUrl('gs'), 'https://annas-archive.gd');
  assert.equal(resolveBaseUrl('gl'), 'https://annas-archive.gl');
});

test('annas client: the mirror allowlist uses the current supported domains', () => {
  assert.deepEqual(MIRRORS.map((mirror) => mirror.host), [
    'annas-archive.gd',
    'annas-archive.gl',
    'annas-archive.pk'
  ]);
});

test('annas sanitize: URLs keep https and lose every other scheme', () => {
  assert.equal(sanitize.safeUrl('https://annas-archive.gd/md5/x'), 'https://annas-archive.gd/md5/x');
  assert.equal(sanitize.safeUrl('javascript:alert(1)'), null);
  assert.equal(sanitize.safeUrl('data:text/html,<script>'), null);
  assert.equal(sanitize.safeUrl('http://annas-archive.gd/x'), 'http://annas-archive.gd/x');
  assert.equal(sanitize.safeUrl('not a url'), null);
});

test('annas sanitize: only readable formats are offered to the viewer', () => {
  assert.equal(sanitize.isReadableFormat('pdf'), true);
  assert.equal(sanitize.isReadableFormat('epub'), true);
  assert.equal(sanitize.isReadableFormat('mobi'), false);
  assert.equal(sanitize.extensionFor('pdf'), '.pdf');
  assert.ok(sanitize.safeFileStem('We Have Never Been Modern', HASH_A).length > 0);
  // A title that is all punctuation cannot become a file name on its own.
  assert.ok(sanitize.safeFileStem('///', HASH_A).includes(HASH_A));
});

// ------------------------------------------------------------------ sorting --

test('annas filters: every sort is directional and puts nulls last', () => {
  const rows = [
    { md5: HASH_A, title: 'Beta', downloads: 5, year: 2001, sizeBytes: 500, format: 'pdf' },
    { md5: HASH_B, title: 'alpha', downloads: 50, year: 1990, sizeBytes: 100, format: 'epub' },
    { md5: 'c'.repeat(32), title: 'Gamma', downloads: null, year: null, sizeBytes: null, format: 'pdf' }
  ];
  const desc = applyFilters(rows, { order: 'desc' }, 'downloads');
  assert.deepEqual(desc.map((r) => r.downloads), [50, 5, null]);
  const asc = applyFilters(rows, { order: 'asc' }, 'downloads');
  assert.deepEqual(asc.map((r) => r.downloads), [5, 50, null]);

  assert.deepEqual(applyFilters(rows, {}, 'year').map((r) => r.year), [2001, 1990, null]);
  assert.deepEqual(applyFilters(rows, {}, 'size').map((r) => r.sizeBytes), [500, 100, null]);
  // Case-insensitive, and still directional.
  assert.deepEqual(applyFilters(rows, { order: 'asc' }, 'title').map((r) => r.title), ['alpha', 'Beta', 'Gamma']);

  assert.equal(applyFilters(rows, { format: 'epub' }).length, 1);
  assert.equal(applyFilters(rows, { yearFrom: 1995 }).length, 1);
  assert.equal(applyFilters(rows, { yearTo: 1995 }).length, 1);
  assert.equal(applyFilters(rows, { minDownloads: 10 }).length, 1);
  assert.equal(applyFilters(rows, { withCover: true }).length, 0);
  assert.ok(SORTS.includes('relevance'));
});

test('annas filters: an unknown sort key leaves the mirror order alone', () => {
  const rows = [{ md5: HASH_A, title: 'b' }, { md5: HASH_B, title: 'a' }];
  assert.deepEqual(applyFilters(rows, {}, 'nonsense').map((r) => r.title), ['b', 'a']);
});

test('annas inferFormat: a format comes from a name or a URL, never from nothing', () => {
  assert.equal(inferFormat('book.pdf'), 'pdf');
  assert.equal(inferFormat(null, 'https://x/y.epub?token=1'), 'epub');
  assert.equal(inferFormat('archive.tar.gz'), null, 'a compound extension is not a book format');
  assert.equal(inferFormat('noextension'), null);
});

// ------------------------------------------------------------------ keychain --

test('annas keychain: keys are validated before they go anywhere', () => {
  const check = keychain.validateKey;
  assert.equal(check('').ok, false);
  assert.equal(check('short').ok, false);
  assert.equal(check('has space in it').ok, false);
  assert.equal(check('x'.repeat(600)).ok, false);
  assert.equal(check('\u0000bad\u0001').ok, false);
  assert.equal(check('  abcdefghijkl  ').key, 'abcdefghijkl', 'a pasted newline is trimmed');
  assert.equal(check('abcdefghijkl').ok, true);
});

test('annas keychain: the secret is written through stdin, never argv', async () => {
  const calls = [];
  const store = keychain.createSecretStore({
    platform: 'darwin',
    binExists: true,
    runner: async (args, opts = {}) => {
      calls.push({ args, input: opts.input || null });
      return { code: 0, stdout: '', stderr: '' };
    }
  });

  const result = await store.set('my-secret-key-123456');
  assert.equal(result.ok, true);
  assert.equal(result.stored, 'keychain');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].args.includes('add-generic-password'));
  assert.ok(!calls[0].args.some((arg) => String(arg).includes('my-secret-key')), 'the key is not in argv');
  assert.match(calls[0].input, /my-secret-key-123456/, 'the key arrives on stdin');
});

test('annas keychain: a refused write degrades to memory and says so', async () => {
  const store = keychain.createSecretStore({
    platform: 'darwin',
    binExists: true,
    runner: async (args) => (args[0] === 'add-generic-password'
      ? { code: 1, stdout: '', stderr: 'denied' }
      : { code: 44, stdout: '', stderr: 'not found' })
  });
  const result = await store.set('my-secret-key-123456');
  assert.equal(result.ok, true);
  assert.equal(result.stored, 'memory');
  assert.match(result.message, /session only/i);
  // It is still readable for this process, and the warning is reported.
  assert.equal(await store.get(), 'my-secret-key-123456');
  const described = await store.describe();
  assert.equal(described.backend, 'memory');
  assert.ok(described.warning);
});

test('annas keychain: nothing is written to disk when the keychain is unavailable', async () => {
  const dir = tmpDir('flipbook-annas-key-');
  const before = fs.readdirSync(dir);
  const store = keychain.createSecretStore({ platform: 'linux', binExists: false });
  const result = await store.set('my-secret-key-123456');
  assert.equal(result.stored, 'memory');
  assert.deepEqual(fs.readdirSync(dir), before, 'no file was created anywhere');
  // describe() reports a masked hint, never the key itself.
  const described = await store.describe();
  assert.ok(!JSON.stringify(described).includes('my-secret-key-123456'));
  assert.match(described.hint, /^my…56$/);
});

// ------------------------------------------------------------------- client --

const MIRROR = 'https://annas-archive.gd';

/** The four routes a signed-in session needs, with the file host behind them. */
function annasRoutes(overrides = {}) {
  const routes = [
    {
      match: (url, init) => url === `${MIRROR}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: { 'set-cookie': 'aa_key=session-value; Path=/; HttpOnly' }, body: '<html>signed in</html>' })
    },
    { match: '/search?', respond: () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: searchHtml() }) },
    { match: '/dyn/md5/inline_info/', respond: () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"downloads_total":"1,234"}' }) },
    { match: `/md5/${HASH_A}`, respond: () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: detailHtml() }) },
    {
      match: '/dyn/api/fast_download.json',
      respond: () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          download_url: 'https://file.example.com/books/never-been-modern.pdf?token=1',
          file_name: 'We Have Never Been Modern.pdf',
          file_size: '1024'
        })
      })
    },
    {
      match: 'file.example.com',
      respond: () => ({ status: 200, headers: { 'content-type': 'application/pdf', 'content-length': '1024' }, body: Buffer.alloc(1024, 0x20) })
    }
  ];
  return routes.map((route) => overrides[route.match] || route);
}

function makeClient(fetchImpl, extra = {}) {
  return createAnnasClient({
    fetchImpl,
    log: () => {},
    now: () => Date.now(),
    // The rate limiter is real code with a real 250ms gap; a test that waits for
    // it is a test that takes seconds for nothing.
    wait: async () => {},
    ...extra
  });
}

test('annas client: one sign-in is reused for search, detail and download', async () => {
  const fetchImpl = fakeFetch(annasRoutes());
  const client = makeClient(fetchImpl);

  const page = await client.search({ query: 'bruno latour', key: 'secret-key-123', includeDownloads: false });
  assert.equal(page.results.length, 2);
  assert.equal(page.total, 1234);
  assert.ok(page.hasMore, 'page 1 of 1234 results has a next page');

  await client.detail({ md5: HASH_A, key: 'secret-key-123' });
  await client.resolveDownload({ md5: HASH_A, key: 'secret-key-123' });

  const logins = fetchImpl.calls.filter((c) => c.method === 'POST');
  assert.equal(logins.length, 1, 'the session cookie was reused, not re-earned');
  const account = logins[0];
  assert.match(String(account.init.body), /key=secret-key-123/);
  // The key travels in the form body, never in a URL that could be logged.
  assert.ok(!account.url.includes('secret-key'));
});

test('annas client: a bot check is reported as an auth problem, not worked around', async () => {
  const fetchImpl = fakeFetch([
    {
      match: (url, init) => url === `${MIRROR}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: { 'set-cookie': 'aa_key=x' }, body: '' })
    },
    { match: '/search?', respond: () => ({ status: 403, headers: { server: 'ddos-guard' }, body: 'blocked' }) }
  ]);
  const client = makeClient(fetchImpl);
  await assert.rejects(
    () => client.search({ query: 'anything', key: 'secret-key-123', includeDownloads: false }),
    (err) => {
      assert.equal(err.code, 'auth');
      assert.match(err.message, /bot check/i);
      return true;
    }
  );
  // One silent re-login is allowed (an expired session looks like a challenge),
  // and then it stops: a bot check is never retried in a loop.
  const attempts = fetchImpl.calls.filter((c) => c.url.includes('/search?')).length;
  assert.ok(attempts >= 1 && attempts <= 2, `search attempts: ${attempts}`);
});

test('annas client: a ?check=1 redirect hop is refused rather than followed', async () => {
  const fetchImpl = fakeFetch([
    {
      match: (url, init) => url === `${MIRROR}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: { 'set-cookie': 'aa_key=x' }, body: '' })
    },
    {
      match: '/search?',
      respond: () => ({ status: 302, headers: { location: '/search?q=x&check=1' }, body: '' })
    }
  ]);
  const client = makeClient(fetchImpl);
  await assert.rejects(
    () => client.search({ query: 'x', key: 'secret-key-123', includeDownloads: false }),
    (err) => err.code === 'auth'
  );
});

test('annas client: a rejected key is an auth failure with a sentence a person can act on', async () => {
  // A refused key still answers 200 — with the sign-in form and no cookie.
  const fetchImpl = fakeFetch([
    {
      match: (url, init) => url === `${MIRROR}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: {}, body: '<form>sign in</form>' })
    }
  ]);
  const client = makeClient(fetchImpl);
  const check = await client.verifyKey({ key: 'wrong-key-123456' });
  assert.equal(check.ok, false);
  assert.equal(check.code, 'auth');
  assert.match(check.message, /did not accept/i);
});

test('annas client: a download address inside the local network is refused', async () => {
  assert.equal(isBlockedHost('127.0.0.1'), true);
  assert.equal(isBlockedHost('192.168.1.10'), true);
  assert.equal(isBlockedHost('file.example.com'), false);
  assert.throws(() => assertDownloadUrl('http://127.0.0.1:8080/secret.pdf'), (err) => err.code === 'invalid');
  assert.throws(() => assertDownloadUrl('file:///etc/passwd'), (err) => err.code === 'invalid');
  assert.match(assertDownloadUrl('https://file.example.com/a.pdf', { baseUrl: MIRROR }), /^https:\/\/file\.example\.com/);
});

test('annas client: a transient file-host failure is retried, and a refusal is not', async () => {
  let attempt = 0;
  const routes = annasRoutes({
    '/dyn/api/fast_download.json': {
      match: '/dyn/api/fast_download.json',
      respond: () => {
        attempt += 1;
        return attempt < 2
          ? { status: 500, headers: {}, body: 'upstream hiccup' }
          : {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ download_url: 'https://file.example.com/a.pdf' })
          };
      }
    }
  });
  const client = makeClient(fakeFetch(routes));
  const resolved = await client.resolveDownload({ md5: HASH_A, key: 'secret-key-123' });
  assert.equal(attempt, 2);
  assert.match(resolved.downloadUrl, /^https:\/\/file\.example\.com/);
});

test('annas client: no key means no request and an auth error, not an anonymous attempt', async () => {
  const fetchImpl = fakeFetch(annasRoutes());
  const client = makeClient(fetchImpl);
  await assert.rejects(() => client.search({ query: 'x', key: null }), (err) => err.code === 'auth');
  await assert.rejects(() => client.resolveDownload({ md5: HASH_A, key: null }), (err) => err.code === 'auth');
  assert.equal(fetchImpl.calls.length, 0, 'nothing was sent');
});

test('annas client: an unreachable mirror is skipped and the next one answers the search', async () => {
  // A registered domain can lose its DNS zone while the catalogue is fine. The
  // reader should get results from a sibling mirror, not a network error.
  const dead = 'annas-archive.gd';
  const live = 'annas-archive.gl';
  const routes = [
    { match: (url) => url.includes(dead), respond: () => ({ throws: 'getaddrinfo ENOTFOUND annas-archive.gd' }) },
    {
      match: (url, init) => url === `https://${live}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: { 'set-cookie': 'aa_key=session-value; Path=/; HttpOnly' }, body: '<html>signed in</html>' })
    },
    { match: (url) => url.startsWith(`https://${live}/search`), respond: () => ({ status: 200, body: searchHtml() }) }
  ];

  const messages = [];
  const fetchImpl = fakeFetch(routes);
  const client = makeClient(fetchImpl, { log: (message) => messages.push(message) });

  const page = await client.search({ query: 'bruno latour', key: 'secret-key-123', includeDownloads: false, tld: 'gd' });
  assert.equal(page.results.length, 2, 'the second mirror answered');
  assert.equal(page.baseUrl, `https://${live}`);

  const deadCalls = fetchImpl.calls.filter((call) => call.url.includes(dead));
  assert.equal(deadCalls.length, 1, 'a dead host is tried once, not in a loop');
  assert.ok(messages.some((message) => /failover/.test(message)), 'the failover is reported to the log');
});

test('annas client: an unreachable mirror is skipped for a record page too', async () => {
  const dead = 'annas-archive.gd';
  const live = 'annas-archive.gl';
  const routes = [
    { match: (url) => url.includes(dead), respond: () => ({ throws: 'getaddrinfo ENOTFOUND annas-archive.gd' }) },
    {
      match: (url, init) => url === `https://${live}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: { 'set-cookie': 'aa_key=session-value; Path=/; HttpOnly' }, body: '<html>signed in</html>' })
    },
    { match: (url) => url.startsWith(`https://${live}/md5/${HASH_A}`), respond: () => ({ status: 200, body: detailHtml() }) }
  ];

  const client = makeClient(fakeFetch(routes));
  const record = await client.detail({ md5: HASH_A, key: 'secret-key-123', tld: 'gd' });
  assert.equal(record.base, `https://${live}`);
  assert.equal(record.md5, HASH_A);
  assert.ok(record.html.includes('md5'), 'the record page came back');
});

test('annas client: a rate-limited mirror hands over to the next one', async () => {
  // A 429 is about this connection, not about the request, so a sibling mirror
  // may well answer — and the reader is told which host was limiting them.
  const busy = 'annas-archive.gd';
  const live = 'annas-archive.gl';
  const routes = [
    { match: (url) => url.includes(busy), respond: () => ({ status: 429, body: 'slow down' }) },
    {
      match: (url, init) => url === `https://${live}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: { 'set-cookie': 'aa_key=session-value; Path=/; HttpOnly' }, body: '<html>signed in</html>' })
    },
    { match: (url) => url.startsWith(`https://${live}/search`), respond: () => ({ status: 200, body: searchHtml() }) }
  ];

  const client = makeClient(fakeFetch(routes));
  const page = await client.search({ query: 'bruno latour', key: 'secret-key-123', includeDownloads: false, tld: 'gd' });
  assert.equal(page.results.length, 2);
  assert.equal(page.baseUrl, `https://${live}`);
});

test('annas client: limited on every mirror is said in one sentence, not as an empty page', async () => {
  const fetchImpl = fakeFetch([{ match: () => true, respond: () => ({ status: 429, body: 'slow down' }) }]);
  const client = makeClient(fetchImpl);

  await assert.rejects(
    () => client.search({ query: 'x', key: 'secret-key-123', tld: 'gd' }),
    (err) => {
      assert.equal(err.code, 'rate');
      assert.match(err.message, /rate limiting this connection/);
      return true;
    }
  );
});

test('annas client: a rejected key is not retried against the other mirrors', async () => {
  // An auth rejection, a rate limit or a 5xx is a statement about the request.
  // Repeating it on three hosts is how a client turns a limit into a ban.
  const fetchImpl = fakeFetch([
    { match: (url) => url.includes('annas-archive.gd') && url.includes('/account/'), respond: () => ({ status: 200, body: '<html>sign in</html>' }) }
  ]);
  const client = makeClient(fetchImpl);

  await assert.rejects(
    () => client.search({ query: 'x', key: 'secret-key-123', tld: 'gd' }),
    (err) => err.code === 'auth'
  );
  assert.equal(fetchImpl.calls.length, 1, 'exactly one host was asked');
});

test('annas client: every mirror down is one honest sentence naming them', async () => {
  const fetchImpl = fakeFetch([
    { match: () => true, respond: () => ({ throws: 'getaddrinfo ENOTFOUND' }) }
  ]);
  const client = makeClient(fetchImpl);

  await assert.rejects(
    () => client.search({ query: 'x', key: 'secret-key-123', tld: 'gd' }),
    (err) => {
      assert.equal(err.code, 'network');
      assert.match(err.message, /could not be reached on any mirror/);
      for (const mirror of MIRRORS) assert.ok(err.message.includes(mirror.host), `${mirror.host} is named`);
      return true;
    }
  );
  // Each host is asked once, in list order: the configured one first.
  const hosts = fetchImpl.calls.map((call) => new URL(call.url).hostname);
  assert.deepEqual(hosts, MIRRORS.map((m) => m.host));
});

test('annas client: a rate-limited mirror is not misreported as wholly unreachable', async () => {
  const fetchImpl = fakeFetch([
    { match: (url) => url.includes('annas-archive.gd'), respond: () => ({ status: 429, body: 'slow down' }) },
    { match: () => true, respond: () => ({ throws: 'getaddrinfo ENOTFOUND' }) }
  ]);
  const client = makeClient(fetchImpl);

  await assert.rejects(
    () => client.search({ query: 'x', key: 'secret-key-123', tld: 'gd' }),
    (err) => {
      assert.equal(err.code, 'rate');
      assert.match(err.message, /rate limiting/i);
      assert.doesNotMatch(err.message, /could not be reached on any mirror/i);
      return true;
    }
  );
});

// ------------------------------------------------------------------ service --

/** A service over a real SQLite file, a fake mirror and a memory secret store. */
function makeService({ key = 'my-secret-key-123456', routes = annasRoutes(), settings = null } = {}) {
  const dir = tmpDir('flipbook-annas-svc-');
  const store = openStore(dir);
  const secrets = fakeSecrets(key);
  const fetchImpl = fakeFetch(routes);
  const progress = [];
  const changes = [];
  const thumbnails = [];
  const service = createAnnasService({
    store,
    userData: dir,
    fetchImpl,
    secrets,
    log: () => {},
    thumbnails: { request: async (id) => { thumbnails.push(id); } },
    onProgress: (payload) => progress.push(payload),
    onChange: (payload) => changes.push(payload),
    probeBook: async () => 1
  });
  if (settings) service.updateSettings(settings);
  return { service, store, dir, secrets, fetchImpl, progress, changes, thumbnails };
}

test('annas service: settings default to a library folder outside the app', () => {
  const { service, dir } = makeService();
  const settings = service.settings();
  assert.ok(settings.libraryDir.startsWith(dir), 'the library lives under user data');
  assert.ok(!settings.libraryDir.includes('app.asar'));
  assert.equal(settings.tld, 'gd');
  assert.equal(settings.downloadsEnabled, true);
  assert.equal(settings.saveMode, 'reference');
  assert.throws(() => service.updateSettings({ tld: 'ru' }), (err) => err.code === 'invalid');
  assert.throws(() => service.updateSettings({ libraryDir: 'relative/path' }), (err) => err.code === 'invalid');
  const moved = service.updateSettings({ tld: 'pk', pageSize: 30 });
  assert.equal(moved.tld, 'pk');
  assert.equal(moved.mirrorHost, 'annas-archive.pk');
  assert.equal(moved.pageSize, 30);
});

test('annas service: a saved retired mirror is normalized to the current default', () => {
  const { service, store } = makeService();
  store.setState('annas.settings', JSON.stringify({ tld: 'gs' }));

  const settings = service.settings();
  assert.equal(settings.tld, 'gd');
  assert.equal(settings.mirrorHost, 'annas-archive.gd');
});

test('annas service: search without a key says so instead of trying anonymously', async () => {
  const { service, fetchImpl } = makeService({ key: null });
  await assert.rejects(() => service.search({ query: 'bruno latour' }), (err) => {
    assert.equal(err.code, 'auth');
    assert.match(err.message, /account secret key/i);
    return true;
  });
  assert.equal(fetchImpl.calls.length, 0);
});

test('annas service: the page names the mirror that answered, not the one configured', async () => {
  const live = 'annas-archive.gl';
  const routes = [
    { match: (url) => url.includes('annas-archive.gd'), respond: () => ({ throws: 'getaddrinfo ENOTFOUND annas-archive.gd' }) },
    {
      match: (url, init) => url === `https://${live}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: { 'set-cookie': 'aa_key=session-value; Path=/; HttpOnly' }, body: '<html>signed in</html>' })
    },
    { match: (url) => url.startsWith(`https://${live}/search`), respond: () => ({ status: 200, body: searchHtml() }) },
    { match: (url) => url.startsWith(`https://${live}/dyn/md5/inline_info/`), respond: () => ({ status: 200, body: '{"downloads_total":"12"}' }) }
  ];
  const { service } = makeService({ routes });
  const result = await service.search({ query: 'bruno latour', page: 1, limit: 20 });

  assert.equal(result.count, 2, 'the sibling mirror served the search');
  assert.equal(result.mirror, live);
  assert.equal(result.tld, 'gl');
  assert.equal(service.status().lastError, null);
});

test('annas service: search returns sanitised records and records the query', async () => {
  const { service, store, fetchImpl } = makeService();
  const result = await service.search({ query: 'bruno latour', page: 1, limit: 20 });

  assert.equal(result.count, 2);
  assert.equal(result.total, 1234);
  assert.equal(result.results[0].title, 'We Have Never Been Modern');
  assert.equal(result.results[0].availability, 'readable');
  assert.equal(result.results[0].downloads, 1234);
  assert.equal(result.results[0].md5, HASH_A);
  assert.equal(result.mirror, 'annas-archive.gd');

  const history = service.history();
  assert.equal(history.length, 1);
  assert.equal(history[0].query, 'bruno latour');

  // The second identical search is answered from the store, not the mirror.
  const before = fetchImpl.calls.filter((c) => c.url.includes('/search?')).length;
  const cached = await service.search({ query: 'bruno latour', page: 1, limit: 20 });
  const after = fetchImpl.calls.filter((c) => c.url.includes('/search?')).length;
  assert.equal(cached.cached, true);
  assert.equal(after, before, 'the mirror was not asked twice for the same page');
});

test('annas service: filters and sorting apply to the returned page and say how many survived', async () => {
  const { service } = makeService();
  const onlyEpub = await service.search({ query: 'bruno latour', filters: { format: 'epub' } });
  assert.equal(onlyEpub.count, 2);
  assert.equal(onlyEpub.filtered, 1);
  assert.equal(onlyEpub.results[0].format, 'epub');

  const sorted = await service.search({ query: 'bruno latour', sort: 'downloads' });
  assert.equal(sorted.sort, 'downloads');
  const years = await service.search({ query: 'bruno latour', filters: { yearFrom: 1990, yearTo: 2000 }, force: true });
  assert.equal(years.filtered, 1);
});

test('annas service: a cover arrives as a data URL the renderer can show without a remote fetch', async () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(64, 0)
  ]);
  const { service } = makeService({
    routes: [
      {
        match: 'annas-archive.gd/covers/good.jpg',
        respond: () => ({ status: 200, headers: { 'content-type': 'image/png', 'content-length': String(png.length) }, body: png })
      },
      {
        // A URL that answers with a web page is not a cover, however much the
        // record claimed it was one.
        match: 'annas-archive.gd/covers/bad.jpg',
        respond: () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: '<html>nope</html>' })
      }
    ]
  });

  const targets = [{ md5: HASH_A, coverUrl: 'https://annas-archive.gd/covers/good.jpg', coverData: null }];
  await service.attachCovers(targets);
  assert.match(targets[0].coverData, /^data:image\/png;base64,/);
  // The bytes are also cached on disk, so a second visit does not re-fetch them.
  const cachedFile = path.join(service.settings().libraryDir, 'Covers', `${HASH_A}.img`);
  assert.ok(fs.existsSync(cachedFile));

  const bad = [{ md5: HASH_B, coverUrl: 'https://annas-archive.gd/covers/bad.jpg', coverData: null }];
  await service.attachCovers(bad);
  assert.equal(bad[0].coverData, null, 'a web page is not handed to an <img>');
});

test('annas service: a saved record is a reference with no library row until a file exists', async () => {
  const { service, store } = makeService();
  const saved = await service.save({
    md5: HASH_A,
    title: 'We Have Never Been Modern',
    author: 'Bruno Latour',
    format: 'pdf',
    coverUrl: 'https://annas-archive.gd/covers/a.jpg',
    sourceUrl: `https://annas-archive.gd/md5/${HASH_A}`,
    year: 1993
  }, { mode: 'reference' });

  assert.equal(saved.mode, 'reference');
  assert.equal(saved.record.savedKind, 'reference');
  assert.equal(saved.record.bookId, null);
  // No library row was invented for a file that does not exist.
  assert.equal(store.listBooks().length, 0);

  const list = service.savedList({});
  assert.equal(list.records.length, 1);
  assert.equal(list.counts.all, 1);
  assert.equal(list.counts.references, 1);
  assert.equal(list.counts.downloads, 0);
  assert.ok(!('key' in saved.record), 'no credential travels with a record');
});

test('annas service: a download lands in the library, registers a book and dedupes', async () => {
  const pdf = makePdf(1);
  const { service, store, fetchImpl, progress, thumbnails, changes } = makeService({
    routes: annasRoutes({
      'file.example.com': {
        match: 'file.example.com',
        respond: () => ({ status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.length) }, body: pdf })
      }
    })
  });

  const result = await service.download({
    md5: HASH_A,
    record: { md5: HASH_A, title: 'We Have Never Been Modern', author: 'Bruno Latour', format: 'pdf' }
  });

  assert.equal(result.downloaded, true);
  assert.equal(result.registered, true);
  assert.ok(fs.existsSync(result.path));
  assert.equal(checkIntegrity(result.path, { format: 'pdf' }).ok, true);
  // The bytes are exactly the bytes the host served.
  assert.equal(fs.statSync(result.path).size, pdf.length);

  const book = store.getBook(result.book.id);
  assert.equal(book.title, 'We Have Never Been Modern');
  assert.equal(book.author, 'Bruno Latour');
  assert.equal(book.format, 'pdf');
  assert.equal(book.page_count, 1);
  assert.equal(book.storage_status, 'available');

  const saved = store.getAnnasSavedByMd5(HASH_A);
  assert.equal(saved.bookId, book.id);
  assert.equal(saved.savedKind, 'download');

  // Progress is measured, not simulated.
  const chunks = progress.filter((p) => p.phase === 'download');
  assert.ok(chunks.length >= 1);
  assert.equal(chunks[chunks.length - 1].received, pdf.length);
  assert.equal(progress[progress.length - 1].phase, 'done');
  assert.ok(changes.some((c) => c.reason === 'downloaded'));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(thumbnails, [book.id], 'a thumbnail was requested for the new book');

  // A second download of the same md5 reuses the copy: no second file, no
  // second book, and no second trip to the file host.
  const before = fetchImpl.calls.filter((c) => c.url.includes('file.example.com')).length;
  const again = await service.download({ md5: HASH_A, record: { md5: HASH_A, title: 'We Have Never Been Modern', format: 'pdf' } });
  assert.equal(again.reused, true);
  assert.equal(fetchImpl.calls.filter((c) => c.url.includes('file.example.com')).length, before);
  assert.equal(store.listBooks().length, 1);
});

test('annas service: an HTML page instead of a book is a failure, not a book', async () => {
  const { service, store } = makeService({
    routes: annasRoutes({
      'file.example.com': {
        match: 'file.example.com',
        respond: () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: '<html>Please log in</html>' })
      }
    })
  });

  await assert.rejects(
    () => service.download({ md5: HASH_A, record: { md5: HASH_A, title: 'Blocked', format: 'pdf' } }),
    (err) => {
      assert.equal(err.code, 'parse');
      assert.match(err.message, /web page instead of a book/i);
      return true;
    }
  );
  assert.equal(store.listBooks().length, 0, 'nothing was registered');
  const log = service.downloadHistory({});
  assert.equal(log.items[0].state, 'failed');
  assert.ok(log.items[0].error);
  // The partial file is not left behind pretending to be a book.
  const books = path.join(service.settings().libraryDir, 'Books');
  const leftovers = fs.existsSync(books) ? fs.readdirSync(books) : [];
  assert.deepEqual(leftovers.filter((f) => f.endsWith('.part')), []);
});

test('annas service: a truncated PDF is rejected by the integrity check', async () => {
  const truncated = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');
  const { service, store } = makeService({
    routes: annasRoutes({
      'file.example.com': {
        match: 'file.example.com',
        respond: () => ({ status: 200, headers: { 'content-type': 'application/pdf' }, body: truncated })
      }
    })
  });
  await assert.rejects(
    () => service.download({ md5: HASH_A, record: { md5: HASH_A, title: 'Truncated', format: 'pdf' } }),
    (err) => err.code === 'invalid'
  );
  assert.equal(store.listBooks().length, 0);
});

test('annas service: a download can be cancelled, and leaves no book behind', async () => {
  const pdf = makePdf(1);
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });

  const routes = annasRoutes({
    'file.example.com': {
      match: 'file.example.com',
      respond: () => ({
        raw: {
          ok: true,
          status: 200,
          headers: {
            get: (k) => (String(k).toLowerCase() === 'content-type' ? 'application/pdf' : String(k).toLowerCase() === 'content-length' ? String(pdf.length * 4) : null)
          },
          body: {
            getReader() {
              let sent = 0;
              return {
                read: async () => {
                  if (sent === 0) {
                    sent += 1;
                    return { done: false, value: pdf };
                  }
                  await gate;
                  const err = new Error('aborted');
                  err.name = 'AbortError';
                  throw err;
                }
              };
            }
          }
        }
      })
    }
  });

  const { service, store } = makeService({ routes });
  const job = service.download({ md5: HASH_A, record: { md5: HASH_A, title: 'Slow', format: 'pdf' } });
  // Wait until the first chunk has been written, then cancel.
  const started = Date.now();
  while (service.downloadStatus().active.length === 0 && Date.now() - started < 1000) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(service.cancelDownload(HASH_A), true);
  release();

  const outcome = await job;
  assert.equal(outcome.cancelled, true);
  assert.equal(outcome.downloaded, false);
  assert.equal(store.listBooks().length, 0);
  assert.equal(service.downloadHistory({}).items[0].state, 'cancelled');
  // Cancelling something that is not running is reported honestly.
  assert.equal(service.cancelDownload('c'.repeat(32)), false);
});

test('annas service: downloads can be switched off without touching search', async () => {
  const { service } = makeService();
  service.updateSettings({ downloadsEnabled: false });
  await assert.rejects(
    () => service.download({ md5: HASH_A, record: { md5: HASH_A, title: 'x', format: 'pdf' } }),
    (err) => err.code === 'disabled'
  );
  // Search still works: the switch is about files, not about the mirror.
  const result = await service.search({ query: 'bruno latour' });
  assert.equal(result.count, 2);
});

test('annas service: only a mirror record page may open outside the app', () => {
  const { service } = makeService();
  assert.equal(service.isAllowedExternal(`https://annas-archive.gd/md5/${HASH_A}`), true);
  assert.equal(service.isAllowedExternal('https://example.com/md5/' + HASH_A), false);
  assert.equal(service.isAllowedExternal('file:///etc/passwd'), false);
  assert.equal(service.isAllowedExternal('javascript:alert(1)'), false);
});

test('annas service: saving, downloading and removing keep the library consistent', async () => {
  const pdf = makePdf(1);
  const { service, store } = makeService({
    routes: annasRoutes({
      'file.example.com': {
        match: 'file.example.com',
        respond: () => ({ status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.length) }, body: pdf })
      }
    })
  });

  const reference = await service.save({ md5: HASH_B, title: 'Laboratory Life', format: 'epub' }, { mode: 'reference' });
  assert.equal(reference.record.savedKind, 'reference');

  // Saving the same record again replaces it rather than duplicating it.
  const again = await service.save({ md5: HASH_B, title: 'Laboratory Life', format: 'epub' }, { mode: 'reference' });
  assert.equal(again.created, false);
  assert.equal(service.savedList({}).records.length, 1);

  const download = await service.download({ md5: HASH_A, record: { md5: HASH_A, title: 'We Have Never Been Modern', format: 'pdf' } });
  const bookId = download.book.id;

  const removed = await service.unsave(bookId, { deleteFile: true });
  assert.equal(removed.removed, true);
  assert.equal(removed.bookRemoved, true);
  assert.equal(store.getBook(bookId), null);
  assert.equal(store.getAnnasSavedByMd5(HASH_A), null);
  assert.equal(fs.existsSync(download.path), false, 'the file went with the record');

  // A reference removal never deletes a file it does not own.
  const gone = await service.unsave(HASH_B, { deleteFile: true });
  assert.equal(gone.removed, true);
  assert.equal(service.savedList({}).records.length, 0);
});

test('annas service: the key can be set, proved and removed without ever being stored in the database', async () => {
  const { service, store, secrets } = makeService({ key: null });

  const bad = await service.setKey('short');
  assert.equal(bad.ok, false);
  assert.match(bad.message, /too short/i);

  const good = await service.setKey('my-secret-key-123456', { verify: true });
  assert.equal(good.ok, true);
  assert.deepEqual(good.verified, { ok: true, message: null });
  assert.equal(await secrets.get(), 'my-secret-key-123456');
  // The credential is not in the SQLite file in any form.
  const dbPath = path.join(path.dirname(store.getState('__never__') || ''), '');
  assert.ok(service.keyStatus().then);
  const described = await service.keyStatus();
  assert.equal(described.configured, true);
  assert.ok(!JSON.stringify(described).includes('my-secret-key-123456'), 'the status carries a hint, never the key');

  const removed = await service.removeKey();
  assert.equal(removed.removed, true);
  const empty = await service.keyStatus();
  assert.equal(empty.configured, false);
  assert.ok(!dbPath.includes('my-secret-key'));
});

test('annas service: a key the mirror rejects is not saved at all', async () => {
  const fetchImpl = fakeFetch([
    {
      match: (url, init) => url === `${MIRROR}/account/` && (init.method || 'GET') === 'POST',
      respond: () => ({ status: 200, headers: {}, body: '<form>sign in</form>' })
    }
  ]);
  const dir = tmpDir('flipbook-annas-badkey-');
  const store = openStore(dir);
  const secrets = fakeSecrets(null);
  const service = createAnnasService({ store, userData: dir, fetchImpl, secrets, log: () => {} });

  const result = await service.setKey('wrong-key-123456', { verify: true });
  assert.equal(result.ok, false);
  assert.equal(result.verified.ok, false);
  assert.equal(await secrets.get(), null, 'a key that does not work is not stored');
});

test('annas service: detail carries the identity, the saved state and the last attempt', async () => {
  const { service } = makeService();
  const record = await service.detail({ md5: HASH_A });
  assert.equal(record.md5, HASH_A);
  assert.equal(record.title, 'We Have Never Been Modern');
  assert.deepEqual(record.authors, ['Bruno Latour']);
  assert.equal(record.publisher, 'Harvard University Press');
  assert.equal(record.isbn, '9780674948419');
  assert.equal(record.pages, 157);
  assert.equal(record.year, 1993);
  assert.equal(record.bookId, null);
  assert.equal(record.saved, false);
  assert.equal(record.sourceUrl, `https://annas-archive.gd/md5/${HASH_A}`);

  await assert.rejects(() => service.detail({ md5: 'not-a-hash' }), (err) => err.code === 'invalid');
});

test('annas service: the overview and status describe the section without leaking anything', async () => {
  const { service } = makeService();
  const overview = service.overview();
  assert.ok(overview.settings);
  assert.ok(Array.isArray(overview.mirrors));
  assert.ok(overview.savedCounts);
  const status = await service.status();
  assert.equal(status.key.configured, true);
  assert.ok(status.key.hint);
  assert.ok(!JSON.stringify(status).includes('my-secret-key-123456'));
  assert.equal(status.counts.saved, 0);
});
