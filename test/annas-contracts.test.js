// test/annas-contracts.test.js
//
// The two JSON contracts Anna's Archive publishes are the part of the feature
// that cannot be checked by reading the code: the fast-download endpoint spells
// out how a failure is reported (`download_url: null` plus an `error` string),
// and the metadata record spells out what a book is (merged best fields,
// source collections, derived `/md5/<hash>` path). Both are tested here against
// their own payload shapes, with no network and no live mirror.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fastdownload = require('../main/annas/fastdownload.js');
const record = require('../main/annas/record.js');
const { createAnnasClient } = require('../main/annas/client.js');
const { createAnnasService } = require('../main/annas/service.js');
const { createStore } = require('../main/store.js');

const MIRROR = 'https://annas-archive.gd';
const HASH = '8336332bf5877e3adbfb60ac70720cd5';
const HASH_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const FIXTURES = path.join(__dirname, 'fixtures', 'annas');

function tmpDir(prefix = 'flipbook-annas-contract-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** The same URL-routing fake the rest of the annas tests use. */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init, method: (init && init.method) || 'GET' });
    const route = routes.find((r) => (typeof r.match === 'function' ? r.match(target, init) : target.includes(r.match)));
    if (!route) throw Object.assign(new Error(`unexpected request: ${target}`), { code: 'ENOTROUTE' });
    const spec = typeof route.respond === 'function' ? await route.respond(target, init) : route.respond;
    const headers = new Map(Object.entries(spec.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const get = Map.prototype.get.bind(headers);
    const body = spec.body;
    return {
      ok: spec.status == null || (spec.status >= 200 && spec.status < 300),
      status: spec.status || 200,
      headers: {
        get: (k) => get(String(k).toLowerCase()) ?? null,
        getSetCookie: () => {
          const raw = get('set-cookie');
          return raw ? String(raw).split(/,(?=\s*[A-Za-z0-9_-]+=)/) : [];
        }
      },
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? '')),
      json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
      arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body ?? ''))),
      body: {
        getReader() {
          const buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''));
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
  return impl;
}

/** A real one-page PDF, so the integrity check has something true to check. */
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

/** The account route every signed-in request needs. */
const ACCOUNT_ROUTE = {
  match: (url, init) => url === `${MIRROR}/account/` && (init.method || 'GET') === 'POST',
  respond: () => ({ status: 200, headers: { 'set-cookie': 'aa_key=session-value; Path=/; HttpOnly' }, body: '<html>ok</html>' })
};

/** A metadata record shaped like `/db/aarecord_elasticsearch/md5:<hash>`. */
function aarecord(json = {}) {
  return {
    id: `md5:${HASH}`,
    file_unified_data: {
      title_best: 'Against intellectual monopoly',
      author_best: 'Michele Boldrin, David K. Levine',
      author_additional: ['Boldrin, Michele', 'Levine, David K.'],
      publisher_best: 'Cambridge University Press (Virtual Publishing)',
      edition_varia_best: '1. publ, Cambridge, 2008',
      extension_best: 'pdf',
      extension_additional: [],
      filesize_best: 4283327,
      year_best: 2008,
      content_type_best: 'book_nonfiction',
      language_codes: ['en'],
      cover_url_best: `https://libgen.li/covers/110000/${HASH}.jpg`,
      stripped_description_best: 'Intellectual property has become controversial.',
      stripped_description_additional: ['A second description.'],
      comments_multiple: ['1', '{"edition":"1","isbns":["0511415443"],"last_page":306}'],
      identifiers_unified: { md5: [HASH], isbn13: ['9780521127264', '9780511415449'], isbn10: ['0521879280'] },
      classifications_unified: { collection: ['lgli', 'lgrs', 'nexusstc', 'zlib'], filesize_bytes: [4283327] }
    },
    source_records: [{ source_type: 'lgrsnf_book' }],
    search_only_fields: { search_extension: 'pdf', search_title: 'Against intellectual monopoly' },
    additional: {
      path: `/md5/${HASH}`,
      most_likely_language_names: ['English [en]'],
      original_filename_best: `nexusstc/Against Intellectual Monopoly/${HASH}.pdf`,
      download_urls: [['Libgen.rs Non-Fiction', 'https://libgen.is/book/index.php?md5=x', ''], ['Sci-Hub', 'https://sci-hub.ru/10.1017/x', '']],
      ipfs_urls: [{ name: 'ipfs.filebase.io', url: 'https://ipfs.filebase.io/ipfs/bafy?filename=x.pdf' }],
      torrent_paths: [{ collection: 'libgen_rs_non_fic', torrent_path: 'external/libgen_rs_non_fic/r_110000.torrent', file_level1: HASH }],
      has_aa_downloads: 1,
      ...json
    }
  };
}

