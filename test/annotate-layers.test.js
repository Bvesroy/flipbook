// test/annotate-layers.test.js
// The layer registry, the spatial index, stacking arithmetic and groups.
const { test } = require('node:test');
const assert = require('node:assert');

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
    data: { points: [[0.1, 0.1], [0.2, 0.2]] },
    ...overrides
  };
}

test('layers: every annotation type has a default layer', () => {
  assert.equal(L.defaultLayerForType('freehand'), L.LAYERS.INK);
  assert.equal(L.defaultLayerForType('highlight'), L.LAYERS.INK);
  assert.equal(L.defaultLayerForType('shape'), L.LAYERS.SHAPE);
  assert.equal(L.defaultLayerForType('arrow'), L.LAYERS.CONNECTOR);
  assert.equal(L.defaultLayerForType('connector'), L.LAYERS.CONNECTOR);
  assert.equal(L.defaultLayerForType('sticky'), L.LAYERS.NOTE);
  assert.equal(L.defaultLayerForType('text'), L.LAYERS.TEXT);
  assert.equal(L.defaultLayerForType('ai'), L.LAYERS.AI);
  assert.deepEqual(L.DEFAULT_LAYER_ORDER, ['ink', 'shape', 'connector', 'note', 'text', 'ai']);
});

test('layers: visibility, lock, reorder and counts', () => {
  const registry = new L.LayerRegistry();
  const objects = [
    anno({ type: 'freehand', layerId: 'ink' }),
    anno({ type: 'shape', layerId: 'shape' }),
    anno({ type: 'shape', layerId: 'shape' }),
    anno({ type: 'sticky', layerId: 'note' })
  ];

  assert.deepEqual(registry.counts(objects), { ink: 1, shape: 2, connector: 0, note: 1, text: 0, ai: 0 });

  assert.equal(registry.setVisible('ink', false), true);
  assert.equal(registry.setVisible('ink', false), false, 'no-op toggles report no change');
  assert.equal(registry.isVisible('ink'), false);
  assert.equal(registry.accepts(objects[0]), false, 'hidden layers are not drawn or hit');
  assert.equal(registry.accepts(objects[1]), true);

  assert.equal(registry.setLocked('shape', true), true);
  assert.equal(registry.isObjectLocked(objects[1]), true);
  assert.equal(registry.isObjectLocked(objects[2]), true);

  const before = registry.rank('ink');
  registry.reorder('ink', 4);
  assert.equal(registry.rank('ink'), 4);
  assert.notEqual(registry.rank('ink'), before);
});

test('layers: order survives a JSON round trip and unknown ids are kept', () => {
  const registry = new L.LayerRegistry();
  registry.setVisible('text', false);
  registry.setLocked('ai', true);
  registry.reorder('note', 0);

  const payload = JSON.parse(JSON.stringify(registry.toJSON()));
  const restored = new L.LayerRegistry().restore(payload);
  assert.deepEqual(restored.order, registry.order);
  assert.equal(restored.isVisible('text'), false);
  assert.equal(restored.isLocked('ai'), true);

  // A payload that forgot a layer must not silently delete it.
  const partial = { version: 1, order: ['ink', 'shape'], layers: { ink: { visible: false } } };
  const fromPartial = new L.LayerRegistry().restore(partial);
  assert.equal(fromPartial.order.length, L.LAYER_IDS.length);
  assert.ok(fromPartial.order.includes('ai'));
});

test('layers: a legacy object with no layerId is placed by type', () => {
  const registry = new L.LayerRegistry();
  const legacy = { id: 'x', page: 1, type: 'sticky', x: 0, y: 0, width: 0.1, height: 0.1 };
  assert.equal(registry.layerOf(legacy), L.LAYERS.NOTE);
  legacy.layerId = 'default';
  assert.equal(registry.layerOf(legacy), L.LAYERS.NOTE);
  legacy.layerId = 'text';
  assert.equal(registry.layerOf(legacy), L.LAYERS.TEXT);
});

test('layers: bindEngine mirrors the registry into engine.layerState', () => {
  const engine = { layerState: { ink: { visible: false, locked: true, order: 3 } } };
  const registry = L.bindEngine(engine);
  assert.ok(registry instanceof L.LayerRegistry);
  assert.equal(engine.layers, registry);
  assert.equal(registry.isVisible('ink'), false);
  assert.equal(registry.isLocked('ink'), true);

  registry.setVisible('shape', false);
  assert.equal(engine.layerState.shape.visible, false);
  registry.reorder('text', 0);
  assert.equal(engine.layerState.text.order, 0);
  // Binding twice must not replace the live registry (that would lose toggles).
  assert.equal(L.bindEngine(engine), registry);
});

test('layers: spatial index answers point and rect queries without scanning', () => {
  const index = new L.SpatialIndex();
  const objects = [];
  for (let i = 0; i < 500; i++) {
    const object = anno({
      id: `s${i}`,
      x: (i % 25) / 25,
      y: Math.floor(i / 25) / 20,
      width: 0.02,
      height: 0.02,
      data: { points: [[(i % 25) / 25, Math.floor(i / 25) / 20]] }
    });
    objects.push(object);
    index.add(object);
  }
  assert.equal(index.size, 500);

  const hit = index.queryPoint(1, 0.01, 0.01, 0.02);
  assert.ok(hit.includes('s0'));
  assert.ok(hit.length < 20, `expected a small candidate set, got ${hit.length}`);

  const rect = index.queryRect(1, 0, 0, 0.2, 0.2);
  assert.ok(rect.length > 0);
  assert.ok(rect.length < objects.length / 2, `rect query should prune, got ${rect.length}`);

  // Updating an object moves it between buckets.
  const moved = objects[0];
  moved.x = 0.9;
  moved.y = 0.9;
  moved.data = { points: [[0.9, 0.9]] };
  index.update(moved);
  assert.equal(index.queryPoint(1, 0.01, 0.01, 0.02).includes('s0'), false);
  assert.equal(index.queryPoint(1, 0.9, 0.9, 0.02).includes('s0'), true);

  index.remove(moved.id);
  assert.equal(index.queryPoint(1, 0.9, 0.9, 0.02).includes('s0'), false);
  assert.equal(index.size, 499);

  index.rebuild(objects.slice(1));
  assert.equal(index.size, objects.length - 1);
  assert.ok(index.stats().buckets > 0);
});

