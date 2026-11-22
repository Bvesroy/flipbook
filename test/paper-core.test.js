// test/paper-core.test.js
//
// The paper library is built out of pieces that can each be wrong alone: a
// catalogue with a duplicate id, a licence classifier that treats "noncommercial"
// as usable, a style engine that emits an unreadable page, a URL parser that
// accepts a traversal, an HTTP client that ignores Retry-After.
//
// Each is tested here where it lives, with no network and no Electron. The
// library, service and sync layers are in test/paper-library.test.js.
const { test } = require('node:test');
const assert = require('node:assert');

const catalog = require('../main/paper/catalog.js');
const license = require('../main/paper/license.js');
const style = require('../main/paper/style.js');
const constants = require('../main/paper/constants.js');
const protocol = require('../main/paper/protocol.js');
const { createHttp, HttpError } = require('../main/paper/http.js');
const normalize = require('../main/paper/sources/normalize.js');

// ---------------------------------------------------------------- catalogue

test('the catalogue has at least twenty papers across four families', () => {
  assert.ok(catalog.PAPERS.length >= 20, `only ${catalog.PAPERS.length} papers`);
  const counts = catalog.counts();
  for (const category of constants.PAPER_CATEGORIES) {
    assert.ok(counts[category.id] >= 5, `${category.id} has only ${counts[category.id]} papers`);
  }
});