// ------------------------------------------------------- fast-download contract --

test('fast download: the request URL carries md5 and key, and the indexes only when chosen', () => {
  const bare = fastdownload.buildFastDownloadUrl({ baseUrl: MIRROR, md5: HASH, key: 'secret key' });
  assert.equal(bare, `${MIRROR}/dyn/api/fast_download.json?md5=${HASH}&key=secret%20key`);

  const chosen = fastdownload.buildFastDownloadUrl({ baseUrl: MIRROR, md5: HASH, key: 'k', pathIndex: 1, domainIndex: 0 });
  assert.match(chosen, /path_index=1/);
  assert.match(chosen, /domain_index=0/);

  // A negative or non-numeric index is not sent at all: the mirror's default is
  // better than a request it will reject.
  const ignored = fastdownload.buildFastDownloadUrl({ baseUrl: MIRROR, md5: HASH, key: 'k', pathIndex: -1, domainIndex: 'two' });
  assert.ok(!ignored.includes('path_index'));
  assert.ok(!ignored.includes('domain_index'));

  assert.throws(() => fastdownload.buildFastDownloadUrl({ md5: 'not-a-hash', key: 'k' }), (err) => err.code === 'invalid');
});

test('fast download: account_fast_download_info becomes the server and collection lists', () => {
  const objectStyle = fastdownload.interpretFastDownload({
    download_url: 'https://file.example.com/a.pdf',
    account_fast_download_info: {
      domains: [
        { domain_index: 0, label: 'Fast Partner Server #1' },
        { domain_index: 1, label: 'Fast Partner Server #2' }
      ],
      paths: [
        { path_index: 0, name: 'Libgen.rs Non-Fiction' },
        { path_index: 2, name: 'Z-Library' }
      ]
    }
  });
  assert.deepEqual(objectStyle.servers.map((s) => s.domainIndex), [0, 1]);
  assert.equal(objectStyle.servers[0].label, 'Fast Partner Server #1');
  assert.deepEqual(objectStyle.paths.map((p) => p.pathIndex), [0, 2]);
  assert.equal(objectStyle.paths[1].label, 'Z-Library');

  // The other shape the mirror uses: a positional list of names.
  const listStyle = fastdownload.interpretFastDownload({
    download_url: 'https://file.example.com/a.pdf',
    account_fast_download_info: { download_domains: ['Fast Partner Server #1'], download_paths: ['Libgen'] }
  });
  assert.deepEqual(listStyle.servers, [{ domainIndex: 0, label: 'Fast Partner Server #1' }]);
  assert.deepEqual(listStyle.paths, [{ pathIndex: 0, label: 'Libgen' }]);

  // Missing info is not a failure and never invents an option.
  const none = fastdownload.interpretFastDownload({ download_url: 'https://file.example.com/a.pdf' });
  assert.deepEqual(none.servers, []);
  assert.deepEqual(none.paths, []);
});

