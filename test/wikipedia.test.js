// test/wikipedia.test.js
//
// The Wikipedia source, without the network. Every call takes an injected
// fetch, so these tests assert what the module does with an answer — the shape
// it returns, the senttee it refuses with, the PDF it writes — rather than what
// wikipedia.org happens to say today.
//
// Run headless:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test test/wikipedia.test.js
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const { createWikipedia, safeTitle } = require('../main/wikipedia');
const { WikiError } = require('../main/wikipedia/client');
const { headingOf, formatDate } = require('../main/wikipedia/pdf');

const CAT_TEXT = [
  'The cat (Felis catus) is a small domesticated carnivorous mammal.',
  '',
  '== Etymology and naming ==',
  'The origin of the English word cat is thought to be the Late Latin word cattus.',
  '',
  '== Taxonomy ==',
  'The scientific name Felis catus was proposed by Carl Linnaeus in 1758.'
].join('\n');

/** A fetch stub that answers with one canned JSON body and records the URL. */
function stubFetch(body, { ok = true, status = 200 } = {}) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    return {
      ok,
      status,
      json: async () => body
    };
  };
  impl.calls = calls;
  return impl;
}

const SEARCH_BODY = {
  query: {
    pages: [
      { pageid: 2, ns: 0, title: 'Timeline of quantum computing', index: 2, extract: 'A timeline.', thumbnail: { source: 'http://upload.wikimedia.org/x.jpg' } },
      { pageid: 1, ns: 0, title: 'Quantum computing', index: 1, extract: 'A computer that uses quantum states.', wordcount: 13777, fullurl: 'https://en.wikipedia.org/wiki/Quantum_computing', thumbnail: { source: 'https://upload.wikimedia.org/x.jpg' }, categories: [{ title: 'Category:Quantum computing' }, { title: 'Category:Physics' }] }
    ]
  }
};

const ARTICLE_BODY = {
  query: {
    pages: [{
      pageid: 6678,
      ns: 0,
      title: 'Cat',
      fullurl: 'https://en.wikipedia.org/wiki/Cat',
      extract: CAT_TEXT
    }]
  }
};

test('a one-character query is refused before any request is made', async () => {
  const fetchImpl = stubFetch(SEARCH_BODY);
  const wiki = createWikipedia({ fetchImpl });
  await assert.rejects(() => wiki.search('q'), (err) => {
    assert.ok(err instanceof WikiError);
    assert.strictEqual(err.code, 'invalid');
    assert.match(err.message, /at least two characters/);
    return true;
  });
  assert.strictEqual(fetchImpl.calls.length, 0, 'refused requests must not reach the network');
});

test('search orders by rank, upgrades thumbnails to https and never returns a bare URL key', async () => {
  const fetchImpl = stubFetch(SEARCH_BODY);
  const wiki = createWikipedia({ fetchImpl });
  const found = await wiki.search('quantum computing', { limit: 5 });

  assert.strictEqual(found.query, 'quantum computing');
  assert.strictEqual(found.lang, 'en');
  assert.deepStrictEqual(found.results.map((r) => r.title), ['Quantum computing', 'Timeline of quantum computing']);
  const first = found.results[0];
  assert.strictEqual(first.pageid, 1);
  assert.strictEqual(first.wordcount, 13777);
  assert.strictEqual(first.url, 'https://en.wikipedia.org/wiki/Quantum_computing');
  assert.strictEqual(first.thumbnail, 'https://upload.wikimedia.org/x.jpg');
  assert.deepStrictEqual(first.categories, ['Quantum computing', 'Physics']);
  // The second row has no fullurl, so a canonical address is built from the title.
  assert.strictEqual(found.results[1].url, 'https://en.wikipedia.org/wiki/Timeline_of_quantum_computing');
  assert.strictEqual(found.results[1].thumbnail, 'https://upload.wikimedia.org/x.jpg');

  const called = new URL(fetchImpl.calls[0]);
  assert.strictEqual(called.host, 'en.wikipedia.org');
  assert.strictEqual(called.searchParams.get('generator'), 'search');
  assert.strictEqual(called.searchParams.get('gsrlimit'), '5');
  assert.match(called.searchParams.get('prop'), /categories/);
  assert.strictEqual(called.searchParams.get('cllimit'), '5');
  assert.strictEqual(called.searchParams.get('format'), 'json');
});