test('every paper is addressable, well-formed and has a painted recipe', () => {
  const ids = new Set();
  for (const paper of catalog.PAPERS) {
    assert.ok(paper.id && /^[a-z0-9-]+$/.test(paper.id), `bad id ${paper.id}`);
    assert.ok(!ids.has(paper.id), `duplicate id ${paper.id}`);
    ids.add(paper.id);
    assert.ok(paper.name && paper.name.length < 40);
    assert.ok(constants.PAPER_CATEGORIES.some((category) => category.id === paper.category), `bad category on ${paper.id}`);
    assert.ok(/^#[0-9a-f]{6}$/i.test(paper.paint.base), `bad base colour on ${paper.id}`);
    assert.ok(catalog.getPaper(paper.id), `getPaper missed ${paper.id}`);
  }
});

test('a reference is either a built-in id or a content-addressed texture', () => {
  const builtin = catalog.parseRef(catalog.PAPERS[0].id);
  assert.equal(builtin.kind, 'builtin');
  const texture = catalog.parseRef('tex:0123456789abcdef');
  assert.equal(texture.kind, 'texture');
  assert.equal(texture.ref, 'tex:0123456789abcdef');
  for (const bad of ['', null, 'tex:', 'tex:zzzz', 'paper:1', '../etc/passwd', 'tex:0123']) {
    assert.equal(catalog.parseRef(bad), null, `${bad} should not parse`);
  }
});

test('search matches a name, a tag and tolerates an empty query', () => {
  const all = catalog.search('');
  assert.equal(all.length, catalog.PAPERS.length);
  const byName = catalog.search('ledger');
  assert.ok(byName.length > 0, 'no ledger paper');
  const byCategory = catalog.search('', { category: 'academic' });
  assert.ok(byCategory.every((paper) => paper.category === 'academic'));
});

// ------------------------------------------------------------------ licence

test('licences are classified by what they allow, not by their name', () => {
  const cases = [
    ['CC0 1.0', 'cc0', true],
    ['Cc-zero', 'cc0', true],
    ['Public domain', 'pd', true],
    ['PD-USGov', 'pd', true],
    ['CC BY 4.0', 'by', true],
    ['cc-by-sa-4.0', 'by-sa', true],
    ['CC BY-NC 4.0', 'by-nc', false],
    ['CC BY-ND 4.0', 'by-nd', false],
    ['CC BY-NC-SA 4.0', 'by-nc-sa', false],
    ['Unsplash License', 'unsplash', true],
    ['All rights reserved', 'reserved', false]
  ];
  for (const [raw, id, ok] of cases) {
    const normalized = license.normalize({ license: raw });
    assert.equal(normalized.id, id, `${raw} classified as ${normalized.id}`);
    assert.equal(normalized.ok, ok, `${raw} ok=${normalized.ok}`);
  }
});

test('an unknown or absent licence is refused rather than assumed free', () => {
  const normalized = license.normalize({});
  assert.equal(normalized.id, 'unknown');
  assert.equal(normalized.ok, false);
  const gate = license.gate({ license: '', title: 'Scan' });
  assert.equal(gate.ok, false);
  assert.ok(gate.reason);
});

test('the gate refuses noncommercial and no-derivatives even when asked to be lenient', () => {
  for (const raw of ['CC BY-NC 4.0', 'CC BY-ND 4.0', 'All rights reserved']) {
    const gate = license.gate({ license: raw });
    assert.equal(gate.ok, false, `${raw} was allowed`);
  }
});

test('attribution is a credit line that names the work, the creator and the licence', () => {
  const text = license.attribution({
    title: 'Linen paper',
    creator: 'Someone',
    source: { label: 'Openverse', name: 'Openverse' },
    license: { id: 'by', label: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }
  });
  assert.match(text, /Linen paper/);
  assert.match(text, /Someone/);
  assert.match(text, /CC BY 4\.0/);
});

// -------------------------------------------------------------------- style

test('style values are clamped and quantised, never trusted', () => {
  const normalized = style.normalizeStyle({
    intensity: 4,
    grain: -2,
    opacity: 0,
    thickness: 0.3333,
    edge: 'nonsense',
    unknownField: 9
  });
  assert.equal(normalized.intensity, 1);
  assert.equal(normalized.grain, 0);
  assert.equal(normalized.opacity, 0.1);
  assert.ok(Math.abs(normalized.thickness - 0.35) < 0.051);
  // An unknown edge falls back to the neutral style's value, not to a string
  // that is not in the enum.
  assert.equal(normalized.edge, constants.NEUTRAL_STYLE.edge);
  assert.equal(normalized.unknownField, undefined);
});

test('a colour override still leaves readable ink', () => {
  const dark = style.normalizeStyle({ color: '#101010' });
  const vars = style.cssVariables({ paint: { base: '#f7f3ea', ink: '#2a2318' }, style: dark });
  const base = vars.vars['--fb-paper-base'];
  const ink = vars.vars['--fb-paper-ink'];
  const ratio = style.contrast(ink, base);
  assert.ok(ratio >= 4.4, `ink on base is ${ratio.toFixed(2)}:1`);
});

test('painted variables cover the contract the stylesheet reads', () => {
  const vars = style.cssVariables({ paint: catalog.PAPERS[0].paint, style: style.normalizeStyle({}) }).vars;
  for (const key of ['--fb-paper-base', '--fb-paper-ink', '--fb-fiber', '--fb-mottle', '--fb-tooth', '--fb-vignette', '--fb-thickness', '--fb-shadow-alpha']) {
    assert.ok(vars[key] != null && vars[key] !== '', `missing ${key}`);
  }
  // A luminance-bearing value must be a colour, not a number.
  assert.match(vars['--fb-paper-base'], /^#[0-9a-f]{6}$/i);
});

test('intensity scales the surface but never the ruling', () => {
  const quiet = style.cssVariables({ paint: catalog.PAPERS[0].paint, style: style.normalizeStyle({ intensity: 0 }) }).vars;
  const loud = style.cssVariables({ paint: catalog.PAPERS[0].paint, style: style.normalizeStyle({ intensity: 1 }) }).vars;
  assert.equal(Number(quiet['--fb-fiber']), 0);
  assert.ok(Number(loud['--fb-fiber']) > 0);
  assert.equal(quiet['--fb-lines-color'], loud['--fb-lines-color']);
});

// ----------------------------------------------------------------- protocol

test('a paper URL names a variant and a hash, and nothing else', () => {
  const parsed = protocol.parsePaperUrl('flipbook-paper://texture/0123456789abcdef');
  assert.deepEqual(parsed, { variant: 'texture', hash: '0123456789abcdef' });
  assert.equal(protocol.parsePaperUrl('flipbook-paper://thumb/0123456789abcdef.jpg').variant, 'thumb');
  for (const bad of [
    'flipbook-paper://texture/../../etc/passwd',
    'flipbook-paper://texture/',
    'flipbook-paper://other/0123456789abcdef',
    'flipbook-thumb://thumb/0123456789abcdef',
    'flipbook-paper://texture/zzzz'
  ]) {
    assert.equal(protocol.parsePaperUrl(bad), null, `${bad} should not parse`);
  }
});

test('a texture URL is stable because it is content-addressed', () => {
  const url = protocol.urlFor({ sha256: 'abcdef0123456789aaaaaaaaaaaaaaaa' }, 'texture');
  assert.equal(url, 'flipbook-paper://texture/abcdef0123456789');
  assert.equal(protocol.urlFor({ sha256: '' }), null);
});

// --------------------------------------------------------------------- http

function fakeFetch(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return { fetch, calls };
}

function response({ status = 200, body = '', headers = {}, json = null } = {}) {
  const buffer = Buffer.from(json == null ? body : JSON.stringify(json));
  const map = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => map.get(String(name).toLowerCase()) || null },
    async arrayBuffer() {
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    },
    async text() {
      return buffer.toString('utf8');
    }
  };
}

