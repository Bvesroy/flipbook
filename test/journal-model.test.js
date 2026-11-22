// test/journal-model.test.js
// The journal document type: its stored shape, its render model, and the
// pdf.js-compatible adapter the reader draws it through.
//
// These are pure functions, so they run under ELECTRON_RUN_AS_NODE with no
// window. They assert geometry and text, not source text: an adapter that
// returns a page object with the wrong viewport fails here.
const test = require('node:test');
const assert = require('node:assert');

const schema = require('../main/journal/schema.js');
const Model = require('../renderer/journal/model.js');
const Renderer = require('../renderer/journal/page-renderer.js');
const JournalDocument = require('../renderer/journal/document.js');

function journal(patch = {}) {
  return schema.createJournal({
    title: 'Field Notes',
    format: { preset: 'a5' },
    paper: { type: 'ruled' },
    pageCount: 6,
    ...patch
  });
}

test('schema: a journal normalises to a stable, bounded document', () => {
  const doc = schema.createJournal({ title: '  Field   Notes  ', pageCount: 4 });
  assert.equal(doc.kind, 'journal');
  assert.equal(doc.title, 'Field Notes');
  assert.equal(doc.pageCount, 4);
  assert.equal(doc.pages.length, 4);
  assert.equal(doc.pages[0].number, 1);
  assert.ok(doc.id.startsWith('journal_'));
  // Every page knows its format, so a page can be laid out on its own.
  assert.deepEqual({ w: doc.format.width, h: doc.format.height }, { w: 420, h: 595 });
});

test('schema: hostile input is coerced, not trusted', () => {
  const doc = schema.normalizeJournal({
    id: 'x'.repeat(500),
    title: { not: 'a string' },
    pageCount: -12,
    pages: [
      {
        background: 'gold-leaf',
        paper: { type: 'lava', ruleSpacing: 1e9, margin: -40 },
        text: [{ style: 'shout', text: 'hello', size: 400, x: 4, y: -9, width: 0 }],
        strokes: [
          { points: [[2, -1], [0.5, 0.5]], color: 'red', width: 900 },
          { points: [[0.1, 0.1]] }
        ]
      }
    ]
  });
  assert.equal(doc.pages.length, 1);
  assert.equal(doc.pages[0].background, 'ruled');
  assert.equal(doc.pages[0].paper.ruleSpacing, 64);
  assert.equal(doc.pages[0].paper.margin, 0);
  assert.equal(doc.pages[0].text[0].style, 'body');
  assert.equal(doc.pages[0].text[0].size, 96);
  assert.equal(doc.pages[0].text[0].x, 1);
  assert.equal(doc.pages[0].text[0].y, 0);
  // A one-point "stroke" is not a stroke and is dropped rather than drawn.
  assert.equal(doc.pages[0].strokes.length, 1);
  assert.ok(doc.id.length <= 64);
});

test('schema: a journal projects the same book handle a PDF returns', () => {
  const doc = journal({ title: 'Atlas' });
  const book = schema.toBookRecord(doc);
  assert.equal(book.id, `journal:${doc.id}`);
  assert.equal(book.pageCount, doc.pageCount);
  assert.equal(schema.journalIdFromBookId(book.id), doc.id);
  assert.equal(schema.journalIdFromBookId('12'), null);
  assert.equal(schema.journalBookId(doc.id), book.id);
});

