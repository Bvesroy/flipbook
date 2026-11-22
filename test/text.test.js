/* ============================================================================
   Feature 3: the text engine's invariants.

   These assertions are about the things that would silently corrupt a document
   if they broke, not about formatting:

     - geometry is page space (0..1) and survives zoom, because a screen-space
       rect would be wrong at every other zoom level;
     - a selection's offsets and its rects describe the same words;
     - OCR never runs on a page that already has native text, and a page that
       cannot be read says so instead of inventing boxes;
     - the disk cache resumes a document instead of rebuilding it, and rejects a
       record from a different contract version;
     - one fingerprint means one docId, for the cache, the index and the AI side;
     - the AI modules delegate to this engine rather than keeping a second copy.

   No network, no Electron: everything here is plain Node.
   ========================================================================== */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const contracts = require('../main/text/contracts.js');
const geometry = require('../main/text/geometry.js');
const { classifyPage } = require('../main/text/classify.js');
const { createSearchIndex, tokenize, stem, fold } = require('../main/text/search.js');
const { createTextCache } = require('../main/text/cache.js');
const { fileFingerprint, bufferFingerprint } = require('../main/text/fingerprint.js');
const { createTextEngine } = require('../main/text/engine.js');
const assemble = require('../main/text/ocr/assemble.js');
const { mergeHybrid } = require('../main/text/ocr/merge.js');
const { parseTsv } = require('../main/text/ocr/tesseract.js');

const FIXTURES = path.join(__dirname, '..', 'benchmarks', 'thumbnails', '.fixtures');
const fixture = (name) => path.join(FIXTURES, `${name}.pdf`);
const hasFixture = (name) => fs.existsSync(fixture(name));

/** A page record shaped exactly like the extractor's output, for the pure tests. */
function pageRecord({ text, items, lines, n = 1, kind = contracts.PAGE_KIND.NATIVE, src = 'native' } = {}) {
  return {
    n:i64(n),
    w: 612,
    h: 792,
    rot: 0,
    kind,
    src,
    text: text || '',
    items: items || [],
    lines: lines || [],
    ocr: src === 'ocr',
    conf: src === 'ocr' ? 0.9 : null,
    classify: { reasons: [], confidence: 1 },
    sections: []
  };
}
const i64 = (n) => Number(n) || 1;

function twoLinePage() {
  const text = 'The first line of the page. The second line follows it.';
  const firstEnd = text.indexOf(' The second');
  const first = 'The first line of the page.';
  const second = 'The second line follows it.';
  return pageRecord({
    text,
    items: [
      [0, first.length, 0.08, 0.1, 0.6, 0.02, 0],
      [firstEnd + 1, text.length, 0.08, 0.13, 0.5, 0.02, 0]
    ],
    lines: [
      [0, first.length, 0.08, 0.1, 0.6, 0.02, 0, 0, 12],
      [firstEnd + 1, text.length, 0.08, 0.13, 0.5, 0.02, 0, 0, 12]
    ]
  });
}

// ------------------------------------------------------------- contracts --

test('quality presets escalate resolution and never invent a name', () => {
  const fast = contracts.qualityPreset('fast');
  const balanced = contracts.qualityPreset('balanced');
  const accurate = contracts.qualityPreset('accurate');
  assert.ok(fast.targetWidthPx < balanced.targetWidthPx);
  assert.ok(balanced.targetWidthPx < accurate.targetWidthPx);
  assert.ok(fast.minConfidence >= balanced.minConfidence);
  // An unknown name must not silently become "fast" or "accurate".
  assert.equal(contracts.qualityPreset('ultra').name, contracts.DEFAULT_QUALITY);
  assert.equal(contracts.qualityPreset(null).name, contracts.DEFAULT_QUALITY);
});

test('only pages that need OCR are eligible for it', () => {
  const { PAGE_KIND, NEEDS_OCR, SELECTABLE_KINDS } = contracts;
  assert.equal(NEEDS_OCR.includes(PAGE_KIND.SCANNED), true);
  assert.equal(NEEDS_OCR.includes(PAGE_KIND.NATIVE), false);
  assert.equal(SELECTABLE_KINDS.includes(PAGE_KIND.NATIVE), true);
  assert.equal(SELECTABLE_KINDS.includes(PAGE_KIND.SCANNED), false, 'a scan has no selectable text until it is read');
});

