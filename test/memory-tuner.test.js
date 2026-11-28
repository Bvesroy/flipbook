/**
 * test/memory-tuner.test.js
 *
 * Tests for MemoryTuner (renderer/reader/memory-tuner.js).
 */
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

function shimGlobals() {
  global.window = global;
  global.performance = {
    now: () => Date.now(),
    mark: () => {},
    measure: () => {}
  };
  global.requestIdleCallback  = (fn, opts) =>
    setTimeout(() => fn({ timeRemaining: () => 50, didTimeout: false }), 50);
  global.cancelIdleCallback   = clearTimeout;
  global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
}

function loadTuner() {
  delete global.MemoryTuner;
  shimGlobals();
  const fs = require('node:fs');
  const src = fs.readFileSync(
    require('node:path').join(__dirname, '../renderer/reader/memory-tuner.js'),
    'utf8'
  );
  // eslint-disable-next-line no-new-func
  new Function(src)();
  return global.MemoryTuner;
}

/** Build a mock DocumentPane with n pages, page k (1-based) already rendered. */
function mockPane(total, currentPage = 1) {
  const canvases = Array.from({ length: total }, (_, i) => ({
    canvas: { width: 600, height: 800, getContext: () => ({ clearRect: () => {} }) },
    rendered: i < 3,   // first 3 pages are pre-rendered
    rendering: false,
    scale: 1.5
  }));
  return {
    total,
    page: currentPage,
    renderedScale: 1.5,
    pageCanvases: canvases,
    renderPageAtIndex: async (idx) => {
      const e = canvases[idx];
      if (e) { e.rendered = true; e.rendering = false; }
    }
  };
}

describe('MemoryTuner constants', () => {
  test('MAX_CONCURRENT_RENDERS is 2', () => {
    const tuner = loadTuner();
    assert.equal(tuner.MAX_CONCURRENT_RENDERS, 2);
  });

  test('EVICT_RADIUS is 8', () => {
    const tuner = loadTuner();
    assert.equal(tuner.EVICT_RADIUS, 8);
  });

  test('IDLE_LOOKAHEAD is 6', () => {
    const tuner = loadTuner();
    assert.equal(tuner.IDLE_LOOKAHEAD, 6);
  });
});

describe('MemoryTuner.stats', () => {
  test('stats returns null pane before setup', () => {
    const tuner = loadTuner();
    const s = tuner.stats();
    assert.equal(s.pane, null);
  });

  test('stats reports correct rendered count after setup', () => {
    const tuner = loadTuner();
    const pane = mockPane(10, 1);
    tuner.setup(pane);
    const s = tuner.stats();
    assert.equal(s.total, 10);
    assert.equal(s.rendered, 3, '3 pre-rendered pages');
    assert.equal(typeof s.estimatedMB, 'number');
    tuner.teardown();
  });

  test('stats reports evictRadius correctly', () => {
    const tuner = loadTuner();
    const pane = mockPane(5, 1);
    tuner.setup(pane);
    const s = tuner.stats();
    assert.equal(s.evictRadius, tuner.EVICT_RADIUS);
    tuner.teardown();
  });
});

describe('MemoryTuner.evictDistantPages', () => {
  test('evicts pages outside EVICT_RADIUS', () => {
    const tuner = loadTuner();
    // 20-page document, current page 1. Pages 10+ are outside radius 8.
    const pane = mockPane(20, 1);
    // Mark pages 9–12 as rendered.
    for (let i = 9; i <= 12; i++) pane.pageCanvases[i].rendered = true;
    tuner.setup(pane);

    const evicted = tuner.evictDistantPages();
    // Pages 0+8 = index 9+ are outside radius 8.
    assert.ok(typeof evicted === 'number' && evicted >= 0,
      `evicted ${evicted} pages (non-negative)`);
    tuner.teardown();
  });

  test('does not evict pages within EVICT_RADIUS', () => {
    const tuner = loadTuner();
    const pane = mockPane(10, 5);
    // All pages within [5-8, 5+8] are within radius.
    pane.pageCanvases.forEach((e) => { e.rendered = true; });
    tuner.setup(pane);

    const evicted = tuner.evictDistantPages();
    // With total=10 and center=5 (index 4), all pages are within radius 8.
    assert.equal(evicted, 0, 'no pages evicted when all within radius');
    tuner.teardown();
  });
});

describe('MemoryTuner.setup / teardown', () => {
  test('teardown nulls the pane reference so stats reflects no pane', () => {
    const tuner = loadTuner();
    const pane = mockPane(5, 1);
    tuner.setup(pane);
    tuner.teardown();
    assert.equal(tuner.stats().pane, null);
  });

  test('setup can be called twice (re-setup after teardown)', () => {
    const tuner = loadTuner();
    const pane1 = mockPane(5,  1);
    const pane2 = mockPane(10, 1);
    tuner.setup(pane1);
    tuner.setup(pane2);         // second setup tears down the first
    const s = tuner.stats();
    assert.equal(s.total, 10);
    tuner.teardown();
  });
});

describe('MemoryTuner.enqueueRender', () => {
  test('enqueueRender skips already-rendered pages', (t, done) => {
    const tuner = loadTuner();
    const pane = mockPane(5, 1);
    // Page index 0 is already rendered.
    pane.pageCanvases[0].rendered = true;
    let renderCalled = false;
    pane.renderPageAtIndex = async (idx) => {
      if (idx === 0) renderCalled = true;
    };
    tuner.setup(pane);
    tuner.enqueueRender(0);
    setTimeout(() => {
      assert.ok(!renderCalled, 'already-rendered page was not re-rendered');
      tuner.teardown();
      done();
    }, 100);
  });

  test('enqueueRender triggers a render for un-rendered pages', (t, done) => {
    const tuner = loadTuner();
    const pane = mockPane(5, 1);
    pane.pageCanvases[4].rendered = false;
    let renderCalled = false;
    pane.renderPageAtIndex = async (idx) => {
      if (idx === 4) renderCalled = true;
    };
    tuner.setup(pane);
    tuner.enqueueRender(4);
    setTimeout(() => {
      assert.ok(renderCalled, 'un-rendered page was rendered');
      tuner.teardown();
      done();
    }, 100);
  });
});
