/* ============================================================================
   Feature 42 — parameterized contract model:
     sync target resolution (independent / synchronized / proportional /
     manual) and linked page navigation with UNEQUAL page counts.
   ========================================================================== */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveSyncTargets, applySync, close } = require('./helpers');

// Deliberately unequal books: 100 / 40 / 250 pages.
const PANES = Object.freeze([
  Object.freeze({ index: 0, bookId: 10, page: 5, pageCount: 100 }),
  Object.freeze({ index: 1, bookId: 20, page: 5, pageCount: 40 }),
  Object.freeze({ index: 2, bookId: 30, page: 5, pageCount: 250 })
]);

const TARGET_CASES = [
  {
    mode: 'independent', source: 0, page: 5, links: null,
    out: [{ index: 0, page: 5 }], why: 'only the turning pane moves'
  },
  {
    mode: 'manual', source: 0, page: 5, links: null,
    out: [{ index: 0, page: 5 }], why: 'manual has no automatic targets'
  },
  {
    mode: 'synchronized', source: 0, page: 5, links: null,
    out: [{ index: 0, page: 5 }, { index: 1, page: 5 }, { index: 2, page: 5 }],
    why: 'same absolute page everywhere'
  },
  {
    mode: 'synchronized', source: 0, page: 60, links: null,
    out: [{ index: 0, page: 60 }, { index: 1, page: 40 }, { index: 2, page: 60 }],
    why: 'short book clamped to its last page'
  },
  {
    mode: 'proportional', source: 0, page: 5, links: null,
    out: [{ index: 0, page: 5 }, { index: 1, page: 2 }, { index: 2, page: 13 }],
    why: '5/100 -> 2/40 and 13/250'
  },
  {
    mode: 'proportional', source: 0, page: 100, links: null,
    out: [{ index: 0, page: 100 }, { index: 1, page: 40 }, { index: 2, page: 250 }],
    why: 'end of source maps to end of every book'
  },
  {
    mode: 'synchronized', source: 1, page: 30, links: null,
    out: [{ index: 0, page: 30 }, { index: 1, page: 30 }, { index: 2, page: 30 }],
    why: 'turning the short book synchronises upward'
  },
  {
    mode: 'proportional', source: 1, page: 30, links: null,
    out: [{ index: 0, page: 75 }, { index: 1, page: 30 }, { index: 2, page: 188 }],
    why: '30/40 -> 75/100 and 188/250'
  },
  {
    mode: 'synchronized', source: 0, page: 50, links: [[0, 2]],
    out: [{ index: 0, page: 50 }, { index: 2, page: 50 }],
    why: 'link group excludes the unlinked pane'
  },
  {
    mode: 'proportional', source: 0, page: 50, links: [[0, 2]],
    out: [{ index: 0, page: 50 }, { index: 2, page: 125 }],
    why: 'linked proportional navigation across unequal counts'
  },
  {
    mode: 'synchronized', source: 1, page: 10, links: [[0, 2]],
    out: [{ index: 1, page: 10 }], why: 'unlinked source stays independent'
  },
  {
    mode: 'proportional', source: 1, page: 40, links: [[0, 1]],
    out: [{ index: 0, page: 100 }, { index: 1, page: 40 }],
    why: 'linked proportional navigation from short book to long'
  }
];

for (const c of TARGET_CASES) {
  test(`resolveSyncTargets ${c.mode} from pane ${c.source} page ${c.page}: ${c.why}`, () => {
    const got = resolveSyncTargets({ panes: PANES, sourceIndex: c.source, mode: c.mode, page: c.page, links: c.links });
    assert.deepEqual(got, c.out);
    for (const target of got) {
      const pane = PANES[target.index];
      assert.ok(target.page >= 1 && target.page <= pane.pageCount,
        `pane ${target.index} page ${target.page} inside 1..${pane.pageCount}`);
    }
    const sourceEntry = got.find((u) => u.index === c.source);
    assert.ok(sourceEntry, 'source pane is always in the result');
    assert.equal(sourceEntry.page, c.page, 'source lands exactly on the requested page');
  });
}

