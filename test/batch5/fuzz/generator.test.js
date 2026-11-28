/* Meta-tests for the fuzz engine itself: reproducibility, adversarial coverage,
   and proof that every invariant checker actually fires on a counterexample. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./harness');

const draws = (seed, n) => {
  const r = H.mulberry32(seed);
  const out = [];
  for (let i = 0; i < n; i++) out.push(r());
  return out;
};

test(`PRNG is deterministic (master seed 0x${H.SEED_MANIFEST.master.toString(16)})`, () => {
  const s = H.SEED_MANIFEST.master;
  assert.deepStrictEqual(draws(s, 5), draws(s, 5));
  assert.deepStrictEqual(draws(s, 5), [
    0.3781454076524824, 0.36455713608302176, 0.8231241058092564,
    0.10545595153234899, 0.5442800440359861
  ]);
  assert.notDeepStrictEqual(draws(s, 5), draws(s + 1, 5));
  for (const v of draws(s, 500)) {
    assert.ok(Number.isFinite(v) && v >= 0 && v < 1, `draw out of [0,1): ${v}`);
  }
});

test('all ten feature seeds are distinct and recorded', () => {
  const vals = Object.values(H.SEED_MANIFEST.features);
  assert.equal(vals.length, 10);
  assert.equal(new Set(vals).size, 10);
  assert.deepStrictEqual(Object.keys(H.SEED_MANIFEST.features).slice().sort(), H.FEATURE_KEYS.slice().sort());
});

test('case streams replay byte-for-byte and differ across seeds/ops', () => {
  const a = H.casesFor('drawing-studio', 'upsert', 60);
  const b = H.casesFor('drawing-studio', 'upsert', 60);
  assert.deepStrictEqual(a, b);
  assert.equal(a.length, 60);
  const c = H.casesFor('sticky-notes', 'upsert', 60);
  assert.notDeepStrictEqual(a.map((x) => x.payload), c.map((x) => x.payload));
  const d = H.casesFor('drawing-studio', 'remove', 60);
  assert.notDeepStrictEqual(a.map((x) => x.payload), d.map((x) => x.payload));
});

test('adversarial catalog covers every required malformed value class', () => {
  const tags = H.adversarialCatalog().map((c) => c.name);
  const required = [
    'null', 'nan', 'infinity', 'huge-number', 'negative-page',
    'rect-outside-unit', 'deeply-nested', 'quoted-string', 'script-tag',
    'unicode-emoji', 'array-as-object'
  ];
  assert.deepStrictEqual(required.filter((r) => !tags.includes(r)), []);

  // Every op stream embeds the catalog, so coverage does not depend on luck.
  for (const key of H.FEATURE_KEYS) {
    for (const op of H.OPS[key]) {
      const streamTags = H.casesFor(key, op, 40).map((c) => c.tag);
      assert.deepStrictEqual(required.filter((r) => !streamTags.includes(`adversarial:${r}`)), [],
        `${key}.${op} missing adversarial classes`);
    }
  }
});

test('random generator emits malformed values (not just the catalog)', async (t) => {
  const cases = H.casesFor('cross-links', 'suggest', H.SAMPLES).filter((c) => c.tag.startsWith('random:'));
  const hits = {
    nan: 0, infinity: 0, negativePage: 0, huge: 0, outOfUnitRect: 0,
    script: 0, unicode: 0, arrayAsObject: 0, deeplyNested: 0
  };
  const walk = (v, depth) => {
    if (v == null) return;
    if (typeof v === 'number') {
      if (Number.isNaN(v)) hits.nan++;
      if (v === Infinity || v === -Infinity) hits.infinity++;
      if (v > Number.MAX_SAFE_INTEGER) hits.huge++;
      return;
    }
    if (typeof v === 'string') {
      if (/<script|<\/script|<svg/i.test(v)) hits.script++;
      if (/[\p{Emoji}\p{Script=Han}]/u.test(v) || v.includes('📖')) hits.unicode++;
      return;
    }
    if (typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach((e) => walk(e, depth + 1)); return; }
    if (depth >= 8) hits.deeplyNested++;
    if ('page' in v && Number.isFinite(v.page) && v.page < 0) hits.negativePage++;
    if ('rect' in v && Array.isArray(v.rect)) hits.arrayAsObject++;
    if (v.rect && typeof v.rect === 'object') {
      for (const k of ['x', 'y', 'w', 'h']) {
        const n = v.rect[k];
        if (typeof n === 'number' && (!Number.isFinite(n) || n < 0 || n > 1)) hits.outOfUnitRect++;
      }
    }
    for (const k of Object.keys(v)) walk(v[k], depth + 1);
  };
  for (const c of cases) walk(c.payload, 0);
  for (const [k, v] of Object.entries(hits)) t.diagnostic(`${k}=${v}`);
  assert.deepStrictEqual(Object.entries(hits).filter(([, v]) => v === 0).map(([k]) => k), [],
    'random generator failed to emit all malformed classes: ' + JSON.stringify(hits));
});

/* -------------------------------------------------- invariant self-tests */
test('findInvariantViolations fires on known-bad counterexamples', () => {
  const stored = new Set([H.STORED_QUOTE]);
  const cases = [
    ['negative page', { page: 0, bookId: 1 }, 'page-not-normalized'],
    ['NaN page', { page: NaN, quote: 'x' }, 'page-not-normalized'],
    ['rect outside unit', { page: 3, rect: { x: 1.5, y: 0, w: 0.2, h: 0 } }, 'rect-out-of-unit'],
    ['rect not object', { page: 3, rect: [0, 0, 1, 1] }, 'rect-not-object'],
    ['rect exceeds page', { page: 3, rect: { x: 0.8, y: 0, w: 0.5, h: 0 } }, 'rect-exceeds-page'],
    ['bad citation source', { source: 'wiki', quote: 'x' }, 'citation-source-not-enum'],
    ['ungrounded book quote', { source: 'book', quote: 'I made this up' }, 'ungrounded-book-quote'],
    ['duplicate ids', { items: [{ id: 1 }, { id: 1 }] }, 'duplicate-id']
  ];
  for (const [label, value, code] of cases) {
    const v = H.findInvariantViolations(value, { storedQuotes: stored });
    assert.ok(v.some((x) => x.includes(code)), `${label} was not detected: ${JSON.stringify(v)}`);
  }
  const grounded = H.findInvariantViolations({
    page: 2,
    rect: { x: 0, y: 0, w: 1, h: 1 },
    citations: [{ documentId: 1, page: 2, quote: H.STORED_QUOTE, confidence: 0.95, source: 'book' }]
  }, { storedQuotes: stored });
  assert.deepStrictEqual(grounded, [], 'valid result must not be flagged: ' + JSON.stringify(grounded));
});

