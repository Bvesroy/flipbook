const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseEpub, buildPaginationFiles } = require('../main/epub.js');
const { buildEpubFixture } = require('./fixtures/epub.js');

function tmpFile(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-epub-')), name);
}

test('parseEpub reads title, spine order, cover', () => {
  const f = tmpFile('book.epub');
  buildEpubFixture(f, { title: 'Human Nature' });
  const parsed = parseEpub(f);
  assert.equal(parsed.title, 'Human Nature');
  assert.equal(parsed.spine.length, 2);
  assert.equal(parsed.spine[0].href, 'OEBPS/c1.xhtml');
  assert.equal(parsed.spine[1].href, 'OEBPS/c2.xhtml');
  assert.ok(parsed.spine[0].html.includes('Chapter one'));
  assert.equal(parsed.coverKey, 'OEBPS/cover.png');
  assert.ok(parsed.entries['OEBPS/cover.png'].length > 0);
});

test('parseEpub throws on non-EPUB file', () => {
  const f = tmpFile('garbage.epub');
  fs.writeFileSync(f, 'not a zip');
  assert.throws(() => parseEpub(f), /EPUB|zip|invalid/i);
});

test('buildPaginationFiles extracts resources and combines chapters', () => {
  const f = tmpFile('book.epub');
  buildEpubFixture(f);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-out-')), 'render');
  const indexHtml = buildPaginationFiles(f, out);
  const html = fs.readFileSync(indexHtml, 'utf8');
  assert.ok(html.includes('Chapter one'));
  assert.ok(html.includes('Chapter two'));
  assert.ok(html.includes('color: red'));
  assert.ok(fs.existsSync(path.join(out, 'OEBPS', 'cover.png')));
});


// adm-zip sanitises entry names on write, which would hide the very thing this
// test is about, so the archive is assembled with raw ZIP records instead.
function writeRawZip(filePath, entries) {
  const zlib = require('node:zlib');
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const buf = Buffer.from(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(buf);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0, 6);
    header.writeUInt16LE(0, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(buf.length, 18);
    header.writeUInt32LE(buf.length, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);
    local.push(header, nameBuf, buf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(buf.length, 20);
    cd.writeUInt32LE(buf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += header.length + nameBuf.length + buf.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(filePath, Buffer.concat([...local, centralBuf, end]));
}

test('buildPaginationFiles refuses entries that escape the output directory', () => {
  const f = tmpFile('evil.epub');
  writeRawZip(f, [
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'],
    ['OEBPS/content.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Evil</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>'],
    ['OEBPS/c1.xhtml', '<html><body><p>Chapter one</p></body></html>'],
    ['../../escaped.txt', 'should never be written']
  ]);

  // Isolate in a nested tree so the escape target is unambiguous: the entry
  // name climbs two levels, landing beside the directory that holds outDir.
  const grandparent = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-evil-'));
  const parent = path.join(grandparent, 'parent');
  const out = path.join(parent, 'render');
  fs.mkdirSync(out, { recursive: true });
  const escapeTarget = path.join(grandparent, 'escaped.txt');
  fs.rmSync(escapeTarget, { force: true });

  buildPaginationFiles(f, out);

  assert.equal(fs.existsSync(escapeTarget), false,
    'archive entry must not be written outside outDir');
  assert.ok(fs.existsSync(path.join(out, 'index.html')), 'legitimate chapters still paginate');
});
