/* ============================================================================
   Feature 42 — parameterized contract model:
     ratio clamping for 2/3/4 panes, divider bounds, orientation switches.
   See helpers.js for the ASSUMED floors documented alongside the binding text.
   ========================================================================== */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  MIN_RATIO,
  clampRatios,
  resizeDivider,
  switchOrientation,
  closeArray
} = require('./helpers');

// ---------------------------------------------------------------------------
// Ratio clamping — (paneCount, input ratios, expected ratios)
// ---------------------------------------------------------------------------
const RATIO_CASES = [
  { n: 2, in: [0.5, 0.5], out: [0.5, 0.5], why: 'default even split' },
  { n: 2, in: [0.2, 0.8], out: [0.2, 0.8], why: 'valid uneven split preserved' },
  { n: 2, in: [0.05, 0.95], out: [0.1, 0.9], why: 'low pane floored at 0.1' },
  { n: 2, in: [1.4, -0.4], out: [0.9, 0.1], why: 'high pane capped at 0.9' },
  { n: 2, in: [NaN, 1], out: [0.5, 0.5], why: 'non-finite falls back to even' },
  { n: 3, in: [1 / 3, 1 / 3, 1 / 3], out: [1 / 3, 1 / 3, 1 / 3], why: 'default thirds' },
  { n: 3, in: [0.6, 0.2, 0.2], out: [0.6, 0.2, 0.2], why: 'valid 60/20/20 preserved' },
  { n: 3, in: [0.95, 0.02, 0.03], out: [0.8, 0.1, 0.1], why: 'cap is 1-(n-1)*0.1 = 0.8' },
  { n: 3, in: [0.9, 0.9, 0.9], out: [1 / 3, 1 / 3, 1 / 3], why: 'all capped then renormalised' },
  { n: 4, in: [0.25, 0.25, 0.25, 0.25], out: [0.25, 0.25, 0.25, 0.25], why: 'default quarters' },
  { n: 4, in: [0.7, 0.1, 0.1, 0.1], out: [0.7, 0.1, 0.1, 0.1], why: 'cap is 1-(n-1)*0.1 = 0.7' },
  { n: 4, in: [0.95, 0.02, 0.02, 0.01], out: [0.7, 0.1, 0.1, 0.1], why: 'extremes clamped for 4 panes' },
  { n: 4, in: [0.1, 0.1, 0.1, 0.1], out: [0.25, 0.25, 0.25, 0.25], why: 'sum renormalised to 1' }
];

for (const c of RATIO_CASES) {
  test(`clampRatios(${c.n} panes): ${c.why}`, () => {
    const got = clampRatios(c.in, c.n);
    assert.ok(closeArray(got, c.out), `expected ${JSON.stringify(c.out)}, got ${JSON.stringify(got)}`);
    assert.equal(got.length, c.n);
    assert.ok(got.every((r) => r >= MIN_RATIO - 1e-12), 'every pane keeps the minimum');
    const sum = got.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `ratios sum to 1 (got ${sum})`);
  });
}

test('clampRatios falls back to equal weights for a wrong-length vector', () => {
  assert.ok(closeArray(clampRatios([0.5], 3), [1 / 3, 1 / 3, 1 / 3]));
  assert.ok(closeArray(clampRatios([0.1, 0.2, 0.3, 0.4], 2), [0.5, 0.5]));
  assert.ok(closeArray(clampRatios(null, 4), [0.25, 0.25, 0.25, 0.25]));
});

test('clampRatios does not mutate its input', () => {
  const input = [0.05, 0.95];
  const snapshot = input.slice();
  clampRatios(input, 2);
  assert.deepEqual(input, snapshot, 'caller-owned array untouched');
});

// ---------------------------------------------------------------------------
// Resize divider bounds — each pair keeps its sum and both panes >= MIN_RATIO
// ---------------------------------------------------------------------------
const DIVIDER_CASES = [
  { n: 2, ratios: [0.5, 0.5], d: 0, t: 0.8, out: [0.8, 0.2] },
  { n: 2, ratios: [0.5, 0.5], d: 0, t: 1, out: [0.9, 0.1], why: 'upper bound' },
  { n: 2, ratios: [0.5, 0.5], d: 0, t: 0, out: [0.1, 0.9], why: 'lower bound' },
  { n: 3, ratios: [1 / 3, 1 / 3, 1 / 3], d: 1, t: 0.6, out: [1 / 3, 1 / 3 + 1 / 3 - 0.1, 0.1] },
  { n: 3, ratios: [1 / 3, 1 / 3, 1 / 3], d: 0, t: 0.2, out: [0.2, 2 / 3 - 0.2, 1 / 3] },
  { n: 4, ratios: [0.25, 0.25, 0.25, 0.25], d: 0, t: 0.5, out: [0.4, 0.1, 0.25, 0.25] },
  { n: 4, ratios: [0.25, 0.25, 0.25, 0.25], d: 2, t: 0.3, out: [0.25, 0.25, 0.3, 0.2] }
];

