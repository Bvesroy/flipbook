// test/annotate-geometry.test.js
// Contract-driven geometry suite for renderer/annotate/model.js.
// Every assertion states the invariant it protects. "Random" input comes from a
// seeded LCG so a failure reproduces byte-for-byte.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../renderer/annotate/model.js');

const EPS = 1e-6;

/** Deterministic LCG (Numerical Recipes constants): same seed, same stream. */
function makeLcg(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function closeTo(actual, expected, tol, message) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${message} (expected ${expected}, got ${actual}, tol ${tol})`
  );
}

// ---------------------------------------------------------------------------
// 1. Page <-> screen conversion
// ---------------------------------------------------------------------------

test('Coordinates: toPagePos/toScreenPos round-trip and clamp outside the page rect', () => {
  const rects = [
    { left: 100, top: 50, width: 600, height: 800 },
    { left: 0, top: 0, width: 1500, height: 2000 }
  ];
  const clientPoints = [
    { x: 100, y: 50 }, // top-left corner
    { x: 700, y: 850 }, // bottom-right corner of rect A scale
    { x: 250, y: 410 }, // interior, non-round fractions
    { x: 431.5, y: 683.25 },
    { x: 99.99, y: 50.01 }
  ];

  for (const rect of rects) {
    for (const pt of clientPoints) {
      const page = Model.toPagePos(pt.x, pt.y, rect);
      const back = Model.toScreenPos(page.x, page.y, rect);
      const expectedX = Math.min(Math.max((pt.x - rect.left) / rect.width, 0), 1);
      const expectedY = Math.min(Math.max((pt.y - rect.top) / rect.height, 0), 1);
      closeTo(page.x, expectedX, EPS, 'toPagePos must normalize client x against the rect');
      closeTo(page.y, expectedY, EPS, 'toPagePos must normalize client y against the rect');
      // Page coords are quantized to 1e-6, so the screen error is bounded by
      // one page-time-1e-6 step per axis, not by 1e-6 px.
      closeTo(back.x, rect.left + expectedX * rect.width, rect.width * EPS,
        'toScreenPos must invert toPagePos in x within 1e-6 page units');
      closeTo(back.y, rect.top + expectedY * rect.height, rect.height * EPS,
        'toScreenPos must invert toPagePos in y within 1e-6 page units');
      // Round-trip through page space and back to page space.
      const renorm = Model.toPagePos(back.x, back.y, rect);
      closeTo(renorm.x, page.x, EPS, 'page->screen->page must round-trip within 1e-6 in x');
      closeTo(renorm.y, page.y, EPS, 'page->screen->page must round-trip within 1e-6 in y');
    }
  }

  const rect = rects[0];
  const outside = [
    { x: rect.left - 200, y: rect.top - 200 },
    { x: rect.left + rect.width + 500, y: rect.top + rect.height + 500 },
    { x: rect.left - 1, y: rect.top + rect.height / 2 },
    { x: rect.left + rect.width / 2, y: rect.top - 1 },
    { x: rect.left + rect.width + 1, y: rect.top + rect.height + 1 }
  ];
  for (const pt of outside) {
    const page = Model.toPagePos(pt.x, pt.y, rect);
    assert.ok(page.x >= 0 && page.x <= 1, 'toPagePos must clamp x into [0,1] for off-page input');
    assert.ok(page.y >= 0 && page.y <= 1, 'toPagePos must clamp y into [0,1] for off-page input');
    assert.equal(Number.isFinite(page.x), true, 'clamped x must be a finite number');
    assert.equal(Number.isFinite(page.y), true, 'clamped y must be a finite number');
  }
});

// ---------------------------------------------------------------------------
// 2. Zoom invariance
// ---------------------------------------------------------------------------

test('Coordinates: identical page-space geometry at two page sizes (zoom invariance)', () => {
  const bbox = { x: 0.25, y: 0.3, width: 0.2, height: 0.1 };
  const rectA = { left: 100, top: 50, width: 600, height: 800 };
  const rectB = { left: 0, top: 0, width: 1500, height: 2000 };

  const corners = [
    { x: bbox.x, y: bbox.y },
    { x: bbox.x + bbox.width, y: bbox.y },
    { x: bbox.x, y: bbox.y + bbox.height },
    { x: bbox.x + bbox.width, y: bbox.y + bbox.height }
  ];

  for (const corner of corners) {
    const pageA = Model.toPagePos(
      Model.toScreenPos(corner.x, corner.y, rectA).x,
      Model.toScreenPos(corner.x, corner.y, rectA).y,
      rectA
    );
    const screenB = Model.toScreenPos(corner.x, corner.y, rectB);
    const pageB = Model.toPagePos(screenB.x, screenB.y, rectB);

    closeTo(pageA.x, corner.x, EPS, 'rect A must preserve the page x of a bbox corner');
    closeTo(pageA.y, corner.y, EPS, 'rect A must preserve the page y of a bbox corner');
    closeTo(pageB.x, corner.x, EPS, 'rect B must preserve the page x of a bbox corner');
    closeTo(pageB.y, corner.y, EPS, 'rect B must preserve the page y of a bbox corner');
    closeTo(pageA.x, pageB.x, EPS, 'the same bbox must land on identical page x at 600x800 and 1500x2000');
    closeTo(pageA.y, pageB.y, EPS, 'the same bbox must land on identical page y at 600x800 and 1500x2000');
  }
});

// ---------------------------------------------------------------------------
// 3. computeBoundsFromPoints
// ---------------------------------------------------------------------------

test('Bounds: computeBoundsFromPoints returns exact min/max, a usable single-point box, a zero box for [], all inside [0,1]', () => {
  const points = [
    [0.12, 0.24],
    [0.55, 0.18],
    [0.33, 0.72],
    [0.48, 0.41],
    [0.2, 0.6]
  ];
  const box = Model.computeBoundsFromPoints(points);
  closeTo(box.x, 0.12, 1e-12, 'bounds x must be the exact minimum point x');
  closeTo(box.y, 0.18, 1e-12, 'bounds y must be the exact minimum point y');
  closeTo(box.width, 0.55 - 0.12, 1e-12, 'bounds width must be maxX - minX');
  closeTo(box.height, 0.72 - 0.18, 1e-12, 'bounds height must be maxY - minY');

  const single = Model.computeBoundsFromPoints([[0.5, 0.5]]);
  assert.ok(single.width > 0, 'a single point must still yield a positive width');
  assert.ok(single.height > 0, 'a single point must still yield a positive height');
  assert.ok(single.x <= 0.5 && 0.5 <= single.x + single.width, 'a single point must lie inside its own box in x');
  assert.ok(single.y <= 0.5 && 0.5 <= single.y + single.height, 'a single point must lie inside its own box in y');

  const empty = Model.computeBoundsFromPoints([]);
  assert.deepEqual(empty, { x: 0, y: 0, width: 0, height: 0 }, 'an empty point list must return a zero box');
  assert.deepEqual(
    Model.computeBoundsFromPoints(null),
    { x: 0, y: 0, width: 0, height: 0 },
    'a missing point list must return a zero box'
  );

  const wild = Model.computeBoundsFromPoints([[-0.4, 0.3], [0.9, 1.6], [0.45, -0.2]]);
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(wild[key] >= 0 && wild[key] <= 1, `clamped bounds.${key} must stay inside [0,1]`);
  }
  assert.ok(wild.x + wild.width <= 1 + 1e-12, 'clamped bounds must not extend past the right page edge');
  assert.ok(wild.y + wild.height <= 1 + 1e-12, 'clamped bounds must not extend past the bottom page edge');
});

// ---------------------------------------------------------------------------
// 4. Freehand bbox invariant
// ---------------------------------------------------------------------------

test('Freehand: the committed bbox bounds all 12 stored stroke points', () => {
  const rnd = makeLcg(0x5eed1234);
  const points = [];
  for (let i = 0; i < 12; i++) {
    points.push([0.1 + rnd() * 0.7, 0.1 + rnd() * 0.7, 0.3 + rnd() * 0.7]);
  }

  const stroke = Model.createAnnotation({
    id: 'freehand-lcg',
    type: 'freehand',
    color: '#007aff',
    strokeWidth: 2.5,
    data: { points }
  });

  const box = Model.computeBoundsFromPoints(points);
  assert.ok(box.width > 0, 'the computed freehand bbox must have a positive width');
  assert.ok(box.height > 0, 'the computed freehand bbox must have a positive height');

  stroke.x = box.x;
  stroke.y = box.y;
  stroke.width = box.width;
  stroke.height = box.height;

  for (let i = 0; i < points.length; i++) {
    assert.ok(
      points[i][0] >= stroke.x - EPS && points[i][0] <= stroke.x + stroke.width + EPS,
      `bbox must bound point ${i} in x within 1e-6`
    );
    assert.ok(
      points[i][1] >= stroke.y - EPS && points[i][1] <= stroke.y + stroke.height + EPS,
      `bbox must bound point ${i} in y within 1e-6`
    );
  }
});

// ---------------------------------------------------------------------------
// 5. Freehand hit-testing (regression guard: zero-bbox strokes)
// ---------------------------------------------------------------------------

test('HitTest freehand: a point on the stored stroke hits, a point 0.2 away misses', () => {
  const points = [
    [0.2, 0.2],
    [0.4, 0.4],
    [0.6, 0.2]
  ];
  const box = Model.computeBoundsFromPoints(points);
  const stroke = Model.createAnnotation({
    id: 'v-stroke',
    type: 'freehand',
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    data: { points }
  });

  assert.ok(stroke.width > 0 && stroke.height > 0, 'the committed stroke must not carry a zero bbox');

  // On-segment: the apex vertex and a point sampled from the first segment.
  assert.equal(Model.hitTestAnnotation(stroke, 0.4, 0.4, 0.018), true,
    'a point on a stored vertex must hit the stroke');
  assert.equal(Model.hitTestAnnotation(stroke, 0.3, 0.3, 0.018), true,
    'a point on a stored segment must hit the stroke');

  // Exactly 0.2 away from every stored segment.
  const awayX = 0.4;
  const awayY = 0.6;
  const minSegDist = Math.min(
    Model.pointToSegmentDist(awayX, awayY, points[0][0], points[0][1], points[1][0], points[1][1]),
    Model.pointToSegmentDist(awayX, awayY, points[1][0], points[1][1], points[2][0], points[2][1])
  );
  closeTo(minSegDist, 0.2, 1e-9, 'test premise: the miss point must be exactly 0.2 from the stroke');
  assert.equal(Model.hitTestAnnotation(stroke, awayX, awayY, 0.018), false,
    'a point 0.2 away from the stroke must not hit it');
});

// ---------------------------------------------------------------------------
// 6. Rotated rectangle hit-testing
// ---------------------------------------------------------------------------

test('HitTest rotated shape: centre hits, the unrotated bbox corner outside the rotated square misses', () => {
  const rotated = Model.createAnnotation({
    id: 'rot-45',
    type: 'shape',
    x: 0.3,
    y: 0.3,
    width: 0.2,
    height: 0.2,
    rotation: 45,
    fillColor: '#007aff',
    data: { shapeKind: 'rectangle' }
  });

  assert.equal(Model.hitTestAnnotation(rotated, 0.4, 0.4, 0.001), true,
    'the centre of a fill-rotated shape must hit');

  // (0.312, 0.312) is inside the unrotated bbox [0.3,0.5]^2, 0.012 from the
  // bbox edge (well outside any stroke band at tol 0.001), and 0.0245 outside
  // the square rotated 45 degrees about its centre.
  const cornerX = 0.312;
  const cornerY = 0.312;
  assert.ok(
    cornerX >= rotated.x && cornerX <= rotated.x + rotated.width &&
      cornerY >= rotated.y && cornerY <= rotated.y + rotated.height,
    'test premise: the corner probe must sit inside the unrotated bbox'
  );
  assert.ok(
    Model.pointInRotatedRect(cornerX, cornerY, rotated.x, rotated.y, rotated.width, rotated.height, 45) === false,
    'test premise: pointInRotatedRect must place the corner probe outside the rotated square'
  );
  // Rotating (0.312, 0.312) by -45 about the centre lands it 0.0245 left of the
  // unrotated box, so a correctly rotated hit test misses it.
  assert.equal(Model.hitTestAnnotation(rotated, cornerX, cornerY, 0.001), false,
    'a bbox corner outside the rotated shape must miss');
});

// ---------------------------------------------------------------------------
// 7. Connector hit-testing against resolved endpoints
// ---------------------------------------------------------------------------

test('HitTest connector: resolved endpoints hit after a shape moves, stale stored endpoints miss', () => {
  const shapeA = Model.createAnnotation({
    id: 'shapeA',
    type: 'shape',
    x: 0.2,
    y: 0.2,
    width: 0.2,
    height: 0.2,
    data: { shapeKind: 'rectangle' }
  });
  const shapeB = Model.createAnnotation({
    id: 'shapeB',
    type: 'shape',
    x: 0.7,
    y: 0.5,
    width: 0.2,
    height: 0.2,
    data: { shapeKind: 'rectangle' }
  });
  const connector = Model.createAnnotation({
    id: 'conn',
    type: 'connector',
    x: 0.4,
    y: 0.3,
    width: 0.3,
    height: 0.3,
    data: {
      fromShapeId: 'shapeA',
      fromAnchor: 'right',
      toShapeId: 'shapeB',
      toAnchor: 'left',
      arrowStart: { x: 0.4, y: 0.3 },
      arrowEnd: { x: 0.7, y: 0.6 }
    }
  });
  const shapesById = new Map([['shapeA', shapeA], ['shapeB', shapeB]]);

  const before = Model.resolveConnectorEndpoints(connector, shapesById);
  assert.deepEqual(before.start, { x: 0.4, y: 0.3 }, 'right anchor of shapeA must start the connector');
  assert.deepEqual(before.end, { x: 0.7, y: 0.6 }, 'left anchor of shapeB must end the connector');

  // Move A off the stored endpoint's line: right anchor becomes (0.3, 0.5).
  shapeA.x = 0.1;
  shapeA.y = 0.4;
  const resolved = Model.resolveConnectorEndpoints(connector, shapesById);
  assert.deepEqual(resolved.start, { x: 0.3, y: 0.5 }, 'the connector start must follow the moved anchor');
  assert.deepEqual(resolved.end, { x: 0.7, y: 0.6 }, 'the connector end must stay on the unmoved anchor');

  const midX = (resolved.start.x + resolved.end.x) / 2;
  const midY = (resolved.start.y + resolved.end.y) / 2;
  assert.equal(
    Model.hitTestAnnotation(connector, midX, midY, 0.02, { shapesById }),
    true,
    'a point on the resolved connector segment must hit after the shape moved'
  );

  const stale = connector.data.arrowStart;
  const staleDistance = Model.pointToSegmentDist(
    stale.x, stale.y,
    resolved.start.x, resolved.start.y,
    resolved.end.x, resolved.end.y
  );
  assert.ok(staleDistance > 0.02,
    'test premise: the stale endpoint must be farther than the tolerance from the resolved segment');
  assert.equal(
    Model.hitTestAnnotation(connector, stale.x, stale.y, 0.02, { shapesById }),
    false,
    'a point on the stale stored endpoint must miss the resolved connector'
  );
});

// ---------------------------------------------------------------------------
// 8. scaleObjectGeometry
// ---------------------------------------------------------------------------

test('scaleObjectGeometry: arrow ends and freehand points follow the box, shape data is untouched, attached connector ends stay put', () => {
  const from = { x: 0.2, y: 0.2, width: 0.1, height: 0.1 };
  const to = { x: 0.2, y: 0.2, width: 0.2, height: 0.1 };

  const arrow = Model.createAnnotation({
    id: 'arrow-1',
    type: 'arrow',
    x: 0.2,
    y: 0.2,
    width: 0.1,
    height: 0.1,
    data: {
      arrowKind: 'straight',
      arrowStart: { x: 0.2, y: 0.2 },
      arrowEnd: { x: 0.3, y: 0.3 }
    }
  });
  Model.scaleObjectGeometry(arrow, from, to);
  assert.deepEqual(arrow.data.arrowStart, { x: 0.2, y: 0.2 },
    'an arrow start anchored at the box origin must stay fixed when the box widens');
  closeTo(arrow.data.arrowEnd.x, 0.4, 1e-9, 'arrowEnd must be remapped onto the widened box in x');
  closeTo(arrow.data.arrowEnd.y, 0.3, 1e-9, 'arrowEnd must keep its relative position in y');

  const stroke = Model.createAnnotation({
    id: 'stroke-1',
    type: 'freehand',
    x: 0.2,
    y: 0.2,
    width: 0.1,
    height: 0.1,
    data: {
      points: [
        [0.2, 0.2],
        [0.25, 0.25],
        [0.3, 0.3]
      ]
    }
  });
  Model.scaleObjectGeometry(stroke, from, to);
  const expectedPoints = [
    [0.2, 0.2],
    [0.3, 0.25],
    [0.4, 0.3]
  ];
  for (let i = 0; i < expectedPoints.length; i++) {
    closeTo(stroke.data.points[i][0], expectedPoints[i][0], 1e-9,
      `freehand point ${i} must scale with the box in x`);
    closeTo(stroke.data.points[i][1], expectedPoints[i][1], 1e-9,
      `freehand point ${i} must keep its relative position in y`);
  }

  const shape = Model.createAnnotation({
    id: 'shape-1',
    type: 'shape',
    x: 0.2,
    y: 0.2,
    width: 0.1,
    height: 0.1,
    data: { shapeKind: 'rectangle', label: 'keep me', nested: { a: 1 } }
  });
  const shapeDataBefore = JSON.parse(JSON.stringify(shape.data));
  Model.scaleObjectGeometry(shape, from, to);
  assert.deepEqual(shape.data, shapeDataBefore,
    'a shape carries its whole geometry in x/y/width/height, so its data must be untouched');

  const attached = Model.createAnnotation({
    id: 'conn-1',
    type: 'connector',
    x: 0.2,
    y: 0.2,
    width: 0.1,
    height: 0.1,
    data: {
      fromShapeId: 'shape-1',
      fromAnchor: 'right',
      arrowStart: { x: 0.3, y: 0.25 },
      arrowEnd: { x: 0.6, y: 0.6 }
    }
  });
  Model.scaleObjectGeometry(attached, from, to);
  assert.deepEqual(attached.data.arrowStart, { x: 0.3, y: 0.25 },
    'a connector end attached to a shape must not be moved by a box scale (the anchor owns it)');
});

// ---------------------------------------------------------------------------
// 9. translateObjectGeometry
// ---------------------------------------------------------------------------

test('translateObjectGeometry: moves box and all coordinates by one delta, clamps at the page edge without desynchronising box and points', () => {
  const dx = 0.1;
  const dy = 0.05;

  const arrow = Model.createAnnotation({
    id: 'arrow-move',
    type: 'arrow',
    x: 0.2,
    y: 0.2,
    width: 0.3,
    height: 0.3,
    data: {
      arrowKind: 'curved',
      arrowStart: { x: 0.2, y: 0.2 },
      arrowEnd: { x: 0.5, y: 0.5 },
      controlPoint: { x: 0.35, y: 0.3 }
    }
  });
  Model.translateObjectGeometry(arrow, dx, dy);
  closeTo(arrow.x, 0.3, EPS, 'translateObjectGeometry must move x by the delta');
  closeTo(arrow.y, 0.25, EPS, 'translateObjectGeometry must move y by the delta');
  for (const key of ['arrowStart', 'arrowEnd', 'controlPoint']) {
    closeTo(arrow.data[key].x, { arrowStart: 0.3, arrowEnd: 0.6, controlPoint: 0.45 }[key], EPS,
      `translateObjectGeometry must move data.${key} by the same delta in x`);
    closeTo(arrow.data[key].y, { arrowStart: 0.25, arrowEnd: 0.55, controlPoint: 0.35 }[key], EPS,
      `translateObjectGeometry must move data.${key} by the same delta in y`);
  }

  const stroke = Model.createAnnotation({
    id: 'stroke-move',
    type: 'freehand',
    x: 0.6,
    y: 0.6,
    width: 0.3,
    height: 0.2,
    data: {
      points: [
        [0.6, 0.6],
        [0.75, 0.7],
        [0.9, 0.8]
      ]
    }
  });
  const pointsBefore = stroke.data.points.map((p) => [p[0], p[1]]);
  Model.translateObjectGeometry(stroke, 0.25, 0.1);

  // x clamps at the right page edge; y moves in full.
  closeTo(stroke.x, 0.85, EPS, 'the translated box must clamp to the right page edge');
  closeTo(stroke.y, 0.7, EPS, 'the translated box must move y by the full delta');
  for (let i = 0; i < pointsBefore.length; i++) {
    const unclampedX = pointsBefore[i][0] + 0.25;
    const expectedX = Math.min(unclampedX, 1);
    closeTo(stroke.data.points[i][0], expectedX, EPS,
      `stroke point ${i} must move by the delta and clamp exactly like the box`);
    closeTo(stroke.data.points[i][1], pointsBefore[i][1] + 0.1, EPS,
      `stroke point ${i} must move by the same delta as the box in y`);
  }
  for (let i = 0; i < stroke.data.points.length; i++) {
    assert.ok(stroke.data.points[i][0] >= stroke.x - EPS && stroke.data.points[i][0] <= stroke.x + stroke.width + EPS,
      `after clamping, the box must still bound stroke point ${i} in x`);
    assert.ok(stroke.data.points[i][1] >= stroke.y - EPS && stroke.data.points[i][1] <= stroke.y + stroke.height + EPS,
      `after clamping, the box must still bound stroke point ${i} in y`);
  }
});

// ---------------------------------------------------------------------------
// 10. resolveConnectorEndpoints
// ---------------------------------------------------------------------------

test('resolveConnectorEndpoints: attached ends follow moved shapes, unattached connectors keep stored endpoints', () => {
  const shapeA = Model.createAnnotation({
    id: 'A',
    type: 'shape',
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.2,
    data: { shapeKind: 'rectangle' }
  });
  const shapeB = Model.createAnnotation({
    id: 'B',
    type: 'shape',
    x: 0.7,
    y: 0.5,
    width: 0.2,
    height: 0.2,
    data: { shapeKind: 'rectangle' }
  });
  const attached = Model.createAnnotation({
    id: 'attached',
    type: 'connector',
    data: {
      fromShapeId: 'A',
      fromAnchor: 'right',
      toShapeId: 'B',
      toAnchor: 'left',
      arrowStart: { x: 0.35, y: 0.2 },
      arrowEnd: { x: 0.65, y: 0.6 }
    }
  });
  const shapesById = new Map([['A', shapeA], ['B', shapeB]]);

  const first = Model.resolveConnectorEndpoints(attached, shapesById);
  assert.deepEqual(first.start, { x: 0.3, y: 0.2 },
    'an attached connector start must resolve to the shape right anchor');

  shapeA.x = 0.4;
  const moved = Model.resolveConnectorEndpoints(attached, shapesById);
  assert.deepEqual(moved.start, { x: 0.6, y: 0.2 },
    'after the shape moves from x=.1 to x=.4 the resolved start must follow the anchor');
  assert.deepEqual(attached.data.arrowStart, { x: 0.35, y: 0.2 },
    'resolving endpoints must not rewrite the stored connector geometry');
  assert.deepEqual(moved.end, { x: 0.7, y: 0.6 },
    'a connector end attached to an unmoved shape must keep resolving to its left anchor');

  const unattached = Model.createAnnotation({
    id: 'unattached',
    type: 'connector',
    data: {
      arrowStart: { x: 0.2, y: 0.2 },
      arrowEnd: { x: 0.6, y: 0.7 }
    }
  });
  const stored = Model.resolveConnectorEndpoints(unattached, shapesById);
  assert.deepEqual(stored.start, { x: 0.2, y: 0.2 },
    'an unattached connector must keep its stored start endpoint');
  assert.deepEqual(stored.end, { x: 0.6, y: 0.7 },
    'an unattached connector must keep its stored end endpoint');
});

// ---------------------------------------------------------------------------
// 11. normalizeAnnotation legacy compatibility
// ---------------------------------------------------------------------------

test('normalizeAnnotation: legacy rects and points get positive bounding boxes, schemaVersion 2, unknown data keys survive, layer defaults per type', () => {
  const highlight = Model.normalizeAnnotation({
    id: 'legacy-highlight',
    page: 2,
    type: 'highlight',
    data: {
      rects: [
        { x: 0.1, y: 0.2, w: 0.3, h: 0.05 },
        { x: 0.5, y: 0.6, w: 0.2, h: 0.04 }
      ],
      quote: 'keep this',
      custom: { nested: true }
    }
  }, 'book-7');

  assert.ok(highlight.width > 0 && highlight.height > 0,
    'a legacy highlight must receive a positive bounding box');
  for (let i = 0; i < highlight.data.rects.length; i++) {
    const r = highlight.data.rects[i];
    assert.ok(r.x >= highlight.x - EPS && r.x + r.w <= highlight.x + highlight.width + EPS,
      `the highlight bbox must bound rect ${i} in x`);
    assert.ok(r.y >= highlight.y - EPS && r.y + r.h <= highlight.y + highlight.height + EPS,
      `the highlight bbox must bound rect ${i} in y`);
  }
  assert.equal(highlight.schemaVersion, 2, 'schemaVersion must be 2 after normalization');
  assert.equal(highlight.data.quote, 'keep this', 'unknown highlight data keys must survive normalization');
  assert.deepEqual(highlight.data.custom, { nested: true },
    'nested unknown highlight data keys must survive normalization');
  assert.equal(highlight.layerId, Model.LAYERS.INK, 'a highlight must normalize onto the ink layer');

  const freehand = Model.normalizeAnnotation({
    id: 'legacy-freehand',
    page: 1,
    type: 'freehand',
    data: {
      points: [
        [0.12, 0.22],
        [0.4, 0.18],
        [0.62, 0.55]
      ],
      recognizedText: 'survives'
    }
  }, 'book-7');

  assert.ok(freehand.width > 0 && freehand.height > 0,
    'a legacy freehand stroke must receive a positive bounding box');
  for (let i = 0; i < freehand.data.points.length; i++) {
    const p = freehand.data.points[i];
    assert.ok(p[0] >= freehand.x - EPS && p[0] <= freehand.x + freehand.width + EPS,
      `the freehand bbox must bound point ${i} in x`);
    assert.ok(p[1] >= freehand.y - EPS && p[1] <= freehand.y + freehand.height + EPS,
      `the freehand bbox must bound point ${i} in y`);
  }
  assert.equal(freehand.schemaVersion, 2, 'schemaVersion must be 2 after normalizing a legacy freehand');
  assert.equal(freehand.data.recognizedText, 'survives',
    'unknown freehand data keys must survive normalization');

  const layerCases = [
    ['freehand', Model.LAYERS.INK],
    ['shape', Model.LAYERS.SHAPE],
    ['arrow', Model.LAYERS.CONNECTOR],
    ['sticky', Model.LAYERS.NOTE],
    ['text', Model.LAYERS.TEXT]
  ];
  for (const [type, expectedLayer] of layerCases) {
    const normalized = Model.normalizeAnnotation({
      id: `layer-${type}`,
      page: 1,
      type,
      x: 0.1,
      y: 0.1,
      width: 0.2,
      height: 0.1,
      data: { shapeKind: 'rectangle', text: 'x', arrowStart: { x: 0.1, y: 0.1 }, arrowEnd: { x: 0.3, y: 0.2 } }
    });
    assert.equal(normalized.layerId, expectedLayer,
      `a ${type} must default to the ${expectedLayer} layer`);
    assert.equal(normalized.schemaVersion, 2, `a normalized ${type} must carry schemaVersion 2`);
  }

  const sticky = Model.normalizeAnnotation({
    id: 'layer-sticky-extra',
    page: 1,
    type: 'sticky',
    x: 0.1,
    y: 0.1,
    data: { text: 'note', unknownKey: 42 }
  });
  assert.equal(sticky.data.unknownKey, 42, 'unknown sticky data keys must survive normalization');
});

// ---------------------------------------------------------------------------
// 12. sortForRender
// ---------------------------------------------------------------------------

test('sortForRender: layer order first, then zIndex, then array order; hidden objects and hidden layers are dropped', () => {
  const make = (id, layerId, zIndex, extra) =>
    Object.assign(
      { id, layerId, zIndex, x: 0, y: 0, width: 0.1, height: 0.1 },
      extra || {}
    );

  const list = [
    make('ink-z0', 'ink', 0),
    make('shape-z9', 'shape', 9),
    make('ink-z5', 'ink', 5),
    make('shape-z1', 'shape', 1),
    make('ink-z5b', 'ink', 5)
  ];
  const layerState = {
    ink: { order: 2 },
    shape: { order: 1 },
    text: { order: 3 }
  };

  const sortedIds = Model.sortForRender(list, layerState).map((a) => a.id);
  assert.deepEqual(sortedIds, ['shape-z1', 'shape-z9', 'ink-z0', 'ink-z5', 'ink-z5b'],
    'layerState order must win first, then zIndex ascending, then array order for ties');

  const withHidden = [
    make('visible-ok', 'ink', 0),
    make('hidden-flag', 'ink', 1, { hidden: true }),
    make('visible-false', 'ink', 2, { visible: false }),
    make('on-hidden-layer', 'text', 3),
    make('note-ok', 'note', 0)
  ];
  const withHiddenState = {
    ink: { order: 1 },
    text: { order: 2, visible: false },
    note: { order: 3 }
  };
  const visibleIds = Model.sortForRender(withHidden, withHiddenState).map((a) => a.id);
  assert.deepEqual(visibleIds, ['visible-ok', 'note-ok'],
    'visible===false, hidden===true and hidden layers must all be dropped from render order');
});

// ---------------------------------------------------------------------------
// 13. groupBounds
// ---------------------------------------------------------------------------

test('groupBounds: union of three boxes and null for an empty list', () => {
  const boxes = [
    { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    { x: 0.5, y: 0.3, width: 0.1, height: 0.4 },
    { x: 0.0, y: 0.6, width: 0.3, height: 0.1 }
  ];
  const union = Model.groupBounds(boxes);
  closeTo(union.x, 0.0, 1e-12, 'group bounds x must be the leftmost box edge');
  closeTo(union.y, 0.1, 1e-12, 'group bounds y must be the topmost box edge');
  closeTo(union.width, 0.6, 1e-12, 'group bounds width must span the rightmost box edge');
  closeTo(union.height, 0.6, 1e-12, 'group bounds height must span the bottommost box edge');
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    assert.ok(b.x >= union.x - 1e-12 && b.x + b.width <= union.x + union.width + 1e-12,
      `group bounds must contain box ${i} in x`);
    assert.ok(b.y >= union.y - 1e-12 && b.y + b.height <= union.y + union.height + 1e-12,
      `group bounds must contain box ${i} in y`);
  }

  assert.equal(Model.groupBounds([]), null, 'groupBounds must return null for an empty list');
  assert.equal(Model.groupBounds(null), null, 'groupBounds must return null for a missing list');
});

// ---------------------------------------------------------------------------
// 14. nextZIndex
// ---------------------------------------------------------------------------

test('nextZIndex: highest zIndex on the requested page plus one, other pages ignored', () => {
  const list = [
    { id: 'p1-a', page: 1, zIndex: 3 },
    { id: 'p1-b', page: 1, zIndex: 7 },
    { id: 'p2-a', page: 2, zIndex: 100 },
    { id: 'p3-a', page: 3, zIndex: 41 }
  ];
  assert.equal(Model.nextZIndex(list, 1), 8,
    'nextZIndex must return max zIndex + 1 for page 1 and ignore page 2/3 entries');
  assert.equal(Model.nextZIndex(list, 2), 101,
    'nextZIndex must return max zIndex + 1 for page 2');
  assert.equal(Model.nextZIndex(list, 3), 42,
    'nextZIndex must return max zIndex + 1 for page 3');
  assert.equal(Model.nextZIndex(list, 4), 1,
    'nextZIndex on a page with no objects must return 1');
  assert.equal(Model.nextZIndex([], 1), 1,
    'nextZIndex on an empty document must return 1');
});