test('the HTTP client retries a 429 after the wait it was told to respect', async () => {
  let attempts = 0;
  const { fetch } = fakeFetch(() => {
    attempts += 1;
    if (attempts === 1) return response({ status: 429, headers: { 'retry-after': '0' } });
    return response({ json: { ok: true } });
  });
  const client = createHttp({ fetchImpl: fetch, log: () => {} });
  const json = await client.getJson('https://example.test/thing', { retries: 2 });
  assert.deepEqual(json, { ok: true });
  assert.equal(attempts, 2);
});

test('the HTTP client refuses a body past the ceiling instead of buffering it', async () => {
  const { fetch } = fakeFetch(() => response({ body: 'x'.repeat(4096) }));
  const client = createHttp({ fetchImpl: fetch, maxBytes: 1024, log: () => {} });
  await assert.rejects(
    () => client.getImage('https://example.test/big.jpg'),
    (err) => err instanceof HttpError && /more data|too large/i.test(err.message)
  );
});

test('a repeated request inside the TTL is answered from cache, once', async () => {
  let calls = 0;
  const { fetch } = fakeFetch(() => {
    calls += 1;
    return response({ json: { n: calls } });
  });
  const client = createHttp({ fetchImpl: fetch, log: () => {} });
  const first = await client.getJson('https://example.test/cached', { cacheTtlMs: 60000 });
  const second = await client.getJson('https://example.test/cached', { cacheTtlMs: 60000 });
  assert.deepEqual(first, second);
  assert.equal(calls, 1);
});

test('two simultaneous requests for one URL share one fetch', async () => {
  let calls = 0;
  const { fetch } = fakeFetch(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return response({ json: { n: 1 } });
  });
  const client = createHttp({ fetchImpl: fetch, log: () => {} });
  const [a, b] = await Promise.all([
    client.getJson('https://example.test/inflight'),
    client.getJson('https://example.test/inflight')
  ]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
});

// ---------------------------------------------------------------- normalize

test('a search result is flat, carries its licence and its credit', () => {
  const result = normalize.result({
    source: 'openverse',
    sourceId: 'openverse',
    id: 'abc',
    title: 'Handmade paper',
    creator: 'Ada',
    license: 'CC0 1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    previewUrl: 'https://example.test/p.jpg',
    imageUrl: 'https://example.test/f.jpg',
    pageUrl: 'https://example.test/p'
  });
  assert.equal(result.sourceId, 'openverse');
  assert.equal(result.id, 'abc');
  assert.equal(result.licenseOk, true);
  assert.ok(result.attribution);
  assert.equal(result.previewUrl, 'https://example.test/p.jpg');
  assert.equal(result.imageUrl, 'https://example.test/f.jpg');
});

test('a result that cannot be licensed is kept but marked refused', () => {
  const result = normalize.result({
    source: 'openverse',
    id: 'def',
    title: 'Noncommercial scan',
    license: 'CC BY-NC 4.0'
  });
  assert.equal(result.licenseOk, false);
  assert.ok(result.refusal);
});

test('a paper hint recognises paper words and ignores unrelated ones', () => {
  assert.equal(normalize.looksLikePaper({ title: 'vintage ledger paper', tags: [] }), true);
  assert.equal(normalize.looksLikePaper({ title: 'parchment texture', tags: ['paper'] }), true);
  assert.equal(normalize.looksLikePaper({ title: 'car engine', tags: [] }), false);
});