test('fast download: a described failure is classified, and Invalid md5 is final', () => {
  const invalid = fastdownload.interpretFastDownload({ download_url: null, error: 'Invalid md5' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'invalid');
  assert.equal(invalid.terminal, true);
  assert.equal(invalid.error, 'Invalid md5');

  assert.equal(fastdownload.interpretFastDownload({ download_url: null, error: 'Rate limit exceeded' }).code, 'rate-limit');
  assert.equal(fastdownload.interpretFastDownload({ download_url: null, error: 'That key is not a member' }).code, 'auth');
  assert.equal(fastdownload.interpretFastDownload({ download_url: null, error: 'Address expired' }).code, 'expired');
  assert.equal(fastdownload.interpretFastDownload({ download_url: null, error: 'File not available' }).code, 'unavailable');

  // A null address with no sentence is still a failure, and not a final one.
  const silent = fastdownload.interpretFastDownload({ download_url: null });
  assert.equal(silent.ok, false);
  assert.equal(silent.code, 'upstream');
  assert.equal(silent.terminal, false);

  // A body that is not an object at all.
  assert.equal(fastdownload.interpretFastDownload(null).code, 'parse');
});

test('fast download: sizes are read as bytes, never guessed', () => {
  assert.equal(fastdownload.sizeInBytes(4283327), 4283327);
  assert.equal(fastdownload.sizeInBytes('4283327'), 4283327);
  assert.equal(fastdownload.sizeInBytes('4.3 MB'), 4508877);
  assert.equal(fastdownload.sizeInBytes('n/a'), null);
});

// ------------------------------------------------------------- metadata record --

test('metadata record: the merged best fields become one record', () => {
  const mapped = record.recordFromJson(aarecord(), { baseUrl: MIRROR });
  assert.equal(mapped.md5, HASH);
  assert.equal(mapped.parsed, true);
  assert.equal(mapped.metadataSource, 'record');
  assert.equal(mapped.title, 'Against intellectual monopoly');
  assert.deepEqual(mapped.authors, ['Michele Boldrin', 'David K. Levine'], 'inverted duplicates are dropped, not shown twice');
  assert.equal(mapped.publisher, 'Cambridge University Press (Virtual Publishing)');
  assert.equal(mapped.edition, '1. publ, Cambridge, 2008');
  assert.equal(mapped.year, 2008);
  assert.equal(mapped.isbn, '9780521127264');
  assert.deepEqual(mapped.isbn13, ['9780521127264', '9780511415449']);
  assert.equal(mapped.language, 'en');
  assert.equal(mapped.pages, 306, 'pages come from the metadata comments, where last_page lives');
  assert.equal(mapped.sizeBytes, 4283327);
  assert.equal(mapped.format, 'pdf');
  assert.match(mapped.description, /Intellectual property/);
  assert.match(mapped.coverUrl, /libgen\.li/);
  assert.deepEqual(mapped.collections, ['lgli', 'lgrs', 'nexusstc', 'zlib']);
  assert.equal(mapped.hasDownloads, true);
  assert.equal(mapped.recordSourceCount, 1);
  assert.equal(mapped.sourceUrl, `${MIRROR}/md5/${HASH}`);

  // The per-collection link list is display material and stays unopened.
  assert.equal(mapped.downloadLinks[0].name, 'Libgen.rs Non-Fiction');
  assert.equal(mapped.ipfsLinks.length, 1);
  assert.equal(mapped.torrents[0].collection, 'libgen_rs_non_fic');
});

test('metadata record: an empty or malformed record is reported, not invented', () => {
  assert.equal(record.recordFromJson(null), null);
  assert.equal(record.recordFromJson('nope'), null);
  assert.equal(record.recordFromJson({ id: 'md5:not-a-hash' }).parsed, false);
  assert.equal(record.recordFromJson({ id: `md5:${HASH}` }).title, '');
  assert.equal(record.recordFromJson({ id: `md5:${HASH}` }).md5, HASH, 'the identity survives even with no fields');

  assert.deepEqual(record.parseRecordBody(''), { record: null, error: null, reason: 'empty' });
  assert.equal(record.parseRecordBody('<html>').reason, 'not-json');
  const failure = record.parseRecordBody('{"download_url": null, "error": "Invalid md5"}');
  assert.equal(failure.error, 'Invalid md5');
  assert.equal(failure.reason, 'error');
});

// ------------------------------------------------------------------- client --

function makeClient(fetchImpl) {
  return createAnnasClient({ fetchImpl, log: () => {}, now: () => Date.now(), wait: async () => {} });
}

test('client: Invalid md5 is asked exactly once and reported as invalid', async () => {
  const fetchImpl = fakeFetch([
    ACCOUNT_ROUTE,
    {
      match: '/dyn/api/fast_download.json',
      respond: () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ download_url: null, error: 'Invalid md5' })
      })
    }
  ]);
  const client = makeClient(fetchImpl);
  await assert.rejects(
    () => client.fastDownload({ md5: HASH, key: 'secret-key-123' }),
    (err) => {
      assert.equal(err.code, 'invalid');
      assert.match(err.message, /Invalid md5/);
      return true;
    }
  );
  const lookups = fetchImpl.calls.filter((c) => c.url.includes('fast_download.json'));
  assert.equal(lookups.length, 1, 'a final answer is not retried');
});

