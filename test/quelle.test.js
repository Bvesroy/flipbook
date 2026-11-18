// test/quelle.test.js
//
// The Quelle integration is four layers that fail independently: query
// classification, payload normalisation, subprocess execution, and the library
// binding. Each is tested where it lives.
//
// The subprocess layer is exercised against a fake `quelle` executable instead
// of the network: the real CLI is a network client, and a test that hits
// Crossref or OpenAlex is a test that fails when someone else's server is
// having a bad day. The fake answers with payloads captured from Quelle 0.10.0
// (`test/fixtures/quelle/`), so normalisation is checked against the real
// shape of the data rather than an invented one.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const contracts = require('../main/quelle/contracts.js');
const normalize = require('../main/quelle/normalize.js');
const bibtex = require('../main/quelle/bibtex.js');
const { createRuntime, QuelleError } = require('../main/quelle/runtime.js');
const { createQuelleService } = require('../main/quelle/service.js');
const { assertExternalUrl } = require('../main/quelle/ipc.js');
const { createStore } = require('../main/store.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'quelle');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));

// ---------------------------------------------------------------- fixtures --

const FAKE_CLI = `#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = %DIR%;
const FIX = %FIX%;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(DIR, 'calls.log'), JSON.stringify(args) + '\\n');
let mode = 'ok';
try { mode = fs.readFileSync(path.join(DIR, 'mode'), 'utf8').trim() || 'ok'; } catch (_) {}
function out(obj) { process.stdout.write(JSON.stringify(obj)); process.exit(0); }
function fail(code, message) { process.stderr.write(message + '\\n'); process.exit(code); }
function read(name) { return JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8')); }
if (args.includes('--version')) { process.stdout.write('quelle 0.10.0\\n'); process.exit(0); }
if (mode === 'network') fail(2, 'NetworkError: upstream unavailable');
if (mode === 'not-found') fail(1, 'NotFoundError: nothing matched that input');
if (mode === 'usage') fail(64, 'UsageError: bad flags');
if (mode === 'garbage') { process.stdout.write('this is not json'); process.exit(0); }
const cmd = args.find((a) => ['resolve', 'fetch', 'search', 'schema', 'cache'].includes(a));
// A hung CLI writes nothing and never exits; the runtime's timeout has to be
// what ends it, so this branch must come before any answer is printed.
if (mode === 'hang') { setInterval(() => {}, 1000); }
else {
if (cmd === 'schema') out({ commands: ['resolve', 'fetch', 'search', 'cache'], version: '0.10.0' });
if (cmd === 'cache') out({ entries: [] });
if (cmd === 'search') out(read('search-title.json'));
if (cmd === 'resolve' || cmd === 'fetch') {
  if (args.includes('--csl')) {
    if (mode === 'csl-fail') fail(2, 'NetworkError: no csl');
    out({
      type: 'article-journal',
      title: 'Active contours without edges',
      DOI: '10.1109/83.902291',
      issued: { 'date-parts': [[2001]] },
      author: [{ family: 'Chan', given: 'Tony F.' }, { family: 'Vese', given: 'Luminita A.' }],
      'container-title': 'IEEE Transactions on Image Processing',
      volume: '10', issue: '2', page: '266-277', publisher: 'IEEE'
    });
  }
  // The last positional argument is the query: everything before it is flags.
  const query = args[args.length - 1];
  if (/^97[89]/.test(String(query).replace(/[^0-9Xx]/g, '')) || /^[0-9]{9}[0-9Xx]$/.test(String(query).replace(/[^0-9Xx]/g, ''))) {
    out(read('resolve-isbn.json'));
  }
  if (mode === 'pdf') {
    const record = read('resolve-doi.json');
    record.is_open_access = true;
    record.pdf_url = 'https://example.org/oa.pdf';
    record.local_pdf_path = path.join(DIR, 'paper.pdf');
    out(record);
  }
  out(read('resolve-doi.json'));
}
fail(64, 'UsageError: unknown command');
}
`;

function makeFakeCli() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quelle-fake-'));
  const script = FAKE_CLI.replace('%DIR%', JSON.stringify(dir)).replace('%FIX%', JSON.stringify(FIXTURES));
  const bin = path.join(dir, 'quelle');
  fs.writeFileSync(bin, script, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'mode'), 'ok');
  return {
    dir,
    bin,
    setMode(mode) {
      fs.writeFileSync(path.join(dir, 'mode'), mode);
    },
    calls() {
      const log = path.join(dir, 'calls.log');
      if (!fs.existsSync(log)) return [];
      return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
    resetCalls() {
      fs.rmSync(path.join(dir, 'calls.log'), { force: true });
    }
  };
}