test('layers: bounds are the union of the declared box and the geometry', () => {
  // A freehand stroke whose box was never recomputed still indexes correctly:
  // the points extend the box, they do not live inside it.
  const freehand = L.boundsOf({ id: 'f', page: 1, x: 0.5, y: 0.5, width: 0, height: 0, data: { points: [[0.1, 0.2], [0.4, 0.6]] } });
  assert.ok(Math.abs(freehand.x - 0.1) < 1e-9);
  assert.ok(Math.abs(freehand.y - 0.2) < 1e-9);
  assert.ok(Math.abs(freehand.w - 0.4) < 1e-9, `w=${freehand.w}`);
  assert.ok(Math.abs(freehand.h - 0.4) < 1e-9, `h=${freehand.h}`);

  const arrow = L.boundsOf({ id: 'a', page: 1, x: 0, y: 0, width: 0, height: 0, data: { arrowStart: { x: 0.2, y: 0.2 }, arrowEnd: { x: 0.8, y: 0.9 } } });
  assert.ok(Math.abs(arrow.x - 0) < 1e-9);
  assert.ok(Math.abs(arrow.w - 0.8) < 1e-9);
  assert.ok(Math.abs(arrow.h - 0.9) < 1e-9);

  const highlight = L.boundsOf({ id: 'h', page: 1, x: 0.3, y: 0.3, width: 0.2, height: 0.05, data: { rects: [{ x: 0.3, y: 0.3, w: 0.2, h: 0.05 }] } });
  assert.ok(Math.abs(highlight.x - 0.3) < 1e-9);
  assert.ok(Math.abs(highlight.w - 0.2) < 1e-9);
  assert.ok(Math.abs(highlight.h - 0.05) < 1e-9);

  // An arrow whose curve bulges outside its endpoint box is still found there.
  const curved = L.boundsOf({ id: 'c', page: 1, x: 0.2, y: 0.2, width: 0.2, height: 0.2, data: { arrowStart: { x: 0.2, y: 0.2 }, arrowEnd: { x: 0.4, y: 0.4 }, controlPoint: { x: 0.8, y: 0.05 } } });
  assert.ok(Math.abs(curved.w - 0.6) < 1e-9);
});

test('layers: stacking arithmetic stays inside one layer', () => {
  const registry = new L.LayerRegistry();
  const objects = [
    anno({ id: 'ink1', layerId: 'ink' }),
    anno({ id: 'shape1', layerId: 'shape' }),
    anno({ id: 'ink2', layerId: 'ink' }),
    anno({ id: 'shape2', layerId: 'shape' })
  ];

  assert.deepEqual(L.stackingTarget(objects, registry, 'ink1', 'forward'), { from: 0, to: 2 });
  assert.equal(L.stackingTarget(objects, registry, 'ink2', 'forward'), null, 'top of its layer');
  assert.deepEqual(L.stackingTarget(objects, registry, 'ink2', 'backward'), { from: 2, to: 0 });
  assert.equal(L.stackingTarget(objects, registry, 'ink1', 'back'), null, 'bottom of its layer');
  assert.deepEqual(L.stackingTarget(objects, registry, 'ink1', 'front'), { from: 0, to: 2 });
  assert.equal(L.stackingTarget(objects, registry, 'missing', 'front'), null);
});

test('layers: render order is layer rank first, then array order', () => {
  const registry = new L.LayerRegistry();
  const objects = [
    anno({ id: 'note', layerId: 'note' }),
    anno({ id: 'ink', layerId: 'ink' }),
    anno({ id: 'shape', layerId: 'shape' })
  ];
  assert.deepEqual(L.sortForRender(objects, registry).map((a) => a.id), ['ink', 'shape', 'note']);
  registry.reorder('note', 0);
  assert.deepEqual(L.sortForRender(objects, registry).map((a) => a.id), ['note', 'ink', 'shape']);
});

test('layers: grouping expands a selection and computes union bounds', () => {
  const objects = [
    anno({ id: 'a', data: { groupId: 'g1', points: [] }, x: 0.1, y: 0.1, width: 0.1, height: 0.1 }),
    anno({ id: 'b', data: { groupId: 'g1', points: [] }, x: 0.4, y: 0.4, width: 0.2, height: 0.2 }),
    anno({ id: 'c', data: { points: [] }, page: 2, x: 0.9, y: 0.9, width: 0.05, height: 0.05 })
  ];

  const expanded = L.expandSelection(objects, new Set(['a']));
  assert.deepEqual(Array.from(expanded).sort(), ['a', 'b']);

  const box = L.groupBounds(objects, 'g1');
  assert.ok(Math.abs(box.x - 0.1) < 1e-9);
  assert.ok(Math.abs(box.width - 0.5) < 1e-9);
  assert.ok(Math.abs(box.height - 0.5) < 1e-9);

  assert.deepEqual(L.groupable(objects, new Set(['a', 'b'])), ['a', 'b']);
  assert.equal(L.groupable(objects, new Set(['a'])), null);
  assert.equal(L.groupable(objects, new Set(['a', 'c'])), null, 'groups do not span pages');
});
