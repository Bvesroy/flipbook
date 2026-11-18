// test/split-model.test.js
// The split-view layout model is pure and DOM-free, so it is tested directly
// under node. Anything that needs a window lives in workspace-ui.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const Model = require(path.join(__dirname, '..', 'renderer', 'split-model.js'));

const two = () => Model.createLayout({ tabIds: ['a', 'b'] });
const sum = (sizes) => sizes.reduce((a, b) => a + b, 0);
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('the layout model reports a version and its limits', () => {
  assert.equal(Model.VERSION, 1);
  assert.equal(Model.MAX_PANES, 4);
  assert.ok(Model.MIN_RATIO > 0 && Model.MIN_RATIO < 0.5);
});

test('clampSizes keeps the sum at one and respects the floor', () => {
  const sizes = Model.clampSizes([0.01, 0.99]);
  assert.ok(near(sum(sizes), 1));
  assert.ok(sizes.every((s) => s >= Model.MIN_RATIO - 1e-9), `floor ignored: ${sizes}`);
  assert.deepEqual(Model.clampSizes([0.5, 0.5]), [0.5, 0.5]);
  // No sizes at all is the two-panel default, not an error: every caller that
  // forgets to pass sizes still has to get a usable split back.
  assert.deepEqual(Model.clampSizes([]), [0.5, 0.5]);
});

test('every preset produces the split it advertises', () => {
  for (const [name, preset] of Object.entries(Model.PRESETS)) {
    const applied = Model.setPreset(two(), name);
    assert.deepEqual(applied.sizes, preset.sizes, name);
    assert.ok(near(sum(applied.sizes), 1), name);
  }
  assert.equal(Model.PRESETS.equal.sizes[0], Model.PRESETS.equal.sizes[1]);
});

test('a created layout holds both documents in separate panels', () => {
  const layout = two();
  assert.equal(layout.panes.length, 2);
  assert.equal(Model.paneOfTab(layout, 'a'), 0);
  assert.equal(Model.paneOfTab(layout, 'b'), 1);
  assert.equal(Model.paneOfTab(layout, 'missing'), -1);
  assert.deepEqual(layout.sizes, [0.5, 0.5]);
});

test('assigning a document moves it instead of copying it', () => {
  const layout = Model.assignDocument(two(), 1, 'a');
  assert.equal(Model.paneOfTab(layout, 'a'), 1);
  assert.equal(layout.panes[0].tabId, null, 'the panel it left is emptied');
  assert.equal(layout.panes.filter((p) => p.tabId === 'a').length, 1);
});

test('an empty panel can be found and filled', () => {
  let layout = Model.createLayout({ tabIds: ['a'] });
  layout = Model.validateLayout({ ...layout, panes: [{ tabId: 'a' }, { tabId: null }] });
  assert.equal(Model.emptyPaneIndex(layout), 1);
  assert.equal(Model.paneOfTab(Model.fillEmptyPane(layout, 'c'), 'c'), 1);
});

test('splitting a tab that is already shown moves it instead of duplicating', () => {
  const layout = two();
  const moved = Model.splitWithTab(layout, 'a', 'right');
  assert.equal(Model.paneOfTab(moved, 'a'), 1);
  assert.equal(moved.panes.filter((p) => p.tabId === 'a').length, 1);
  assert.equal(moved.panes[0].tabId, 'b', 'the displaced document takes the vacated panel');
});

test('dropping a new tab on an edge adds a panel, up to the ceiling', () => {
  const single = Model.createLayout({ tabIds: ['a'], count: 1 });
  const split = Model.splitWithTab(single, 'b', 'right');
  assert.equal(split.panes.length, 2);
  assert.equal(split.panes[1].tabId, 'b');
  assert.equal(split.orientation, 'vertical');
  const stacked = Model.splitWithTab(single, 'b', 'bottom');
  assert.equal(stacked.orientation, 'horizontal');
  assert.ok(near(sum(split.sizes), 1));
});

test('swapping panels carries their widths with the documents', () => {
  const layout = Model.setPreset(two(), '30-70');
  const swapped = Model.swapPanes(layout);
  assert.equal(Model.paneOfTab(swapped, 'a'), 1);
  assert.deepEqual(swapped.sizes, [0.7, 0.3], 'the 70% panel follows the document that owned it');
});

test('maximize and restore are lossless', () => {
  const layout = Model.setPreset(two(), '30-70');
  const max = Model.maximize(layout, 0);
  assert.equal(max.maximized, 0);
  const back = Model.restoreMaximize(max);
  assert.equal(back.maximized, null);
  assert.deepEqual(back.sizes, layout.sizes);
  assert.equal(Model.toggleMaximize(max, 0).maximized, null);
});

test('closing a panel frees its slot but keeps the document', () => {
  const layout = two();
  const closed = Model.closePane(layout, 1);
  assert.equal(closed.panes.length, 1);
  assert.ok(near(sum(closed.sizes), 1));
  assert.deepEqual(closed.panes, [{ tabId: 'a' }], 'the remaining document stays put');
  assert.equal(Model.closePane(closed, 0), closed, 'the last panel cannot be closed');
  assert.equal(Model.removeDocument(layout, 'b').panes[1].tabId, null);
});

