// test/highlight-model.test.js
// Data model, sidecar persistence and PDF export for text highlights.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const M = require('../renderer/highlight/model.js');
const {
  loadHighlights,
  saveHighlights,
  exportHighlightsToPdf,
  displayToPage,
  boxToPage
} = require('../main/highlights.js');

const RECT = { cx: 0.25, cy: 0.4, w: 0.2, h: 0.02, angle: 0 };

function seg(page = 1, start = 4, end = 9) {
  return { page, start, end, rects: [RECT] };
}

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

test('model: a highlight carries every field the feature contract requires', () => {
  const h = M.createHighlight({
    documentId: 'book-1',
    page: 3,
    pageRotation: 90,
    segments: [seg(3)],
    start: 4,
    end: 9,
    text: 'quick',
    color: '#cfe3bd',
    opacity: 0.5,
    style: 'highlighter',
    note: '',
    contextBefore: 'The ',
    contextAfter: ' brown'
  });
  assert.equal(h.kind, 'text-highlight');
  assert.equal(h.documentId, 'book-1');
  assert.equal(h.page, 3);
  assert.equal(h.offsets.start, 4);
  assert.equal(h.offsets.end, 9);
  assert.equal(h.text, 'quick');
  assert.equal(h.color, '#cfe3bd');
  assert.equal(h.opacity, 0.5);
  assert.equal(h.style, 'highlighter');
  assert.equal(h.pageRotation, 90);
  assert.equal(h.annotationId, h.id);
  assert.ok(h.createdAt);

  const ai = M.passageForAI(h);
  assert.equal(ai.annotationId, h.id);
  assert.equal(ai.text, 'quick');
  assert.equal(ai.page, 3);
  assert.deepEqual(ai.segments, [{ page: 3, start: 4, end: 9 }]);
  assert.equal(ai.quote, 'quick');
  assert.equal(ai.contextBefore, 'The ');
});

test('model: a highlight without geometry is rejected, not stored half-built', () => {
  assert.throws(() => M.createHighlight({ page: 1, segments: [] }), /geometry/);
  assert.throws(() => M.createHighlight({ page: 1, segments: [{ page: 1, start: 0, end: 2, rects: [] }] }), /geometry/);
  // A page number is derived from the first segment when it is omitted.
  const derived = M.createHighlight({ segments: [seg(4, 0, 2)], text: 'x' });
  assert.equal(derived.page, 4);
});

test('model: opacity, colour and style are clamped to the supported domain', () => {
  const h = M.createHighlight({ page: 1, segments: [seg(1)], text: 'x', color: 'chartreuse', opacity: 3, style: 'neon' });
  assert.equal(h.color, M.DEFAULTS.color);
  assert.equal(h.opacity, M.LIMITS.maxOpacity);
  assert.equal(h.style, M.DEFAULTS.style);
  const low = M.createHighlight({ page: 1, segments: [seg(1)], text: 'x', opacity: 0 });
  assert.equal(low.opacity, M.LIMITS.minOpacity);
});

test('model: normalisation drops malformed rows and keeps a stable order', () => {
  const list = M.normalizeAll(
    [
      { id: 'a', page: 2, segments: [seg(2)], text: 'two', createdAt: '2024-01-01T00:00:00.000Z' },
      { id: 'b', page: 1, segments: [seg(1)], text: 'one', createdAt: '2024-01-01T00:00:00.000Z' },
      { id: 'c', page: 0, segments: [] },
      null,
      { id: 'a', page: 3, segments: [seg(3)] }
    ],
    'doc'
  );
  assert.equal(list.length, 2);
  assert.deepEqual(M.sortForRender(list).map((h) => h.id), ['b', 'a']);
  assert.equal(list[0].documentId, 'doc');
});

test('model: selecting the same passage twice does not duplicate it', () => {
  const first = M.createHighlight({ page: 1, segments: [seg(1, 4, 9)], text: 'quick', style: 'highlighter' });
  const same = M.createHighlight({ page: 1, segments: [seg(1, 5, 8)], text: 'uic', style: 'highlighter' });
  const differentStyle = M.createHighlight({ page: 1, segments: [seg(1, 4, 9)], text: 'quick', style: 'underline' });
  assert.equal(M.findDuplicate([first], same).id, first.id);
  assert.equal(M.findDuplicate([first], differentStyle), null);
});

test('model: re-highlighting a superset absorbs the earlier range', () => {
  const first = M.createHighlight({ page: 1, segments: [seg(1, 4, 9)], text: 'quick', style: 'highlighter' });
  const wider = M.createHighlight({ page: 1, segments: [seg(1, 4, 15)], text: 'quick brown', style: 'highlighter' });
  const merged = M.absorb(first, wider, Date.parse('2025-01-01T00:00:00.000Z'));
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].start, 4);
  assert.equal(merged.segments[0].end, 15);
  assert.equal(merged.text, 'quick brown');
  assert.equal(merged.updatedAt, '2025-01-01T00:00:00.000Z');
});

test('model: default colour, favourites and recents persist through storage', () => {
  const store = memoryStorage();
  const defaults = M.getDefaultSettings(store);
  assert.equal(defaults.color, M.DEFAULTS.color);

  const saved = M.setDefaultSettings(store, { color: '#c5dcf0', opacity: 0.55, style: 'marker' });
  assert.equal(saved.color, '#c5dcf0');
  assert.equal(saved.colorId, 'blue');

  M.pushRecent(store, '#c5dcf0');
  M.pushRecent(store, '#f2cdd2');
  assert.deepEqual(M.getRecent(store).slice(0, 2), ['#f2cdd2', '#c5dcf0']);

  M.toggleFavorite(store, '#f2cdd2');
  assert.deepEqual(M.getFavorites(store), ['#f2cdd2']);
  M.toggleFavorite(store, '#f2cdd2');
  assert.deepEqual(M.getFavorites(store), []);
});