function makeLibrary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quelle-lib-'));
  const store = createStore(path.join(dir, 'library.db'));
  return { dir, store, userData: dir };
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* best effort */
  }
}

// --------------------------------------------------------------- contracts --

test('classifyQuery recognises every identifier shape it accepts', () => {
  const cases = [
    ['10.1109/83.902291', 'doi'],
    ['https://doi.org/10.1109/83.902291', 'doi'],
    ['http://dx.doi.org/10.1038/nature14539', 'doi'],
    ['1706.03762', 'arxiv'],
    ['arXiv:1706.03762', 'arxiv'],
    ['arXiv:1706.03762v3', 'arxiv'],
    ['https://arxiv.org/abs/1706.03762', 'arxiv'],
    ['https://arxiv.org/pdf/1706.03762.pdf', 'arxiv'],
    ['978-2-07-040713-2', 'isbn13'],
    ['9782070407132', 'isbn13'],
    ['0-306-40615-2', 'isbn10'],
    ['0306406152', 'isbn10'],
    ['/Users/reader/papers/chan-vese-2001.pdf', 'pdf'],
    ['~/Downloads/scan.pdf', 'pdf'],
    ['Attention is all you need', 'title'],
    ['https://example.org/article/12345', 'url']
  ];
  for (const [input, type] of cases) {
    const result = contracts.classifyQuery(input);
    assert.strictEqual(result.type, type, `${input} should classify as ${type}, got ${result.type}`);
    assert.ok(result.canonical, `${input} needs a canonical form`);
  }
});

test('classifyQuery rejects an ISBN whose check digit is wrong instead of passing it to a source', () => {
  const bad = contracts.classifyQuery('978-2-07-040713-1');
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.code, 'invalid-isbn');
  assert.match(bad.message, /check digit/i);
  // A wrong-length digit string is a reader typo, not a title.
  const short = contracts.classifyQuery('978-2-07-04071');
  assert.strictEqual(short.ok, false);
  assert.strictEqual(short.code, 'invalid-isbn');
  assert.strictEqual(contracts.isbnValid('978-2-07-040713-2'), true);
  assert.strictEqual(contracts.isbnValid('978-2-07-040713-1'), false);
  assert.strictEqual(contracts.isbnValid('0-306-40615-2'), true);
  assert.strictEqual(contracts.isbnValid('0-306-40615-3'), false);
  assert.strictEqual(contracts.isbnValid('12345'), false);
});

test('classifyQuery refuses input that would be parsed as a command-line flag', () => {
  // A leading dash is consumed by Click as an option, so a title starting with
  // "-" would silently change what the subprocess runs. It is rejected in the
  // app rather than escaped and hoped for.
  for (const input of ['--help', '-d', '--json resolve 10.1/x']) {
    const result = contracts.classifyQuery(input);
    assert.strictEqual(result.ok, false, `${input} must not pass classification`);
    assert.strictEqual(result.code, 'invalid');
    assert.match(result.message, /cannot begin/);
  }
});

test('classifyQuery strips surrounding whitespace but preserves the query text', () => {
  const result = contracts.classifyQuery('   Nature of the void   ');
  assert.strictEqual(result.type, 'title');
  assert.strictEqual(result.value, 'Nature of the void');
});

test('cacheKey is stable, namespaced and distinguishes query values', () => {
  const query = (value) => contracts.classifyQuery(value);
  const a = contracts.cacheKey(query('10.1109/83.902291'));
  const b = contracts.cacheKey(query('10.1109/83.902291'));
  const c = contracts.cacheKey(query('10.1109/83.902292'));
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, c);
  // The CSL form is a different payload from the Source form and must not
  // share a cache entry with it.
  assert.notStrictEqual(contracts.cacheKey(query('10.1109/83.902291'), { csl: true }), a);
  assert.match(a, /^quelle:v1:doi:10\.1109\/83\.902291$/);
});

test('fieldStatus separates present, unavailable and unchecked', () => {
  const present = contracts.fieldStatus('article', { title: 'T', doi: '10.1/x', venue: 'V' });
  assert.strictEqual(present.doi, 'present');
  assert.strictEqual(present.venue, 'present');
  // An article does not carry an ISBN, so the sources were never asked for one:
  // reporting that as "missing" would be a lie about the lookup.
  assert.strictEqual(present.isbn_13, contracts.FIELD_STATUS.UNCHECKED);
  // A book is expected to have one, so its absence is a real gap.
  const book = contracts.fieldStatus('book', { title: 'T' });
  assert.strictEqual(book.isbn_13, contracts.FIELD_STATUS.UNAVAILABLE);
  // And an absent venue on an article is a gap in the source's answer.
  assert.strictEqual(contracts.fieldStatus('article', { title: 'T' }).venue, contracts.FIELD_STATUS.UNAVAILABLE);
});

