// test/editor.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { rotatePdf, deletePdfPages, reorderPdf, extractPdf, mergePdfs, insertTextPdf, extractTextPdf } = require('../main/editor.js');

async function makePdf(p, n) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([200, 300]);
  fs.writeFileSync(p, await doc.save());
}
async function countPages(p) {
  return (await PDFDocument.load(fs.readFileSync(p))).getPageCount();
}

test('deletePdfPages removes specified pages', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 4);
  await deletePdfPages(p, [1, 3]); // 0-indexed
  assert.equal(await countPages(p), 2);
});

test('rotatePdf rotates page by 90 degrees', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 1);
  await rotatePdf(p, [0], 90);
  const doc = await PDFDocument.load(fs.readFileSync(p));
  assert.equal(doc.getPage(0).getRotation().angle, 90);
});

test('extractPdf writes subset to outPath', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 3);
  const out = path.join(tmp, 'out.pdf');
  await extractPdf(p, [0, 2], out);
  assert.equal(await countPages(out), 2);
});

test('mergePdfs concatenates', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const a = path.join(tmp, 'a.pdf'), b = path.join(tmp, 'b.pdf');
  await makePdf(a, 2); await makePdf(b, 3);
  const out = path.join(tmp, 'm.pdf');
  await mergePdfs([a, b], out);
  assert.equal(await countPages(out), 5);
});

test('reorderPdf applies new order', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-ed-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 3);
  await reorderPdf(p, [2, 0, 1]);
  assert.equal(await countPages(p), 3);
});

test('insertTextPdf adds text to page', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-tx-'));
  const p = path.join(tmp, 'b.pdf');
  await makePdf(p, 1);
  await insertTextPdf(p, 0, { x: 20, y: 250, size: 12, text: 'INSERTED', color: '#ff0000' });
  const doc = await PDFDocument.load(fs.readFileSync(p));
  const page = doc.getPage(0);
  assert.ok(page.getSize());
  const extracted = await extractTextPdf(p);
  assert.ok(extracted[0].text.includes('INSERTED'), 'text roundtrips via pdfjs extraction');
});

test('extractTextPdf returns page texts', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-tx-'));
  const p = path.join(tmp, 'b.pdf');
  const doc = await PDFDocument.create();
  const pg = doc.addPage([200, 300]);
  pg.drawText('SearchMe', { x: 20, y: 150 });
  fs.writeFileSync(p, await doc.save());
  const out = await extractTextPdf(p);
  assert.ok(out.some(r => r.text.includes('SearchMe')));
});