test('store: highlights round-trip through their own sidecar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-hl-'));
  const h = M.createHighlight({ documentId: 'b1', page: 1, segments: [seg(1)], text: 'passage' });
  saveHighlights('b1', [h], dir);
  const back = M.normalizeAll(loadHighlights('b1', dir), 'b1');
  assert.equal(back.length, 1);
  assert.equal(back[0].text, 'passage');
  assert.equal(back[0].offsets.start, 4);
  // A missing sidecar is an empty library, not an error.
  assert.deepEqual(loadHighlights('nope', dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('export: page-space mapping handles every display rotation', () => {
  assert.deepEqual(displayToPage(0.1, 0.2, 0), { x: 0.1, y: 0.2 });
  assert.deepEqual(displayToPage(0.1, 0.2, 90), { x: 0.2, y: 0.9 });
  assert.deepEqual(displayToPage(0.1, 0.2, 180), { x: 0.9, y: 0.8 });
  assert.deepEqual(displayToPage(0.1, 0.2, 270), { x: 0.8, y: 0.1 });

  const box = boxToPage({ cx: 0.5, cy: 0.5, w: 0.2, h: 0.1, angle: 0 }, 0, 600, 800);
  assert.equal(box.cx, 300);
  assert.equal(box.cy, 400);
  assert.equal(box.w, 120);
  assert.equal(box.h, 80);

  const rotated = boxToPage({ cx: 0.5, cy: 0.5, w: 0.2, h: 0.1, angle: 0 }, 90, 600, 800);
  // Displayed width on a 90° page is the page height: 0.2 * 800 = 160 px, which
  // becomes the box height once it is mapped back to unrotated page space.
  assert.equal(rotated.w, 60);
  assert.equal(rotated.h, 160);
});

test('export: writes a new PDF and never touches the source', async () => {
  const { PDFDocument, degrees } = require('pdf-lib');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-hl-export-'));
  const src = path.join(dir, 'source.pdf');
  const out = path.join(dir, 'source (highlighted).pdf');

  const doc = await PDFDocument.create();
  doc.addPage([600, 800]);
  const p2 = doc.addPage([600, 800]);
  p2.setRotation(degrees(90));
  await fs.promises.writeFile(src, await doc.save());
  const before = await fs.promises.readFile(src);

  const highlight = M.createHighlight({
    documentId: 'b',
    page: 1,
    segments: [
      { page: 1, start: 0, end: 5, rects: [RECT] },
      { page: 2, start: 5, end: 9, rects: [{ cx: 0.5, cy: 0.5, w: 0.3, h: 0.03, angle: 0 }] }
    ],
    text: 'marked passage',
    color: '#f6e58d',
    opacity: 0.42,
    style: 'highlighter'
  });
  const res = await exportHighlightsToPdf(src, out, M.toExport([highlight], 'b'));
  assert.equal(res.ok, true);
  assert.equal(res.boxes, 2);
  assert.ok(fs.existsSync(out));

  const after = await fs.promises.readFile(src);
  assert.deepEqual(after, before, 'the original PDF is byte-identical');

  const outDoc = await PDFDocument.load(await fs.promises.readFile(out));
  assert.equal(outDoc.getPageCount(), 2);
  assert.equal(outDoc.getSubject(), 'Flipbook highlights');
  assert.equal(fs.statSync(out).size > before.length, true);

  const same = await exportHighlightsToPdf(src, src, M.toExport([highlight], 'b'));
  assert.equal(same.ok, false);
  assert.match(same.error, /overwrite/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('export: underline and strikethrough export as ink, not as empty pages', async () => {
  const { PDFDocument } = require('pdf-lib');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-hl-lines-'));
  const src = path.join(dir, 's.pdf');
  const out = path.join(dir, 'o.pdf');
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]);
  await fs.promises.writeFile(src, await doc.save());
  const marks = ['underline', 'strikethrough', 'wavy'].map((style, i) =>
    M.createHighlight({
      id: `h${i}`,
      page: 1,
      segments: [{ page: 1, start: i, end: i + 1, rects: [{ cx: 0.3 + i * 0.2, cy: 0.5, w: 0.1, h: 0.03, angle: 0 }] }],
      text: 'x',
      style
    })
  );
  const res = await exportHighlightsToPdf(src, out, M.toExport(marks, 'b'));
  assert.equal(res.ok, true);
  assert.equal(res.boxes, 3);

  // Assert on the page content stream operators rather than the file bytes:
  // pdf-lib deflates streams and writes rectangles as explicit paths, so only
  // the decoded stream proves the marks were drawn instead of skipped.
  const zlib = require('node:zlib');
  const { PDFDocument: Loader, PDFName } = require('pdf-lib');
  const outDoc = await Loader.load(await fs.promises.readFile(out));
  const contents = outDoc.getPage(0).node.Contents();
  const refs = contents.asArray ? contents.asArray() : [contents];
  const decoded = refs.map((ref) => {
    const stream = outDoc.context.lookup(ref);
    const filter = stream.dict && stream.dict.lookup(PDFName.of('Filter'));
    const raw = Buffer.from(stream.contents);
    return filter && String(filter).includes('FlateDecode')
      ? zlib.inflateSync(raw).toString('latin1')
      : raw.toString('latin1');
  }).join('\n');
  assert.match(decoded, /\brg\b/, 'a colour was set');
  assert.match(decoded, /\bf\b/, 'a path was filled');
  assert.match(decoded, /\bh\b/, 'the rectangle path was closed');
  fs.rmSync(dir, { recursive: true, force: true });
});
