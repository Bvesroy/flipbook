// test/highlight-geometry.test.js
// Glyph geometry, selection grain and rect construction for the highlighting
// engine. These tests run without a DOM: pdf.js text content is synthetic and
// the viewport transform is supplied directly, which is exactly the contract
// geometry.js is written against.
const { test } = require('node:test');
const assert = require('node:assert');

const Geo = require('../renderer/highlight/geometry.js');

const PAGE_W = 600;
const PAGE_H = 800;

function viewport(opts = {}) {
  return {
    transform: opts.transform || [1, 0, 0, -1, 0, PAGE_H],
    width: opts.width || PAGE_W,
    height: opts.height || PAGE_H,
    scale: opts.scale || 1,
    rotation: opts.rotation || 0
  };
}

function item(str, x, y, opts = {}) {
  const size = opts.size || 10;
  const width = opts.width == null ? str.length * size * 0.5 : opts.width;
  return {
    str,
    transform: opts.transform || [size, 0, 0, size, x, y],
    width,
    height: opts.height == null ? size : opts.height,
    fontName: opts.fontName || 'f1',
    dir: opts.dir || 'ltr',
    hasEOL: !!opts.hasEOL
  };
}

const STYLES = { f1: { fontFamily: 'serif', ascent: 0.8, descent: -0.2 } };

function indexFrom(items, opts = {}) {
  return Geo.buildPageIndex({ items, styles: STYLES }, viewport(opts.viewport), { measure: opts.measure || null });
}

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

test('geometry: page text and character offsets match the text items exactly', () => {
  const idx = indexFrom([item('Hello ', 50, 700), item('world', 80, 700)]);
  assert.equal(idx.text, 'Hello world');
  assert.equal(idx.chars.length, 11);
  assert.equal(idx.chars[0].o, 0);
  assert.equal(idx.chars[6].ch, 'w');
  assert.equal(idx.chars[6].o, 6);
  assert.equal(idx.items.length, 2);
  assert.equal(idx.items[1].start, 6);
});

test('geometry: a run fills the item advance and sits on the baseline', () => {
  // 8 characters, 40 page units of advance in total at scale 1.
  const idx = indexFrom([item('abcdefgh', 50, 700, { width: 40 })]);
  const charTotal = idx.chars.reduce((sum, c) => sum + c.adv, 0);
  assert.ok(near(charTotal, 40, 1e-9), `advance total ${charTotal}`);
  const runs = Geo.runsForRange(idx, 0, 4);
  assert.equal(runs.length, 1);
  const run = runs[0];
  const firstFour = idx.chars.slice(0, 4).reduce((sum, c) => sum + c.adv, 0);
  assert.ok(near(run.w, firstFour / PAGE_W, 1e-9), `width ${run.w}`);
  assert.ok(near(run.h, ((0.8 + 0.2) * 10) / PAGE_H, 1e-9), `height ${run.h}`);
  // Baseline screen y = 100; the run centres 0.3em above it.
  assert.ok(near(run.cy, 97 / PAGE_H, 1e-9), `cy ${run.cy}`);
  assert.ok(near(run.cx, (50 + firstFour / 2) / PAGE_W, 1e-9), `cx ${run.cx}`);
  assert.ok(near(run.angle, 0, 1e-9));
});

test('geometry: a partial selection covers only the selected glyphs', () => {
  const idx = indexFrom([item('The quick brown fox', 50, 700, { width: 190 })]);
  const word = Geo.wordBoundsAt(idx, 6); // inside "quick"
  assert.deepEqual(word, { start: 4, end: 9 });
  const all = Geo.runsForRange(idx, 0, idx.text.length)[0];
  const part = Geo.runsForRange(idx, word.start, word.end)[0];
  // A word-level highlight must be narrower than the full line, and must start
  // after the line's left edge — the bug this guards against is "the whole line
  // lights up".
  assert.ok(part.w < all.w * 0.5);
  // "quick" sits left of the line's centre and starts to the right of its left
  // edge: the highlight is the word, not the line.
  assert.ok(part.cx < all.cx);
  assert.ok(part.cx > 50 / PAGE_W);
});

test('geometry: trailing and leading spaces are never painted', () => {
  const idx = indexFrom([item('  word  ', 50, 700)]);
  const runs = Geo.runsForRange(idx, 0, idx.text.length);
  assert.equal(runs.length, 1);
  const widthOfWord = runs[0].w;
  const full = Geo.runsForRange(idx, 0, idx.text.length)[0];
  assert.equal(widthOfWord, full.w);
  const wordOnly = Geo.runsForRange(idx, 2, 6)[0];
  assert.ok(near(widthOfWord, wordOnly.w, 1e-9), 'spaces add no ink');
});