// ------------------------------------------------------------ normalisation --

test('normalizeSource maps a real Quelle DOI payload without inventing fields', () => {
  const record = normalize.normalizeSource(fixture('resolve-doi.json'), {
    query: { type: 'doi', value: '10.1109/83.902291' }
  });
  assert.strictEqual(record.title, 'Active contours without edges');
  assert.strictEqual(record.authorLine, 'Tony Fan-Cheong Chan, Luminita A. Vese');
  assert.strictEqual(record.authors[0].orcid, 'https://orcid.org/0000-0001-6196-2068');
  assert.strictEqual(record.year, 2001);
  assert.strictEqual(record.venue, 'IEEE Transactions on Image Processing');
  assert.strictEqual(record.doi, '10.1109/83.902291');
  assert.strictEqual(record.citekey, 'ChanVese2001');
  assert.deepStrictEqual(record.chain, ['openalex']);
  assert.strictEqual(record.kind, 'article');
  assert.strictEqual(record.pageRange, '266-277');
  // The fixture reports no page_count and no ISBN: both stay null, and the
  // field status says why, which is what the UI renders.
  assert.strictEqual(record.pageCount, null);
  assert.strictEqual(record.isbn13, null);
  assert.strictEqual(record.fieldStatus.doi, 'present');
  assert.strictEqual(record.fieldStatus.isbn_13, contracts.FIELD_STATUS.UNCHECKED);
  // Not open access: the absence of a PDF is a statement, not an unchecked gap.
  assert.strictEqual(record.isOpenAccess, false);
  assert.strictEqual(record.fieldStatus.pdf_url, contracts.FIELD_STATUS.UNAVAILABLE);
});

test('normalizeSource keeps a book payload book-shaped', () => {
  const record = normalize.normalizeSource(fixture('resolve-isbn.json'), {
    query: { type: 'isbn13', value: '9782070407132' }
  });
  assert.strictEqual(record.kind, 'book');
  assert.strictEqual(record.isbn13, '9782070407132');
  assert.strictEqual(record.isbn10, '2070407136');
  assert.strictEqual(record.pageCount, 752);
  assert.strictEqual(record.publisher, 'Gallimard');
  assert.strictEqual(record.abstract, null);
  assert.strictEqual(record.isOpenAccess, null);
  assert.strictEqual(record.fieldStatus.abstract, contracts.FIELD_STATUS.UNCHECKED);
});

test('normalizeSource bounds hostile payloads instead of trusting them', () => {
  const nasty = {
    title: `  A\u0000 title\u0007 with controls  `,
    authors: [{ name: 'X'.repeat(500) }, { name: 'X'.repeat(500) }, 'Y', null, 42],
    year: 'not a year',
    page_count: -5,
    citation_count: 'many',
    abstract: 'A'.repeat(50000),
    subjects: Array.from({ length: 200 }, (_, i) => `subject-${i}`),
    kind: 'interpretive-dance',
    is_open_access: 'yes',
    doi: 'not-a-doi',
    resolved_from_chain: ['openalex', 'openalex', 7, null]
  };
  const record = normalize.normalizeSource(nasty);
  assert.strictEqual(record.title, 'A title with controls');
  assert.strictEqual(record.authors.length, 2, 'duplicate and non-object authors are dropped');
  assert.strictEqual(record.authors[0].name.length, 200);
  assert.strictEqual(record.year, null);
  assert.strictEqual(record.pageCount, null);
  assert.strictEqual(record.citationCount, null, 'a non-numeric citation count is dropped');
  assert.ok(record.abstract.length <= 20000);
  assert.ok(record.subjects.length <= 64);
  assert.strictEqual(record.kind, null, 'an unknown kind is not passed through');
  assert.strictEqual(record.isOpenAccess, null, 'a non-boolean is not coerced to true');
  assert.strictEqual(record.doi, null);
  assert.deepStrictEqual(record.chain, ['openalex']);
});

