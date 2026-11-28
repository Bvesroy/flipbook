/* ============================================================================
   Batch 5 / Feature 43 — drawing-studio pure core (UMD, no DOM, no side effects).

   Load order in the browser: core.js may be included before index.js, but
   index.js is self-contained and also publishes this same core object as
   window.Batch5DrawingCore. In Node, `require('./core.js')` returns the same
   API object. All geometry is normalized 0..1 relative to the PDF page.
   ========================================================================== */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    root.Batch5DrawingCore = api;
    if (root.Batch5) root.Batch5.drawingStudioCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var seq = 0;
  var TOOLS = Object.freeze([
    'select', 'pen', 'pencil', 'highlighter', 'eraser', 'arrow', 'line',
    'circle', 'ellipse', 'rectangle', 'freehand', 'polygon', 'text',
    'sticky', 'measure'
  ]);
  var FREEHAND_TOOLS = Object.freeze(['pen', 'pencil', 'highlighter', 'freehand']);
  var SHAPE_TOOLS = Object.freeze(['rectangle', 'circle', 'ellipse', 'polygon']);
  var SEGMENT_TOOLS = Object.freeze(['line', 'arrow', 'measure']);
  var LAYER_IDS = Object.freeze(['ink', 'shape', 'connector', 'text', 'note', 'ai']);
  var SHAPE_KINDS = Object.freeze(['rectangle', 'circle', 'ellipse', 'polygon']);
  var PASTEL_TONES = Object.freeze(['butter', 'mint', 'sky', 'lilac', 'peach', 'rose']);
  var SHAPE_KIND_BY_TOOL = Object.freeze({
    rectangle: 'rectangle', circle: 'circle', ellipse: 'ellipse', polygon: 'polygon'
  });

  function uid(prefix) {
    seq = (seq + 1) % 100000;
    return (prefix || 'b5ds') + '_' + Date.now().toString(36) + seq.toString(36) +
      Math.random().toString(36).slice(2, 8);
  }

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, fallback) { var n = Number(v); return isFinite(n) ? n : fallback; }
  function clamp(v, lo, hi) { var n = num(v, lo); return Math.min(hi, Math.max(lo, n)); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function round(v, decimals) {
    var n = num(v, 0);
    var f = Math.pow(10, decimals == null ? 6 : decimals);
    return Math.round(n * f) / f;
  }
  function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    return JSON.parse(JSON.stringify(value));
  }
  function capString(value, max) {
    return typeof value === 'string' ? value.slice(0, max == null ? 20000 : max) : '';
  }
  function same(a, b) {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; }
  }

  /** clientX/clientY -> normalized page coordinates. Call on every write. */
  function toPagePos(clientX, clientY, rect) {
    var r = rect || {};
    var w = num(r.width, 0) > 0 ? num(r.width) : 1;
    var h = num(r.height, 0) > 0 ? num(r.height) : 1;
    return {
      x: clamp01((num(clientX, 0) - num(r.left, 0)) / w),
      y: clamp01((num(clientY, 0) - num(r.top, 0)) / h)
    };
  }

  /** Normalize an arbitrary box into the page, always positive and in 0..1. */
  function normalizeBBox(x, y, w, h) {
    var nx = clamp01(x);
    var ny = clamp01(y);
    var nw = clamp(Math.abs(num(w, 0)), 0, 1 - nx);
    var nh = clamp(Math.abs(num(h, 0)), 0, 1 - ny);
    return { x: round(nx), y: round(ny), width: round(nw), height: round(nh) };
  }

  function unionBox(boxes) {
    var list = (boxes || []).filter(Boolean);
    if (!list.length) return { x: 0, y: 0, width: 0, height: 0 };
    var x0 = Math.min.apply(null, list.map(function (b) { return b.x; }));
    var y0 = Math.min.apply(null, list.map(function (b) { return b.y; }));
    var x1 = Math.max.apply(null, list.map(function (b) { return b.x + b.width; }));
    var y1 = Math.max.apply(null, list.map(function (b) { return b.y + b.height; }));
    return normalizeBBox(x0, y0, x1 - x0, y1 - y0);
  }

  function boundsOf(a) {
    if (!a) return { x: 0, y: 0, width: 0, height: 0 };
    var d = a.data || {};
    if (a.type === 'freehand' || (a.type === 'shape' && d.shapeKind === 'polygon')) {
      var pts = d.points || [];
      if (pts.length) return computeBoundsFromPoints(pts);
    }
    if (d.a && d.b) {
      return normalizeBBox(
        Math.min(d.a.x, d.b.x), Math.min(d.a.y, d.b.y),
        Math.abs(d.b.x - d.a.x), Math.abs(d.b.y - d.a.y)
      );
    }
    return normalizeBBox(a.x, a.y, a.width, a.height);
  }

  function computeBoundsFromPoints(points) {
    var pts = (points || []).filter(function (p) {
      return Array.isArray(p) && isNum(p[0]) && isNum(p[1]);
    });
    if (!pts.length) return { x: 0, y: 0, width: 0, height: 0 };
    var xs = pts.map(function (p) { return p[0]; });
    var ys = pts.map(function (p) { return p[1]; });
    var x0 = clamp01(Math.min.apply(null, xs));
    var y0 = clamp01(Math.max(0, Math.min.apply(null, ys)));
    var x1 = clamp01(Math.max.apply(null, xs));
    var y1 = clamp01(Math.max.apply(null, ys));
    return normalizeBBox(x0, y0, x1 - x0, y1 - y0);
  }

  function groupBounds(items) {
    return unionBox((items || []).map(function (a) { return boundsOf(a); }));
  }

  function layerForType(type) {
    switch (type) {
      case 'rectangle': case 'circle': case 'ellipse': case 'polygon': return 'shape';
      case 'line': case 'arrow': case 'measure': return 'connector';
      case 'text': return 'text';
      case 'sticky': return 'note';
      default: return 'ink';
    }
  }

  function defaultLayers() {
    var out = {};
    LAYER_IDS.forEach(function (id, i) { out[id] = { id: id, visible: true, locked: false, order: i }; });
    return out;
  }

  function nextZIndex(items, page) {
    var max = 0;
    (items || []).forEach(function (a) {
      if (a && a.page === page && isNum(a.zIndex)) max = Math.max(max, a.zIndex);
    });
    return max + 1;
  }

  function sortForRender(items, layers) {
    return (items || []).slice().sort(function (a, b) {
      var la = layers && layers[a.layerId] ? layers[a.layerId].order : 0;
      var lb = layers && layers[b.layerId] ? layers[b.layerId].order : 0;
      if (la !== lb) return la - lb;
      return num(a.zIndex, 0) - num(b.zIndex, 0);
    });
  }

  /** Restrict an existing annotation record to the documented wire schema. */
  function normalizeAnnotation(raw, bookId) {
    if (!raw || typeof raw !== 'object') return null;
    var type = capString(raw.type, 32);
    if (TOOLS.indexOf(type) < 0) return null;
    var page = Math.max(1, Math.round(num(raw.page, 1)));
    var box = boundsOf(raw);
    var data = raw.data && typeof raw.data === 'object' ? clone(raw.data) : {};
    var out = {
      id: capString(raw.id, 96) || uid(),
      type: type,
      bookId: raw.bookId != null ? capString(raw.bookId, 128) : (bookId != null ? capString(bookId, 128) : null),
      page: page,
      x: box.x, y: box.y, width: box.width, height: box.height,
      color: /^#[0-9a-f]{6}$/i.test(capString(raw.color, 16)) ? capString(raw.color, 16) : '#2b5cff',
      strokeWidth: clamp(raw.strokeWidth, 0.5, 48, 2.5),
      opacity: clamp(raw.opacity, 0.05, 1, 1),
      rotation: num(raw.rotation, 0) % 360,
      locked: raw.locked === true,
      hidden: raw.hidden === true,
      groupId: raw.groupId ? capString(raw.groupId, 96) : null,
      zIndex: Math.max(0, Math.round(num(raw.zIndex, 0))),
      layerId: layerForType(type),
      data: data,
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: raw.updatedAt || new Date().toISOString()
    };

    if (FREEHAND_TOOLS.indexOf(type) >= 0 || (type === 'shape' && data.shapeKind === 'polygon')) {
      var pts = Array.isArray(data.points) ? data.points.slice(0, 20000).map(function (p) {
        if (!Array.isArray(p) || !isNum(p[0]) || !isNum(p[1])) return null;
        return [round(clamp01(p[0])), round(clamp01(p[1])),
          clamp(p[2], 0, 1, 0.5), num(p[3], 0)];
      }).filter(Boolean) : [];
      data.points = pts;
      data.toolType = FREEHAND_TOOLS.indexOf(data.toolType) >= 0 ? data.toolType : type;
      data.pressureUsed = data.pressureUsed === true ||
        pts.some(function (p) { return Math.abs(p[2] - 0.5) > 0.01; });
      out.data = data;
      var derived = computeBoundsFromPoints(pts);
      out.x = derived.x; out.y = derived.y; out.width = derived.width; out.height = derived.height;
    } else if (type === 'shape') {
      data.shapeKind = SHAPE_KINDS.indexOf(data.shapeKind) >= 0 ? data.shapeKind : 'rectangle';
      out.data = data;
    } else if (SEGMENT_TOOLS.indexOf(type) >= 0) {
      var a = data.a && isNum(data.a.x) && isNum(data.a.y)
        ? { x: round(clamp01(data.a.x)), y: round(clamp01(data.a.y)) }
        : { x: out.x, y: out.y };
      var b = data.b && isNum(data.b.x) && isNum(data.b.y)
        ? { x: round(clamp01(data.b.x)), y: round(clamp01(data.b.y)) }
        : { x: out.x + out.width, y: out.y + out.height };
      data.a = a; data.b = b;
      data.headSize = clamp(data.headSize, 4, 40, 12);
      data.dashed = data.dashed === true;
      out.data = data;
      var seg = normalizeBBox(Math.min(a.x, b.x), Math.min(a.y, b.y),
        Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      out.x = seg.x; out.y = seg.y; out.width = seg.width; out.height = seg.height;
    } else if (type === 'text' || type === 'sticky') {
      data.text = capString(data.text, 20000);
      data.fontSize = clamp(data.fontSize, 8, 96, type === 'sticky' ? 13 : 18);
      if (type === 'sticky') data.tone = PASTEL_TONES.indexOf(data.tone) >= 0 ? data.tone : 'butter';
      out.data = data;
      // Text/note boxes have a minimum touch/click area even when empty.
      out.width = Math.max(out.width, 0.06);
      out.height = Math.max(out.height, 0.045);
      var box = normalizeBBox(out.x, out.y, out.width, out.height);
      out.x = box.x; out.y = box.y; out.width = box.width; out.height = box.height;
    }
    return out;
  }

  function normalizeAll(list, bookId) {
    var seen = Object.create(null);
    return (Array.isArray(list) ? list : []).map(function (raw) {
      var a = normalizeAnnotation(raw, bookId);
      if (!a) return null;
      if (seen[a.id]) a.id = uid();
      seen[a.id] = true;
      return a;
    }).filter(Boolean);
  }

  function makeRecord(params) {
    var p = params || {};
    var type = TOOLS.indexOf(p.type) >= 0 ? p.type : 'pen';
    var page = Math.max(1, Math.round(num(p.page, 1)));
    var data = p.data && typeof p.data === 'object' ? clone(p.data) : {};
    var base = {
      id: capString(p.id, 96) || uid(),
      type: type,
      bookId: p.bookId != null ? capString(p.bookId, 128) : null,
      page: page,
      color: /^#[0-9a-f]{6}$/i.test(capString(p.color, 16)) ? capString(p.color, 16) : '#2b5cff',
      strokeWidth: clamp(p.strokeWidth, 0.5, 48, 2.5),
      opacity: clamp(p.opacity, 0.05, 1, 1),
      rotation: num(p.rotation, 0) % 360,
      layerId: layerForType(type),
      zIndex: Math.max(0, Math.round(num(p.zIndex, 0))),
      data: data
    };
    if (FREEHAND_TOOLS.indexOf(type) >= 0) {
      data.points = Array.isArray(data.points) ? data.points : [];
      data.toolType = type;
      var box = computeBoundsFromPoints(data.points);
      base.x = box.x; base.y = box.y; base.width = box.width; base.height = box.height;
    } else if (SEGMENT_TOOLS.indexOf(type) >= 0) {
      data.a = data.a || { x: 0, y: 0 };
      data.b = data.b || { x: 0, y: 0 };
      data.headSize = clamp(data.headSize, 4, 40, 12);
      var seg = normalizeBBox(Math.min(data.a.x, data.b.x), Math.min(data.a.y, data.b.y),
        Math.abs(data.b.x - data.a.x), Math.abs(data.b.y - data.a.y));
      base.x = seg.x; base.y = seg.y; base.width = seg.width; base.height = seg.height;
    } else if (type === 'shape' && data.shapeKind === 'polygon') {
      var pb = computeBoundsFromPoints(data.points || []);
      base.x = pb.x; base.y = pb.y; base.width = pb.width; base.height = pb.height;
    } else {
      var nb = normalizeBBox(p.x, p.y, p.width, p.height);
      base.x = nb.x; base.y = nb.y; base.width = nb.width; base.height = nb.height;
    }
    var now = new Date().toISOString();
    base.createdAt = p.createdAt || now;
    base.updatedAt = p.updatedAt || now;
    base.locked = p.locked === true;
    base.hidden = p.hidden === true;
    base.groupId = p.groupId ? capString(p.groupId, 96) : null;
    return base;
  }

  /** SVG stroke geometry: constant screen px regardless of page zoom. */
  function strokeWidthFor(tool, base) {
    var w = clamp(base, 0.5, 48, 2.5);
    if (tool === 'highlighter') return Math.max(12, w * 5);
    if (tool === 'pencil') return Math.max(0.8, w * 0.75);
    if (tool === 'freehand' || tool === 'pen') return w;
    return w;
  }

  function opacityFor(tool, opacity) {
    if (FREEHAND_TOOLS.indexOf(tool) < 0) return clamp(opacity, 0.05, 1, 1);
    var o = clamp(opacity, 0.05, 1, 1);
    if (tool === 'highlighter') return Math.min(0.5, o * 0.45);
    if (tool === 'pencil') return Math.min(0.92, o * 0.9);
    return o;
  }

  function distance(a, b, aspect) {
    var dx = num(b.x, 0) - num(a.x, 0);
    var dy = (num(b.y, 0) - num(a.y, 0)) * (num(aspect, 1) || 1);
    return Math.sqrt(dx * dx + dy * dy);
  }

  function pointSegmentDistance(px, py, ax, ay, bx, by, aspect) {
    var ar = num(aspect, 1) || 1;
    var vx = bx - ax;
    var vy = (by - ay) * ar;
    var wx = px - ax;
    var wy = (py - ay) * ar;
    var len2 = vx * vx + vy * vy;
    var t = len2 > 0 ? clamp((wx * vx + wy * vy) / len2, 0, 1) : 0;
    var cx = ax + t * vx;
    var cy = ay + t * vy / ar;
    return Math.sqrt(Math.pow(px - cx, 2) + Math.pow((py - cy) * ar, 2));
  }

  function pointInPolygon(px, py, points) {
    var inside = false;
    var pts = points || [];
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function rotatePoint(px, py, cx, cy, degrees) {
    var r = num(degrees, 0) * Math.PI / 180;
    var cos = Math.cos(r), sin = Math.sin(r);
    var dx = px - cx, dy = py - cy;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  }

  /** Hit-test in normalized coordinates. `tolerance` is in page-width units. */
  function hitTest(a, x, y, opts) {
    if (!a || a.hidden) return false;
    var o = opts || {};
    var tol = clamp(o.tolerance, 0, 0.2, 0.008);
    var aspect = num(o.aspect, 1) > 0 ? num(o.aspect) : 1;
    var box = boundsOf(a);
    var cx = box.x + box.width / 2;
    var cy = box.y + box.height / 2;
    var q = a.rotation ? rotatePoint(x, y, cx, cy, -a.rotation) : { x: x, y: y };
    var d = a.data || {};
    var nearBox = q.x >= box.x - tol && q.x <= box.x + box.width + tol &&
      q.y >= box.y - tol && q.y <= box.y + box.height + tol;
    if (!nearBox) return false;

    if (a.type === 'freehand' || (a.type === 'shape' && d.shapeKind === 'polygon')) {
      var pts = d.points || [];
      var best = Infinity;
      for (var i = 1; i < pts.length; i++) {
        best = Math.min(best, pointSegmentDistance(q.x, q.y, pts[i - 1][0], pts[i - 1][1],
          pts[i][0], pts[i][1], aspect));
      }
      if (pts.length === 1) best = pointSegmentDistance(q.x, q.y, pts[0][0], pts[0][1],
        pts[0][0], pts[0][1], aspect);
      return best <= tol + Math.max(0.002, strokeWidthFor(a.type, a.strokeWidth) / 1600);
    }
    if (SEGMENT_TOOLS.indexOf(a.type) >= 0 && d.a && d.b) {
      return pointSegmentDistance(q.x, q.y, d.a.x, d.a.y, d.b.x, d.b.y, aspect) <= tol + 0.004;
    }
    if (a.type === 'shape' && d.shapeKind === 'ellipse') {
      var rx = Math.max(box.width / 2, 0.0001);
      var ry = Math.max(box.height / 2, 0.0001);
      var nx = (q.x - cx) / (rx + tol);
      var ny = (q.y - cy) / (ry + tol);
      return nx * nx + ny * ny <= 1.05;
    }
    if (a.type === 'shape' && d.shapeKind === 'polygon') return pointInPolygon(q.x, q.y, d.points);
    return true; // rectangle/circle/text/sticky: bounding box is enough
  }

  function translateAnnotation(a, dx, dy) {
    if (!a) return a;
    var box = boundsOf(a);
    var next = normalizeBBox(box.x + dx, box.y + dy, box.width, box.height);
    var mx = next.x - box.x;
    var my = next.y - box.y;
    var d = a.data || {};
    if (Array.isArray(d.points)) {
      d.points = d.points.map(function (p) {
        return [round(clamp01(p[0] + mx)), round(clamp01(p[1] + my)), p[2], p[3]];
      });
    }
    [d.a, d.b].forEach(function (pt) {
      if (pt) { pt.x = round(clamp01(pt.x + mx)); pt.y = round(clamp01(pt.y + my)); }
    });
    var fresh = computeBoundsFromPoints(d.points || []);
    if ((d.points || []).length || SEGMENT_TOOLS.indexOf(a.type) >= 0) {
      a.x = fresh.x; a.y = fresh.y; a.width = fresh.width; a.height = fresh.height;
    } else {
      a.x = next.x; a.y = next.y; a.width = next.width; a.height = next.height;
    }
    return a;
  }

  function mapPoint(p, from, to) {
    var fx = from.width > 1e-9 ? (p.x - from.x) / from.width : 0;
    var fy = from.height > 1e-9 ? (p.y - from.y) / from.height : 0;
    return { x: clamp01(to.x + fx * to.width), y: clamp01(to.y + fy * to.height) };
  }

  function scaleAnnotation(a, from, to) {
    if (!a) return a;
    var d = a.data || {};
    if (Array.isArray(d.points)) {
      d.points = d.points.map(function (p) {
        var q = mapPoint({ x: p[0], y: p[1] }, from, to);
        return [round(q.x), round(q.y), p[2], p[3]];
      });
    }
    [d.a, d.b].forEach(function (pt) {
      if (!pt) return;
      var q = mapPoint(pt, from, to);
      pt.x = round(q.x); pt.y = round(q.y);
    });
    var box = boundsOf(a);
    a.x = box.x; a.y = box.y; a.width = box.width; a.height = box.height;
    return a;
  }

  function marqueeHits(items, rect) {
    var r = normalizeBBox(rect.x, rect.y, rect.width, rect.height);
    return (items || []).filter(function (a) {
      var b = boundsOf(a);
      return !(b.x + b.width < r.x || b.x > r.x + r.width ||
        b.y + b.height < r.y || b.y > r.y + r.height);
    });
  }

  /** Honest measurement label: normalized % by default, pt/mm when page size is known. */
  function formatMeasurement(a, opts) {
    var o = opts || {};
    var aspect = num(o.aspect, 1) > 0 ? num(o.aspect) : 1.4;
    var d = (a && a.data) || {};
    var p0 = d.a || { x: 0, y: 0 };
    var p1 = d.b || { x: 0, y: 1 };
    var dx = num(p1.x, 0) - num(p0.x, 0);
    var dy = num(p1.y, 0) - num(p0.y, 0);
    var frac = Math.sqrt(dx * dx + Math.pow(dy * aspect, 2));
    var label;
    if (num(o.pageWidthPt, 0) > 0 && num(o.pageHeightPt, 0) > 0) {
      var pt = Math.sqrt(Math.pow(dx * num(o.pageWidthPt), 2) +
        Math.pow(dy * num(o.pageHeightPt), 2));
      label = pt.toFixed(1) + ' pt / ' + (pt * 25.4 / 72).toFixed(1) + ' mm';
    } else {
      label = (frac * 100).toFixed(1) + '% of page width';
    }
    return {
      dx: round(dx, 4), dy: round(dy, 4), fraction: round(frac, 5),
      label: label,
      detail: 'Δx ' + (dx * 100).toFixed(1) + '% · Δy ' + (dy * 100).toFixed(1) + '%'
    };
  }

  /**
   * Snapshot history. Each entry carries the complete before/after document
   * state (items + layer flags), so add/remove/reorder/layer toggles all undo
   * through one path. No DOM, no globals beyond the module-local counter.
   */
  function createHistory(limit) {
    var max = Math.max(1, Math.round(num(limit, 100)));
    var undoStack = [];
    var redoStack = [];
    var listener = null;
    function changed() {
      if (typeof listener === 'function') {
        listener({ canUndo: undoStack.length > 0, canRedo: redoStack.length > 0,
          undoDepth: undoStack.length, redoDepth: redoStack.length });
      }
    }
    return {
      push: function (before, after) {
        if (same(before, after)) return false;
        undoStack.push({ before: clone(before), after: clone(after) });
        if (undoStack.length > max) undoStack.shift();
        redoStack.length = 0;
        changed();
        return true;
      },
      undo: function () {
        if (!undoStack.length) return null;
        var entry = undoStack.pop();
        redoStack.push(entry);
        changed();
        return clone(entry.before);
      },
      redo: function () {
        if (!redoStack.length) return null;
        var entry = redoStack.pop();
        undoStack.push(entry);
        changed();
        return clone(entry.after);
      },
      clear: function () { undoStack.length = 0; redoStack.length = 0; changed(); },
      canUndo: function () { return undoStack.length > 0; },
      canRedo: function () { return redoStack.length > 0; },
      depth: function () { return { undo: undoStack.length, redo: redoStack.length }; },
      onChange: function (fn) { listener = typeof fn === 'function' ? fn : null; changed(); }
    };
  }

  return Object.freeze({
    TOOLS: TOOLS,
    FREEHAND_TOOLS: FREEHAND_TOOLS,
    SHAPE_TOOLS: SHAPE_TOOLS,
    SEGMENT_TOOLS: SEGMENT_TOOLS,
    LAYER_IDS: LAYER_IDS,
    SHAPE_KINDS: SHAPE_KINDS,
    SHAPE_KIND_BY_TOOL: SHAPE_KIND_BY_TOOL,
    PASTEL_TONES: PASTEL_TONES,
    uid: uid,
    num: num,
    clamp: clamp,
    clamp01: clamp01,
    round: round,
    clone: clone,
    capString: capString,
    same: same,
    toPagePos: toPagePos,
    normalizeBBox: normalizeBBox,
    normalizeAnnotation: normalizeAnnotation,
    normalizeAll: normalizeAll,
    makeRecord: makeRecord,
    boundsOf: boundsOf,
    computeBoundsFromPoints: computeBoundsFromPoints,
    groupBounds: groupBounds,
    unionBox: unionBox,
    layerForType: layerForType,
    defaultLayers: defaultLayers,
    nextZIndex: nextZIndex,
    sortForRender: sortForRender,
    strokeWidthFor: strokeWidthFor,
    opacityFor: opacityFor,
    distance: distance,
    pointSegmentDistance: pointSegmentDistance,
    pointInPolygon: pointInPolygon,
    rotatePoint: rotatePoint,
    hitTest: hitTest,
    translateAnnotation: translateAnnotation,
    mapPoint: mapPoint,
    scaleAnnotation: scaleAnnotation,
    marqueeHits: marqueeHits,
    formatMeasurement: formatMeasurement,
    createHistory: createHistory
  });
});