test('geometry: sentence boundaries ignore abbreviations and cross items', () => {
  const idx = indexFrom([
    item('Dr. Smith arrived. ', 50, 700),
    item('The second sentence follows!', 50, 688)
  ]);
  const at = idx.text.indexOf('second');
  const s = Geo.sentenceBoundsAt(idx, at);
  const text = idx.text.slice(s.start, s.end).trim();
  assert.equal(text, 'The second sentence follows!');
  const first = Geo.sentenceBoundsAt(idx, 2);
  assert.equal(idx.text.slice(first.start, first.end).trim(), 'Dr. Smith arrived.');
});

test('geometry: paragraph expansion follows line gaps, not item order', () => {
  const idx = indexFrom([
    item('Line one of paragraph.', 50, 700),
    item('Line two of paragraph.', 50, 688),
    item('A separated block.', 50, 600)
  ]);
  const p = Geo.paragraphBoundsAt(idx, 3);
  const block = idx.text.slice(p.start, p.end);
  assert.ok(block.startsWith('Line one'));
  assert.ok(block.includes('Line two'));
  assert.ok(!block.includes('separated'), 'the 8.8em gap ends the block');
});

test('geometry: two columns on one baseline stay separate paragraphs', () => {
  const idx = indexFrom([
    item('left column words here', 50, 700),
    item('right column words here', 360, 700)
  ]);
  const p = Geo.paragraphBoundsAt(idx, 2);
  const block = idx.text.slice(p.start, p.end);
  assert.ok(block.startsWith('left column'));
  assert.ok(!block.includes('right column'));
});

test('geometry: rotated text produces an oriented run, not a horizontal box', () => {
  // 90° display rotation: x advances down the screen, ascent points right.
  const vp = viewport({ transform: [0, 1, 1, 0, 0, 0], width: PAGE_H, height: PAGE_W, rotation: 90 });
  const idx = Geo.buildPageIndex(
    { items: [item('rotated', 50, 100, { width: 70 })], styles: STYLES },
    vp,
    {}
  );
  const run = Geo.runsForRange(idx, 0, 7)[0];
  assert.ok(near(run.angle, Math.PI / 2, 1e-6), `angle ${run.angle}`);
  assert.ok(near(run.w, 70 / PAGE_H, 1e-9), `width along the baseline ${run.w}`);
  assert.ok(near(run.h, 10 / PAGE_W, 1e-9), `height across it ${run.h}`);
});

test('geometry: merged runs on one line produce one rectangle per line', () => {
  const idx = indexFrom([
    item('first ', 50, 700, { width: 30 }),
    item('second ', 80, 700, { width: 35 }),
    item('third', 115, 700, { width: 25 })
  ]);
  const runs = Geo.runsForRange(idx, 0, idx.text.length);
  assert.equal(runs.length, 1);
  assert.ok(near(runs[0].w, 90 / PAGE_W, 1e-9));
});

test('geometry: a multi-line selection yields one rectangle per line', () => {
  const idx = indexFrom([
    item('first line of text', 50, 700),
    item('second line of text', 50, 688)
  ]);
  const runs = Geo.runsForRange(idx, 0, idx.text.length);
  assert.equal(runs.length, 2);
  assert.ok(runs[0].cy < runs[1].cy);
});

test('geometry: hit testing returns the character under the point', () => {
  const idx = indexFrom([item('The quick brown fox', 50, 700, { width: 190 })]);
  // Centre of "quick": characters 4..9 => 25..90 units from x=50.
  const offset = Geo.offsetAtPoint(idx, (50 + 60) / PAGE_W, 97 / PAGE_H);
  assert.ok(offset >= 4 && offset < 9, `offset ${offset}`);
});

test('geometry: runContains is orientation aware', () => {
  const rect = { cx: 0.5, cy: 0.5, w: 0.2, h: 0.05, angle: Math.PI / 2 };
  // Rotated 90°, the box is tall and narrow: a point 0.08 above centre is inside.
  assert.equal(Geo.runContains(rect, 0.5, 0.58), true);
  assert.equal(Geo.runContains(rect, 0.58, 0.5), false);
});

test('geometry: display rotation remaps stored rectangles about the page centre', () => {
  const rects = [{ cx: 0.2, cy: 0.3, w: 0.1, h: 0.02, angle: 0 }];
  const r90 = Geo.rotateRects(rects, 90);
  assert.ok(near(r90[0].cx, 0.7, 1e-9));
  assert.ok(near(r90[0].cy, 0.2, 1e-9));
  assert.ok(near(r90[0].w, 0.02, 1e-9));
  assert.ok(near(r90[0].h, 0.1, 1e-9));
  const back = Geo.rotateRects(r90, -90);
  assert.ok(near(back[0].cx, 0.2, 1e-9));
  assert.ok(near(back[0].cy, 0.3, 1e-9));
});

test('geometry: an empty page index is inert, not a crash', () => {
  const idx = indexFrom([]);
  assert.equal(idx.text, '');
  assert.deepEqual(Geo.runsForRange(idx, 0, 10), []);
  assert.equal(Geo.wordBoundsAt(idx, 0), null);
  assert.equal(Geo.sentenceBoundsAt(idx, 0), null);
  assert.equal(Geo.paragraphBoundsAt(idx, 0), null);
});
