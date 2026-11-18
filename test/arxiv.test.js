// test/arxiv.test.js
//
// The arXiv portal is a network client, a parser, a storage layout and a library
// integration at once. Each of those can be wrong independently, so each is
// tested where it lives: the parser against real captured XML, the client against
// a fake clock and a fake fetch, the service against a real SQLite store in a
// temp directory, and the citation builder against papers that do and do not have
// a DOI (because the failure that matters is printing one that does not exist).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const atom = require('../main/arxiv/atom.js');
const { createArxivClient, ArxivError, buildSearchQuery, buildQueryString, quoteTerm } = require('../main/arxiv/client.js');
const { buildCitation } = require('../main/arxiv/citation.js');
const {
  createArxivService,
  subjectClause,
  groupForCategory,
  slugify,
  assertArxivPdfUrl,
  pdfUrlFor
} = require('../main/arxiv/service.js');
const taxonomy = require('../main/arxiv/categories.json');
const { createStore } = require('../main/store.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'arxiv');
const searchXml = () => fs.readFileSync(path.join(FIXTURES, 'search-atom.xml'), 'utf8');
const idListXml = () => fs.readFileSync(path.join(FIXTURES, 'id-list-atom.xml'), 'utf8');

function tmpDir(prefix = 'flipbook-arxiv-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A deterministic clock: the client's rate limiter must be provable, not timed. */
function fakeClock(start = 1_700_000_000_000) {
  let now = start;
  const sleeps = [];
  return {
    now: () => now,
    wait: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    advance: (ms) => {
      now += ms;
    },
    sleeps
  };
}

/** A fetch that answers from a queue and records every request it saw. */
function fakeFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    const body = typeof next.body === 'function' ? next.body() : next.body;
    const headers = new Map(
      Object.entries(next.headers || { 'content-type': 'application/atom+xml' }).map(([k, v]) => [k.toLowerCase(), v])
    );
    const mapGet = Map.prototype.get.bind(headers);
    const response = {
      ok: next.status == null || (next.status >= 200 && next.status < 300),
      status: next.status || 200,
      headers: { get: (k) => (mapGet(String(k).toLowerCase()) ?? null), forEach: (fn) => headers.forEach(fn) },
      text: async () => body,
      json: async () => JSON.parse(body),
      arrayBuffer: async () => Buffer.from(body)
    };
    if (next.throws) throw Object.assign(new Error(next.throws), { name: 'TypeError' });
    return response;
  };
  impl.calls = calls;
  return impl;
}

// ---------------------------------------------------------------- parsing --

