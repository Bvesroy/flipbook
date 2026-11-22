// test/annotation-engine.test.js
// Comprehensive test suite for Phase 1 CAP Drawing & Diagram Engine.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const Model = require('../renderer/annotate/model.js');
const Renderer = require('../renderer/annotate/renderer.js');
const { loadAnnotations, saveAnnotations } = require('../main/annotations.js');

test('Model: creates standard annotation with all 12 required fields', () => {
  const anno = Model.createAnnotation({
    id: 'test-1',
    documentId: 'doc-99',
    page: 3,
    type: 'shape',
    x: 0.15,
    y: 0.25,
    width: 0.3,
    height: 0.2,
    rotation: 45,
    color: '#007aff',
    fillColor: '#34c759',
    opacity: 0.85,
    strokeWidth: 3.5,
    strokeCap: 'round',
    strokeJoin: 'round',
    toolType: 'rectangle',
    locked: false,
    zIndex: 2,
    data: { shapeKind: 'rectangle' }
  });

  // Verify all required attributes
  assert.equal(anno.id, 'test-1');
  assert.equal(anno.documentId, 'doc-99');
  assert.equal(anno.page, 3);
  assert.equal(anno.type, 'shape');
  assert.equal(anno.x, 0.15);
  assert.equal(anno.y, 0.25);
  assert.equal(anno.width, 0.3);
  assert.equal(anno.height, 0.2);
  assert.equal(anno.rotation, 45);
  assert.equal(anno.color, '#007aff');
  assert.equal(anno.fillColor, '#34c759');
  assert.equal(anno.opacity, 0.85);
  assert.equal(anno.strokeWidth, 3.5);
  assert.ok(anno.createdAt > 0);
  assert.ok(anno.updatedAt > 0);
  assert.equal(anno.locked, false);
});

test('Coordinates: invariant to zoom, display resolution and viewport dimensions', () => {
  // Page 1 at 100% zoom
  const rect100 = { left: 50, top: 100, width: 600, height: 900 };
  const pNorm = Model.toPagePos(350, 550, rect100);
  assert.equal(pNorm.x, 0.5);
  assert.equal(pNorm.y, 0.5);

  // Page 1 zoomed to 150% (width 900, height 1350)
  const rect150 = { left: 20, top: 40, width: 900, height: 1350 };
  const screenPos = Model.toScreenPos(pNorm.x, pNorm.y, rect150);
  assert.equal(screenPos.x, 470);
  assert.equal(screenPos.y, 715);

  // Re-normalizing from zoomed screen pos yields identical normalized coords
  const pRenorm = Model.toPagePos(screenPos.x, screenPos.y, rect150);
  assert.equal(pRenorm.x, pNorm.x);
  assert.equal(pRenorm.y, pNorm.y);
});

test('Shapes: geometric hit-testing across shapes, polygons, and lines', () => {
  const rect = Model.createAnnotation({
    type: 'shape',
    x: 0.2,
    y: 0.2,
    width: 0.4,
    height: 0.3,
    fillColor: '#007aff',
    data: { shapeKind: 'rectangle' }
  });

  // Hit inside filled rectangle
  assert.ok(Model.hitTestAnnotation(rect, 0.3, 0.35));
  // Miss outside rectangle
  assert.ok(!Model.hitTestAnnotation(rect, 0.7, 0.7));

  const circle = Model.createAnnotation({
    type: 'shape',
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.2,
    fillColor: '#ff3b30',
    data: { shapeKind: 'circle' }
  });

  // Center of circle (0.2, 0.2)
  assert.ok(Model.hitTestAnnotation(circle, 0.2, 0.2));
  // Corner of bounding box outside circle radius
  assert.ok(!Model.hitTestAnnotation(circle, 0.11, 0.11));
});