test('a missing article is a sentence, not an empty result', async () => {
  const wiki = createWikipedia({ fetchImpl: stubFetch({ query: { pages: [{ title: 'Nope', missing: true }] } }) });
  await assert.rejects(() => wiki.article('Nope'), (err) => {
    assert.strictEqual(err.code, 'notfound');
    assert.match(err.message, /no article called/);
    return true;
  });
});

test('a network failure is reported as a sentence with a code', async () => {
  const wiki = createWikipedia({
    fetchImpl: async () => { throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); }
  });
  await assert.rejects(() => wiki.search('cats'), (err) => {
    assert.strictEqual(err.code, 'network');
    assert.match(err.message, /could not be reached/);
    return true;
  });
});

test('the language becomes a hostname only, never a URL', async () => {
  const fetchImpl = stubFetch(SEARCH_BODY);
  const wiki = createWikipedia({ fetchImpl });
  await wiki.search('chats', { lang: 'https://evil.example/x' });
  assert.strictEqual(new URL(fetchImpl.calls[0]).host, 'en.wikipedia.org');
  await wiki.search('chats', { lang: 'fr' });
  assert.strictEqual(new URL(fetchImpl.calls[1]).host, 'fr.wikipedia.org');
});

test('an article renders to a real multi-page PDF in a private temp directory', async () => {
  const wiki = createWikipedia({ fetchImpl: stubFetch(ARTICLE_BODY), now: () => new Date('2026-11-24T10:00:00Z') });
  const doc = await wiki.article('Cat');
  assert.strictEqual(doc.title, 'Cat');
  assert.strictEqual(doc.text, CAT_TEXT);

  const out = await wiki.render(doc);
  const bytes = await fsp.readFile(out.filePath);
  assert.strictEqual(bytes.subarray(0, 5).toString(), '%PDF-', 'the file must start with a PDF header');
  assert.ok(out.bytes > 1000);
  assert.ok(out.filePath.includes('flipbook-wikipedia-'), 'the render goes to its own temp directory');
  assert.strictEqual(path.basename(out.filePath), 'Cat.pdf');

  const { PDFDocument } = require('pdf-lib');
  const parsed = await PDFDocument.load(bytes);
  assert.strictEqual(parsed.getPageCount(), 1, 'a short article stays one page');
  assert.strictEqual(parsed.getTitle(), 'Cat');

  await out.cleanup();
  await assert.rejects(() => fsp.access(path.dirname(out.filePath)), 'cleanup removes the scratch directory');
});

test('a long article paginates and keeps its sections', async () => {
  const longText = Array.from({ length: 400 }, (_, i) => `Paragraph ${i + 1}. ${'The cat is a small domesticated carnivorous mammal. '.repeat(4)}`).join('\n');
  const body = { query: { pages: [{ pageid: 1, title: 'Long cat', fullurl: 'https://en.wikipedia.org/wiki/Cat', extract: `Lead.\n\n== Section ==\n${longText}` }] } };
  const wiki = createWikipedia({ fetchImpl: stubFetch(body) });
  const doc = await wiki.article('Cat');
  const out = await wiki.render(doc);
  const { PDFDocument } = require('pdf-lib');
  const parsed = await PDFDocument.load(fs.readFileSync(out.filePath));
  assert.ok(parsed.getPageCount() >= 5, `expected several pages, got ${parsed.getPageCount()}`);
  await out.cleanup();
});

test('rendering refuses an empty document instead of writing an empty page', async () => {
  const wiki = createWikipedia({ fetchImpl: stubFetch(ARTICLE_BODY) });
  await assert.rejects(() => wiki.render({ title: 'Cat', text: '' }), (err) => {
    assert.strictEqual(err.code, 'invalid');
    return true;
  });
});

test('a title cannot escape the temp directory', () => {
  assert.strictEqual(safeTitle('../../etc/passwd'), 'etc passwd');
  assert.strictEqual(safeTitle('a/b:c*d'), 'a b c d');
  assert.strictEqual(safeTitle('   '), 'Wikipedia article');
  assert.strictEqual(safeTitle('Cat.'), 'Cat');
  assert.ok(safeTitle('x'.repeat(400)).length <= 120);
});

test('section markers are read as headings and nothing else is', () => {
  assert.deepStrictEqual(headingOf('== Etymology =='), { level: 2, text: 'Etymology' });
  assert.deepStrictEqual(headingOf('=== Taxonomy ==='), { level: 3, text: 'Taxonomy' });
  assert.strictEqual(headingOf('The == is not a heading'), null);
  assert.strictEqual(headingOf('==unbalanced'), null);
  assert.strictEqual(formatDate(new Date('2026-11-24T00:00:00Z')), '24 November 2026');
});
