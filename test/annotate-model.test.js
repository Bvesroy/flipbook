// test/annotate-model.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const Model = require('../renderer/annotate/model.js');

test('coordinate conversions map correctly', () => {
  const rect = { left: 100, top: 50, width: 400, height: 600 };
  const norm = Model.toPagePos(300, 350, rect);
  assert.equal(norm.x, 0.5);
  assert.equal(norm.y, 0.5);

  const screen = Model.toScreenPos(0.25, 0.75, rect);
  assert.equal(screen.x, 200);
  assert.equal(screen.y, 500);

  // Out of bounds clamp
  const clamped = Model.toPagePos(-50, 1000, rect);
  assert.equal(clamped.x, 0);
  assert.equal(clamped.y, 1);
});

test('geometry distances and hit tests', () => {
  // Point to segment
  const distOnLine = Model.pointToSegmentDist(0.5, 0.5, 0.0, 0.5, 1.0, 0.5);
  assert.equal(distOnLine, 0);

  const distOffLine = Model.pointToSegmentDist(0.5, 0.6, 0.0, 0.5, 1.0, 0.5);
  assert.ok(Math.abs(distOffLine - 0.1) < 1e-6);

  // Point in ellipse
  assert.ok(Model.pointInEllipse(0.5, 0.5, 0.3, 0.3, 0.4, 0.4));
  assert.ok(!Model.pointInEllipse(0.1, 0.1, 0.3, 0.3, 0.4, 0.4));

  // Point in polygon (triangle)
  const triangle = [{ x: 0.5, y: 0.1 }, { x: 0.8, y: 0.8 }, { x: 0.2, y: 0.8 }];
  assert.ok(Model.pointInPolygon(0.5, 0.5, triangle));
  assert.ok(!Model.pointInPolygon(0.1, 0.1, triangle));
});

test('freehand stroke smoothing', () => {
  const raw = [
    [0.1, 0.1, 0.5],
    [0.2, 0.2, 0.6],
    [0.3, 0.25, 0.7],
    [0.4, 0.3, 0.8]
  ];
  const segments = Model.smoothFreehandPoints(raw);
  assert.ok(segments.length >= 3);
  assert.deepEqual(segments[0].start, [0.1, 0.1]);
});

test('annotation normalization preserves legacy format and populates new schema', () => {
  const legacyHighlight = {
    id: 'old1',
    page: 2,
    type: 'highlight',
    data: {
      rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.05 }],
      color: '#ffd60a'
    }
  };
  const norm = Model.normalizeAnnotation(legacyHighlight, 'book123');
  assert.equal(norm.id, 'old1');
  assert.equal(norm.documentId, 'book123');
  assert.equal(norm.page, 2);
  assert.equal(norm.type, 'highlight');
  assert.equal(norm.x, 0.1);
  assert.equal(norm.y, 0.2);
  assert.equal(norm.width, 0.3);
  assert.equal(norm.height, 0.05);
  assert.equal(norm.color, '#ffd60a');
  assert.ok(norm.data.rects);
});

test('shape anchors and intelligent connector dynamic resolution', () => {
  const rectShape = Model.createAnnotation({
    id: 'rect1',
    type: 'shape',
    x: 0.2,
    y: 0.2,
    width: 0.2,
    height: 0.1,
    data: { shapeKind: 'rectangle' }
  });

  const circleShape = Model.createAnnotation({
    id: 'circle1',
    type: 'shape',
    x: 0.6,
    y: 0.5,
    width: 0.2,
    height: 0.2,
    data: { shapeKind: 'circle' }
  });

  const anchors = Model.getShapeAnchors(rectShape);
  assert.deepEqual(anchors.top, { x: 0.3, y: 0.2 });
  assert.deepEqual(anchors.bottom, { x: 0.3, y: 0.3 });
  assert.deepEqual(anchors.left, { x: 0.2, y: 0.25 });
  assert.deepEqual(anchors.right, { x: 0.4, y: 0.25 });
  assert.deepEqual(anchors.center, { x: 0.3, y: 0.25 });

  // Test closest anchor search
  const closest = Model.findClosestAnchor(rectShape, 0.39, 0.25);
  assert.equal(closest.name, 'right');

  // Connector between rect1 and circle1
  const connector = Model.createAnnotation({
    id: 'conn1',
    type: 'connector',
    data: {
      fromShapeId: 'rect1',
      fromAnchor: 'right',
      toShapeId: 'circle1',
      toAnchor: 'left'
    }
  });

  const shapesMap = new Map();
  shapesMap.set('rect1', rectShape);
  shapesMap.set('circle1', circleShape);

  const resolved = Model.resolveConnectorEndpoints(connector, shapesMap);
  assert.deepEqual(resolved.start, { x: 0.4, y: 0.25 });
  assert.deepEqual(resolved.end, { x: 0.6, y: 0.6 });

  // Move rect1 to a new position -> connector endpoints dynamically update
  rectShape.x = 0.5;
  rectShape.y = 0.1;
  const updated = Model.resolveConnectorEndpoints(connector, shapesMap);
  assert.deepEqual(updated.start, { x: 0.7, y: 0.15 });
  assert.deepEqual(updated.end, { x: 0.6, y: 0.6 });
});

test('history manager handles undo/redo stack', () => {
  const history = new Model.HistoryManager();
  let val = 0;

  history.push({
    undo: () => { val = 0; },
    redo: () => { val = 1; }
  });
  val = 1;

  assert.ok(history.canUndo);
  assert.ok(!history.canRedo);

  history.undo();
  assert.equal(val, 0);
  assert.ok(!history.canUndo);
  assert.ok(history.canRedo);

  history.redo();
  assert.equal(val, 1);
  assert.ok(history.canUndo);
  assert.ok(!history.canRedo);
});
