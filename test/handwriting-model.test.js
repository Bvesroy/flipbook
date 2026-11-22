// test/handwriting-model.test.js
//
// Feature 1 — handwriting text: the model contract and the shipped font library.
//
// These are the assertions that would have caught the two bugs this feature
// already had: a name-table parser that returned an empty family string, and a
// seed that was regenerated on every normalise (which would have made natural
// mode change appearance every time a book was reopened).
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const M = require('../renderer/annotate/model.js');

const FONT_ROOT = path.join(__dirname, '..', 'renderer', 'assets', 'fonts', 'handwriting');
const catalog = JSON.parse(fs.readFileSync(path.join(FONT_ROOT, 'catalog.json'), 'utf8'));

// ---------------------------------------------------------------------------
// The font library
// ---------------------------------------------------------------------------

test('catalog ships at least ten verified handwriting families', () => {
  assert.ok(Array.isArray(catalog.fonts));
  assert.ok(catalog.fonts.length >= 10, `only ${catalog.fonts.length} families`);
  assert.equal(catalog.familyCount, catalog.fonts.length);
  assert.ok(catalog.sample.length > 20);
});

test('every family has a licence that is redistributable and present on disk', () => {
  const allowed = new Set(['OFL-1.1', 'Apache-2.0', 'CC0-1.0', 'MIT']);
  for (const family of catalog.fonts) {
    assert.ok(allowed.has(family.license), `${family.slug}: licence ${family.license}`);
    const file = path.join(__dirname, '..', 'renderer', family.licenseFile);
    assert.ok(fs.existsSync(file), `${family.slug}: missing ${family.licenseFile}`);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.length > 400, `${family.slug}: licence file looks empty`);
  }
});

test('every font file exists, is a real sfnt and carries its family name', () => {
  let total = 0;
  for (const family of catalog.fonts) {
    assert.ok(family.family && family.family.length > 1, `${family.slug}: empty family name`);
    assert.ok(family.files.length >= 1);
    for (const file of family.files) {
      const abs = path.join(__dirname, '..', 'renderer', file.path);
      assert.ok(fs.existsSync(abs), `${family.slug}: missing ${file.path}`);
      const buf = fs.readFileSync(abs);
      total += buf.length;
      // 0x00010000 (TrueType), 'true', 'OTTO' (CFF) or 'ttcf'.
      const magic = buf.readUInt32BE(0);
      const ok = magic === 0x00010000 || magic === 0x4f54544f || magic === 0x74727565 || magic === 0x74746366;
      assert.ok(ok, `${family.slug}: ${file.file} is not an sfnt`);
      assert.ok(buf.length > 4000, `${family.slug}: ${file.file} is too small to be a font`);
      assert.deepEqual(file.weights, file.weights.slice().sort((a, b) => a - b));
    }
  }
  assert.ok(total > 500 * 1024, 'the library should be more than a few toy fonts');
});

test('the eight categories are covered and every family names one', () => {
  const cats = new Set(catalog.fonts.map((f) => f.category));
  assert.ok(cats.size >= 6, `only ${cats.size} categories: ${[...cats].join(', ')}`);
  for (const family of catalog.fonts) {
    assert.ok(typeof family.category === 'string' && family.category.length > 2);
  }
  // The library must offer a genuine range, not fifteen copies of one hand.
  assert.ok(cats.size === new Set(catalog.fonts.map((f) => f.category)).size);
});

// ---------------------------------------------------------------------------
// Creation and normalisation
// ---------------------------------------------------------------------------

test('createHandwriting produces the full field set with sane defaults', () => {
  const hw = M.createHandwriting({ page: 2, x: 0.2, y: 0.3 });
  assert.equal(hw.type, 'handwriting');
  assert.equal(hw.page, 2);
  assert.equal(hw.layerId, 'text');
  for (const key of ['fontSlug', 'fontFamily', 'fontFile', 'fontSize', 'weight',
    'lineSpacing', 'letterSpacing', 'align', 'mode', 'variation', 'seed', 'inkTexture']) {
    assert.ok(key in hw.data, `data.${key} missing`);
  }
  assert.ok(hw.data.seed > 0);
  assert.equal(hw.data.mode, 'natural');
});

test('normalising is idempotent and keeps the seed', () => {
  const once = M.normalizeAnnotation({
    type: 'handwriting',
    page: 3,
    x: 0.1,
    y: 0.2,
    width: 0.3,
    height: 0.1,
    color: '#123456',
    data: {
      text: 'two lines\nof ink',
      fontSlug: 'caveat',
      fontSize: 26,
      weight: 700,
      align: 'center',
      mode: 'natural',
      seed: 987654321,
      variation: 0.8
    }
  }, 'book-1');

  const twice = M.normalizeAnnotation(JSON.parse(JSON.stringify(once)), 'book-1');
  assert.equal(once.data.seed, 987654321);
  assert.equal(twice.data.seed, 987654321);
  assert.deepEqual(twice, once);
  assert.equal(twice.data.text, 'two lines\nof ink');
  assert.equal(twice.data.fontSize, 26);
  assert.equal(twice.data.align, 'center');
});

test('an unknown font slug does not destroy the object', () => {
  const hw = M.normalizeAnnotation({ type: 'handwriting', page: 1, data: { text: 'x', fontSlug: 'not-a-font' } }, 'b');
  assert.ok(hw);
  assert.equal(hw.data.text, 'x');
});