test('client: the chosen collection and server reach the request and the reply', async () => {
  const fetchImpl = fakeFetch([
    ACCOUNT_ROUTE,
    {
      match: '/dyn/api/fast_download.json',
      respond: () => ({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          download_url: 'https://file.example.com/a.pdf',
          account_fast_download_info: {
            domains: [{ domain_index: 0, label: 'Fast Partner Server #1' }, { domain_index: 1, label: 'Fast Partner Server #2' }],
            paths: [{ path_index: 0, label: 'Libgen.rs Non-Fiction' }, { path_index: 1, label: 'Z-Library' }]
          }
        })
      })
    }
  ]);
  const client = makeClient(fetchImpl);
  const resolved = await client.fastDownload({ md5: HASH, key: 'secret-key-123', pathIndex: 1, domainIndex: 0 });
  const lookup = fetchImpl.calls.find((c) => c.url.includes('fast_download.json'));
  assert.match(lookup.url, /path_index=1/);
  assert.match(lookup.url, /domain_index=0/);
  assert.equal(resolved.downloadUrl, 'https://file.example.com/a.pdf');
  assert.equal(resolved.servers.length, 2);
  assert.equal(resolved.paths[1].label, 'Z-Library');
});

test('client: a transient refusal from the endpoint is retried, then succeeds', async () => {
  let attempt = 0;
  const fetchImpl = fakeFetch([
    ACCOUNT_ROUTE,
    {
      match: '/dyn/api/fast_download.json',
      respond: () => {
        attempt += 1;
        return attempt === 1
          ? {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ download_url: null, error: 'Too many requests' })
          }
          : {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ download_url: 'https://file.example.com/a.pdf' })
          };
      }
    }
  ]);
  const client = makeClient(fetchImpl);
  const resolved = await client.fastDownload({ md5: HASH, key: 'secret-key-123' });
  assert.equal(attempt, 2);
  assert.match(resolved.downloadUrl, /file\.example\.com/);
});

test('client: the metadata record is fetched as JSON, and a 404 is notfound', async () => {
  const fetchImpl = fakeFetch([
    ACCOUNT_ROUTE,
    {
      match: '/db/aarecord_elasticsearch/',
      respond: () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(aarecord()) })
    }
  ]);
  const client = makeClient(fetchImpl);
  const out = await client.recordJson({ md5: HASH, key: 'secret-key-123' });
  assert.equal(out.record.id, `md5:${HASH}`);
  assert.equal(out.base, MIRROR);

  const missing = fakeFetch([
    ACCOUNT_ROUTE,
    { match: '/db/aarecord_elasticsearch/', respond: () => ({ status: 404, body: 'no record' }) }
  ]);
  await assert.rejects(
    () => makeClient(missing).recordJson({ md5: HASH_B, key: 'secret-key-123' }),
    (err) => err.code === 'notfound'
  );
});

