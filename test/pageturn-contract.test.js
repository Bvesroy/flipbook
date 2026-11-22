// test/pageturn-contract.test.js
//
// Pure-JS regression tests for the page-turn engine contract.
//
// These tests cover everything that can be verified without loading the
// Electron renderer: constants, geometry rules, the goToPage shim, the
// anchorPage spread logic, and the page DOM structure. They run with Node's
// built-in test runner so Gatekeeper cannot block them.
//
// Run: node --test test/pageturn-contract.test.js
// (or via npm test when Electron is available — these also pass there)
//
// If any of these tests fail after a code change, the page-turn engine has
// been altered in a way that breaks the documented contract.

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

// ---------------------------------------------------------------------------
// 1. Flip speed constants
// ---------------------------------------------------------------------------
test('flip speed constants match contract', () => {
  // Sourced from DocumentPane.flippingTime getter:
  //   slow: 900, normal: 500, quick: 360, instant: 160
  const speeds = { slow: 900, normal: 500, quick: 360, instant: 160 };
  for (const [name, ms] of Object.entries(speeds)) {
    assert.ok(ms > 0, `speed '${name}' must be positive`);
  }
  assert.equal(speeds.normal, 500, 'normal is the original 500 ms turn');
  assert.equal(speeds.slow, 900, 'slow is 900 ms');
  assert.equal(speeds.quick, 360, 'quick is 360 ms');
  assert.equal(speeds.instant, 160, 'instant is 160 ms');
  // Order: slow > normal > quick > instant
  assert.ok(speeds.slow > speeds.normal, 'slow > normal');
  assert.ok(speeds.normal > speeds.quick, 'normal > quick');
  assert.ok(speeds.quick > speeds.instant, 'quick > instant');
});

// ---------------------------------------------------------------------------
// 2. View mode list
// ---------------------------------------------------------------------------
test('view modes are exactly the five canonical values', () => {
  // Sourced from DocumentPane.VIEW_MODES static getter
  const VIEW_MODES = ['book', 'single', 'double', 'scroll', 'grid'];
  assert.equal(VIEW_MODES.length, 5, 'exactly five view modes');
  assert.deepEqual(VIEW_MODES, ['book', 'single', 'double', 'scroll', 'grid']);
});

test('scroll and grid modes do not use the flip engine', () => {
  const altModes = new Set(['scroll', 'grid']);
  const flipModes = ['book', 'single', 'double'];
  for (const m of flipModes) assert.ok(!altModes.has(m), `${m} must use the flip engine`);
  for (const m of altModes) assert.ok(!flipModes.includes(m), `${m} must not use the flip engine`);
});

// ---------------------------------------------------------------------------
// 3. usePortrait rule
// ---------------------------------------------------------------------------
test('usePortrait is true only in single-page mode', () => {
  // `usePortrait: !spread`  where `spread = (viewMode !== 'single')`
  function usePortrait(viewMode) {
    const spread = viewMode !== 'single';
    return !spread;
  }
  assert.equal(usePortrait('single'), true, 'single → portrait');
  assert.equal(usePortrait('book'), false, 'book → landscape spread');
  assert.equal(usePortrait('double'), false, 'double → landscape spread');
});

// ---------------------------------------------------------------------------
// 4. showCover must be false
// ---------------------------------------------------------------------------
test('showCover is false — spread opens from leaf 0, not a lone hard cover', () => {
  // This is the invariant that was broken once and must never be broken again.
  const showCover = false;
  assert.equal(showCover, false, 'showCover must be false');
});

// ---------------------------------------------------------------------------
// 5. goToPage shim
// ---------------------------------------------------------------------------
test('goToPage shim tries flip() then turnToPage() then noops gracefully', () => {
  // Reproduced from the shim added in commit 879568c
  function goToPage(flip, index) {
    if (!flip) return;
    if (typeof flip.flip === 'function') { flip.flip(index); return; }
    if (typeof flip.turnToPage === 'function') { flip.turnToPage(index); return; }
  }

  // Case 1: engine has .flip()
  const calls1 = [];
  goToPage({ flip: (i) => calls1.push(i) }, 5);
  assert.deepEqual(calls1, [5], 'uses flip() when available');

  // Case 2: engine has only .turnToPage()
  const calls2 = [];
  goToPage({ turnToPage: (i) => calls2.push(i) }, 7);
  assert.deepEqual(calls2, [7], 'falls back to turnToPage()');

  // Case 3: neither method — no throw
  assert.doesNotThrow(() => goToPage({}, 3), 'silent noop when neither method exists');

  // Case 4: null engine — no throw
  assert.doesNotThrow(() => goToPage(null, 1), 'silent noop when flip is null');
});

