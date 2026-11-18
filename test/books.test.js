const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { createStore } = require('../main/store.js');
const { importPdf, removePdf, findSameFile, safeFileName } = require('../main/books.js');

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

test('the same PDF picked twice is one book, whatever its path', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const store = createStore(':memory:');
  const booksDir = path.join(tmp, 'books');
  const first = path.join(tmp, 'paper.pdf');
  await makeSamplePdf(first);
  const imported = await importPdf(store, first, booksDir);

  // The import copied the file, so the library copy and the original are two
  // different paths with identical bytes. A second import must find the row by
  // content, not shelve a second copy.
  const same = await findSameFile(store, first);
  assert.ok(same, 'the original file is recognised as an existing book');
  assert.equal(same.id, imported.id);

  // A different file of exactly the same length is not the same book.
  const other = path.join(tmp, 'other.pdf');
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]);
  fs.writeFileSync(other, await doc.save());
  while (fs.statSync(other).size < fs.statSync(first).size) {
    fs.appendFileSync(other, Buffer.alloc(1));
  }
  const notSame = await findSameFile(store, other);
  assert.equal(notSame, null, 'same length is not the same content');
});

test('a file that does not exist has no twin', async (t) => {
  const store = createStore(':memory:');
  assert.equal(await findSameFile(store, '/tmp/not-a-real-file-anywhere.pdf'), null);
});

test('a filename long enough to overflow the filesystem is imported anyway', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-long-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  // The shape that failed in the wild: title, authors, year, publisher and a
  // content hash, all spelled out in the file name.
  const name = "Laser-induced melting of two-dimensional dusty plasma system -- E_ V_ Vasilieva & O_ F_ Petrov & M_ M_ Vasiliev -- 2020 -- Nature Publishing Group UK -- fe324b3f9b529efcf3e225be88c734c5 -- Anna's Archive.pdf";
  const src = path.join(tmp, name);
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]);
  fs.writeFileSync(src, await doc.save());
  assert.ok(Buffer.byteLength(name) > 200, 'the source name is genuinely long');

  const store = createStore(':memory:');
  const book = await importPdf(store, src, path.join(tmp, 'books'));

  const written = path.basename(book.path);
  assert.ok(Buffer.byteLength(written) <= 255, `fits in the limit, got ${Buffer.byteLength(written)} bytes`);
  assert.ok(fs.existsSync(book.path), 'the file is really there');
  assert.equal(book.title, path.basename(name, '.pdf'), 'the title keeps the whole name');
  assert.ok(!/[\u0000-\u001f]/.test(written), 'no control characters smuggled into the name');
  assert.match(written, /\.pdf$/, 'and it is still recognisably a PDF');
});

test('shortening a name never splits a character', async () => {
  // 4-byte characters at the truncation boundary are the case where a naive
  // slice produces a replacement character and a name no longer equal to the
  // one on disk in every tool.
  const name = `${'📚'.repeat(120)}.pdf`;
  const safe = safeFileName(name, 23);
  assert.ok(Buffer.byteLength(safe) <= 200, `got ${Buffer.byteLength(safe)} bytes`);
  assert.ok(!safe.includes('\uFFFD'), 'no broken characters');
  assert.match(safe, /\.pdf$/);
  assert.equal(safeFileName('', 23), 'book', 'an empty name still names something');
  assert.equal(safeFileName('.pdf', 23), 'pdf', 'a leading dot never makes a hidden file');
  assert.equal(safeFileName('a/b\\c.pdf', 0), 'b c.pdf', 'a path is reduced to its own last part');
});