for (const c of DIVIDER_CASES) {
  test(`resizeDivider(n=${c.n}, d=${c.d}, t=${c.t})${c.why ? `: ${c.why}` : ''}`, () => {
    const got = resizeDivider(c.ratios, c.d, c.t);
    assert.ok(closeArray(got, c.out), `expected ${JSON.stringify(c.out)}, got ${JSON.stringify(got)}`);
    const beforeSum = c.ratios[c.d] + c.ratios[c.d + 1];
    const afterSum = got[c.d] + got[c.d + 1];
    assert.ok(Math.abs(beforeSum - afterSum) < 1e-9, 'pair sum preserved');
    for (let i = 0; i < c.n; i += 1) assert.ok(got[i] >= MIN_RATIO - 1e-12, `pane ${i} above floor`);
  });
}

const BAD_DIVIDERS = [
  { n: 2, d: -1, t: 0.5, why: 'negative divider' },
  { n: 2, d: 2, t: 0.5, why: 'last pane is not a divider' },
  { n: 3, d: 3, t: 0.5, why: 'divider index equals pane count' },
  { n: 4, d: 4, t: 0.5, why: 'divider out of range for 4 panes' },
  { n: 4, d: 1.5, t: 0.5, why: 'fractional divider' },
  { n: 2, d: 0, t: NaN, why: 'NaN fraction' },
  { n: 2, d: 0, t: Infinity, why: 'infinite fraction' },
  { n: 2, d: 0, t: '0.5', why: 'string fraction' }
];
for (const c of BAD_DIVIDERS) {
  test(`resizeDivider rejects ${c.why}`, () => {
    assert.throws(() => resizeDivider(Array.from({ length: c.n }, () => 1 / c.n), c.d, c.t),
      (e) => e && e.code === 'EINVAL');
  });
}

// ---------------------------------------------------------------------------
// Orientation switches preserve the rest of the layout
// ---------------------------------------------------------------------------
const BASE_LAYOUT = Object.freeze({
  orientation: 'horizontal',
  paneCount: 3,
  ratios: Object.freeze([0.2, 0.3, 0.5]),
  syncMode: 'proportional',
  links: Object.freeze([[0, 2]]),
  panes: Object.freeze([
    Object.freeze({ index: 0, bookId: 10 }),
    Object.freeze({ index: 1, bookId: 20 }),
    Object.freeze({ index: 2, bookId: 30 })
  ])
});

for (const orientation of ['horizontal', 'vertical']) {
  test(`switchOrientation to ${orientation} changes only the axis`, () => {
    const got = switchOrientation(BASE_LAYOUT, orientation);
    assert.equal(got.orientation, orientation);
    assert.equal(got.paneCount, BASE_LAYOUT.paneCount);
    assert.deepEqual(got.ratios, [...BASE_LAYOUT.ratios]);
    assert.equal(got.syncMode, BASE_LAYOUT.syncMode);
    assert.deepEqual(got.links, BASE_LAYOUT.links.map((g) => [...g]));
    assert.deepEqual(got.panes, BASE_LAYOUT.panes.map((p) => ({ ...p })));
    assert.equal(BASE_LAYOUT.orientation, 'horizontal', 'source layout untouched');
  });
}

for (const bad of ['diagonal', '', null, undefined, 1, {}]) {
  test(`switchOrientation rejects ${JSON.stringify(bad)}`, () => {
    assert.throws(() => switchOrientation(BASE_LAYOUT, bad), (e) => e && e.code === 'EINVAL');
  });
}

test('switchOrientation rejects a non-object layout', () => {
  assert.throws(() => switchOrientation(null, 'vertical'), (e) => e && e.code === 'EINVAL');
  assert.throws(() => switchOrientation([], 'vertical'), (e) => e && e.code === 'EINVAL');
});