test('invokeOp detects mutation, non-Error throws, Error rejection and bad output', async () => {
  const stored = new Set([H.STORED_QUOTE]);
  const clean = { bookId: 1, page: 2, quote: H.STORED_QUOTE };
  let r = await H.invokeOp(async (p) => ({ id: 1, ...p }), clean, stored);
  assert.equal(r.status, 'ok');
  assert.equal(r.mutated, false);
  assert.deepStrictEqual(r.violations, []);

  r = await H.invokeOp(async (p) => { p.page = 99; return p; }, { page: 1 }, stored);
  assert.equal(r.status, 'ok');
  assert.equal(r.mutated, true);

  r = await H.invokeOp(() => { throw 'string failure'; }, {}, stored);
  assert.equal(r.status, 'non-error-throw');

  r = await H.invokeOp(() => { const e = new Error('invalid'); e.code = 'EINVAL'; throw e; }, {}, stored);
  assert.equal(r.status, 'rejected');
  assert.ok(r.error instanceof Error);

  r = await H.invokeOp(() => ({ page: 0, bookId: 1 }), {}, stored);
  assert.equal(r.status, 'ok');
  assert.ok(r.violations.some((v) => v.includes('page-not-normalized')));
});

test('IPC channel collector detects duplicate and un-namespaced channels', () => {
  const mk = (channels) => ({ registerIpc({ ipcMain }) { channels.forEach((c) => ipcMain.handle(c, () => 1)); } });
  const good = H.collectChannels(mk(['batch5:bookmarks:list', 'batch5:bookmarks:upsert']), { service: {} });
  assert.equal(good.error, null);
  assert.deepStrictEqual(H.channelFindings('bookmarks', good.channels, good.error), []);

  const bad = H.collectChannels(mk(['batch5:bookmarks:list', 'batch5:bookmarks:list', 'bookmarks:nope']), { service: {} });
  const findings = H.channelFindings('bookmarks', bad.channels, bad.error);
  assert.ok(findings.some((f) => f.includes('duplicate channel')));
  assert.ok(findings.some((f) => f.includes('not namespaced')));

  const throwing = H.collectChannels({ registerIpc() { throw 'boom'; } }, { service: {} });
  assert.ok(H.channelFindings('bookmarks', throwing.channels, throwing.error)
    .some((f) => f.includes('NON-ERROR')));
});
