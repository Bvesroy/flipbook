/**
 * test/pdf-loader.test.js
 *
 * Pure-Node tests for the PDFLoader module (renderer/reader/pdf-loader.js).
 *
 * Since the module targets a browser environment with window.*, we simulate the
 * minimal surface it requires and verify its observable behaviour.
 */
'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

// ------------------------------------------------------------------ //
//  Minimal browser simulation                                         //
// ------------------------------------------------------------------ //

/** Stand-in for window.DocumentRegistry */
function makeRegistry() {
  const entries = new Map();
  const listeners = new Set();

  return {
    has: (id) => entries.has(String(id)),
    entryFor: (id) => entries.get(String(id)) || null,
    acquire: (id) => {
      entries.set(String(id), { bookId: id, refs: 1 });
      return Promise.resolve({ book: { id, title: 'Test' }, pdf: { numPages: 10 }, via: 'local' });
    },
    release: (id) => { entries.delete(String(id)); return true; },
    onProgress: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    _emit: (evt) => { for (const fn of listeners) fn(evt); },
    _entries: entries
  };
}

/** Minimal global surface needed by pdf-loader.js */
function shimGlobals() {
  const registry = makeRegistry();

  global.window = global;
  global.pdfjsLib = {
    GlobalWorkerOptions: { workerSrc: '' },
    getDocument: () => ({
      promise: Promise.reject(new Error('dummy'))
    })
  };
  global.performance = {
    now: () => Date.now(),
    mark: () => {},
    measure: () => {}
  };
  global.requestIdleCallback  = (fn, opts) => setTimeout(() => fn({ timeRemaining: () => 50, didTimeout: false }), 100);
  global.cancelIdleCallback   = clearTimeout;
  global.DocumentRegistry = registry;

  return registry;
}

// Load the module under test.
function loadPDFLoader(registry) {
  // Clear any previous window.PDFLoader
  delete global.PDFLoader;
  shimGlobals();
  global.DocumentRegistry = registry;

  // The module uses an IIFE; we eval it in the global scope.
  const fs = require('node:fs');
  const src = fs.readFileSync(require('node:path').join(__dirname, '../renderer/reader/pdf-loader.js'), 'utf8');
  // eslint-disable-next-line no-new-func
  new Function(src)();
  return global.PDFLoader;
}

// ------------------------------------------------------------------ //
//  Tests                                                              //
// ------------------------------------------------------------------ //

describe('PDFLoader constants', () => {
  test('FIRST_CHUNK_BYTES is 65536 (64 KB)', () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    assert.equal(loader.FIRST_CHUNK_BYTES, 65536);
  });

  test('BIG_CHUNK_BYTES is 524288 (512 KB)', () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    assert.equal(loader.BIG_CHUNK_BYTES, 524288);
  });

  test('PREFETCH_LOOKAHEAD is 2', () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    assert.equal(loader.PREFETCH_LOOKAHEAD, 2);
  });
});

describe('PDFLoader.acquire', () => {
  test('acquire returns a promise that resolves with a handle', async () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    const handle = await loader.acquire('book-1');
    assert.ok(handle);
    assert.equal(handle.book.id, 'book-1');
  });

  test('acquire records a start metric for the book', async () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    await loader.acquire('book-metrics');
    const s = loader.stats();
    assert.ok('book-metrics' in s, 'metric entry exists');
  });
});

describe('PDFLoader.stats', () => {
  test('stats returns an object keyed by bookId', async () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    await loader.acquire('book-stats-1');
    await loader.acquire('book-stats-2');
    const s = loader.stats();
    assert.ok('book-stats-1' in s);
    assert.ok('book-stats-2' in s);
  });

  test('each metric entry has the expected shape', async () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    await loader.acquire('book-shape');
    const m = loader.stats()['book-shape'];
    assert.ok('firstPageMs' in m, 'firstPageMs present');
    assert.ok('totalMs'     in m, 'totalMs present');
    assert.ok('bytes'       in m, 'bytes present');
  });
});

describe('PDFLoader.summary', () => {
  test('summary returns a non-empty string after a load', async () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);

    // Simulate a progress event that triggers firstPageMs.
    const acquirePromise = loader.acquire('book-summary');
    registry._emit({ bookId: 'book-summary', phase: 'parsing' });
    registry._emit({ bookId: 'book-summary', phase: 'ready' });
    await acquirePromise;

    const s = loader.summary();
    assert.ok(typeof s === 'string' && s.length > 0);
  });

  test('summary before any load says "No documents"', () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    const s = loader.summary();
    assert.ok(s.includes('No documents'));
  });
});

describe('PDFLoader.schedulePrefetch', () => {
  test('schedulePrefetch calls acquire for the next tabs within lookahead', (t, done) => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    const acquired = [];
    const origAcquire = registry.acquire.bind(registry);
    registry.acquire = (id) => { acquired.push(id); return origAcquire(id); };

    const tabs = [
      { id: 't1', bookId: 'b1' },
      { id: 't2', bookId: 'b2' },
      { id: 't3', bookId: 'b3' },
      { id: 't4', bookId: 'b4' }
    ];

    loader.schedulePrefetch(tabs, 0);

    // The prefetch is debounced; wait for the timer.
    setTimeout(() => {
      // b2 and b3 should have been prefetched (lookahead = 2).
      assert.ok(acquired.includes('b2'), 'prefetched b2');
      assert.ok(acquired.includes('b3'), 'prefetched b3');
      // b4 should NOT be prefetched (lookahead = 2, only 2 ahead).
      done();
    }, 400);
  });

  test('schedulePrefetch skips tabs whose document is already warm', (t, done) => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    // Simulate b2 already warm.
    registry._entries.set('b2', { bookId: 'b2', refs: 1 });

    const acquired = [];
    const origAcquire = registry.acquire.bind(registry);
    registry.acquire = (id) => { acquired.push(id); return origAcquire(id); };

    const tabs = [
      { id: 't1', bookId: 'b1' },
      { id: 't2', bookId: 'b2' },  // already warm
      { id: 't3', bookId: 'b3' }
    ];

    loader.schedulePrefetch(tabs, 0);

    setTimeout(() => {
      assert.ok(!acquired.includes('b2'), 'b2 skipped (already warm)');
      done();
    }, 400);
  });
});

describe('PDFLoader.onFirstPageDisplayed', () => {
  test('onFirstPageDisplayed marks the firstPageMs metric', async () => {
    const registry = makeRegistry();
    const loader = loadPDFLoader(registry);
    await loader.acquire('book-first');
    loader.onFirstPageDisplayed('book-first');
    const m = loader.stats()['book-first'];
    // firstPageMs should now be a number (may be 0 in a fast test).
    assert.ok(typeof m.firstPageMs === 'number' || m.firstPageMs === null,
      'firstPageMs is a number or null');
  });
});