// -------------------------------------------------------------- geometry --

test('a word selection reports offsets that match the words and boxes inside the page', () => {
  const page = twoLinePage();
  const at = page.text.indexOf('second');
  const sel = geometry.buildSelection(page, at, at + 6, { mode: 'word' });
  assert.ok(sel);
  assert.equal(sel.text, 'second');
  assert.equal(page.text.slice(sel.start, sel.end), 'second');
  assert.ok(sel.rects.length >= 1);
  for (const rect of sel.rects) {
    assert.ok(rect.x >= 0 && rect.y >= 0 && rect.w > 0 && rect.h > 0);
    assert.ok(rect.x + rect.w <= 1.0001 && rect.y + rect.h <= 1.0001);
  }
});

test('expanding a selection to a paragraph covers both lines and stays ordered', () => {
  const page = twoLinePage();
  const at = page.text.indexOf('first');
  const sel = geometry.buildSelection(page, at, at + 5, { mode: 'paragraph' });
  assert.ok(sel);
  assert.equal(sel.text.includes('The first line'), true);
  assert.equal(sel.text.includes('The second line'), true);
  const tops = sel.rects.map((r) => r.y);
  assert.deepEqual(tops, [...tops].sort((a, b) => a - b), 'rects move down the page');
});

test('a page with no words yields no selection rather than a guessed box', () => {
  const blank = pageRecord({ text: '', items: [], lines: [] });
  assert.equal(geometry.buildSelection(blank, 0, 4, { mode: 'word' }), null);
  const spaces = pageRecord({ text: '   ', items: [], lines: [] });
  assert.equal(geometry.buildSelection(spaces, 0, 2, { mode: 'char' }), null);
});

test('locateText finds a quote that spans a line break', () => {
  const page = pageRecord({ text: 'A sentence ends here and continues after a break.' });
  const found = geometry.locateText(page.text, 'here and continues');
  assert.ok(found);
  assert.equal(page.text.slice(found.start, found.end), 'here and continues');
  assert.equal(geometry.locateText(page.text, 'not on the page'), null);
});

test('context is bounded and marked so a preview cannot run away', () => {
  const page = pageRecord({ text: 'alpha '.repeat(200) + 'target' + ' omega'.repeat(200) });
  const at = page.text.indexOf('target');
  const ctx = geometry.contextFor(page, at, at + 6, { chars: 40 });
  assert.equal(ctx.text, 'target');
  assert.ok(ctx.before.length <= 40 && ctx.after.length <= 40);
  assert.equal(ctx.before.endsWith('alpha'), true);
});

// --------------------------------------------------------- classification --

test('a page with real text classifies native, and OCR is not needed', () => {
  const text = 'Chapter one. The argument begins with a claim about reading, and the rest of this '
    + 'sentence exists to look like prose rather than a label or a stamp.';
  const record = pageRecord({ text });
  const verdict = classifyPage(record, { imageArea: 0.02, ops: 0 });
  assert.equal(verdict.kind, contracts.PAGE_KIND.NATIVE);
  assert.equal(verdict.ocrNeeded, false);
  assert.equal(verdict.selectable, true);
});

test('a page with no text but a full-page image is a scan that wants OCR', () => {
  const record = pageRecord({ text: '', kind: contracts.PAGE_KIND.SCANNED });
  const verdict = classifyPage(record, { imageArea: 0.94, ops: 2 });
  assert.equal(verdict.kind, contracts.PAGE_KIND.SCANNED);
  assert.notEqual(verdict.ocrNeeded, false);
  assert.equal(verdict.selectable, false);
});

test('a page that is mostly a scan with a caption is hybrid, not native', () => {
  const record = pageRecord({ text: 'Figure 3: the same curve, redrawn.' });
  const verdict = classifyPage(record, { imageArea: 0.62, ops: 5 });
  assert.equal(verdict.kind, contracts.PAGE_KIND.HYBRID);
});

// ----------------------------------------------------------------- search --

test('the tokenizer folds case, accents and plurals consistently', () => {
  assert.equal(fold('Café'), fold('cafe'));
  assert.equal(stem('readings'), stem('reading'));
  assert.deepEqual(tokenize('The Retinal Image, twice.'), ['retinal', 'image', 'twice']);
});

