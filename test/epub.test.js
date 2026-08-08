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