// ------------------------------------------------------------------- service --

function makeService({ routes = [], key = 'my-secret-key-123456' } = {}) {
  const dir = tmpDir();
  const store = createStore(path.join(dir, 'library.db'));
  const fetchImpl = fakeFetch([ACCOUNT_ROUTE, ...routes]);
  const service = createAnnasService({
    store,
    userData: dir,
    fetchImpl,
    secrets: {
      async get() { return key; },
      async set() { return { ok: true, stored: 'memory', message: null }; },
      async remove() { return { ok: true, removed: true }; },
      async describe() { return { backend: 'memory', service: 'test', account: 'test', warning: null }; }
    },
    log: () => {},
    probeBook: async () => 1
  });
  return { service, store, dir, fetchImpl };
}

test('service: the record is the record page source, and it carries the server choices', async () => {
  const { service, fetchImpl } = makeService({
    routes: [
      {
        match: '/db/aarecord_elasticsearch/',
        respond: () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(aarecord()) })
      },
      {
        match: '/dyn/api/fast_download.json',
        respond: () => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            download_url: 'https://file.example.com/a.pdf',
            account_fast_download_info: {
              domains: [{ domain_index: 0, label: 'Fast Partner Server #1' }, { domain_index: 1, label: 'Fast Partner Server #2' }],
              paths: [{ path_index: 0, label: 'Libgen.rs Non-Fiction' }, { path_index: 1, label: 'Z-Library' }]
            }
          })
        })
      }
    ]
  });

  const detail = await service.detail({ md5: HASH });
  assert.equal(detail.metadataSource, 'record');
  assert.equal(detail.title, 'Against intellectual monopoly');
  assert.equal(detail.pages, 306);
  assert.deepEqual(detail.collections, ['lgli', 'lgrs', 'nexusstc', 'zlib']);
  assert.equal(detail.fastDownload.available, true);
  assert.equal(detail.fastDownload.servers.length, 2);
  assert.equal(detail.fastDownload.paths[1].label, 'Z-Library');
  // No HTML page was needed, so none was fetched.
  assert.equal(fetchImpl.calls.filter((c) => c.url.includes(`/md5/${HASH}`)).length, 0);
});

test('service: a missing record falls back to the detail page', async () => {
  const html = fs.readFileSync(path.join(FIXTURES, 'detail.html'), 'utf8');
  const { service } = makeService({
    routes: [
      { match: '/db/aarecord_elasticsearch/', respond: () => ({ status: 404, body: 'gone' }) },
      { match: `/md5/${HASH}`, respond: () => ({ status: 200, headers: { 'content-type': 'text/html' }, body: html }) },
      {
        match: '/dyn/api/fast_download.json',
        respond: () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ download_url: 'https://file.example.com/a.pdf' }) })
      }
    ]
  });
  const detail = await service.detail({ md5: HASH });
  assert.equal(detail.metadataSource, 'page');
  assert.ok(detail.title, 'the parsed page still names the book');
});

test('service: the reader\'s collection and server choice reach the download request', async () => {
  const { service, fetchImpl } = makeService({
    routes: [
      {
        match: '/dyn/api/fast_download.json',
        respond: () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ download_url: 'https://file.example.com/books/book.pdf' }) })
      },
      {
        match: 'file.example.com',
        respond: () => ({ status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(makePdf().length) }, body: makePdf() })
      }
    ]
  });

  const result = await service.download({
    md5: HASH,
    record: { md5: HASH, title: 'Against Intellectual Monopoly', format: 'pdf' },
    pathIndex: 1,
    domainIndex: 0
  });
  assert.equal(result.downloaded, true);
  assert.equal(result.pathIndex, 1);
  assert.equal(result.domainIndex, 0);
  const lookup = fetchImpl.calls.find((c) => c.url.includes('fast_download.json'));
  assert.match(lookup.url, /path_index=1/);
  assert.match(lookup.url, /domain_index=0/);
});