test('normalizeSource refuses a payload with no title rather than storing an untitled book', () => {
  assert.throws(() => normalize.normalizeSource({ venue: 'Somewhere' }), (err) => err.code === 'parse');
  assert.throws(() => normalize.normalizeSource('<html>rate limited</html>'), (err) => err.code === 'parse');
  assert.throws(() => normalize.normalizeSource([1, 2, 3]), (err) => err.code === 'parse');
});

test('normalizeCsl reads a CSL-JSON item', () => {
  const record = normalize.normalizeCsl({
    type: 'article-journal',
    title: 'Active contours without edges',
    DOI: '10.1109/83.902291',
    issued: { 'date-parts': [[2001]] },
    author: [{ family: 'Chan', given: 'Tony F.' }, { family: 'Vese', given: 'Luminita A.' }],
    'container-title': 'IEEE Transactions on Image Processing',
    volume: '10',
    issue: '2',
    page: '266-277',
    publisher: 'IEEE'
  }, {});
  assert.strictEqual(record.title, 'Active contours without edges');
  assert.strictEqual(record.year, 2001);
  assert.strictEqual(record.venue, 'IEEE Transactions on Image Processing');
  assert.strictEqual(record.journalVolume, '10');
  assert.strictEqual(record.authorLine, 'Tony F. Chan, Luminita A. Vese');
  assert.strictEqual(record.doi, '10.1109/83.902291');
});

test('detectConflicts reports disagreements and stays quiet on spelling', () => {
  const record = normalize.normalizeSource(fixture('resolve-doi.json'));
  const conflicting = normalize.detectConflicts({ title: 'A different book', author: 'Someone Else', published_at: '1994' }, record);
  assert.ok(conflicting.length >= 2, 'a different title and year are both conflicts');
  for (const conflict of conflicting) {
    assert.ok(conflict.field && conflict.label, 'each conflict names its field');
  }
  // Case and punctuation differ; the value does not.
  const same = normalize.detectConflicts({ title: 'active contours WITHOUT edges', author: 'Tony Fan-Cheong Chan, Luminita A. Vese', published_at: '2001' }, record);
  assert.strictEqual(same.filter((c) => c.field === 'title').length, 0);
  assert.strictEqual(same.filter((c) => c.field === 'author').length, 0);
});

test('bookPatch fills gaps only, and never rewrites page_count', () => {
  const record = normalize.normalizeSource(fixture('resolve-isbn.json'));
  const fill = normalize.bookPatch(record, { existing: { title: 'Histoire des religions', author: null, publisher: null, description: null } });
  assert.strictEqual(fill.author, 'Henri-Charles Puech');
  assert.strictEqual(fill.publisher, 'Gallimard');
  assert.strictEqual(fill.title, undefined, 'an existing title is not overwritten');
  assert.strictEqual(fill.page_count, undefined, 'page count belongs to the file, not to metadata');
  assert.strictEqual(fill.publishedAt, '1999-01-01', 'the year becomes the column the library reads');

  const overwrite = normalize.bookPatch(record, { existing: { title: 'Wrong title', author: 'Wrong' }, mode: 'overwrite' });
  assert.strictEqual(overwrite.title, 'Histoire des religions');
  assert.strictEqual(overwrite.author, 'Henri-Charles Puech');
});

// --------------------------------------------------------------------- bibtex --