test('the index ranks a page that covers every query term above one that covers a term', () => {
  const index = createSearchIndex();
  index.addPage(1, 'retrieval augmented generation returns passages that support an answer');
  index.addPage(2, 'a generation of readers');
  index.addPage(3, 'nothing to do with the query');
  const res = index.search('retrieval passages', { limit: 3 });
  assert.ok(res.length >= 1);
  assert.equal(res[0].page, 1);
  assert.equal(index.pagesWith('retrieval').length, 1);
});

test('a serialized index reloads to the same answers', () => {
  const index = createSearchIndex();
  index.addPage(4, 'caching the page records keeps the second search fast');
  index.addPage(9, 'an index that survives a restart is not rebuilt on reopen');
  const saved = JSON.parse(JSON.stringify(index.serialize()));
  const restored = createSearchIndex();
  restored.load(saved);
  assert.deepEqual(
    restored.search('restart index', { limit: 3 }).map((h) => h.page),
    index.search('restart index', { limit: 3 }).map((h) => h.page)
  );
});

// ------------------------------------------------------------------ cache --

test('a page record round-trips through the disk cache and the manifest resumes it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-text-'));
  try {
    const cache = createTextCache({ cacheDir: dir });
    const docId = 'a'.repeat(32);
    await cache.writePage(docId, twoLinePage({ n: 1 }));
    const read = await cache.readPage(docId, 1);
    assert.ok(read);
    assert.equal(read.text, twoLinePage().text);
    const manifest = cache.createManifest(docId, { fingerprint: { size: 10, docId }, pageCount: 1 });
    assert.ok(manifest);
    await cache.saveManifest(docId);
    const loaded = await cache.loadManifest(docId, { size: 10, docId });
    assert.ok(loaded, 'the same fingerprint must find its manifest');
    const other = await cache.loadManifest(docId, { size: 11, docId });
    assert.equal(other, null, 'a changed file must not reuse the old manifest');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a saved index from a different contract version is refused rather than trusted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-text-'));
  try {
    const cache = createTextCache({ cacheDir: dir });
    const docId = 'b'.repeat(32);
    const index = createSearchIndex();
    index.addPage(1, 'a sentence that was indexed by an older build');
    await cache.writeSearch(docId, index.serialize());
    assert.ok(await cache.readSearch(docId), 'the current version round-trips');
    const file = path.join(dir, docId, 'search.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...raw, v: 0 }));
    assert.equal(await cache.readSearch(docId), null, 'an older version must not load');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the cache prunes oldest documents first and keeps the newest', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-text-'));
  try {
    const cache = createTextCache({ cacheDir: dir });
    for (const [i, id] of ['c'.repeat(32), 'd'.repeat(32), 'e'.repeat(32)].entries()) {
      await cache.writePage(id, twoLinePage({ n: 1 }));
      const stamp = new Date(Date.now() - (3 - i) * 60000);
      fs.utimesSync(path.join(dir, id, 'p', '00001.json'), stamp, stamp);
    }
    const before = await cache.stats();
    assert.equal(before.documents, 3);
    const result = await cache.prune({ maxDocuments: 2 });
    assert.ok(result.removed >= 1);
    const after = await cache.stats();
    assert.ok(after.documents <= 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ fingerprint --

test('one file has one fingerprint, and different bytes have another', async () => {
  const name = hasFixture('standard') ? fixture('standard') : null;
  if (!name) return;
  const a = await fileFingerprint(name);
  const b = await fileFingerprint(name);
  assert.equal(a.docId, b.docId);
  assert.match(a.docId, /^[0-9a-f]{32}$/);
  const buf = fs.readFileSync(name);
  const fromBuffer = bufferFingerprint(buf);
  assert.match(fromBuffer.docId, /^[0-9a-f]{32}$/);
  // The AI indexer and this cache must agree on identity or they rebuild twice.
  const { fileFingerprint: aiFingerprint } = require('../main/ai/indexer.js');
  const viaAi = await aiFingerprint(name);
  assert.equal(viaAi.docId, a.docId);
});

// ------------------------------------------------------------ OCR shaping --

test('assembled OCR words become one text with offsets into it', () => {
  const words = [
    { t: 'Scanned', x: 0.1, y: 0.1, w: 0.2, h: 0.02, c: 0.9, line: 1, block: 1, par: 1 },
    { t: 'page', x: 0.31, y: 0.1, w: 0.12, h: 0.02, c: 0.9, line: 1, block: 1, par: 1 },
    { t: 'body', x: 0.1, y: 0.2, w: 0.15, h: 0.02, c: 0.8, line: 2, block: 1, par: 1 }
  ];
  const out = assemble.assemble(words);
  assert.equal(out.text, 'Scanned page\nbody');
  assert.equal(out.items.length, 3);
  for (const item of out.items) {
    assert.equal(out.text.slice(item[0], item[1]).trim().length > 0, true);
  }
  assert.ok(out.conf > 0.8 && out.conf <= 1);
});

test('tesseract TSV becomes word boxes in page space', () => {
  const tsv = [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    '5\t1\t1\t1\t1\t1\t100\t100\t200\t40\t96.0\tScanned',
    '5\t1\t1\t1\t1\t2\t320\t100\t120\t40\t94.0\tpage'
  ].join('\n');
  const words = parseTsv(tsv, 1000, 2000);
  assert.equal(words.length, 2);
  const first = words[0];
  assert.equal(first.t, 'Scanned');
  assert.ok(first.x > 0.09 && first.x < 0.11);
  assert.ok(first.y > 0.049 && first.y < 0.051);
  assert.ok(first.w > 0.19 && first.w < 0.21);
  assert.ok(first.h > 0.019 && first.h < 0.021);
  const assembled = assemble.assemble(words);
  assert.equal(assembled.items.length, 2);
  assert.ok(assembled.lines.length >= 1);
});

test('merging OCR into a native page drops the words the text layer already has', () => {
  const nativePage = pageRecord({
    text: 'Native line of text.',
    items: [[0, 19, 0.1, 0.1, 0.5, 0.02, 0]],
    lines: [[0, 19, 0.1, 0.1, 0.5, 0.02, 0, 0, 12]]
  });
  nativePage.kind = contracts.PAGE_KIND.HYBRID;
  const ocrPage = pageRecord({
    text: 'Native line of text.\nA caption the text layer missed.',
    src: 'ocr',
    kind: contracts.PAGE_KIND.SCANNED,
    items: [
      [0, 18, 0.1, 0.1, 0.5, 0.02, 0],
      [20, 56, 0.1, 0.6, 0.6, 0.02, 0]
    ],
    lines: [[0, 18, 0.1, 0.1, 0.5, 0.02, 0, 0, 12]]
  });
  const merged = mergeHybrid(nativePage, ocrPage);
  assert.match(merged.text, /A caption the text layer missed/);
  assert.match(merged.text, /Native line of text/);
  assert.equal(merged.src, 'native');
});

// ----------------------------------------------------------------- engine --

function tempEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-engine-'));
  const engine = createTextEngine({ userDataPath: dir, logger: () => {} });
  return { engine, dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('opening a document costs a fingerprint, not a page parse', async () => {
  if (!hasFixture('standard')) return;
  const { engine, done } = tempEngine();
  try {
    const opened = await engine.openBook({ bookId: 'b1', filePath: fixture('standard') });
    assert.match(opened.docId, /^[0-9a-f]{32}$/);
    assert.equal(opened.cachedPages, 0, 'nothing is extracted at open time');
    const stats = engine.stats();
    assert.equal(stats.pagesExtracted, 0);
    // The page count arrives with the first page read, not at open: opening a
    // book must not parse it.
    assert.equal(typeof opened.pageCount, 'number');
  } finally {
    await engine.closeBook('b1');
    done();
  }
});

test('a native page extracts with text, items and lines in page space, without OCR', async () => {
  if (!hasFixture('standard')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b2', filePath: fixture('standard') });
    const page = await engine.page('b2', 1, { ocr: 'auto' });
    assert.ok(page.text.length > 100);
    assert.ok(page.items.length > 3);
    assert.equal(page.src, 'native');
    assert.equal(page.ocr, false);
    assert.equal(page.kind, contracts.PAGE_KIND.NATIVE);
    for (const item of page.items.slice(0, 8)) {
      const [, , x, y, w, h] = item;
      assert.ok(x >= -0.001 && y >= -0.001 && w > 0 && h > 0);
      assert.ok(x + w <= 1.001 && y + h <= 1.001);
    }
    // The invariant: 'auto' never buys OCR for a page that reads natively.
    assert.equal(engine.stats().ocrPages, 0);
  } finally {
    await engine.closeBook('b2');
    done();
  }
});

test('the second read of a page comes from cache, not from the PDF', async () => {
  if (!hasFixture('standard')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b3', filePath: fixture('standard') });
    await engine.page('b3', 2, { ocr: 'never' });
    const first = engine.stats().pagesExtracted;
    await engine.page('b3', 2, { ocr: 'never' });
    assert.equal(engine.stats().pagesExtracted, first, 'a repeat read must not extract again');
  } finally {
    await engine.closeBook('b3');
    done();
  }
});

test('selecting words returns one rect per visual run and provenance for the words', async () => {
  if (!hasFixture('standard')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b4', filePath: fixture('standard') });
    const page = await engine.page('b4', 1, { ocr: 'never' });
    const at = page.text.indexOf(' ');
    assert.ok(at > 0, 'the page needs at least two words');
    const word = await engine.selectUnit('b4', { page: 1, offset: at + 1, unit: 'word' });
    assert.ok(word);
    assert.equal(word.source, 'native');
    assert.equal(word.text.length > 0, true);
    assert.ok(word.rects.length >= 1);
    const sentence = await engine.selectUnit('b4', { page: 1, offset: at + 1, unit: 'sentence' });
    assert.ok(sentence.text.length >= word.text.length);
  } finally {
    await engine.closeBook('b4');
    done();
  }
});

test('a quote is located exactly or refused, never approximated', async () => {
  if (!hasFixture('standard')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b5', filePath: fixture('standard') });
    const page = await engine.page('b5', 1, { ocr: 'never' });
    const quote = page.text.split(/\s+/).slice(2, 8).join(' ');
    const found = await engine.selectQuote('b5', { page: 1, quote });
    assert.ok(found);
    assert.equal(found.text.toLowerCase().includes(quote.split(/\s+/)[0].toLowerCase()), true);
    assert.equal(await engine.selectQuote('b5', { page: 1, quote: 'zzz not on this page zzz' }), null);
  } finally {
    await engine.closeBook('b5');
    done();
  }
});

test('search answers from the index, then fills in the rest of the book', async () => {
  if (!hasFixture('standard')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b6', filePath: fixture('standard') });
    const page = await engine.page('b6', 1, { ocr: 'never' });
    const word = (page.text.match(/[A-Za-z]{5,}/) || [])[0];
    assert.ok(word, 'the fixture page must contain a word');
    const res = await engine.search('b6', word, { limit: 5 });
    assert.ok(res.pages.length >= 1);
    const hit = res.pages[0].matches[0];
    assert.equal(typeof hit.start, 'number');
    assert.equal(hit.end > hit.start, true);
    assert.ok(hit.rects.length >= 1);
    assert.equal(typeof hit.context.text, 'string');
    assert.equal(engine.indexState('b6').pages > 0, true);
  } finally {
    await engine.closeBook('b6');
    done();
  }
});

test('a scanned document reports OCR-needed instead of empty geometry', async () => {
  if (!hasFixture('image-heavy')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b7', filePath: fixture('image-heavy') });
    const analysis = await engine.analyze('b7', { limit: 4 });
    assert.ok(analysis.pages.length >= 1);
    const kinds = analysis.pages.map((p) => p.kind);
    assert.ok(
      kinds.some((k) => k === contracts.PAGE_KIND.SCANNED || k === contracts.PAGE_KIND.PARTIAL || k === contracts.PAGE_KIND.HYBRID),
      `expected a scan-like classification, got ${kinds.join(',')}`
    );
    assert.equal(engine.stats().ocrPages, 0, 'analysis must not run OCR');
  } finally {
    await engine.closeBook('b7');
    done();
  }
});

test('a corrupt file fails with a code, not a page of invented text', async () => {
  if (!hasFixture('corrupted')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b8', filePath: fixture('corrupted') });
    await assert.rejects(
      () => engine.page('b8', 1, { ocr: 'never' }),
      (err) => Boolean(err && err.code)
    );
  } finally {
    await engine.closeBook('b8').catch(() => {});
    done();
  }
});

test('closing a document releases its pages and its queue', async () => {
  if (!hasFixture('standard')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b9', filePath: fixture('standard') });
    await engine.page('b9', 1, { ocr: 'never' });
    assert.equal(engine.stats().documents.length, 1);
    await engine.closeBook('b9');
    const stats = engine.stats();
    assert.equal(stats.documents.length, 0);
    assert.equal(stats.pageCache.entries, 0, 'closing a book must not leave rasters or records behind');
  } finally {
    done();
  }
});

test('OCR is probed on request and reports either an engine or a reason', async () => {
  const { engine, done } = tempEngine();
  try {
    const status = await engine.ocrStatus();
    assert.equal(typeof status.available, 'boolean');
    if (!status.available) assert.equal(typeof status.reason, 'string');
    else assert.ok(['vision', 'tesseract'].includes(status.engine));
  } finally {
    done();
  }
});

// ------------------------------------------------------- single pipeline ----

test('the AI extractor and the text engine are one implementation', () => {
  const aiExtract = require('../main/ai/extract.js');
  const native = require('../main/text/native.js');
  assert.equal(aiExtract.extractPageNative, native.extractPageNative,
    'ai/extract must re-export the engine extractor, not keep its own');
  const aiGeometry = require('../main/ai/geometry.js');
  const textGeometry = require('../main/text/geometry.js');
  assert.equal(aiGeometry.rectsForSpan, textGeometry.rectsForSpan);
  assert.equal(aiGeometry.locateText, textGeometry.locateText);
  const aiSearch = require('../main/ai/search.js');
  assert.equal(aiSearch.stem, stem);
});

test('the page record shape is the contract every consumer sees', async () => {
  if (!hasFixture('standard')) return;
  const { engine, done } = tempEngine();
  try {
    await engine.openBook({ bookId: 'b10', filePath: fixture('standard') });
    const page = await engine.page('b10', 1, { ocr: 'never' });
    for (const key of ['n', 'w', 'h', 'rot', 'kind', 'src', 'text', 'items', 'lines', 'ocr', 'classify', 'sections']) {
      assert.ok(Object.prototype.hasOwnProperty.call(page, key), `page record must carry ${key}`);
    }
    assert.ok(Array.isArray(page.words));
    if (page.words.length) {
      const w = page.words[0];
      assert.equal(typeof w.text, 'string');
      assert.equal(typeof w.start, 'number');
      assert.ok(w.rect && w.rect.w > 0);
    }
  } finally {
    await engine.closeBook('b10');
    done();
  }
});
test('a scanned page is read by OCR only when asked, and the reading is cached', async () => {
  // The fixture is a paragraph drawn as a raster with no text layer: the case
  // OCR exists for. It is generated on demand so the repository does not carry a
  // binary whose provenance nobody can inspect.
  const scanned = path.join(__dirname, '..', 'benchmarks', 'text', '.fixtures', 'scanned-text.pdf');
  if (!fs.existsSync(scanned)) {
    const build = require('../benchmarks/text/make-fixture.js').build;
    await build();
  }
  const { engine, done } = tempEngine();
  try {
    const status = await engine.ocrStatus();
    if (!status.available) return; // no OCR engine on this machine; nothing to assert
    await engine.openBook({ bookId: 'b11', filePath: scanned });
    const before = await engine.page('b11', 1, { ocr: 'never' });
    assert.ok(before.text.trim().length < 40, 'the scan must not have a real text layer');
    assert.equal(engine.stats().ocrPages, 0, 'reading a page must not run OCR by itself');

    const read = await engine.page('b11', 1, { ocr: 'auto' });
    assert.equal(read.src, 'ocr');
    assert.equal(read.ocr, true);
    assert.match(read.text, /retrieval/i);
    assert.ok(read.words.length > 20, 'OCR must produce word boxes, not just a string');
    assert.equal(engine.stats().ocrPages, 1);

    const again = await engine.page('b11', 1, { ocr: 'never' });
    assert.equal(again.src, 'ocr', 'the cached OCR record is served without asking again');
    assert.equal(engine.stats().ocrPages, 1, 'OCR must not run twice for the same page');
  } finally {
    await engine.closeBook('b11').catch(() => {});
    done();
  }
});
