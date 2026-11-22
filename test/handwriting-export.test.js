// test/handwriting-export.test.js
//
// Feature 1 — flattening handwriting onto a real PDF.
//
// The two properties that matter and that a screenshot cannot prove:
//   1. the ink is real text in a real embedded font, not a picture; and
//   2. exporting the same book twice produces the same file, because natural
//      mode is seeded.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PDFDocument } = require('pdf-lib');
const M = require('../renderer/annotate/model.js');
const EX = require('../main/export-pdf.js');

const catalog = EX.readCatalog();

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-hw-'));
}

async function makeSource(pageSizes) {
  const doc = await PDFDocument.create();
  for (const [w, h] of pageSizes) {
    const page = doc.addPage([w, h]);
    page.drawText('source', { x: 24, y: h - 40, size: 12 });
  }
  const dir = tmpDir();
  const file = path.join(dir, 'source.pdf');
  fs.writeFileSync(file, await doc.save());
  return file;
}

test('the exporter can see the shipped library', () => {
  assert.ok(catalog.fonts.length >= 10);
  assert.ok(fs.existsSync(EX.CATALOG_PATH));
});

test('handwriting is embedded as a subset TrueType and stays selectable text', async () => {
  const src = await makeSource([[612, 792]]);
  const hw = M.createHandwriting({
    page: 1,
    x: 0.1,
    y: 0.2,
    width: 0.7,
    height: 0.15,
    data: { text: 'Export embedding check', fontSlug: 'caveat', fontSize: 28, mode: 'exact' }
  });

  const out = path.join(tmpDir(), 'out.pdf');
  const res = await EX.exportAnnotatedPdf({ srcPath: src, destPath: out, annotations: [hw], compress: false });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.drawn, 1);
  assert.deepEqual(res.warnings, []);

  const raw = fs.readFileSync(out);
  // A FontFile2 stream is an embedded TrueType program. Its absence would mean
  // the ink was drawn with a base-14 substitute instead of the chosen hand.
  assert.ok(raw.includes(Buffer.from('FontFile2')), 'no embedded TrueType font in the output');
  // Subsetting shows up as a six-letter tag prefix on the embedded face.
  assert.ok(raw.length < 200 * 1024, `export is ${raw.length} bytes; the font was not subset`);

  // The output must still be a readable PDF with the same page geometry.
  const doc = await PDFDocument.load(raw);
  assert.equal(doc.getPageCount(), 1);
  assert.deepEqual(doc.getPages()[0].getSize(), { width: 612, height: 792 });
});

test('the same record exports byte-identically twice', async () => {
  const src = await makeSource([[595, 842]]);
  const hw = M.createHandwriting({
    page: 1,
    x: 0.08,
    y: 0.1,
    width: 0.8,
    height: 0.4,
    data: {
      text: 'Natural mode must not re-roll on reopen.\nSecond line, same seed.',
      fontSlug: 'patrick-hand',
      fontSize: 24,
      mode: 'natural',
      variation: 1,
      inkTexture: true
    }
  });

  const a = path.join(tmpDir(), 'a.pdf');
  const b = path.join(tmpDir(), 'b.pdf');
  const resA = await EX.exportAnnotatedPdf({ srcPath: src, destPath: a, annotations: [hw] });
  const resB = await EX.exportAnnotatedPdf({ srcPath: src, destPath: b, annotations: [hw] });
  assert.equal(resA.bytes, resB.bytes);
  assert.ok(fs.readFileSync(a).equals(fs.readFileSync(b)));
});

test('a different seed produces a different page', async () => {
  const src = await makeSource([[612, 792]]);
  const text = 'Every hand is a little different from the last one.';
  const make = (seed) => M.createHandwriting({
    page: 1,
    x: 0.1,
    y: 0.1,
    width: 0.8,
    height: 0.2,
    data: { text, fontSlug: 'kalam', fontSize: 22, mode: 'natural', seed }
  });

  const a = path.join(tmpDir(), 'a.pdf');
  const b = path.join(tmpDir(), 'b.pdf');
  await EX.exportAnnotatedPdf({ srcPath: src, destPath: a, annotations: [make(1)] });
  await EX.exportAnnotatedPdf({ srcPath: src, destPath: b, annotations: [make(2)] });
  assert.ok(!fs.readFileSync(a).equals(fs.readFileSync(b)));
});