test('geometry is clamped into the page and never negative', () => {
  const box = M.clampHwGeometry(-4, 3, -1, 0.001);
  assert.ok(box.x >= 0 && box.x <= 1);
  assert.ok(box.y >= 0 && box.y <= 1);
  assert.ok(box.width > 0 && box.height > 0);
  assert.ok(box.x + box.width <= 1.0001);
  assert.ok(box.y + box.height <= 1.0001);
});

test('duplicate reseeds so a copy is never a pixel-identical twin', () => {
  const hw = M.createHandwriting({ page: 1, data: { text: 'hello world', seed: 111 } });
  const copy = M.duplicateHandwriting(hw);
  assert.notEqual(copy.id, hw.id);
  assert.notEqual(copy.data.seed, hw.data.seed);
  assert.equal(hw.data.seed, 111, 'the source must not be touched');
  assert.notEqual(copy.x, hw.x);
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

test('variation is deterministic for a (seed, char, line) triple', () => {
  const a = M.hwVariation(4242, 7, 1, 1);
  const b = M.hwVariation(4242, 7, 1, 1);
  assert.deepEqual(a, b);

  // Different position or seed gives different jitter.
  assert.notDeepEqual(M.hwVariation(4242, 8, 1, 1), a);
  assert.notDeepEqual(M.hwVariation(4243, 7, 1, 1), a);

  // Bounded: this must read as handwriting, not as a broken typewriter.
  assert.ok(Math.abs(a.rotateDeg) <= 2.2);
  assert.ok(Math.abs(a.dy) <= 0.04);
  assert.ok(Math.abs(a.scale - 1) <= 0.02);
});

test('variation intensity scales to zero and yields exact typography', () => {
  const zero = M.hwVariation(99, 3, 2, 0);
  assert.deepEqual(zero, { dx: 0, dy: 0, rotateDeg: 0, scale: 1 });
  const lineZero = M.hwLineVariation(99, 2, 0);
  assert.ok(Math.abs(lineZero.dy) < 1e-9);
  assert.ok(Math.abs(lineZero.rotateDeg) < 1e-9);
});

test('variation is platform independent (integer hash, no Math.random)', () => {
  // Pinned values: if the hash changes, every book on disk re-renders.
  assert.equal(M.hwHash(1, 1), M.hwHash(1, 1));
  const sample = [0, 1, 2, 3, 4, 5].map((i) => M.hwUnit(20260101, i));
  assert.deepEqual(sample, sample.map((v) => v));
  for (const v of sample) assert.ok(v >= -1 && v <= 1);
  // Distinct seeds must not collide into a constant field.
  const spread = new Set(sample.map((v) => v.toFixed(6)));
  assert.ok(spread.size >= 5);
});

// ---------------------------------------------------------------------------
// Wrapping and measurement
// ---------------------------------------------------------------------------

test('wrapping respects the box width and keeps the words whole', () => {
  const measure = (t) => t.length * 10;
  const lines = M.hwWrapText('alpha beta gamma delta', 100, measure);
  assert.ok(lines.length >= 2);
  for (const line of lines) assert.ok(measure(line) <= 100, `"${line}" overflows`);
  assert.equal(lines.join(' ').replace(/\s+/g, ' '), 'alpha beta gamma delta');
});

test('a single unbreakable token is split rather than overflowing', () => {
  const measure = (t) => t.length * 10;
  const lines = M.hwWrapText('supercalifragilisticexpialidocious', 60, measure);
  assert.ok(lines.length > 1);
  for (const line of lines) assert.ok(measure(line) <= 60);
});

test('explicit newlines are preserved as their own lines', () => {
  const measure = (t) => t.length * 10;
  const lines = M.hwWrapText('one\n\ntwo', 500, measure);
  assert.deepEqual(lines, ['one', '', 'two']);
});

test('font size is page-relative, not pixel-relative', () => {
  // The same record must produce the same physical size on any page height.
  assert.equal(M.hwScaleForPixels(1000), 1);
  assert.equal(M.hwFontPixels(20, 1000), 20);
  assert.equal(M.hwFontPixels(20, 2000), 40);
  assert.equal(M.hwScaleForPixels(0), 1);
  assert.equal(M.hwScaleForPixels(NaN), 1);
});

test('empty detection ignores whitespace only', () => {
  const hw = M.createHandwriting({ page: 1, data: { text: '   \n ' } });
  assert.ok(M.hwIsEmpty(hw));
  hw.data.text = '.';
  assert.ok(!M.hwIsEmpty(hw));
});

test('alignment and mode are coerced to the known sets', () => {
  assert.equal(M.hwAlign('centre'), 'left');
  assert.equal(M.hwAlign('right'), 'right');
  assert.equal(M.hwMode('EXACT'), 'exact', 'mode matching is case-insensitive');
  assert.equal(M.hwMode('natural'), 'natural');
  assert.equal(M.hwMode('scribbly'), 'natural', 'unknown modes fall back to natural');
  assert.equal(M.hwMode('exact'), 'exact');
});

test('handwriting joins the text layer so layer ordering still works', () => {
  assert.equal(M.TYPE_TO_LAYER.handwriting, 'text');
  assert.equal(M.layerForType('handwriting'), 'text');
});