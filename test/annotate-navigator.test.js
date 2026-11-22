// test/annotate-navigator.test.js
// The overview index is pure data, so it is tested without a DOM.
const { test } = require('node:test');
const assert = require('node:assert');

const N = require('../renderer/annotate/navigator.js');
const L = require('../renderer/annotate/layers.js');

function anno(overrides = {}) {
  return {
    id: overrides.id || `a${Math.random().toString(36).slice(2, 7)}`,
    page: 1,
    type: 'freehand',
    layerId: 'ink',
    x: 0.1,
    y: 0.1,
    width: 0.1,
    height: 0.1,
    data: {},
    ...overrides
  };
}

test('navigator: counts per page, types and a snippet', () => {
  const registry = new L.LayerRegistry();
  const list = [
    anno({ page: 1, type: 'freehand', data: { points: [] } }),
    anno({ page: 1, type: 'sticky', layerId: 'note', data: { text: 'Remember the appendix' } }),
    anno({ page: 3, type: 'shape', layerId: 'shape' }),
    anno({ page: 3, type: 'text', layerId: 'text', data: { text: 'Figure 2' } })
  ];

  const index = N.buildIndex(list, registry);
  assert.equal(index.total, 4);
  assert.equal(index.pageCount, 2);
  assert.deepEqual(index.pages.map((p) => p.page), [1, 3]);
  assert.equal(index.pages[0].count, 2);
  assert.equal(index.pages[0].notes, 1);
  assert.equal(index.pages[0].snippet, 'Remember the appendix');
  assert.equal(index.pages[1].snippet, 'Figure 2');
  assert.equal(index.byType.sticky, 1);
});

test('navigator: a hidden layer is invisible to the overview too', () => {
  const registry = new L.LayerRegistry();
  const list = [anno({ page: 1, type: 'sticky', layerId: 'note', data: { text: 'hidden' } }), anno({ page: 2, type: 'shape', layerId: 'shape' })];
  registry.setVisible('note', false);
  const index = N.buildIndex(list, registry);
  assert.equal(index.total, 1);
  assert.deepEqual(index.pages.map((p) => p.page), [2]);
});

test('navigator: type filter and text search compose', () => {
  const registry = new L.LayerRegistry();
  const list = [
    anno({ page: 1, type: 'sticky', layerId: 'note', data: { text: 'colour palette' } }),
    anno({ page: 1, type: 'sticky', layerId: 'note', data: { text: 'layout grid' } }),
    anno({ page: 2, type: 'text', layerId: 'text', data: { text: 'colour notes' } })
  ];

  const notes = N.buildIndex(list, registry, { typeFilter: 'note' });
  assert.equal(notes.total, 2);

  const colour = N.buildIndex(list, registry, { query: 'COLOUR' });
  assert.equal(colour.total, 2);
  assert.deepEqual(colour.pages.map((p) => p.page), [1, 2]);

  const colourText = N.buildIndex(list, registry, { query: 'colour', typeFilter: 'text' });
  assert.equal(colourText.total, 1);
  assert.equal(colourText.pages[0].page, 2);
});

test('navigator: recognised handwriting is searchable when the document has it', () => {
  const list = [anno({ page: 4, type: 'freehand', data: { points: [], recognizedText: 'Napoleon 1812' } })];
  assert.equal(N.hasRecognisedText(list), true);
  assert.equal(N.buildIndex(list, null, { query: 'napoleon' }).total, 1);
  assert.equal(N.hasRecognisedText([anno({ data: { points: [] } })]), false);
});

test('navigator: reading order is page, then layer, then vertical position', () => {
  const registry = new L.LayerRegistry();
  const list = [
    anno({ id: 'shape-low', page: 2, type: 'shape', layerId: 'shape', y: 0.5 }),
    anno({ id: 'ink-low', page: 2, type: 'freehand', layerId: 'ink', y: 0.9 }),
    anno({ id: 'ink-high', page: 2, type: 'freehand', layerId: 'ink', y: 0.1 }),
    anno({ id: 'page1', page: 1, type: 'shape', layerId: 'shape', y: 0.3 })
  ];
  const ordered = N.orderedAnnotations(list, registry).map((a) => a.id);
  assert.deepEqual(ordered, ['page1', 'ink-high', 'ink-low', 'shape-low']);
});

test('navigator: stepping wraps and starts from the current view when there is no cursor', () => {
  const list = [{ page: 1, y: 0.1 }, { page: 2, y: 0.4 }, { page: 5, y: 0.2 }];

  assert.equal(N.stepTarget(list, 0, 1), 1);
  assert.equal(N.stepTarget(list, 2, 1), 0, 'wraps forward');
  assert.equal(N.stepTarget(list, 0, -1), 2, 'wraps backward');
  assert.equal(N.stepTarget([], 0, 1), -1);

  assert.equal(N.stepTarget(list, -1, 1, { page: 2, y: 0.1 }), 1, 'first after the view');
  assert.equal(N.stepTarget(list, -1, 1, { page: 5, y: 0.9 }), 0, 'past the last wraps');
  assert.equal(N.stepTarget(list, -1, -1, { page: 2, y: 0.5 }), 1, 'last before the view');
  assert.equal(N.stepTarget(list, -1, -1, { page: 5, y: 0.1 }), 1, 'previous annotation before page 5');
});

test('navigator: filter ids are validated', () => {
  assert.equal(N.filterById('note').id, 'note');
  assert.equal(N.filterById('nope').id, 'all');
  assert.deepEqual(N.filterById('note').types, ['sticky']);
});