test('model: paper types resolve to a palette and a ruling', () => {
  for (const type of Model.PAPER_TYPES) {
    const paper = Model.paperFor(type);
    assert.match(paper.background, /^#[0-9a-f]{6}$/i, `${type} needs a colour`);
    assert.match(paper.ink, /^#[0-9a-f]{6}$/i, `${type} needs an ink`);
    if (type === 'ruled') assert.equal(paper.rule, 'lines');
    if (type === 'grid') assert.equal(paper.rule, 'grid');
    if (type === 'dotted') assert.equal(paper.rule, 'dots');
    if (type === 'plain') assert.equal(paper.rule, null);
    // Rulings are drawn in the journal's accent, so a paper with a rule must
    // carry a resolvable rule colour.
    if (paper.rule) assert.match(paper.ruleColor, /^rgba\(/);
  }
});

test('model: a page keeps its handwriting and its text, and drops junk', () => {
  const doc = journal({ pageCount: 2 });
  const page = Model.pageModel(
    {
      background: 'dotted',
      text: [{ style: 'heading', text: 'Chapter' }, { text: '' }],
      strokes: [
        { points: [[0.1, 0.2], [0.3, 0.4]], tool: 'brush', width: 3 },
        { points: [] }
      ]
    },
    0,
    doc
  );
  assert.equal(page.background, 'dotted');
  assert.equal(page.paper.rule, 'dots');
  assert.equal(page.text.length, 1);
  assert.equal(page.text[0].style, 'heading');
  assert.equal(page.strokes.length, 1);
  assert.equal(page.strokes[0].tool, 'brush');
});

test('model: view modes and speeds are closed vocabularies', () => {
  assert.deepEqual([...Model.VIEW_MODES], ['book', 'single', 'double', 'scroll', 'grid']);
  assert.equal(Model.flipTime('instant'), 160);
  assert.equal(Model.flipTime('normal'), 500);
  assert.equal(Model.flipTime('nonsense'), 500);
  // Out-of-range numeric speeds clamp instead of producing a zero-length flip.
  assert.equal(Model.flipTime(1), 80);
  assert.equal(Model.flipTime(99999), 2000);
});

test('model: page order follows reading direction', () => {
  const ltr = journal({ pageCount: 6, direction: 'ltr' });
  assert.deepEqual(Model.physicalOrder(ltr, 1), [1, 2]);
  assert.deepEqual(Model.physicalOrder(ltr, 5), [5, 6]);
  assert.deepEqual(Model.physicalOrder(ltr, 6), [6, null]);
  const rtl = journal({ pageCount: 6, direction: 'rtl' });
  // A right-to-left book mirrors the pairing but never renumbers a page.
  assert.deepEqual(Model.physicalOrder(rtl, 1), [2, 1]);
});

test('model: a spread pairs pages and single mode does not', () => {
  assert.deepEqual(Model.spreadOf(0, 'double'), { left: 0, right: 1, spread: [0, 1] });
  assert.deepEqual(Model.spreadOf(3, 'double'), { left: 2, right: 3, spread: [2, 3] });
  assert.deepEqual(Model.spreadOf(3, 'single'), { left: 3, right: null, spread: [3] });
});

test('model: contents come from the authored toc, or from headings', () => {
  const authored = journal({ pageCount: 4, toc: [{ page: 3, title: 'Middle', level: 1 }] });
  assert.deepEqual(Model.tocOf(authored), [{ page: 3, title: 'Middle', level: 1 }]);

  const derived = journal({ pageCount: 4 });
  derived.pages[1].text = [{ style: 'heading', text: 'Second Thought' }];
  const toc = Model.tocOf(derived);
  assert.equal(toc.length, 1);
  assert.equal(toc[0].page, 2);
  assert.equal(toc[0].title, 'Second Thought');
  assert.equal(Model.pageLabel(derived, 2), 'Second Thought');
  assert.equal(Model.pageLabel(derived, 3), 'Page 3');
});

test('renderer: page text is readable and searchable without a canvas', () => {
  const page = {
    decorations: { header: 'Winter' },
    text: [{ text: 'the quick brown fox' }, { text: 'jumps over the lazy dog' }]
  };
  assert.equal(Renderer.pageText(page), 'Winter the quick brown fox jumps over the lazy dog');
});

test('renderer: a page paints without a browser canvas', async () => {
  const calls = new Set();
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'measureText') return (str) => ({ width: String(str).length * 6 });
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop() {} });
        }
        if (prop === 'canvas') return { width: 420, height: 595 };
        return (...args) => {
          calls.add(String(prop));
          return args.length ? undefined : undefined;
        };
      },
      set() {
        return true;
      }
    }
  );
  assert.doesNotThrow(() =>
    Renderer.draw(ctx, { page: { text: [{ text: 'hello' }], strokes: [{ points: [[0.1, 0.1], [0.9, 0.9]] }] }, index: 0, width: 420, height: 595 })
  );
  assert.ok(calls.has('fillRect'), 'the paper was filled');
  assert.ok(calls.has('fillText') || calls.has('stroke'), 'something was drawn on it');
});