test('proportional resolution keeps the source fraction (unequal counts)', () => {
  const source = PANES[0];
  for (const page of [1, 10, 25, 50, 75, 99, 100]) {
    const got = resolveSyncTargets({ panes: PANES, sourceIndex: 0, mode: 'proportional', page });
    const b = got.find((u) => u.index === 1);
    const c = got.find((u) => u.index === 2);
    assert.ok(Math.abs(b.page / 40 - page / 100) <= 1 / 40, `page ${page}: short book fraction within one page`);
    assert.ok(Math.abs(c.page / 250 - page / 100) <= 1 / 250, `page ${page}: long book fraction within one page`);
    assert.equal(source.pageCount, 100);
  }
});

test('applySync moves only resolved panes and leaves the others untouched', () => {
  const updates = resolveSyncTargets({
    panes: PANES, sourceIndex: 0, mode: 'synchronized', page: 42, links: [[0, 2]]
  });
  const next = applySync(PANES, updates);
  assert.equal(next[0].page, 42);
  assert.equal(next[1].page, 5, 'unlinked pane keeps its page');
  assert.equal(next[2].page, 42);
  assert.deepEqual(next.map((p) => p.bookId), [10, 20, 30], 'book assignments untouched');
  assert.equal(PANES[0].page, 5, 'input model not mutated');
});

test('applySync accepts an empty update list without changing anything', () => {
  assert.deepEqual(applySync(PANES, []), PANES.map((p) => ({ ...p })));
});

const BAD_TARGETS = [
  { input: { panes: PANES, sourceIndex: 0, mode: 'random', page: 5 }, why: 'unknown sync mode' },
  { input: { panes: PANES, sourceIndex: 0, mode: null, page: 5 }, why: 'null sync mode' },
  { input: { panes: PANES, sourceIndex: -1, mode: 'synchronized', page: 5 }, why: 'negative source index' },
  { input: { panes: PANES, sourceIndex: 3, mode: 'synchronized', page: 5 }, why: 'source index out of range' },
  { input: { panes: PANES, sourceIndex: 1.5, mode: 'synchronized', page: 5 }, why: 'fractional source index' },
  { input: { panes: PANES, sourceIndex: 0, mode: 'synchronized', page: 0 }, why: 'page zero' },
  { input: { panes: PANES, sourceIndex: 0, mode: 'synchronized', page: 101 }, why: 'page past source count' },
  { input: { panes: PANES, sourceIndex: 0, mode: 'synchronized', page: 1.5 }, why: 'fractional page' },
  { input: { panes: PANES, sourceIndex: 0, mode: 'synchronized', page: NaN }, why: 'NaN page' },
  { input: { panes: [], sourceIndex: 0, mode: 'synchronized', page: 1 }, why: 'no panes' },
  { input: { panes: null, sourceIndex: 0, mode: 'synchronized', page: 1 }, why: 'null panes' },
  { input: { panes: [{ index: 0, pageCount: 0 }], sourceIndex: 0, mode: 'synchronized', page: 1 }, why: 'zero page count' }
];

for (const c of BAD_TARGETS) {
  test(`resolveSyncTargets rejects ${c.why}`, () => {
    assert.throws(() => resolveSyncTargets(c.input), (e) => e && e.code === 'EINVAL');
  });
}

test('linked navigation clamps at both ends of the shorter book', () => {
  const linked = [[0, 1]];
  const first = resolveSyncTargets({ panes: PANES, sourceIndex: 0, mode: 'synchronized', page: 1, links: linked });
  assert.deepEqual(first, [{ index: 0, page: 1 }, { index: 1, page: 1 }]);
  const last = resolveSyncTargets({ panes: PANES, sourceIndex: 0, mode: 'synchronized', page: 100, links: linked });
  assert.deepEqual(last, [{ index: 0, page: 100 }, { index: 1, page: 40 }]);
  assert.ok(close(last[1].page / 40, 1), 'short book reaches its own last page, not the source page');
});
