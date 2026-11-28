const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');

const {
  SUPPORTED_BOOK_EXTENSIONS,
  isSupportedBookFile,
  detectBookFormat,
  walkBooks,
  extractBasicBookMetadata
} = require('../main/book-formats');
const { importBookFile } = require('../main/books');
const { createStore } = require('../main/store');

function makeTempDir(prefix = 'flipbook-multiformat-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createSampleEpub(filePath, { title = 'Sample EPUB Book', author = 'Ada Lovelace', chapters = 3 } = {}) {
  const zip = new AdmZip();
  zip.addFile(
    'META-INF/container.xml',
    Buffer.from(
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      'utf8'
    )
  );
  const itemrefs = Array.from({ length: chapters }, (_, i) => `<itemref idref="ch${i + 1}"/>`).join('');
  zip.addFile(
    'OEBPS/content.opf',
    Buffer.from(
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator></metadata><spine>${itemrefs}</spine></package>`,
      'utf8'
    )
  );
  zip.writeZip(filePath);
}

function createSampleDocx(filePath, { title = 'Sample DOCX Notes', author = 'Alan Turing' } = {}) {
  const zip = new AdmZip();
  zip.addFile(
    'docProps/core.xml',
    Buffer.from(
      `<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>${author}</dc:creator></cp:coreProperties>`,
      'utf8'
    )
  );
  zip.writeZip(filePath);
}

function createSampleCbz(filePath, imageCount = 4) {
  const zip = new AdmZip();
  for (let i = 1; i <= imageCount; i += 1) {
    zip.addFile(`page-${i}.png`, Buffer.from(`fake-png-${i}`, 'utf8'));
  }
  zip.addFile('__MACOSX/._page-1.png', Buffer.from('ignored', 'utf8'));
  zip.addFile('ComicInfo.xml', Buffer.from('<ComicInfo/>', 'utf8'));
  zip.writeZip(filePath);
}

test('SUPPORTED_BOOK_EXTENSIONS, isSupportedBookFile, and detectBookFormat handle all supported formats', () => {
  const required = ['.pdf', '.epub', '.mobi', '.txt', '.md', '.cbz', '.docx'];
  for (const ext of required) {
    assert.ok(SUPPORTED_BOOK_EXTENSIONS.has(ext), `Expected ${ext} in SUPPORTED_BOOK_EXTENSIONS`);
    assert.equal(isSupportedBookFile(`/library/book${ext}`), true);
    assert.equal(isSupportedBookFile(`/library/BOOK${ext.toUpperCase()}`), true);
  }

  assert.equal(detectBookFormat('/library/a.pdf'), 'pdf');
  assert.equal(detectBookFormat('/library/a.EPUB'), 'epub');
  assert.equal(detectBookFormat('/library/a.mobi'), 'mobi');
  assert.equal(detectBookFormat('/library/a.txt'), 'txt');
  assert.equal(detectBookFormat('/library/a.md'), 'md');
  assert.equal(detectBookFormat('/library/a.cbz'), 'cbz');
  assert.equal(detectBookFormat('/library/a.docx'), 'docx');
  assert.equal(detectBookFormat('/library/a.htm'), 'html');
  assert.equal(detectBookFormat('/library/a.html'), 'html');

  assert.equal(isSupportedBookFile('/library/image.png'), false);
  assert.equal(isSupportedBookFile('/library/script.js'), false);
  assert.equal(isSupportedBookFile('/library/README'), false);
  assert.equal(isSupportedBookFile(''), false);
  assert.equal(isSupportedBookFile(null), false);
  assert.equal(detectBookFormat('/library/image.png'), null);
});

test('walkBooks finds supported books recursively and skips hidden and unsupported files', () => {
  const root = makeTempDir('flipbook-walk-');
  try {
    fs.mkdirSync(path.join(root, 'nested', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(root, '.hidden-dir'), { recursive: true });

    const expected = [
      path.join(root, 'alpha.pdf'),
      path.join(root, 'beta.epub'),
      path.join(root, 'nested', 'gamma.mobi'),
      path.join(root, 'nested', 'delta.txt'),
      path.join(root, 'nested', 'deep', 'epsilon.md'),
      path.join(root, 'nested', 'deep', 'zeta.cbz'),
      path.join(root, 'nested', 'deep', 'eta.docx')
    ];

    for (const file of expected) {
      fs.writeFileSync(file, 'placeholder');
    }
    // Unsupported and hidden files/dirs that should be ignored by default
    fs.writeFileSync(path.join(root, 'cover.png'), 'png');
    fs.writeFileSync(path.join(root, 'notes.json'), '{}');
    fs.writeFileSync(path.join(root, '.hidden-book.epub'), 'hidden');
    fs.writeFileSync(path.join(root, '.hidden-dir', 'secret.pdf'), 'hidden-dir');

    const found = walkBooks(root);
    assert.deepEqual(found.sort(), expected.slice().sort());

    const topOnly = walkBooks(root, { recursive: false });
    assert.deepEqual(
      topOnly.sort(),
      [path.join(root, 'alpha.pdf'), path.join(root, 'beta.epub')].sort()
    );

    const withHidden = walkBooks(root, { all: true });
    assert.ok(withHidden.includes(path.join(root, '.hidden-book.epub')));
    assert.ok(withHidden.includes(path.join(root, '.hidden-dir', 'secret.pdf')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('extractBasicBookMetadata extracts metadata across epub, docx, cbz, md, txt, mobi, and pdf safely', () => {
  const dir = makeTempDir('flipbook-meta-');
  try {
    const epubPath = path.join(dir, 'novel.epub');
    createSampleEpub(epubPath, { title: 'The Analytical Engine', author: 'Ada Lovelace', chapters: 5 });
    const epubMeta = extractBasicBookMetadata(epubPath, 'epub');
    assert.equal(epubMeta.title, 'The Analytical Engine');
    assert.equal(epubMeta.author, 'Ada Lovelace');
    assert.equal(epubMeta.pageCount, 5);

    const docxPath = path.join(dir, 'draft.docx');
    createSampleDocx(docxPath, { title: 'Computable Numbers', author: 'Alan Turing' });
    const docxMeta = extractBasicBookMetadata(docxPath, 'docx');
    assert.equal(docxMeta.title, 'Computable Numbers');
    assert.equal(docxMeta.author, 'Alan Turing');
    assert.equal(docxMeta.pageCount, 1);

    const cbzPath = path.join(dir, 'issue-01.cbz');
    createSampleCbz(cbzPath, 4);
    const cbzMeta = extractBasicBookMetadata(cbzPath, 'cbz');
    assert.equal(cbzMeta.title, 'issue-01');
    assert.equal(cbzMeta.pageCount, 4);

    const mdPath = path.join(dir, 'notes.md');
    const mdLines = Array.from({ length: 95 }, (_, i) => `Line ${i + 1}`).join('\n');
    fs.writeFileSync(mdPath, `---\ntitle: "Markdown Systems"\nauthor: "Grace Hopper"\n---\n# Ignored H1\n${mdLines}`, 'utf8');
    const mdMeta = extractBasicBookMetadata(mdPath, 'md');
    assert.equal(mdMeta.title, 'Markdown Systems');
    assert.equal(mdMeta.author, 'Grace Hopper');
    assert.ok(mdMeta.pageCount >= 2);

    const txtPath = path.join(dir, 'plain-text-guide.txt');
    fs.writeFileSync(txtPath, 'Hello world\nSecond line\n', 'utf8');
    const txtMeta = extractBasicBookMetadata(txtPath, 'txt');
    assert.equal(txtMeta.title, 'plain-text-guide');
    assert.equal(txtMeta.author, null);
    assert.equal(txtMeta.pageCount, 1);

    const mobiPath = path.join(dir, 'binary-book.mobi');
    fs.writeFileSync(mobiPath, Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]));
    const mobiMeta = extractBasicBookMetadata(mobiPath, 'mobi');
    assert.equal(mobiMeta.title, 'binary-book');
    assert.equal(mobiMeta.pageCount, 1);

    const pdfPath = path.join(dir, 'fallback-doc.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.4\n', 'utf8');
    const pdfMeta = extractBasicBookMetadata(pdfPath, 'pdf');
    assert.equal(pdfMeta.title, 'fallback-doc');
    assert.equal(pdfMeta.pageCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('importBookFile imports non-PDF formats into temp store and persists format and metadata', async () => {
  const dir = makeTempDir('flipbook-import-');
  const srcDir = path.join(dir, 'src');
  const booksDir = path.join(dir, 'books');
  const dbPath = path.join(dir, 'library.db');
  fs.mkdirSync(srcDir, { recursive: true });

  const store = createStore(dbPath);
  try {
    const epubPath = path.join(srcDir, 'distributed-systems.epub');
    createSampleEpub(epubPath, { title: 'Distributed Systems', author: 'Leslie Lamport', chapters: 7 });

    const mdPath = path.join(srcDir, 'architecture.md');
    fs.writeFileSync(mdPath, '# Clean Architecture Notes\n\nContent here.\n', 'utf8');

    const txtPath = path.join(srcDir, 'field-manual.txt');
    fs.writeFileSync(txtPath, 'Chapter 1\nStart here.\n', 'utf8');

    const epubBook = await importBookFile(store, epubPath, booksDir);
    assert.ok(epubBook && epubBook.id > 0);
    assert.equal(epubBook.format, 'epub');
    assert.equal(epubBook.title, 'Distributed Systems');
    assert.equal(epubBook.author, 'Leslie Lamport');
    assert.equal(epubBook.page_count, 7);
    assert.ok(fs.existsSync(epubBook.path), 'Copied epub file should exist in booksDir');
    assert.ok(epubBook.path.startsWith(booksDir));
    assert.ok(fs.existsSync(epubBook.cover_path), 'Placeholder cover should exist');

    const mdBook = await importBookFile(store, mdPath, booksDir);
    assert.equal(mdBook.format, 'md');
    assert.equal(mdBook.title, 'Clean Architecture Notes');
    assert.ok(fs.existsSync(mdBook.path));

    const txtBook = await importBookFile(store, txtPath, booksDir);
    assert.equal(txtBook.format, 'txt');
    assert.ok(txtBook.title.includes('field-manual'));
    assert.ok(fs.existsSync(txtBook.path));

    const allBooks = store.listBooks({});
    assert.equal(allBooks.length, 3);
    const formatsById = new Map(allBooks.map((b) => [b.id, b.format]));
    assert.equal(formatsById.get(epubBook.id), 'epub');
    assert.equal(formatsById.get(mdBook.id), 'md');
    assert.equal(formatsById.get(txtBook.id), 'txt');

    const unsupportedPath = path.join(srcDir, 'image.png');
    fs.writeFileSync(unsupportedPath, 'not-a-book');
    await assert.rejects(() => importBookFile(store, unsupportedPath, booksDir), /Unsupported book format/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
