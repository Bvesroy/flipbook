/**
 * Thumbnail regression: a page painted with a tiling pattern must render.
 *
 * Exam papers, scanned worksheets and Word/doPDF exports paint their watermark,
 * dotted rules and boxed answer tables with tiling patterns. Drawing one makes
 * pdf.js build a `DOMMatrix` (and a `Path2D` when a shading is clipped to a
 * bbox) off `globalThis`. pdf.js only installs those globals inside the Node
 * canvas factory it evaluates when nobody passes one — and Flipbook always
 * passes its own, to keep raster XObjects on one canvas build. So the globals
 * were never installed, every pattern page threw `Expected DOMMatrix`, and the
 * book was reported as unrenderable: a placeholder instead of a cover.
 *
 * These tests hold both halves: the globals are installed by us, and a pattern
 * page actually paints.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const { renderFirstPage } = require('../main/thumb/render');
const { installRenderGlobals } = require('../main/thumb/transport');

/**
 * A one-page PDF whose page 1 is filled with a two-colour tiling pattern.
 * Hand-built so the test owns the exact construct that used to fail, with no
 * fixture binary in the repository.
 */
function tilingPatternPdf() {
  const parts = [];
  const offsets = [];
  let len = 0;
  const push = (str) => {
    const buf = Buffer.from(str, 'latin1');
    parts.push(buf);
    len += buf.length;
  };
  const obj = (num, body) => {
    offsets[num] = len;
    push(`${num} 0 obj\n${body}\nendobj\n`);
  };

  const content = 'q\n/Pattern cs\n/P1 scn\n0 0 300 400 re\nf\nQ\n';
  const tile = '1 0 0 rg\n0 0 10 10 re f\n0 0 1 rg\n10 10 10 10 re f\n';

  push('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(
    3,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] ' +
      '/Resources << /Pattern << /P1 5 0 R >> >> /Contents 4 0 R >>'
  );
  obj(4, `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`);
  obj(
    5,
    '<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 ' +
      '/BBox [0 0 20 20] /XStep 20 /YStep 20 /Resources << >> ' +
      `/Length ${Buffer.byteLength(tile, 'latin1')} >>\nstream\n${tile}endstream`
  );

  const xrefAt = len;
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (let i = 1; i <= 5; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  return Buffer.concat(parts);
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-pattern-'));
  const file = path.join(dir, 'pattern.pdf');
  fs.writeFileSync(file, tilingPatternPdf());
  return file;
}

test('a pattern page renders once the DOM globals are installed', async () => {
  const file = fixture();
  const result = await renderFirstPage({ kind: 'local', path: file }, { variants: ['grid', 'large'], timeoutMs: 15000 });

  assert.equal(result.pageCount, 1);
  assert.ok(Math.abs(result.aspectRatio - 300 / 400) < 0.01, `aspect ratio stayed the page's own: ${result.aspectRatio}`);
  for (const name of ['grid', 'large']) {
    const image = result.variants[name];
    assert.ok(image, `${name} variant produced`);
    // A painted pattern is not a blank page: the encode carries real content.
    assert.ok(image.buffer.length > 1000, `${name} variant carries painted pixels (${image.buffer.length} bytes)`);
  }
});

test('the globals pdf.js draws patterns with are installed, not assumed', () => {
  const saved = { DOMMatrix: globalThis.DOMMatrix, Path2D: globalThis.Path2D };
  try {
    delete globalThis.DOMMatrix;
    delete globalThis.Path2D;
    const installed = installRenderGlobals();
    assert.equal(installed.dom, true, 'DOMMatrix installed');
    assert.equal(typeof globalThis.DOMMatrix, 'function', 'DOMMatrix is usable');
    assert.equal(installed.path, true, 'Path2D installed');
    assert.equal(typeof globalThis.Path2D, 'function', 'Path2D is usable');
  } finally {
    if (saved.DOMMatrix === undefined) delete globalThis.DOMMatrix;
    else globalThis.DOMMatrix = saved.DOMMatrix;
    if (saved.Path2D === undefined) delete globalThis.Path2D;
    else globalThis.Path2D = saved.Path2D;
    installRenderGlobals();
  }
});

test('the pattern matrix comes from the canvas that draws, not a second copy', () => {
  // pdf.js ships its own nested node-canvas. A matrix built by that copy is not
  // accepted by the context built by ours: `pattern.setTransform()` throws
  // "Expected DOMMatrix". Installing the nested class would therefore fail the
  // same way as installing nothing, which is why the globals are taken from the
  // canvas module the page is actually drawn into.
  const canvas = require('canvas');
  assert.equal(globalThis.DOMMatrix, canvas.DOMMatrix, 'one canvas build on both sides of the draw');

  let nested = null;
  try {
    nested = require('pdfjs-dist/node_modules/canvas');
  } catch (_) {
    nested = null;
  }
  if (!nested || !nested.DOMMatrix || nested.DOMMatrix === canvas.DOMMatrix) return;

  const surface = canvas.createCanvas(8, 8);
  const pattern = surface.getContext('2d').createPattern(surface, 'repeat');
  assert.throws(
    () => pattern.setTransform(new nested.DOMMatrix()),
    /Expected DOMMatrix/,
    'a foreign matrix class is rejected by the drawing context'
  );
});

test('a truncated file is still reported as damaged, not hidden behind a placeholder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-damaged-'));
  const file = path.join(dir, 'truncated.pdf');
  fs.writeFileSync(file, Buffer.from('%PDF-1.7\nnot really a pdf\n'));
  await assert.rejects(
    () => renderFirstPage({ kind: 'local', path: file }, { variants: ['grid'], timeoutMs: 5000 }),
    (err) => {
      assert.equal(err.code, 'corrupt');
      return true;
    }
  );
});