test('arxiv atom: the real search feed parses into entries with the documented fields', () => {
  const feed = atom.parseFeed(searchXml());
  assert.equal(feed.error, null);
  assert.equal(feed.entries.length, 5);
  assert.equal(feed.total, 914254);
  assert.equal(feed.startIndex, 0);
  assert.equal(feed.itemsPerPage, 5);

  const first = feed.entries[0];
  assert.match(first.arxivId, /^\d{4}\.\d{4,5}$/);
  assert.ok(first.title.length > 5, 'title is present');
  assert.ok(first.authors.length >= 1, 'authors are present');
  assert.ok(first.abstract.length > 50, 'abstract is present');
  assert.match(first.primaryCategory, /^[a-z-]+(\.[A-Za-z-]+)?$/);
  assert.match(first.pdfUrl, /^https?:\/\//);
  assert.match(first.absUrl, /^https?:\/\//);
  // The abstract must not contain the raw XML element names that wrap it.
  assert.ok(!first.abstract.includes('<'), 'text was extracted, not sliced');
});

test('arxiv atom: namespaces are resolved from the document, and nested markup is flattened', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <title>Fixture</title>
  <entry>
    <id>http://arxiv.org/abs/2401.00001v2</id>
    <updated>2024-01-02T00:00:00Z</updated>
    <published>2024-01-01T00:00:00Z</published>
    <title>A title with <em>inline</em> markup &amp; an entity</title>
    <summary>
      Line one.
      Line two with <b>bold</b>.
    </summary>
    <author><name>Ada Lovelace</name></author>
    <author><name>Alan Turing</name></author>
    <arxiv:primary_category term="cs.AI"/>
    <category term="cs.AI"/>
    <category term="cs.LG"/>
  </entry>
</feed>`;
  const feed = atom.parseFeed(xml);
  assert.equal(feed.entries.length, 1);
  const entry = feed.entries[0];
  assert.equal(entry.title, 'A title with inline markup & an entity');
  assert.match(entry.abstract, /Line one\.\s+Line two with bold\./);
  assert.equal(entry.version, 2);
  assert.deepEqual(entry.authors, ['Ada Lovelace', 'Alan Turing']);
  assert.equal(entry.primaryCategory, 'cs.AI');
  assert.deepEqual(entry.categories, ['cs.AI', 'cs.LG']);
});

test('arxiv atom: a DOCTYPE is skipped, never expanded (no XXE, no entity bomb)', () => {
  const bomb = `<?xml version="1.0"?>
<!DOCTYPE feed [
  <!ENTITY a "aaaaaaaaaa">
  <!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
  <!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">
]>
<feed xmlns="http://www.w3.org/2005/Atom"><title>&c;</title><entry><id>http://arxiv.org/abs/2401.00002v1</id><title>t</title></entry></feed>`;
  const feed = atom.parseFeed(bomb);
  // Either the document is rejected, or it parses without expanding the entity.
  if (feed.error) {
    assert.ok(/DOCTYPE|entity|parse/i.test(feed.error), `unexpected error: ${feed.error}`);
  } else {
    assert.ok(!String(feed.title || '').includes('aaaa'), 'entities were not expanded');
  }
});

test('arxiv atom: malformed XML is reported, not silently half-parsed', () => {
  assert.throws(() => atom.parseDocument('<feed><entry></feed>'), (err) => {
    assert.ok(err instanceof atom.ParseError);
    return true;
  });
  // A truncated document must be reported, not returned half-filled.
  let reported = null;
  try {
    const feed = atom.parseFeed('<feed><title>x</title>');
    reported = feed.error ? 'error' : 'entries:' + feed.entries.length;
    assert.equal(feed.entries.length, 0, 'a truncated feed yields no entries');
  } catch (err) {
    reported = err instanceof atom.ParseError ? 'threw' : 'wrong-error';
  }
  assert.ok(reported === 'threw' || reported === 'error', `truncated feed handling: ${reported}`);
});

test('arxiv atom: identifiers are split, validated and mildly normalised', () => {
  assert.deepEqual(atom.splitArxivId('1706.03762v7'), { id: '1706.03762', version: 7 });
  assert.deepEqual(atom.splitArxivId('arXiv:1706.03762'), { id: '1706.03762', version: null });
  assert.deepEqual(atom.splitArxivId('hep-th/9901001v2'), { id: 'hep-th/9901001', version: 2 });
  assert.deepEqual(atom.splitArxivId('  2401.00001  '), { id: '2401.00001', version: null });

  assert.ok(atom.isArxivId('1706.03762'));
  assert.ok(atom.isArxivId('1706.03762v3'));
  assert.ok(atom.isArxivId('hep-th/9901001'));
  assert.ok(!atom.isArxivId('not-a-paper'));
  assert.ok(atom.isArxivId('1706.0376'), 'four digits is the pre-2015 form');
  assert.ok(!atom.isArxivId('../../etc/passwd'));
  assert.ok(!atom.isArxivId('1706.03762<script>'));
});

// ----------------------------------------------------------------- client --

test('arxiv client: queries are quoted so multi-word terms are phrases, not ORs', () => {
  assert.equal(quoteTerm('quantum computing'), '"quantum computing"');
  assert.equal(quoteTerm('"already quoted"'), '"already quoted"');
  assert.equal(quoteTerm('  spaced  '), '"spaced"');

  const q = buildSearchQuery({ term: 'quantum error correction', field: 'all' });
  assert.equal(q, 'all:"quantum error correction"');

  const multi = buildSearchQuery({
    term: 'attention',
    field: 'title',
    author: 'Vaswani',
    categories: ['cs.CL'],
    dateFrom: '2017-01-01',
    dateTo: '2018-12-31'
  });
  assert.match(multi, /ti:"attention"/);
  assert.match(multi, /au:"Vaswani"/);
  assert.match(multi, /cat:cs\.CL/);
  assert.match(multi, /submittedDate:\[/);
  assert.ok(multi.split(' AND ').length >= 4, 'clauses are AND-joined');
});

test('arxiv client: the query string caps page size and refuses unknown sort keys', () => {
  const over = buildQueryString({ search_query: 'all:x', max_results: 99999, sortBy: 'evil', start: -5 });
  assert.equal(over.max, 2000, 'the page size is capped in the built request');
  const params = new URL(over.url).searchParams;
  assert.equal(params.get('max_results'), '2000');
  assert.equal(params.get('start'), '0');
  assert.ok(['relevance', 'lastUpdatedDate', 'submittedDate'].includes(params.get('sortBy')));

  const small = new URL(buildQueryString({ search_query: 'all:x', max_results: 25 }, { sortBy: 'submittedDate' }).url).searchParams;
  assert.equal(small.get('max_results'), '25');
  assert.equal(small.get('sortBy'), 'submittedDate');
});

test('arxiv client: requests are serialised at one per three seconds, and no faster', async () => {
  const clock = fakeClock();
  const doFetch = fakeFetch([{ body: searchXml() }]);
  const client = createArxivClient({ now: clock.now, wait: clock.wait, fetchImpl: doFetch });

  await client.search({ search_query: 'all:one' });
  await client.search({ search_query: 'all:two' });
  await client.search({ search_query: 'all:three' });

  assert.equal(doFetch.calls.length, 3, 'three distinct queries, three requests');
  const gaps = clock.sleeps.filter((ms) => ms > 0);
  assert.ok(gaps.length >= 2, 'the client waited between consecutive requests');
  for (const gap of gaps) {
    assert.ok(gap >= 2500, `a gap of ${gap}ms is too short for a 3s limit`);
  }
});

test('arxiv client: an identical request in flight is joined, not duplicated', async () => {
  const clock = fakeClock();
  const doFetch = fakeFetch([{ body: searchXml() }]);
  const client = createArxivClient({ now: clock.now, wait: clock.wait, fetchImpl: doFetch });

  const [a, b] = await Promise.all([
    client.search({ search_query: 'all:same' }),
    client.search({ search_query: 'all:same' })
  ]);
  assert.equal(doFetch.calls.length, 1, 'the second caller joined the first request');
  assert.equal(a.entries.length, b.entries.length);
});

test('arxiv client: a repeat query is served from cache within its TTL', async () => {
  const clock = fakeClock();
  const doFetch = fakeFetch([{ body: searchXml() }]);
  const client = createArxivClient({ now: clock.now, wait: clock.wait, fetchImpl: doFetch });

  const first = await client.search({ search_query: 'all:cached' });
  clock.advance(2000);
  const second = await client.search({ search_query: 'all:cached' });

  assert.equal(doFetch.calls.length, 1, 'the second read never touched the network');
  assert.equal(second.cached, true);
  assert.equal(first.entries[0].arxivId, second.entries[0].arxivId);

  // Past the TTL it is fetched again, because arXiv metadata does change.
  clock.advance(11 * 60 * 1000);
  await client.search({ search_query: 'all:cached' });
  assert.equal(doFetch.calls.length, 2);
});

test('arxiv client: a 503 is retried with growing backoff, and then succeeds', async () => {
  const clock = fakeClock();
  const doFetch = fakeFetch([
    { status: 503, body: 'busy' },
    { status: 503, body: 'busy' },
    { body: searchXml() }
  ]);
  const client = createArxivClient({ now: clock.now, wait: clock.wait, fetchImpl: doFetch, maxAttempts: 4 });

  const result = await client.search({ search_query: 'all:retry' });
  assert.equal(result.entries.length, 5);
  assert.equal(doFetch.calls.length, 3);
  const backoffs = clock.sleeps.filter((ms) => ms >= 500);
  assert.ok(backoffs.length >= 2, 'two retries waited');
  assert.ok(backoffs[1] >= backoffs[0], 'backoff did not shrink');
});

test('arxiv client: Retry-After on a 429 is honoured instead of hammered', async () => {
  const clock = fakeClock();
  const doFetch = fakeFetch([
    { status: 429, headers: { 'content-type': 'text/plain', 'retry-after': '7' }, body: 'slow down' },
    { body: searchXml() }
  ]);
  const client = createArxivClient({ now: clock.now, wait: clock.wait, fetchImpl: doFetch });

  const result = await client.search({ search_query: 'all:limited' });
  assert.equal(result.entries.length, 5);
  assert.ok(clock.sleeps.some((ms) => ms >= 7000), 'the client waited for Retry-After');
});

test('arxiv client: a 404 is a real answer, not something to retry', async () => {
  const clock = fakeClock();
  const doFetch = fakeFetch([{ status: 404, body: 'no such paper' }]);
  const client = createArxivClient({ now: clock.now, wait: clock.wait, fetchImpl: doFetch });

  await assert.rejects(
    () => client.getPaper('9999.99999'),
    (err) => err instanceof ArxivError && err.code === 'http' && err.status === 404
  );
  assert.equal(doFetch.calls.length, 1, 'no retry cycle for a definitive answer');
});

test('arxiv client: an HTML error page is reported as a parse failure, never as results', async () => {
  const clock = fakeClock();
  const doFetch = fakeFetch([
    { headers: { 'content-type': 'text/html' }, body: '<html><body>Service unavailable</body></html>' }
  ]);
  const client = createArxivClient({ now: clock.now, wait: clock.wait, fetchImpl: doFetch });

  await assert.rejects(
    () => client.search({ search_query: 'all:x' }),
    (err) => err instanceof ArxivError && (err.code === 'parse' || err.code === 'http')
  );
});

test('arxiv client: id_list fetches one paper, and getPapers batches identifiers', async () => {
  const clock = fakeClock();
  const doFetch = fakeFetch([{ body: idListXml() }]);
  const client = createArxivClient({ now: clock.now, wait: clock.wait, fetchImpl: doFetch });

  const single = await client.getPaper('1706.03762');
  assert.equal(single.paper.arxivId, '1706.03762');
  assert.equal(single.paper.title, 'Attention Is All You Need');
  assert.equal(single.paper.authors.length, 8);
  assert.ok(doFetch.calls[0].url.includes('id_list=1706.03762'), 'id_list is used, not a query');

  const batch = await client.getPapers(['1706.03762', '2401.00001']);
  assert.equal(batch.papers.length >= 1, true);
  const lastUrl = decodeURIComponent(doFetch.calls[doFetch.calls.length - 1].url);
  assert.ok(lastUrl.includes('1706.03762') && lastUrl.includes('2401.00001'), 'both ids went in one request');
});

// -------------------------------------------------------------- citations --

const CITATION_PAPER = {
  arxivId: '1706.03762',
  version: 7,
  title: 'Attention Is All You Need',
  author: 'Ashish Vaswani, Noam Shazeer, Niki Parmar',
  published: '2017-06-12T17:57:34Z',
  updated: '2023-08-02T00:41:15Z',
  primaryCategory: 'cs.CL',
  categories: ['cs.CL', 'cs.LG'],
  absUrl: 'https://arxiv.org/abs/1706.03762'
};

test('arxiv citation: BibTeX is well formed, single-note, and carries the arXiv identity', () => {
  const cite = buildCitation(CITATION_PAPER, 'bibtex');
  assert.match(cite.text, /^@misc\{[a-z0-9]+,\n/);
  assert.match(cite.text, /author\s+= \{Vaswani, Ashish and Shazeer, Noam and Parmar, Niki\}/);
  assert.match(cite.text, /eprint\s+= \{1706\.03762\}/);
  assert.match(cite.text, /primaryClass\s+= \{cs\.CL\}/);
  // A second `note` field would be silently dropped by BibTeX and is invalid.
  const noteFields = cite.text.match(/^\s*note\s*=/gm) || [];
  assert.equal(noteFields.length, 1);
  assert.equal(cite.hasDoi, false);
  assert.equal(cite.doi, null);
});

test('arxiv citation: no format invents a DOI or a journal that arXiv did not publish', () => {
  for (const format of ['bibtex', 'apa', 'mla', 'text', 'ris', 'csl']) {
    const cite = buildCitation(CITATION_PAPER, format);
    assert.equal(cite.hasDoi, false, `${format} claims a DOI`);
    assert.equal(cite.hasJournalRef, false, `${format} claims a journal reference`);
    assert.equal(cite.venue, 'arXiv preprint', `${format} invents a venue`);
    assert.ok(!/doi:/i.test(cite.text), `${format} printed a doi field`);
  }

  const withDoi = buildCitation(
    {
      arxivId: 'hep-th/9901001',
      title: 'A Venued Paper',
      author: 'Jane Q. Doe',
      primaryCategory: 'hep-th',
      doi: '10.1103/PhysRevD.60.1',
      journalRef: 'Phys. Rev. D 60, 1'
    },
    'bibtex'
  );
  assert.equal(withDoi.hasDoi, true);
  assert.match(withDoi.text, /doi\s+= \{10\.1103\/PhysRevD\.60\.1\}/);
  assert.match(withDoi.text, /^@article/);
});

// --------------------------------------------------------------- taxonomy --

test('arxiv categories: the shipped taxonomy is arXiv’s, complete and structural', () => {
  assert.ok(Array.isArray(taxonomy.groups) && taxonomy.groups.length >= 8);
  const categories = [];
  for (const group of taxonomy.groups) {
    assert.ok(group.id && group.name, 'every group is named');
    for (const archive of group.archives) {
      assert.match(archive.id, /^[a-z-]+$/);
      if (archive.self) categories.push(archive.id);
      for (const cat of archive.categories) {
        assert.match(cat.id, /^[a-z-]+(\.[A-Za-z-]+)?$/);
        categories.push(cat.id);
      }
    }
  }
  assert.equal(new Set(categories).size, categories.length, 'no duplicate category ids');
  assert.ok(categories.length >= 150, `expected the full taxonomy, saw ${categories.length}`);
  // Spot checks against arXiv's published list.
  for (const id of ['cs.CL', 'cs.LG', 'math.NT', 'quant-ph', 'stat.ML', 'econ.EM']) {
    assert.ok(categories.includes(id), `${id} missing from the taxonomy`);
  }
});

// ---------------------------------------------------------------- service --

function makeService({ fetchImpl = null, userData = null } = {}) {
  const dir = userData || tmpDir();
  const store = createStore(path.join(dir, 'flipbook.db'));
  const clock = fakeClock();
  const service = createArxivService({
    store,
    userData: dir,
    fetchImpl: fetchImpl || fakeFetch([{ body: idListXml() }]),
    now: clock.now,
    client: createArxivClient({
      store,
      now: clock.now,
      wait: clock.wait,
      fetchImpl: fetchImpl || fakeFetch([{ body: idListXml() }])
    })
  });
  return { service, store, dir, clock };
}

const PAPER = atom.parseFeed(idListXml()).entries[0];

test('arxiv service: saving a paper creates one library book plus its metadata', () => {
  const { service, store } = makeService();

  const first = service.savePaper(PAPER);
  assert.equal(first.created, true);
  const book = first.book;
  assert.equal(book.remote_provider, 'arxiv');
  assert.equal(book.source, 'remote');
  assert.equal(book.origin, 'remote');
  assert.equal(book.remote_id, '1706.03762');
  assert.match(book.remote_url, /^https:\/\/arxiv\.org\/pdf\/1706\.03762v7$/);

  const meta = store.getPaperMeta(book.id);
  assert.equal(meta.arxivId, '1706.03762');
  assert.equal(meta.version, 7);
  assert.equal(meta.primaryCategory, 'cs.CL');
  assert.ok(meta.abstract.length > 50);

  // Saving the same paper twice must not make a second row: arXiv ids are
  // identities, and a duplicate would split the reading progress in two.
  const again = service.savePaper(PAPER);
  assert.equal(again.created, false);
  assert.equal(again.book.id, book.id);
  assert.equal(store.listPaperBooks({}).length, 1);
});

test('arxiv service: saved papers are queried through the library, with status filters', () => {
  const { service, store } = makeService();
  const book = service.savePaper(PAPER).book;

  const all = service.savedList({});
  assert.equal(all.total, 1);
  assert.equal(all.counts.all, 1);
  assert.equal(all.books[0].paper.arxivId, '1706.03762');

  assert.equal(service.savedList({ status: 'online' }).total, 1);
  assert.equal(service.savedList({ status: 'downloaded' }).total, 0);

  store.updateBook(book.id, { offlineCopyPath: '/tmp/x.pdf', offlineCopyBytes: 10, offlineState: 'complete' });
  assert.equal(service.savedList({ status: 'downloaded' }).total, 1);
  assert.equal(service.savedList({ status: 'online' }).total, 0);

  assert.equal(service.savedList({ query: 'ATTENTION' }).total, 1, 'search is case-insensitive');
  assert.equal(service.savedList({ query: 'nothing-matches-this' }).total, 0);
});

test('arxiv service: the download path is derived from the category, and slashes never leak into it', () => {
  const dir = tmpDir();
  const group = groupForCategory('hep-th');
  assert.equal(group.id, 'physics');
  assert.equal(groupForCategory('cs.CL').id, 'cs');
  assert.equal(groupForCategory('stat.ML').id, 'stat');
  assert.equal(groupForCategory('unknown.XX').id, 'other');

  assert.equal(slugify('Attention Is All You Need!'), 'attention-is-all-you-need');
  assert.equal(slugify('../../etc/passwd'), 'etc-passwd');

  const { service } = makeService({ userData: dir });
  const target = service.targetPathFor({
    arxivId: 'hep-th/9901001',
    title: 'A/B: test? *paper*',
    primaryCategory: 'hep-th'
  });
  assert.ok(target.file.startsWith(dir), 'the file lands under the configured directory');
  assert.ok(target.file.includes(path.join('Research', 'arXiv')) || target.file.includes('arXiv'), 'research layout');
  assert.ok(!target.file.includes('/hep-th/'), 'the identifier does not create a directory');
  assert.ok(target.file.endsWith('.pdf'));
  assert.equal(path.dirname(target.file), target.dir);
});

test('arxiv service: a PDF URL off arXiv is refused before any request is made', () => {
  assert.equal(assertArxivPdfUrl('https://arxiv.org/pdf/1706.03762v7'), 'https://arxiv.org/pdf/1706.03762v7');
  for (const bad of [
    'http://arxiv.org/pdf/1706.03762',
    'https://evil.example.com/x.pdf',
    'https://arxiv.org.evil.example.com/x.pdf',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://export.arxiv.org.evil/x'
  ]) {
    assert.throws(() => assertArxivPdfUrl(bad), (err) => err instanceof ArxivError && err.code === 'invalid', `accepted ${bad}`);
  }
  assert.equal(pdfUrlFor({ arxivId: '1706.03762', version: 7 }), 'https://arxiv.org/pdf/1706.03762v7');
});

test('arxiv service: a download writes a validated PDF and marks the book readable offline', async () => {
  const pdfBytes = Buffer.concat([
    Buffer.from('%PDF-1.4\n%âãÏÓ\n'),
    Buffer.alloc(2048, 0x20),
    Buffer.from('\ntrailer\n%%EOF\n')
  ]);
  const userData = tmpDir();
  const fetchImpl = fakeFetch([
    { headers: { 'content-type': 'application/pdf', 'content-length': String(pdfBytes.length) }, body: pdfBytes }
  ]);
  const { service, store } = makeService({ fetchImpl, userData });
  const book = service.savePaper(PAPER).book;

  const progress = [];
  const svc = createArxivService({
    store,
    userData,
    fetchImpl,
    client: service.client,
    onProgress: (p) => progress.push(p)
  });

  const result = await svc.downloadPaper(book.id);
  assert.equal(result.downloaded, true);
  assert.ok(fs.existsSync(result.path), 'the file exists on disk');
  const head = fs.readFileSync(result.path).subarray(0, 5).toString();
  assert.equal(head, '%PDF-');

  const row = store.getBook(book.id);
  assert.equal(row.offline_state, 'complete');
  assert.equal(row.offline_copy_path, result.path);
  assert.equal(row.offline_copy_bytes, pdfBytes.length);
  assert.ok(progress.some((p) => p.phase === 'download'));
  assert.ok(progress.some((p) => p.phase === 'done'));

  // A second download is a no-op: the bytes are already there and valid.
  const again = await svc.downloadPaper(book.id);
  assert.equal(again.reused, true);
});

test('arxiv service: a body that is not a PDF is rejected and leaves no half-file behind', async () => {
  const userData = tmpDir();
  const fetchImpl = fakeFetch([
    { headers: { 'content-type': 'text/html' }, body: '<html>captcha</html>' }
  ]);
  const { service, store } = makeService({ fetchImpl, userData });
  const book = service.savePaper(PAPER).book;

  await assert.rejects(() => service.downloadPaper(book.id), (err) => err instanceof ArxivError);

  const row = store.getBook(book.id);
  assert.notEqual(row.offline_state, 'complete');
  assert.equal(row.offline_copy_path, null);
  const leftovers = fs.readdirSync(userData, { recursive: true }).filter((f) => String(f).endsWith('.part'));
  assert.equal(leftovers.length, 0, 'a failed download leaves no .part file');
});

test('arxiv service: a newer version is detected and adopted without touching the file silently', async () => {
  const newer = idListXml().replace('<id>http://arxiv.org/abs/1706.03762v7</id>', '<id>http://arxiv.org/abs/1706.03762v9</id>');
  const userData = tmpDir();
  const store = createStore(path.join(userData, 'flipbook.db'));
  const clock = fakeClock();
  const fetchImpl = fakeFetch([{ body: newer }]);
  const service = createArxivService({
    store,
    userData,
    fetchImpl,
    now: clock.now,
    client: createArxivClient({ store, now: clock.now, wait: clock.wait, fetchImpl })
  });

  const book = service.savePaper(PAPER).book;
  const checked = await service.checkUpdates();
  assert.equal(checked.checked, 1);
  assert.equal(checked.updates.length, 1);
  assert.equal(checked.updates[0].fromVersion, 7);
  assert.equal(checked.updates[0].toVersion, 9);

  // Adopting metadata must not download anything.
  const before = fetchImpl.calls.length;
  const applied = await service.applyUpdate('1706.03762', { download: false });
  assert.equal(applied.version, 9);
  assert.equal(fetchImpl.calls.length, before + 1, 'one metadata request, no PDF request');
  assert.equal(store.getPaperMeta(book.id).version, 9);
});

test('arxiv service: a citation can be built from the library alone, with no network', () => {
  const { service } = makeService();
  const book = service.savePaper(PAPER).book;
  const cite = service.citation({ bookId: book.id, format: 'apa' });
  assert.match(cite.text, /Vaswani/);
  assert.match(cite.text, /2017/);
  assert.equal(cite.hasDoi, false);
  assert.match(cite.arxivId, /1706\.03762/);

  assert.throws(() => service.citation({ bookId: 99999 }), (err) => err instanceof ArxivError);
});

test('arxiv service: the overview and status calls describe real state, including the endpoint', () => {
  const { service, store } = makeService();
  const overview = service.overview({});
  assert.ok(overview.categories.groups.length >= 8);
  assert.equal(overview.savedCounts.all, 0);
  assert.ok(overview.settings.downloadDir);

  const status = service.status();
  assert.equal(status.authenticated, false);
  assert.match(status.endpoint, /export\.arxiv\.org/);
  assert.match(status.attribution, /Thank you to arXiv/);
  assert.equal(status.saved, 0);
  void store;
});

test('arxiv service: a paper that is not saved yet can still be cited', () => {
  const { service } = makeService();
  // The reader is looking at a paper and presses "Copy citation" before saving
  // it. Everything a citation needs is already on screen.
  const cite = service.citation({
    paper: {
      arxivId: '1706.03762',
      version: 7,
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      published: '2017-06-12T17:57:34Z',
      updated: '2023-08-02T00:41:15Z',
      primaryCategory: 'cs.CL',
      categories: ['cs.CL', 'cs.LG'],
      absUrl: 'https://arxiv.org/abs/1706.03762'
    },
    format: 'bibtex'
  });
  assert.equal(cite.format, 'bibtex');
  assert.match(cite.text, /Attention Is All You Need/);
  assert.match(cite.text, /1706\.03762/);
  assert.match(cite.text, /v7/);
  assert.equal(cite.hasDoi, false, 'no DOI is invented for an unsaved paper');

  const apa = service.citation({
    paper: { arxivId: '1706.03762', version: 7, title: 'Attention Is All You Need', authors: ['Ashish Vaswani'] },
    format: 'apa'
  });
  assert.match(apa.text, /Vaswani/);

  // A garbage id is refused rather than turned into a citation with no id.
  assert.throws(
    () => service.citation({ paper: { arxivId: 'not an id!', title: 'x' } }),
    (err) => err instanceof ArxivError
  );
});

// ------------------------------------------------- popular / subject expansion --

/**
 * arXiv's taxonomy mixes two node kinds: a category (`cs.LG`) and an archive
 * (`cs`) that holds several categories. `cat:cs` matches nothing, so a subject
 * picker built from archives returned an empty page for Astrophysics, Economics,
 * Quantitative Finance and Statistics. These tests pin the expansion down.
 */
test('arxiv subjects: an archive expands to the OR of its categories', () => {
  const astro = subjectClause('astro-ph');
  assert.match(astro, /^\(cat:astro-ph\./);
  assert.match(astro, /cat:astro-ph\.CO/);
  assert.match(astro, / OR /);

  const econ = subjectClause('econ');
  assert.match(econ, /^\(cat:econ\./);
  assert.match(econ, /cat:econ\.EM/);

  const cs = subjectClause('cs');
  assert.match(cs, /cat:cs\.AI/);
  assert.ok(cs.split(' OR ').length >= 30, 'all 40 cs categories are covered');
});

test('arxiv subjects: a real category is used as-is, never expanded', () => {
  for (const id of ['cs.LG', 'hep-th', 'quant-ph', 'stat.ML', 'astro-ph.CO', 'gr-qc']) {
    assert.equal(subjectClause(id), `cat:${id}`);
  }
  // An archive with no subcategories is itself the category.
  assert.equal(subjectClause('hep-th'), 'cat:hep-th');
  // Nothing in, nothing out — the caller builds the all-of-arXiv query.
  assert.equal(subjectClause(''), '');
});

test('arxiv popular: every subject the picker offers returns a query arXiv can answer', () => {
  const taxonomy = require('../main/arxiv/categories.json');
  const archives = taxonomy.groups.flatMap((g) => g.archives.map((a) => a.id));
  let archivesSeen = 0;
  for (const id of archives) {
    const clause = subjectClause(id);
    assert.ok(/^\(?cat:/.test(clause), `${id} produced no clause: ${clause}`);
    if (clause.startsWith('(cat:')) {
      archivesSeen += 1;
      // Every expanded term must be a category the taxonomy knows.
      for (const term of clause.replace(/[()]/g, '').split(' OR ')) {
        const category = term.slice(4);
        assert.ok(taxonomy.groups.some((g) => g.archives.some((a) => a.categories.some((c) => c.id === category))), `${category} is not a taxonomy category`);
      }
    }
  }
  assert.ok(archivesSeen >= 10, `expected the archive-wide subjects to be expanded, saw ${archivesSeen}`);
});

test('arxiv popular: the request carries the date window and the expanded subject', async () => {
  const doFetch = fakeFetch([{ body: searchXml() }]);
  const { service } = makeService({ fetchImpl: doFetch });

  const result = await service.popular({ subject: 'astro-ph', days: 120, maxResults: 10 });
  assert.equal(doFetch.calls.length, 1);

  const url = new URL(doFetch.calls[0].url);
  const query = url.searchParams.get('search_query');
  assert.match(query, /^submittedDate:\[\d{12} TO 299912312359\] AND \(cat:astro-ph\./);
  assert.ok(!/(^|[ (])cat:astro-ph($|[ )])/.test(query), 'the bare archive id is never sent');
  assert.equal(url.searchParams.get('sortBy'), 'relevance');
  assert.equal(url.searchParams.get('max_results'), '10');
  assert.equal(result.windowDays, 120);
  assert.ok(result.categories >= 6, `astro-ph covers ${result.categories} categories`);

  // With no subject, the window alone is the query.
  const all = await service.popular({ subject: '', days: 30 });
  const allUrl = new URL(doFetch.calls[1].url);
  assert.match(allUrl.searchParams.get('search_query'), /^submittedDate:\[\d{12} TO 299912312359\]$/);
  assert.equal(all.categories, 0);
});

test('arxiv latest: an archive subject is expanded there too', async () => {
  const doFetch = fakeFetch([{ body: searchXml() }]);
  const { service } = makeService({ fetchImpl: doFetch });
  await service.latest({ categories: ['econ'], maxResults: 5 });
  const query = new URL(doFetch.calls[0].url).searchParams.get('search_query');
  assert.match(query, /^cat:econ\.| OR /);
  assert.ok(!query.split(' OR ').includes('cat:econ'), 'the bare archive id is never sent');
});