test('orientation changes without disturbing the documents', () => {
  const layout = two();
  const flipped = Model.setOrientation(layout, 'horizontal');
  assert.equal(flipped.orientation, 'horizontal');
  assert.equal(Model.paneOfTab(flipped, 'a'), 0);
  assert.equal(Model.setOrientation(layout, 'diagonal').orientation, 'vertical', 'unknown values fall back');
});

test('scroll progress normalises to the document, not the page number', () => {
  assert.equal(Model.normalizeProgress(1, 100), 0);
  assert.equal(Model.normalizeProgress(100, 100), 1);
  assert.ok(near(Model.normalizeProgress(50, 100), 49 / 99));
  assert.equal(Model.normalizeProgress(5, 1), 0);
  assert.equal(Model.pageFromProgress(0.5, 11), 6);
  assert.equal(Model.pageFromProgress(2, 11), 11, 'progress outside 0..1 is clamped');
});

test('sync modes cycle and produce a target the other panel can follow', () => {
  assert.equal(Model.nextSyncMode('independent'), 'synchronized');
  assert.equal(Model.nextSyncMode('proportional'), 'manual');
  assert.ok(Model.SYNC_MODES.every((m) => typeof Model.SYNC_LABELS[m] === 'string'));

  const source = { page: 4, progress: 0.25, total: 12 };
  assert.equal(Model.syncTarget('independent', source, 20), null);
  assert.deepEqual(Model.syncTarget('synchronized', source, 20), { kind: 'page', value: 4 });
  assert.deepEqual(Model.syncTarget('proportional', source, 20), { kind: 'progress', value: 0.25 });
  assert.deepEqual(Model.syncTarget('manual', source, 20, 0.7), { kind: 'progress', value: 0.7 });
  assert.equal(Model.syncTarget('synchronized', source, 3).value, 3, 'a short follower is not asked for page 4');
});

test('a saved layout round-trips through serialize and deserialize', () => {
  const layout = Model.setPreset(Model.setOrientation(Model.createLayout({ tabIds: ['7', '9'] }), 'horizontal'), '60-40');
  const state = {
    open: true,
    layout,
    // A tab id is the book id as a string; the saved layout keys panels by it.
    tabs: [
      { id: '7', bookId: 7, title: 'Alpha' },
      { id: '9', bookId: 9, title: 'Beta' }
    ],
    paneStates: { 7: { page: 3, zoom: 120, scroll: 0.4, query: 'kelp' } }
  };
  const raw = JSON.parse(JSON.stringify(Model.serialize(state)));
  const back = Model.deserialize(raw);
  assert.equal(back.open, true);
  assert.equal(back.layout.orientation, 'horizontal');
  assert.deepEqual(back.layout.sizes, layout.sizes);
  assert.deepEqual(back.layout.panes.map((p) => p.tabId), ['7', '9']);
  assert.equal(back.tabs[0].bookId, 7);
  assert.deepEqual(back.paneStates[7], { page: 3, zoom: 120, scroll: 0.4, query: 'kelp' });
});

test('a corrupt saved layout is rejected rather than half-applied', () => {
  assert.equal(Model.validateLayout(null), null);
  assert.equal(Model.validateLayout({ panes: 'x' }), null);
  assert.equal(Model.deserialize(null), null);
  assert.equal(Model.deserialize({ version: 999, layout: { panes: [{ tabId: 'a' }] } }), null);
  for (const bad of [null, undefined, 0, 'x', {}, { tabs: 'no' }]) {
    assert.equal(Model.deserialize(bad), null, `accepted ${JSON.stringify(bad)}`);
  }
});

test('a restored layout drops panels whose document is gone', () => {
  const raw = Model.serialize({
    open: true,
    layout: Model.createLayout({ tabIds: ['7', '9'] }),
    tabs: [{ id: '7', bookId: 7, title: 'Alpha' }],
    paneStates: {}
  });
  const back = Model.deserialize(raw);
  assert.equal(back.layout.panes[0].tabId, '7');
  assert.equal(back.layout.panes[1].tabId, null, 'the missing document leaves its panel free');
});

test('the same document cannot occupy two panels', () => {
  const layout = Model.validateLayout({ panes: [{ tabId: 'a' }, { tabId: 'a' }], sizes: [0.5, 0.5] });
  assert.deepEqual(layout.panes.map((p) => p.tabId), ['a', null]);
});

test('resizing the divider keeps both panels above the floor', () => {
  const dragged = Model.resize([0.5, 0.5], 0, 0.99);
  assert.ok(near(sum(dragged), 1));
  assert.ok(dragged[1] >= Model.MIN_RATIO - 1e-9, `floor ignored: ${dragged}`);
  assert.deepEqual(Model.resize([0.5, 0.5], 0, 0.1), [0.6, 0.4]);
  assert.deepEqual(Model.resize([0.5, 0.5], 9, 0.1), [0.5, 0.5], 'a missing divider is a no-op');
});

test('a third and fourth panel are planned but never beyond the ceiling', () => {
  const layout = two();
  assert.equal(Model.growthPlan(layout, 'right').addPane, true);
  const full = Model.createLayout({ count: Model.MAX_PANES, tabIds: ['a', 'b', 'c', 'd'] });
  assert.equal(full.panes.length, Model.MAX_PANES);
  assert.equal(Model.growthPlan(full, 'right').addPane, false);
  const overflow = Model.createLayout({ count: 9, tabIds: ['a', 'b', 'c', 'd', 'e'] });
  assert.equal(overflow.panes.length, Model.MAX_PANES);
});