test('adapter: a journal is a pdf.js document as far as the reader is concerned', async () => {
  const doc = journal({ pageCount: 8 });
  const pdf = JournalDocument.create(doc);

  assert.equal(pdf.numPages, 8);
  assert.equal(pdf.kind, 'journal');

  const page = await pdf.getPage(3);
  assert.equal(page.pageNumber, 3);

  const vp = page.getViewport({ scale: 1 });
  assert.equal(vp.width, doc.format.width);
  assert.equal(vp.height, doc.format.height);
  assert.deepEqual(vp.transform, [1, 0, 0, -1, 0, doc.format.height]);

  const zoomed = page.getViewport({ scale: 2 });
  assert.equal(zoomed.width, doc.format.width * 2);
  // Page space is bottom-left: converting a top-left CSS point and back is an
  // identity, which is what keeps the text layer and highlights aligned.
  const [px, py] = zoomed.convertToViewportPoint(10, 20);
  assert.deepEqual(zoomed.convertToPdfPoint(px, py), [10, 20]);
});

test('adapter: text content carries pdf.js item geometry', async () => {
  const doc = journal({ pageCount: 2, format: { preset: 'a4' } });
  doc.pages[1].text = [{ style: 'heading', text: 'A heading worth selecting' }];
  const pdf = JournalDocument.create(doc);
  const page = await pdf.getPage(2);
  const content = await page.getTextContent({ includeMarkedContent: false });
  assert.ok(content.items.length >= 1);
  for (const item of content.items) {
    assert.equal(item.transform.length, 6);
    assert.ok(Number.isFinite(item.width), 'width is measurable');
    assert.ok(item.height > 0);
    assert.ok(content.styles[item.fontName], 'every item names a declared style');
  }
  const text = content.items.map((i) => i.str).join(' ');
  assert.match(text, /A heading worth selecting/);
  // A line's baseline sits inside the page, not above or below it.
  const first = content.items[0];
  assert.ok(first.transform[5] > 0 && first.transform[5] < doc.format.height);
});

test('adapter: search finds pages and reports an excerpt', () => {
  const doc = journal({ pageCount: 4 });
  doc.pages[2].text = [{ text: 'the lighthouse keeper wrote every night' }];
  const pdf = JournalDocument.create(doc);
  const hits = pdf.search('lighthouse');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].page, 3);
  assert.match(hits[0].excerpt, /lighthouse/);
  assert.deepEqual(pdf.search(''), []);
  assert.deepEqual(pdf.search('nothing like this appears'), []);
});

test('adapter: render paints the page and a cleaned page stops painting', async () => {
  const called = [];
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'measureText') return (str) => ({ width: String(str).length * 6 });
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop() {} });
        }
        if (prop === 'canvas') return { width: 420, height: 595 };
        return (...args) => {
          called.push([String(prop), args.length]);
        };
      },
      set() {
        return true;
      }
    }
  );
  const doc = journal({ pageCount: 2 });
  const pdf = JournalDocument.create(doc);
  const page = await pdf.getPage(1);
  await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: 1 }) }).promise;
  assert.ok(called.some(([name]) => name === 'fillRect'), 'the paper was filled');

  page.cleanup();
  const before = called.length;
  await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: 1 }) }).promise;
  assert.equal(called.length, before, 'a cleaned page paints nothing');
});