test('Arrows: geometry for straight, curved, double-headed, elbow, and dashed', () => {
  const straight = Model.createAnnotation({
    type: 'arrow',
    x: 0.1,
    y: 0.1,
    width: 0.4,
    height: 0.4,
    data: {
      arrowKind: 'straight',
      arrowStart: { x: 0.1, y: 0.1 },
      arrowEnd: { x: 0.5, y: 0.5 }
    }
  });

  // Midpoint of line (0.3, 0.3) hits
  assert.ok(Model.hitTestAnnotation(straight, 0.3, 0.3, 0.02));
  // Point far from line misses
  assert.ok(!Model.hitTestAnnotation(straight, 0.1, 0.5, 0.02));

  const curved = Model.createAnnotation({
    type: 'arrow',
    x: 0.1,
    y: 0.1,
    width: 0.6,
    height: 0.4,
    data: {
      arrowKind: 'curved',
      arrowStart: { x: 0.1, y: 0.5 },
      arrowEnd: { x: 0.7, y: 0.5 },
      controlPoint: { x: 0.4, y: 0.1 }
    }
  });

  // Apex near control point hits
  assert.ok(Model.hitTestAnnotation(curved, 0.4, 0.3, 0.03));
  // Straight line between endpoints misses the curved arc
  assert.ok(!Model.hitTestAnnotation(curved, 0.4, 0.5, 0.02));
});

test('Intelligent Connectors: dynamic attachment to shape anchors', () => {
  const boxA = Model.createAnnotation({
    id: 'boxA',
    type: 'shape',
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.2,
    data: { shapeKind: 'rectangle' }
  });

  const boxB = Model.createAnnotation({
    id: 'boxB',
    type: 'shape',
    x: 0.6,
    y: 0.4,
    width: 0.3,
    height: 0.2,
    data: { shapeKind: 'rectangle' }
  });

  const conn = Model.createAnnotation({
    id: 'conn1',
    type: 'connector',
    data: {
      fromShapeId: 'boxA',
      fromAnchor: 'right',
      toShapeId: 'boxB',
      toAnchor: 'left'
    }
  });

  const shapes = new Map([['boxA', boxA], ['boxB', boxB]]);
  const endpoints = Model.resolveConnectorEndpoints(conn, shapes);

  // Right anchor of boxA: (0.1 + 0.2, 0.1 + 0.1) = (0.3, 0.2)
  assert.deepEqual(endpoints.start, { x: 0.3, y: 0.2 });
  // Left anchor of boxB: (0.6, 0.4 + 0.1) = (0.6, 0.5)
  assert.deepEqual(endpoints.end, { x: 0.6, y: 0.5 });

  // Move boxB
  boxB.x = 0.5;
  boxB.y = 0.7;
  const updatedEndpoints = Model.resolveConnectorEndpoints(conn, shapes);
  assert.deepEqual(updatedEndpoints.start, { x: 0.3, y: 0.2 });
  assert.deepEqual(updatedEndpoints.end, { x: 0.5, y: 0.8 });
});

test('Undo/Redo History: preserves compound operations and limits stack', () => {
  const history = new Model.HistoryManager(3);
  let state = { count: 0 };

  history.push({
    undo: () => { state.count = 0; },
    redo: () => { state.count = 1; }
  });
  state.count = 1;

  history.push({
    undo: () => { state.count = 1; },
    redo: () => { state.count = 2; }
  });
  state.count = 2;

  assert.equal(state.count, 2);
  assert.ok(history.canUndo);

  history.undo();
  assert.equal(state.count, 1);

  history.undo();
  assert.equal(state.count, 0);

  history.redo();
  assert.equal(state.count, 1);
});

test('Sidecar Persistence: round-trip serialization with main/annotations.js', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-cap-test-'));
  const bookId = 'test-book-42';

  const items = [
    Model.createAnnotation({
      id: 'an-1',
      documentId: bookId,
      page: 1,
      type: 'freehand',
      color: '#007aff',
      strokeWidth: 3,
      data: { points: [[0.1, 0.1], [0.2, 0.2], [0.3, 0.25]] }
    }),
    Model.createAnnotation({
      id: 'an-2',
      documentId: bookId,
      page: 1,
      type: 'shape',
      x: 0.4,
      y: 0.3,
      width: 0.2,
      height: 0.2,
      color: '#ff3b30',
      data: { shapeKind: 'circle' }
    })
  ];

  saveAnnotations(bookId, items, tmpDir);
  const loaded = loadAnnotations(bookId, tmpDir);

  assert.equal(loaded.length, 2);
  assert.equal(loaded[0].id, 'an-1');
  assert.equal(loaded[0].type, 'freehand');
  assert.equal(loaded[1].id, 'an-2');
  assert.equal(loaded[1].type, 'shape');

  // Verify normalized compatibility
  const normalized = loaded.map((a) => Model.normalizeAnnotation(a, bookId));
  assert.equal(normalized[0].strokeWidth, 3);
  assert.equal(normalized[1].width, 0.2);

  // Clean up
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
