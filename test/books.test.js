const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { createStore } = require('../main/store.js');
const { importPdf, removePdf } = require('../main/books.js');

async function makeSamplePdf(p) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 300]);
  page.drawText('Hello', { x: 50, y: 150 });
  fs.writeFileSync(p, await doc.save());
}

test('importPdf copies file and returns book row', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
  const tmpBooksDir = path.join(tmp, 'books');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const store = createStore(':memory:');
  const src = path.join(tmp, 'sample.pdf');
  await makeSamplePdf(src);
  const book = await importPdf(store, src, tmpBooksDir);
  assert.equal(book.title, 'sample');
  assert.equal(book.page_count, 1);
  assert.ok(fs.existsSync(book.path));
  assert.ok(fs.existsSync(book.cover_path));
  assert.equal(removePdf(store, book.id), true);
  assert.equal(fs.existsSync(book.path), false);
  assert.equal(fs.existsSync(book.cover_path), false);
  assert.equal(store.getBook(book.id), undefined);
});