test('every shipped family embeds without falling back', async () => {
  const src = await makeSource([[612, 792]]);
  const annotations = catalog.fonts.map((family, i) => M.createHandwriting({
    page: 1,
    x: 0.05,
    y: 0.02 + (i % 15) * 0.062,
    width: 0.9,
    height: 0.055,
    data: {
      text: `The quick brown fox jumps over the lazy dog — ${family.family}`,
      fontSlug: family.slug,
      fontSize: 14,
      mode: i % 2 ? 'exact' : 'natural'
    }
  }));

  const out = path.join(tmpDir(), 'all.pdf');
  const res = await EX.exportAnnotatedPdf({ srcPath: src, destPath: out, annotations });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.drawn, catalog.fonts.length);
  assert.deepEqual(res.warnings, [], `font fallbacks: ${res.warnings.join('; ')}`);
  assert.ok(fs.statSync(out).size > 20 * 1024);
});

test('an unknown family warns and still exports the page', async () => {
  const src = await makeSource([[612, 792]]);
  const hw = M.createHandwriting({
    page: 1,
    x: 0.1,
    y: 0.1,
    width: 0.5,
    height: 0.1,
    data: { text: 'Still exports', fontSlug: 'font-that-was-removed', fontSize: 20 }
  });

  const out = path.join(tmpDir(), 'fallback.pdf');
  const res = await EX.exportAnnotatedPdf({ srcPath: src, destPath: out, annotations: [hw] });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.drawn, 1);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /font-that-was-removed/);
  assert.ok(fs.existsSync(out));
});

test('mixed content and hostile records do not abort the export', async () => {
  const src = await makeSource([[612, 792], [595, 842]]);
  const annotations = [
    { type: 'freehand', page: 1, x: 0, y: 0, width: 0, height: 0, color: '#ff0000',
      data: { points: [[0.1, 0.1], [0.3, 0.35], [0.6, 0.2]] } },
    { type: 'shape', page: 1, x: 0.5, y: 0.5, width: 0.2, height: 0.1, color: '#007aff',
      data: { shapeKind: 'rectangle' } },
    { type: 'arrow', page: 2, x: 0.1, y: 0.1, width: 0.3, height: 0.2, color: '#007aff', data: {} },
    { type: 'text', page: 2, x: 0.2, y: 0.2, color: '#000000', data: { text: 'plain text', fontSize: 18 } },
    { type: 'sticky', page: 2, x: 0.4, y: 0.4, width: 0.2, height: 0.15, color: '#faf3e3',
      data: { text: 'a note', fontSize: 12 } },
    { type: 'handwriting', page: 1, x: 0.1, y: 0.7, width: 0.5, height: 0.1, color: '#123456',
      data: { text: 'sits on top', fontSlug: 'gochi-hand', fontSize: 20 } },
    // Records that must be skipped without throwing.
    { type: 'handwriting', page: 99, x: 0.1, y: 0.1, data: { text: 'wrong page' } },
    { type: 'freehand', page: 1, data: {} },
    { type: 'handwriting', page: 1, hidden: true, x: 0.1, y: 0.1, data: { text: 'hidden' } },
    null
  ];

  const out = path.join(tmpDir(), 'mixed.pdf');
  const res = await EX.exportAnnotatedPdf({ srcPath: src, destPath: out, annotations });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.drawn, 6, 'six visible, on-page objects should be painted');
  const doc = await PDFDocument.load(fs.readFileSync(out));
  assert.equal(doc.getPageCount(), 2);
});

test('page-relative geometry scales with the page size', () => {
  // 0.25 of a 600pt page is 150pt; 0.25 of a 1200pt page is 300pt. This is what
  // makes the same record look right on Letter and on A3 without re-measuring.
  const small = EX.rotatedOrigin({ x: 0.25, y: 0.25, width: 0.5, height: 0.1 }, 600, 800, 0);
  const large = EX.rotatedOrigin({ x: 0.25, y: 0.25, width: 0.5, height: 0.1 }, 1200, 1600, 0);
  assert.equal(small.x, 150);
  assert.equal(large.x, 300);
  assert.equal(small.width, 300);
  assert.equal(large.width, 600);
});

test('a rotated box is anchored where CSS would put it', () => {
  // 90° about the centre: the local top-left (-w/2, +h/2) lands bottom-left.
  const o = EX.rotatedOrigin({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, 400, 800, 90);
  assert.equal(o.centerX, 200);
  // y runs down in page space, so the centre is 0.5 of the way from the top.
  assert.equal(o.centerY, 800 - (0.25 + 0.25) * 800);
  assert.ok(Math.abs(o.x - (200 + 200 * Math.cos(Math.PI / 2) - 200 * Math.sin(Math.PI / 2))) < 1e-9);
});

test('refuses a missing source instead of writing an empty file', async () => {
  const out = path.join(tmpDir(), 'nope.pdf');
  const res = await EX.exportAnnotatedPdf({ srcPath: '/nope/missing.pdf', destPath: out, annotations: [] });
  assert.equal(res.ok, false);
  assert.match(res.error, /not found/);
  assert.ok(!fs.existsSync(out));
});