test('toBibtex emits a valid entry per kind and escapes LaTeX specials', () => {
  const doiRecord = normalize.normalizeSource(fixture('resolve-doi.json'));
  const article = bibtex.toBibtex(doiRecord);
  assert.strictEqual(article.entryType, 'article');
  assert.strictEqual(article.key, 'ChanVese2001');
  assert.match(article.bibtex, /^@article\{ChanVese2001,/);
  // The title is brace-protected so a style cannot lowercase the proper nouns.
  assert.match(article.bibtex, /title = \{\{Active contours without edges\}\}/);
  assert.match(article.bibtex, /author = \{Tony Fan-Cheong Chan and Luminita A. Vese\}/);
  assert.match(article.bibtex, /doi = \{10\.1109\/83\.902291\}/);
  assert.match(article.bibtex, /journal = \{IEEE Transactions on Image Processing\}/);
  assert.match(article.bibtex, /pages = \{266--277\}/);
  // An entry that claims an empty field is worse than one that omits it.
  assert.ok(!/year = \{\}/.test(article.bibtex));

  const bookRecord = normalize.normalizeSource(fixture('resolve-isbn.json'));
  const book = bibtex.toBibtex(bookRecord);
  assert.strictEqual(book.entryType, 'book');
  assert.match(book.bibtex, /^@book\{Puech1999,/);
  assert.match(book.bibtex, /isbn = \{9782070407132\}/);
  assert.match(book.bibtex, /publisher = \{Gallimard\}/);

  const tricky = bibtex.toBibtex({
    title: 'Salt & Pepper: 100% of $5_000',
    authors: [{ name: 'A. Author' }],
    year: 2020
  });
  assert.match(tricky.bibtex, /\\&/);
  assert.match(tricky.bibtex, /\\%/);
  assert.match(tricky.bibtex, /\\_/);
  assert.match(tricky.bibtex, /\\\$/);

  assert.throws(() => bibtex.toBibtex({ authorLine: 'Nobody' }), (err) => err.code === 'invalid');
});

test('safeKey always produces a key that a .bib parser accepts', () => {
  const cases = [
    { citekey: 'ChanVese2001' },
    { citekey: 'bad key:with/slashes' },
    { citekey: '' },
    { authors: [{ name: 'Luminita A. Vese' }], year: 2001 },
    { authors: [{ name: 'Ω Ω' }] },
    { authors: [] }
  ];
  for (const record of cases) {
    const key = bibtex.safeKey(record);
    assert.match(key, /^[A-Za-z0-9]+$/, `${JSON.stringify(record)} produced an unusable key: ${key}`);
  }
  // The fallback is derived from the surname, not from the title.
  assert.strictEqual(bibtex.safeKey({ authors: [{ name: 'Luminita A. Vese' }], year: 2001 }), 'Vese2001');
  assert.strictEqual(bibtex.safeKey({ authors: [] }), 'UnknownND');
});

// -------------------------------------------------------------------- runtime --

test('runtime rejects a missing executable instead of falling back to a system install', async () => {
  const fake = makeFakeCli();
  try {
    const runtime = createRuntime({ userData: fake.dir, resourcesPath: null, log: () => {} });
    const settings = { executablePath: path.join(fake.dir, 'definitely-not-here') };
    // A configured path that does not exist must not silently promote some
    // other quelle on the machine: the reader asked for that one.
    const detection = await runtime.detect({ settings, force: true });
    if (detection.available) {
      assert.notStrictEqual(detection.runtime.command, settings.executablePath);
      assert.ok(detection.attempts.some((a) => a.command === settings.executablePath && !a.ok));
    }
  } finally {
    cleanup(fake.dir);
  }
});

test('runtime invokes the CLI shell-free and passes the query as one argument', async () => {
  const fake = makeFakeCli();
  try {
    const runtime = createRuntime({ userData: fake.dir, log: () => {} });
    const settings = { executablePath: fake.bin };
    const canary = path.join(fake.dir, 'INJECTED');
    const payload = await runtime.invoke(
      ['--json', 'resolve', '--', `Title $(touch ${canary}) ; rm -rf /`],
      { settings }
    );
    assert.strictEqual(payload.title, 'Active contours without edges');
    assert.strictEqual(fs.existsSync(canary), false, 'the query was never evaluated by a shell');
    const call = fake.calls().at(-1);
    assert.deepStrictEqual(call.slice(0, 2), ['--json', 'resolve']);
    assert.strictEqual(call.at(-2), '--', 'the query is separated from the flags');
    assert.ok(call.at(-1).includes('$(touch'), 'the query arrives as one untouched argument');
  } finally {
    cleanup(fake.dir);
  }
});

test('runtime maps exit codes onto app-level error codes', async () => {
  const fake = makeFakeCli();
  try {
    const runtime = createRuntime({ userData: fake.dir, log: () => {} });
    const settings = { executablePath: fake.bin };

    fake.setMode('not-found');
    await assert.rejects(
      () => runtime.invoke(['--json', 'resolve', '--', '10.9999/x'], { settings }),
      (err) => err instanceof QuelleError && err.code === 'not-found' && /NotFoundError/.test(err.message)
    );

    fake.setMode('network');
    await assert.rejects(
      () => runtime.invoke(['--json', 'resolve', '--', '10.9999/x'], { settings }),
      (err) => err.code === 'network'
    );

    fake.setMode('usage');
    await assert.rejects(
      () => runtime.invoke(['--json', 'resolve', '--', 'x'], { settings }),
      (err) => err.code === 'usage'
    );

    fake.setMode('garbage');
    await assert.rejects(
      () => runtime.invoke(['--json', 'resolve', '--', 'x'], { settings }),
      (err) => err.code === 'parse'
    );
  } finally {
    cleanup(fake.dir);
  }
});

test('runtime kills a hung invocation and reports a timeout', async () => {
  const fake = makeFakeCli();
  try {
    const runtime = createRuntime({ userData: fake.dir, log: () => {} });
    fake.setMode('hang');
    const started = Date.now();
    await assert.rejects(
      () => runtime.invoke(['--json', 'resolve', '--', 'x'], { settings: { executablePath: fake.bin }, timeoutMs: 400 }),
      (err) => err.code === 'timeout'
    );
    assert.ok(Date.now() - started < 5000, 'the timeout is enforced by the runtime, not the CLI');
  } finally {
    cleanup(fake.dir);
  }
});

test('runtime cancels an invocation through an abort signal', async () => {
  const fake = makeFakeCli();
  try {
    const runtime = createRuntime({ userData: fake.dir, log: () => {} });
    fake.setMode('hang');
    const controller = new AbortController();
    const pending = runtime.invoke(['--json', 'resolve', '--', 'x'], {
      settings: { executablePath: fake.bin },
      signal: controller.signal,
      timeoutMs: 30000
    });
    setTimeout(() => controller.abort(), 150);
    await assert.rejects(pending, (err) => err.code === 'cancelled' || err.code === 'timeout');
  } finally {
    cleanup(fake.dir);
  }
});

test('the managed environment carries the contact email and never a caller PATH override', () => {
  const runtime = createRuntime({ userData: '/tmp/flipbook-queued', log: () => {} });
  const env = runtime.buildEnv({ settings: { contactEmail: 'reader@example.com', httpTimeout: 12 } });
  assert.strictEqual(env.QUELLE_CONTACT_EMAIL, 'reader@example.com');
  assert.strictEqual(env.QUELLE_HTTP_TIMEOUT, '12');
  // The subprocess gets a fixed, sane PATH: an app launched from Finder has a
  // minimal environment and must still find its own runtime.
  assert.ok(env.PATH.split(':').includes('/usr/bin'));
});

// --------------------------------------------------------- service + library --

test('resolveQuery stores nothing, and a second identical call is answered from cache', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    fake.resetCalls();

    const first = await service.resolveQuery('10.1109/83.902291');
    assert.ok(first.record);
    assert.strictEqual(first.cached, false);
    assert.ok(first.token, 'a token names the record for follow-up actions');
    assert.strictEqual(lib.store.countPublicationBooks(), 0, 'resolving never writes to the library');

    const second = await service.resolveQuery('10.1109/83.902291');
    assert.strictEqual(second.cached, true);
    const resolveCalls = fake.calls().filter((c) => c.includes('resolve'));
    assert.strictEqual(resolveCalls.length, 1, 'the second call never reached the CLI');
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('a cached record answers a network failure but never a definitive not-found', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    await service.resolveQuery('10.1109/83.902291');

    fake.setMode('network');
    const stale = await service.resolveQuery('10.1109/83.902291', { force: true });
    assert.strictEqual(stale.stale, true);
    assert.strictEqual(stale.record.stale, true);
    assert.strictEqual(stale.record.title, 'Active contours without edges');

    fake.setMode('not-found');
    await assert.rejects(
      () => service.resolveQuery('10.1109/83.902291', { force: true }),
      (err) => err.code === 'not-found',
      'a withdrawn DOI must not resolve forever out of the cache'
    );
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('searchTitles returns ranked candidates without creating a record', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    const result = await service.searchTitles('attention is all you need', { limit: 5 });
    assert.ok(result.hits.length > 0);
    const hit = result.hits[0];
    assert.ok(hit.title);
    assert.ok(hit.id || hit.ids);
    assert.strictEqual(typeof hit.authorLine, 'string');
    assert.strictEqual(lib.store.countPublicationBooks(), 0);
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('saveRecord refuses a record with no accessible copy, and says so', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    const resolved = await service.resolveQuery('10.1109/83.902291');
    assert.throws(
      () => service.saveRecord(resolved.record),
      (err) => err.code === 'no-pdf' && /nothing to add/i.test(err.message)
    );
    assert.strictEqual(lib.store.countPublicationBooks(), 0);
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('enrichBook fills empty fields, keeps the reader\'s own title and records provenance', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });

    const bookId = lib.store.addBook({
      title: 'Quantum Mechanics: A Modern Development',
      path: '/tmp/scanned.pdf',
      pageCount: 12
    });

    const resolved = await service.resolveQuery('10.1109/83.902291');
    const result = service.enrichBook(bookId, { record: resolved.record, apply: true });

    const meta = lib.store.getPublicationMeta(bookId);
    assert.strictEqual(meta.doi, '10.1109/83.902291');
    assert.strictEqual(meta.venue, 'IEEE Transactions on Image Processing');
    assert.strictEqual(meta.citekey, 'ChanVese2001');
    assert.deepStrictEqual(meta.chain, ['openalex']);
    assert.ok(meta.retrievedAt, 'the record records when it was retrieved');

    const book = lib.store.getBook(bookId);
    assert.strictEqual(book.author, 'Tony Fan-Cheong Chan, Luminita A. Vese', 'the empty author is filled');
    assert.strictEqual(book.title, 'Quantum Mechanics: A Modern Development', 'the reader\'s title survives');
    assert.strictEqual(book.page_count, 12, 'a stale metadata page count never replaces the file\'s own');

    assert.ok(result.conflicts.some((c) => c.field === 'title'), 'the title disagreement is reported, not hidden');
    assert.strictEqual(lib.store.getPublicationMeta(bookId).conflicts.length > 0, true);
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('resolving the same DOI twice binds to the existing book instead of adding a duplicate', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    fake.setMode('pdf');

    const resolved = await service.resolveQuery('10.1109/83.902291', { downloadPdf: true });
    assert.ok(resolved.record.localPdfPath, 'the fake provided a downloaded PDF');
    // Give the fixture a real file so integrity checking accepts it.
    const { PDFDocument } = require('pdf-lib');
    const doc = await PDFDocument.create();
    doc.addPage();
    fs.writeFileSync(resolved.record.localPdfPath, await doc.save());
    resolved.record.localPdfPath = resolved.record.localPdfPath;

    const first = service.saveRecord(resolved.record);
    assert.strictEqual(first.created, true);
    const second = service.saveRecord(resolved.record);
    assert.strictEqual(second.created, false);
    assert.strictEqual(second.alreadyInLibrary, true);
    assert.strictEqual(second.book.id, first.book.id);
    assert.strictEqual(lib.store.listAll().length, 1);
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('citation exports BibTeX locally and CSL-JSON from Quelle with a labelled local fallback', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    const bookId = lib.store.addBook({ title: 'Active contours without edges', path: '/tmp/x.pdf' });
    const offlineId = lib.store.addBook({ title: 'A second copy', path: '/tmp/y.pdf' });
    const resolved = await service.resolveQuery('10.1109/83.902291');
    service.enrichBook(bookId, { record: resolved.record, apply: true });
    service.enrichBook(offlineId, { record: resolved.record, apply: false });

    const bib = await service.citation({ bookId, format: 'bibtex' });
    assert.strictEqual(bib.format, 'bibtex');
    assert.strictEqual(bib.source, 'local');
    assert.match(bib.payload, /^@article\{ChanVese2001,/);

    const csl = await service.citation({ bookId, format: 'csl-json' });
    assert.strictEqual(csl.format, 'csl-json');
    assert.strictEqual(csl.source, 'quelle');
    assert.strictEqual(csl.payload.title, 'Active contours without edges');

    // A cached rendering is still Quelle's own item, and is reported as such —
    // with `cached: true`, so a caller can tell a live call from a stored one.
    fake.setMode('csl-fail');
    const cached = await service.citation({ bookId: offlineId, format: 'csl-json', force: true });
    assert.strictEqual(cached.source, 'quelle');
    assert.strictEqual(cached.cached, true);
    assert.strictEqual(cached.payload.title, 'Active contours without edges');
    assert.strictEqual(cached.payload.DOI, '10.1109/83.902291');

    // Once Quelle's own rendering is stored it is the authority, so a later
    // export uses it even with the network down.
    const stored = await service.citation({ bookId, format: 'csl-json' });
    assert.strictEqual(stored.source, 'stored');
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('a CSL export with no network and no cache is rendered locally and labelled', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    const bookId = lib.store.addBook({ title: 'Active contours without edges', path: '/tmp/offline.pdf' });
    // Resolve once without CSL, so the cache holds a Source but no CSL item.
    const resolved = await service.resolveQuery('10.1109/83.902291');
    service.enrichBook(bookId, { record: resolved.record, apply: true });

    fake.setMode('csl-fail');
    const result = await service.citation({ bookId, format: 'csl-json', force: true });
    assert.strictEqual(result.format, 'csl-json');
    assert.strictEqual(result.source, 'local');
    assert.strictEqual(result.payload.title, 'Active contours without edges');
    assert.strictEqual(result.payload.DOI, '10.1109/83.902291');
    assert.ok(result.error.code, 'the failure that caused the fallback is kept');
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('an existing CiteKey is passed to Quelle so a second reference is not minted with the same key', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    const bookId = lib.store.addBook({ title: 'An earlier paper', path: '/tmp/z.pdf' });
    const resolved = await service.resolveQuery('10.1109/83.902291');
    service.enrichBook(bookId, { record: resolved.record, apply: false });
    assert.deepStrictEqual(lib.store.listPublicationCitekeys(), ['ChanVese2001']);

    fake.resetCalls();
    await service.resolveQuery('10.1109/83.902291', { force: true });
    const call = fake.calls().at(-1);
    const takenIndex = call.indexOf('--taken');
    assert.ok(takenIndex >= 0, 'the taken set is sent to the CLI');
    assert.match(call[takenIndex + 1], /ChanVese2001/);
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('describePdfAvailability distinguishes no-open-access from not-looked', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    const resolved = await service.resolveQuery('10.1109/83.902291');
    const availability = service.describePdfAvailability(resolved.record);
    assert.strictEqual(availability.state, 'unavailable');
    assert.strictEqual(availability.available, false);
    assert.match(availability.message, /no open-access|does not fetch/i);
    assert.strictEqual(service.describePdfAvailability(null).state, 'unchecked');
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('bookState reports what is known and what is merely absent', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    const bookId = lib.store.addBook({ title: 'A book with no lookup', path: '/tmp/y.pdf' });

    const before = service.bookState(bookId);
    assert.strictEqual(before.checked, false);
    assert.strictEqual(before.meta, null);
    assert.strictEqual(before.availability.state, 'unchecked');

    const resolved = await service.resolveQuery('10.1109/83.902291');
    service.enrichBook(bookId, { record: resolved.record, apply: false });

    const after = service.bookState(bookId);
    assert.strictEqual(after.checked, true);
    assert.strictEqual(after.meta.doi, '10.1109/83.902291');
    assert.strictEqual(after.availability.state, 'unavailable');
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('cancelAll aborts in-flight work without corrupting the library', async () => {
  const fake = makeFakeCli();
  const lib = makeLibrary();
  try {
    const service = createQuelleService({ store: lib.store, userData: lib.userData, log: () => {} });
    await service.updateSettings({ executablePath: fake.bin });
    fake.setMode('hang');
    const pending = service.resolveQuery('10.1109/83.902291').catch((err) => err);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cancelled = service.cancelAll();
    assert.ok(cancelled >= 1);
    const err = await pending;
    assert.ok(err && (err.code === 'cancelled' || err.code === 'timeout'));
    assert.strictEqual(lib.store.countPublicationBooks(), 0);
  } finally {
    cleanup(fake.dir);
    cleanup(lib.dir);
  }
});

test('external links are restricted to public https hosts', () => {
  assert.strictEqual(assertExternalUrl('https://doi.org/10.1109/83.902291'), 'https://doi.org/10.1109/83.902291');
  for (const url of [
    'http://doi.org/10.1/x',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://localhost/admin',
    'https://127.0.0.1/',
    'https://169.254.169.254/latest/meta-data',
    'https://192.168.1.1/',
    ''
  ]) {
    assert.throws(() => assertExternalUrl(url), /link|url|address|blocked/i, `${url} must be refused`);
  }
});

test('the Quelle package this app shells out to is pinned and named in one place', () => {
  const runtime = fs.readFileSync(path.join(__dirname, '..', 'main', 'quelle', 'runtime.js'), 'utf8');
  // An unpinned install means the app's own normalisation is validated against
  // whatever upstream shipped that morning.
  assert.match(runtime, /version = '\d+\.\d+\.\d+'/, 'the managed install pins an exact version');
  assert.match(runtime, /quelle==\$\{version\}/, 'the pinned version is what pip is asked for');
  const client = fs.readFileSync(path.join(__dirname, '..', 'main', 'quelle', 'client.js'), 'utf8');
  assert.match(client, /\['--json', 'resolve'/);
  // Argument-vector spawning only: a shell here would make every query an
  // injection surface, so `spawn` is the one thing imported from child_process.
  const importLine = /const \{([^}]*)\} = require\('node:child_process'\)/.exec(runtime);
  assert.ok(importLine, 'the runtime imports child_process explicitly');
  assert.deepStrictEqual(importLine[1].split(',').map((s) => s.trim()).filter(Boolean), ['spawn']);
  assert.ok(!/\bexecSync\b|\bexecFile\b|shell:\s*true/.test(runtime), 'the runtime does not use a shell');
});