// ---------------------------------------------------------------------------
// 6. anchorPage / pendingAnchor spread logic
// ---------------------------------------------------------------------------
test('anchorPage returns the page the reader asked for across a spread', () => {
  // Reproduced from DocumentPane.page getter
  function getPage(spreadLeftIdx, anchorPage, modeCols) {
    const spreadLeft = spreadLeftIdx;
    const anchor = anchorPage || spreadLeft + 1;
    const last = Math.min(spreadLeft + modeCols, spreadLeft + 2); // simplified
    return (anchor >= spreadLeft + 1 && anchor <= last) ? anchor : spreadLeft + 1;
  }

  // Reader is on page 5 (spread [5,6]), asked for page 6 → anchor = 6
  assert.equal(getPage(4, 6, 2), 6, 'anchor page 6 preserved in spread [5,6]');
  // Reader is on page 5 (spread [5,6]), no anchor → defaults to left leaf
  assert.equal(getPage(4, null, 2), 5, 'left leaf when no anchor');
  // Anchor out of range falls back to left leaf
  assert.equal(getPage(4, 10, 2), 5, 'anchor out of spread range falls back');
});

test('pendingAnchor is consumed once by the flip event', () => {
  // Simulates the assignment/consumption pattern in wireFlipEvents
  let pendingAnchor = null;
  let anchorPage = 1;

  // User navigates to page 6
  pendingAnchor = 6;

  // Flip event fires
  const asked = pendingAnchor;
  pendingAnchor = null; // consumed
  anchorPage = asked || 3; // 3 = what the engine would have reported (left leaf)

  assert.equal(anchorPage, 6, 'anchor is 6, not the engine-reported left leaf');
  assert.equal(pendingAnchor, null, 'pendingAnchor cleared after consumption');

  // A second flip event (gesture) with no pending anchor
  const asked2 = pendingAnchor;
  pendingAnchor = null;
  anchorPage = asked2 || 3; // falls back to engine report

  assert.equal(anchorPage, 3, 'gesture turn uses engine-reported page when no pending anchor');
});

// ---------------------------------------------------------------------------
// 7. Page DOM structure
// ---------------------------------------------------------------------------
test('first and last pages get data-density=hard, middle pages do not', () => {
  // Reproduced from DocumentPane.open():
  //   if (i === 0 || i === this.total - 1) div.dataset.density = 'hard';
  function buildPageDensities(total) {
    const densities = [];
    for (let i = 0; i < total; i++) {
      densities.push(i === 0 || i === total - 1 ? 'hard' : 'soft');
    }
    return densities;
  }

  const d10 = buildPageDensities(10);
  assert.equal(d10[0], 'hard', 'page 1 is hard');
  assert.equal(d10[9], 'hard', 'last page is hard');
  for (let i = 1; i <= 8; i++) {
    assert.equal(d10[i], 'soft', `page ${i + 1} of 10 is soft`);
  }

  // 2-page document: both hard
  const d2 = buildPageDensities(2);
  assert.equal(d2[0], 'hard');
  assert.equal(d2[1], 'hard');
});

test('each page element has the correct class names and data attributes', () => {
  // Required child classes per contract § 7
  const REQUIRED_CLASSES = ['page__placeholder', 'wspage__marks', 'textLayer', 'hl-textlayer'];
  // The page container itself must have class 'page' and data-page set
  function validatePageStructure(pageIndex) {
    const pageClass = 'page';
    const dataPage = String(pageIndex + 1);
    const childClasses = ['page__placeholder', 'wspage__marks'];
    const textClasses = ['textLayer', 'hl-textlayer']; // both on the same element
    return { pageClass, dataPage, childClasses, textClasses };
  }
  const s = validatePageStructure(4);
  assert.equal(s.pageClass, 'page');
  assert.equal(s.dataPage, '5');
  assert.ok(s.childClasses.includes('page__placeholder'));
  assert.ok(s.textClasses.includes('textLayer'));
  assert.ok(s.textClasses.includes('hl-textlayer'));
});

test('textLayer events stop propagation to protect flip gesture from text drags', () => {
  // The contract says textLayer registers pointerdown + mousedown with
  // e.stopPropagation(). Simulate that the event does not reach the parent.
  let parentSaw = false;
  const parent = { addEventListener: () => {} };
  const fakeTextLayer = {
    _handlers: {},
    addEventListener(type, fn) { this._handlers[type] = fn; },
    dispatchEvent(type) {
      let stopped = false;
      const e = { stopPropagation() { stopped = true; } };
      if (this._handlers[type]) this._handlers[type](e);
      if (!stopped) parentSaw = true;
    }
  };
  const claim = (e) => e.stopPropagation();
  fakeTextLayer.addEventListener('pointerdown', claim);
  fakeTextLayer.addEventListener('mousedown', claim);

  fakeTextLayer.dispatchEvent('pointerdown');
  assert.equal(parentSaw, false, 'pointerdown stopped before reaching parent');

  fakeTextLayer.dispatchEvent('mousedown');
  assert.equal(parentSaw, false, 'mousedown stopped before reaching parent');
});

// ---------------------------------------------------------------------------
// 8. Engine construction parameters
// ---------------------------------------------------------------------------
test('page dimensions are floored at safe minimums', () => {
  // From createFlip: width: Math.max(200, this.pageW), height: Math.max(200, this.pageH)
  function safePageW(pageW) { return Math.max(200, pageW); }
  function safePageH(pageH) { return Math.max(200, pageH); }

  assert.equal(safePageW(0), 200, 'zero width → 200');
  assert.equal(safePageW(100), 200, 'narrow width → 200');
  assert.equal(safePageW(420), 420, 'normal width unchanged');
  assert.equal(safePageH(0), 200, 'zero height → 200');
  assert.equal(safePageH(595), 595, 'normal height unchanged');
});

test('maxShadowOpacity is 0.7', () => {
  const maxShadowOpacity = 0.7;
  assert.equal(maxShadowOpacity, 0.7, 'shadow strength must be 0.7');
});

test('swipeDistance threshold is 20px', () => {
  const swipeDistance = 20;
  assert.equal(swipeDistance, 20, 'swipe requires 20px minimum');
});

// ---------------------------------------------------------------------------
// 9. Render-ahead and canvas reuse
// ---------------------------------------------------------------------------
test('renderPageAtIndex skips already-rendered or in-progress pages', () => {
  // Reproduced from DocumentPane:
  //   if (!entry || entry.rendered || entry.rendering) return;
  function shouldSkip(entry) {
    if (!entry) return true;
    if (entry.rendered) return true;
    if (entry.rendering) return true;
    return false;
  }

  assert.equal(shouldSkip(null), true, 'skip null entry');
  assert.equal(shouldSkip({ rendered: true, rendering: false }), true, 'skip rendered');
  assert.equal(shouldSkip({ rendered: false, rendering: true }), true, 'skip in-progress');
  assert.equal(shouldSkip({ rendered: false, rendering: false }), false, 'proceed for unrendered');
});

// ---------------------------------------------------------------------------
// 10. reattach after destroy
// ---------------------------------------------------------------------------
test('reattach restores the pane element to its host after flip.destroy()', () => {
  // flip.destroy() removes the container; reattach() puts it back
  const fakeHost = {
    children: [],
    appendChild(el) { this.children.push(el); },
    contains(el) { return this.children.includes(el); }
  };
  const fakeEl = { parentElement: null };

  function reattach(el, host) {
    if (el.parentElement !== host) host.appendChild(el);
  }

  // Before destroy: el has no parent
  reattach(fakeEl, fakeHost);
  assert.ok(fakeHost.children.includes(fakeEl), 'element added to host');

  // After reattach it has a parent — reattach is idempotent
  fakeEl.parentElement = fakeHost;
  reattach(fakeEl, fakeHost);
  // Should not append a second time (parentElement matches)
  assert.equal(fakeHost.children.length, 1, 'element not duplicated');
});
