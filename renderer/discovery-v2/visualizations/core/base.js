'use strict';

/**
 * Shared Canvas 2D renderer, transform/controls layer and settings persistence
 * for all discovery-v2 visualization modes. No module-level DOM access.
 */

var dom = require('./dom');
var model = require('./graph-model');

var DEFAULTS = {
  nodeSize: 7,
  edgeWidth: 1.2,
  labels: true,
  showEdges: true,
  density: 'medium',
  depth: 3,
  physics: false,
  query: '',
  rotate: 0,
  rotateX: 0,
  rotateY: 0,
  categoryColors: {},
  category: 'all',
  source: 'all',
  yearFrom: null,
  yearTo: null,
  relationship: 'all',
  hideUnrelated: false,
  autoFit: true,
  minimap: false
};

var PERSISTED_KEYS = [
  'nodeSize', 'edgeWidth', 'labels', 'showEdges', 'density', 'depth', 'physics',
  'rotate', 'rotateX', 'rotateY', 'categoryColors', 'category', 'source',
  'yearFrom', 'yearTo', 'relationship', 'hideUnrelated'
];

function ctxCall(ctx, method) {
  if (!ctx || typeof ctx[method] !== 'function') return undefined;
  return ctx[method].apply(ctx, Array.prototype.slice.call(arguments, 2));
}

function drawShape(ctx, x, y, r, shape) {
  if (!ctx) return;
  ctxCall(ctx, 'beginPath');
  switch (shape) {
    case 'diamond':
      ctxCall(ctx, 'moveTo', x, y - r); ctxCall(ctx, 'lineTo', x + r, y);
      ctxCall(ctx, 'lineTo', x, y + r); ctxCall(ctx, 'lineTo', x - r, y);
      ctxCall(ctx, 'closePath'); break;
    case 'square':
      ctxCall(ctx, 'rect', x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7); break;
    case 'triangle':
      ctxCall(ctx, 'moveTo', x, y - r); ctxCall(ctx, 'lineTo', x + r, y + r * 0.8);
      ctxCall(ctx, 'lineTo', x - r, y + r * 0.8); ctxCall(ctx, 'closePath'); break;
    case 'hexagon':
      for (var h = 0; h < 6; h++) {
        var ha = (Math.PI / 3) * h - Math.PI / 6;
        var hx = x + Math.cos(ha) * r, hy = y + Math.sin(ha) * r;
        if (h === 0) ctxCall(ctx, 'moveTo', hx, hy); else ctxCall(ctx, 'lineTo', hx, hy);
      }
      ctxCall(ctx, 'closePath'); break;
    case 'star':
      for (var s = 0; s < 10; s++) {
        var sr = s % 2 ? r * 0.45 : r;
        var sa = (Math.PI / 5) * s - Math.PI / 2;
        if (s === 0) ctxCall(ctx, 'moveTo', x + Math.cos(sa) * sr, y + Math.sin(sa) * sr);
        else ctxCall(ctx, 'lineTo', x + Math.cos(sa) * sr, y + Math.sin(sa) * sr);
      }
      ctxCall(ctx, 'closePath'); break;
    case 'gear':
      ctxCall(ctx, 'arc', x, y, r * 0.82, 0, Math.PI * 2);
      for (var g = 0; g < 6; g++) {
        var ga = (Math.PI / 3) * g;
        ctxCall(ctx, 'moveTo', x + Math.cos(ga) * r * 0.82, y + Math.sin(ga) * r * 0.82);
        ctxCall(ctx, 'lineTo', x + Math.cos(ga) * r * 1.2, y + Math.sin(ga) * r * 1.2);
      }
      break;
    case 'ring':
      ctxCall(ctx, 'arc', x, y, r * 0.9, 0, Math.PI * 2);
      ctxCall(ctx, 'moveTo', x + r * 0.42, y);
      ctxCall(ctx, 'arc', x, y, r * 0.42, 0, Math.PI * 2, true);
      break;
    case 'book':
      ctxCall(ctx, 'rect', x - r, y - r * 0.72, r * 1.8, r * 1.44);
      ctxCall(ctx, 'moveTo', x - r * 0.62, y - r * 0.72);
      ctxCall(ctx, 'lineTo', x - r * 0.62, y + r * 0.72);
      break;
    case 'stack':
      for (var k = 0; k < 3; k++) {
        ctxCall(ctx, 'rect', x - r + k * 2, y - r * 0.7 + k * r * 0.42, r * 1.7, r * 0.6);
      }
      break;
    default:
      ctxCall(ctx, 'arc', x, y, r, 0, Math.PI * 2);
  }
}

function createBaseVisualization(spec) {
  var options = spec || {};
  var canvas = options.canvas || null;
  var doc = dom.getDocument(options.config);
  var bridge = (options.config && options.config.settingsBridge) ||
    (options.config && options.config.settings) ||
    (options.settingsBridge) || null;
  var prefix = 'discovery.viz.' + (options.id || 'graph') + '.';
  var hooks = options.hooks || {};
  var state = Object.assign({}, DEFAULTS, options.defaults || {});
  var storedColors = dom.readSetting(bridge, prefix + 'categoryColors', null);
  state.categoryColors = Object.assign({}, storedColors && typeof storedColors === 'object' ? storedColors : {}, state.categoryColors || {});
  PERSISTED_KEYS.forEach(function (key) {
    if (key === 'categoryColors') return;
    var stored = dom.readSetting(bridge, prefix + key, undefined);
    if (stored !== undefined) state[key] = stored;
  });
  if (options.config) {
    Object.keys(options.config).forEach(function (key) {
      if (key === 'settingsBridge' || key === 'document' || key === 'on') return;
      if (Object.prototype.hasOwnProperty.call(state, key)) state[key] = options.config[key];
    });
  }

  var settings = {
    get: function (key, fallback) { return dom.readSetting(bridge, prefix + key, fallback); },
    set: function (key, value) { state[key] = value; if (PERSISTED_KEYS.indexOf(key) >= 0) dom.writeSetting(bridge, prefix + key, value); }
  };

  var graph = model.normalizeGraph(options.data);
  var index = model.buildIndex(graph);
  var visible = { nodes: [], edges: [], ids: {}, total: 0, truncated: false };
  var selection = Object.create(null);
  var expanded = Object.create(null);
  var collapsed = Object.create(null);
  var overrides = Object.create(null);
  var listeners = Object.create(null);
  var disposers = [];
  var toolbar = null;
  var overlay = null;
  var tooltip = null;
  var ownsParentPosition = false;
  var raf = 0;
  var destroyed = false;
  var layoutDirty = true;
  var hovered = null;
  var drag = null;
  var view = { scale: 1, tx: 0, ty: 0 };
  var size = { w: 800, h: 600 };

  function emit(type, payload) {
    if (typeof options.config === 'object' && options.config && typeof options.config.on === 'function') {
      dom.safeCall(options.config.on, type, payload);
    }
    (listeners[type] || []).slice().forEach(function (fn) { dom.safeCall(fn, payload); });
  }

  function on(type, fn) {
    if (!listeners[type]) listeners[type] = [];
    listeners[type].push(fn);
    return function off() {
      listeners[type] = (listeners[type] || []).filter(function (f) { return f !== fn; });
    };
  }

  function canvasSize() {
    var w = numSafe(canvas && (canvas.clientWidth || canvas.width), size.w);
    var h = numSafe(canvas && (canvas.clientHeight || canvas.height), size.h);
    if (canvas && typeof canvas.getBoundingClientRect === 'function') {
      var rect = dom.safeCall(canvas.getBoundingClientRect);
      if (rect && rect.width > 0 && rect.height > 0) { w = rect.width; h = rect.height; }
    }
    size.w = Math.max(1, w); size.h = Math.max(1, h);
    return size;
  }

  function numSafe(value, fallback) {
    var n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function getCtx() {
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    try { return canvas.getContext('2d') || null; } catch (_) { return null; }
  }

  function colorOf(node) {
    var meta = model.CATEGORY_MAP[node.category] || model.CATEGORY_MAP.topic;
    return state.categoryColors[node.category] || meta.color || '#8899AA';
  }

  function radiusOf(node, projected) {
    var base = Math.max(2, Number(state.nodeSize) || 7);
    var degreeBoost = Math.min(1.9, 1 + Math.log1p(node.degree || 0) * 0.22);
    return base * degreeBoost * ((projected && projected.k) || 1);
  }

  function project(node) {
    var x = node.x || 0, y = node.y || 0, z = node.z || 0;
    var ry = Number(state.rotateY) * Math.PI / 180;
    var rx = Number(state.rotateX) * Math.PI / 180;
    var rz = Number(state.rotate) * Math.PI / 180;
    var cy = Math.cos(ry), sy = Math.sin(ry);
    var x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
    var cx = Math.cos(rx), sx = Math.sin(rx);
    var y1 = y * cx - z1 * sx, z2 = y * sx + z1 * cx;
    var cr = Math.cos(rz), sr = Math.sin(rz);
    var x2 = x1 * cr - y1 * sr, y2 = x1 * sr + y1 * cr;
    var k = 620 / Math.max(220, 620 - z2);
    return { x: x2 * k, y: y2 * k, z: z2, k: k };
  }

  function worldToScreen(p) {
    var s = canvasSize();
    return { x: s.w / 2 + view.tx + p.x * view.scale, y: s.h / 2 + view.ty + p.y * view.scale };
  }

  function screenToWorld(x, y) {
    var s = canvasSize();
    return { x: (x - s.w / 2 - view.tx) / view.scale, y: (y - s.h / 2 - view.ty) / view.scale };
  }

  function eventPoint(event) {
    var rect = dom.safeCall(canvas && canvas.getBoundingClientRect);
    var cx = event && Number(event.clientX);
    var cy = event && Number(event.clientY);
    if (rect && Number.isFinite(cx) && Number.isFinite(cy)) return { x: cx - rect.left, y: cy - rect.top };
    return { x: Number(event && event.offsetX) || 0, y: Number(event && event.offsetY) || 0 };
  }

  function recompute(keepFit) {
    layoutDirty = false;
    var filters = {
      category: state.category, source: state.source, yearFrom: state.yearFrom,
      yearTo: state.yearTo, relationship: state.relationship,
      hideUnrelated: state.hideUnrelated, depth: state.depth
    };
    visible = model.selectVisible(graph, index, {
      filters: filters, query: state.query, density: state.density,
      depth: state.depth, focus: state.focus, cap: 400,
      expanded: expanded, collapsed: collapsed
    });
    var opts = { seed: hashSeed(), physics: state.physics };
    model.layoutGraph(visible.nodes, visible.edges, options.layoutMode, opts);
    if (typeof hooks.layout === 'function') dom.safeCall(hooks.layout, visible.nodes, visible.edges, api, opts);
    visible.nodes.forEach(function (node) {
      var override = overrides[node.id];
      if (override) { node.x = override.x; node.y = override.y; }
    });
    if (keepFit !== false && state.autoFit) fit();
    emit('visible', { total: visible.total, count: visible.nodes.length, truncated: visible.truncated });
    updateOverlay();
  }

  function hashSeed() {
    return (model.hash32(options.id || 'viz') ^ model.hash32(String(state.query || ''))) >>> 0;
  }

  function fit() {
    if (!visible.nodes.length) return;
    var points = visible.nodes.map(project);
    var minX = Math.min.apply(null, points.map(function (p) { return p.x; }));
    var maxX = Math.max.apply(null, points.map(function (p) { return p.x; }));
    var minY = Math.min.apply(null, points.map(function (p) { return p.y; }));
    var maxY = Math.max.apply(null, points.map(function (p) { return p.y; }));
    var s = canvasSize();
    var bw = Math.max(80, maxX - minX), bh = Math.max(80, maxY - minY);
    var pad = options.layoutMode === 'hybrid' ? 160 : 90;
    view.scale = Math.max(0.18, Math.min(2.6, Math.min((s.w - pad) / bw, (s.h - pad) / bh) * 0.92));
    view.tx = -((minX + maxX) / 2) * view.scale + (options.layoutMode === 'hybrid' ? s.w * 0.12 : 0);
    view.ty = -((minY + maxY) / 2) * view.scale;
  }

  function drawEdge(ctx, edge, a, b) {
    var pa = project(a), pb = project(b);
    var sa = worldToScreen(pa), sb = worldToScreen(pb);
    var selectedEdge = selection[a.id] && selection[b.id];
    ctxCall(ctx, 'beginPath');
    ctxCall(ctx, 'moveTo', sa.x, sa.y);
    ctxCall(ctx, 'lineTo', sb.x, sb.y);
    ctxCall(ctx, 'lineWidth', Math.max(0.4, (Number(state.edgeWidth) || 1) * Math.min(2, view.scale) * (numSafe(edge.weight, 1))));
    ctxCall(ctx, 'strokeStyle', selectedEdge ? '#FFFFFF' : (edge.type === 'cites' ? 'rgba(152,190,255,0.55)' : 'rgba(160,178,200,0.32)'));
    if (edge.type === 'derived_from' || edge.type === 'same_as') ctxCall(ctx, 'setLineDash', [4, 4]);
    ctxCall(ctx, 'stroke');
    ctxCall(ctx, 'setLineDash', []);
    if (edge.type === 'cites' && view.scale > 0.55) {
      var angle = Math.atan2(sb.y - sa.y, sb.x - sa.x);
      var ax = sb.x - Math.cos(angle) * (radiusOf(b, pb) * view.scale + 5);
      var ay = sb.y - Math.sin(angle) * (radiusOf(b, pb) * view.scale + 5);
      ctxCall(ctx, 'beginPath');
      ctxCall(ctx, 'moveTo', ax, ay);
      ctxCall(ctx, 'lineTo', ax - Math.cos(angle - 0.45) * 7, ay - Math.sin(angle - 0.45) * 7);
      ctxCall(ctx, 'lineTo', ax - Math.cos(angle + 0.45) * 7, ay - Math.sin(angle + 0.45) * 7);
      ctxCall(ctx, 'closePath');
      ctxCall(ctx, 'fillStyle', 'rgba(152,190,255,0.7)');
      ctxCall(ctx, 'fill');
    }
  }

  function drawNode(ctx, node) {
    var p = project(node);
    var s = worldToScreen(p);
    var r = Math.max(1.5, radiusOf(node, p) * view.scale);
    var meta = model.CATEGORY_MAP[node.category] || model.CATEGORY_MAP.topic;
    var color = colorOf(node);
    var isSelected = !!selection[node.id];
    var isHovered = hovered === node.id;
    var isFocus = state.focus === node.id;
    ctxCall(ctx, 'save');
    ctxCall(ctx, 'globalAlpha', Math.max(0.35, Math.min(1, 0.55 + p.k * 0.4 - node.depth * 0.04)));
    drawShape(ctx, s.x, s.y, r, meta.shape);
    ctxCall(ctx, 'fillStyle', color);
    ctxCall(ctx, 'fill');
    ctxCall(ctx, 'lineWidth', isSelected || isFocus ? 2.5 : 1);
    ctxCall(ctx, 'strokeStyle', isSelected ? '#FFFFFF' : (isHovered ? '#FFE9A8' : 'rgba(8,12,20,0.85)'));
    ctxCall(ctx, 'stroke');
    if (r >= 8 && view.scale > 0.45) {
      ctxCall(ctx, 'fillStyle', 'rgba(8,12,20,0.9)');
      ctxCall(ctx, 'font', '600 ' + Math.max(8, Math.min(13, r)) + 'px system-ui, sans-serif');
      ctxCall(ctx, 'textAlign', 'center');
      ctxCall(ctx, 'textBaseline', 'middle');
      ctxCall(ctx, 'fillText', meta.glyph, s.x, s.y + 0.5);
    }
    if (isSelected || isFocus) {
      ctxCall(ctx, 'beginPath');
      ctxCall(ctx, 'arc', s.x, s.y, r + 5, 0, Math.PI * 2);
      ctxCall(ctx, 'strokeStyle', isSelected ? '#FFFFFF' : '#FFE9A8');
      ctxCall(ctx, 'lineWidth', 1);
      ctxCall(ctx, 'stroke');
    }
    ctxCall(ctx, 'restore');
    if (state.labels && view.scale > 0.62 && r >= 5) {
      ctxCall(ctx, 'save');
      ctxCall(ctx, 'fillStyle', isSelected ? '#FFFFFF' : 'rgba(221,230,245,0.85)');
      ctxCall(ctx, 'font', '11px system-ui, sans-serif');
      ctxCall(ctx, 'textAlign', 'center');
      ctxCall(ctx, 'textBaseline', 'top');
      var text = String(node.label || '');
      if (text.length > 26) text = text.slice(0, 25) + '…';
      ctxCall(ctx, 'fillText', text, s.x, s.y + r + 4);
      ctxCall(ctx, 'restore');
    }
    if (typeof hooks.decorateNode === 'function') {
      dom.safeCall(hooks.decorateNode, ctx, node, { screen: s, radius: r, project: project, color: color, state: state, api: api });
    }
  }

  function render() {
    if (destroyed) return api;
    if (layoutDirty) recompute(false);
    var ctx = getCtx();
    var s = canvasSize();
    if (!ctx) return api;
    ctxCall(ctx, 'save');
    ctxCall(ctx, 'setTransform', 1, 0, 0, 1, 0, 0);
    ctxCall(ctx, 'clearRect', 0, 0, s.w, s.h);
    ctxCall(ctx, 'restore');
    if (typeof hooks.background === 'function') {
      dom.safeCall(hooks.background, ctx, { width: s.w, height: s.h, state: state, api: api, visible: visible, project: project, worldToScreen: worldToScreen, radiusOf: radiusOf });
    }
    ctxCall(ctx, 'save');
    if (state.showEdges && view.scale > 0.26) {
      visible.edges.forEach(function (edge) {
        var a = visible.ids[edge.source], b = visible.ids[edge.target];
        if (!a || !b) return;
        var skip = false;
        if (typeof hooks.decorateEdge === 'function') {
          skip = dom.safeCall(hooks.decorateEdge, ctx, edge, a, b, { project: project, worldToScreen: worldToScreen, state: state, api: api }) === true;
        }
        if (!skip) drawEdge(ctx, edge, a, b);
      });
    }
    if (view.scale > 0.16) {
      visible.nodes.forEach(function (node) { drawNode(ctx, node); });
    } else {
      // Level of detail extreme: batched points, no labels or edges.
      ctxCall(ctx, 'fillStyle', 'rgba(140,180,230,0.8)');
      visible.nodes.forEach(function (node) {
        var p = worldToScreen(project(node));
        ctxCall(ctx, 'fillRect', p.x - 1, p.y - 1, 2, 2);
      });
    }
    ctxCall(ctx, 'restore');
    if (typeof hooks.foreground === 'function') {
      dom.safeCall(hooks.foreground, ctx, { width: s.w, height: s.h, state: state, api: api, visible: visible, project: project, worldToScreen: worldToScreen, radiusOf: radiusOf });
    }
    updateTooltip();
    return api;
  }

  function pickNode(x, y) {
    var best = null, bestDist = Infinity;
    for (var i = visible.nodes.length - 1; i >= 0; i--) {
      var node = visible.nodes[i];
      var s = worldToScreen(project(node));
      var r = Math.max(6, radiusOf(node, project(node)) * view.scale + 4);
      var d = (s.x - x) * (s.x - x) + (s.y - y) * (s.y - y);
      if (d <= r * r && d < bestDist) { best = node; bestDist = d; }
    }
    return best;
  }

  function selectNode(id, additive) {
    if (!id) return api;
    if (!additive) selection = Object.create(null);
    selection[id] = true;
    var node = graph.byId[id];
    emit('select', { id: id, node: node ? node.raw : null, selection: Object.keys(selection) });
    render();
    return api;
  }

  function focusNode(id) {
    if (!graph.byId[id]) return api;
    state.focus = id;
    collapsed[id] = false;
    expanded[id] = true;
    recompute(true);
    emit('focus', { id: id });
    render();
    return api;
  }

  function expandNode(id) {
    if (!graph.byId[id]) return api;
    expanded[id] = true;
    collapsed[id] = false;
    if (typeof options.config === 'object' && options.config && typeof options.config.onExpand === 'function') {
      dom.safeCall(options.config.onExpand, id, api);
    }
    emit('expand', { id: id, expanded: true });
    recompute(false);
    render();
    return api;
  }

  function toggleCollapse(id) {
    if (!graph.byId[id]) return api;
    collapsed[id] = !collapsed[id];
    emit('collapse', { id: id, collapsed: !!collapsed[id] });
    recompute(false);
    render();
    return api;
  }

  function applySetting(key, value, persist) {
    state[key] = value;
    if (PERSISTED_KEYS.indexOf(key) >= 0 && persist !== false) dom.writeSetting(bridge, prefix + key, value);
    if (key === 'density' || key === 'depth' || key === 'category' || key === 'source' ||
        key === 'yearFrom' || key === 'yearTo' || key === 'relationship' || key === 'hideUnrelated' || key === 'query') {
      recompute(false);
    }
    if (key === 'categoryColors') dom.writeSetting(bridge, prefix + 'categoryColors', value);
    render();
    return api;
  }

  function zoom(delta) {
    var d = Number(delta) || 0;
    if (d > 0) view.scale *= d <= 0.5 ? (1 + d) : d;
    else if (d < 0) view.scale *= d >= -0.5 ? (1 + d) : (1 / Math.abs(d));
    view.scale = Math.max(0.08, Math.min(6, view.scale));
    render();
    return api;
  }

  function pan(x, y) {
    view.tx += Number(x) || 0;
    view.ty += Number(y) || 0;
    render();
    return api;
  }

  function reset() {
    view = { scale: 1, tx: 0, ty: 0 };
    state.rotate = 0; state.rotateX = 0; state.rotateY = 0;
    state.query = ''; state.focus = null;
    selection = Object.create(null);
    expanded = Object.create(null); collapsed = Object.create(null); overrides = Object.create(null);
    setSearchValue('');
    recompute(true);
    emit('reset', {});
    render();
    return api;
  }

  function setSearchValue(value) {
    if (toolbar && toolbar.search && typeof toolbar.search === 'object') {
      try { toolbar.search.value = String(value || ''); } catch (_) { /* stub */ }
    }
  }

  function setData(data) {
    graph = model.normalizeGraph(data);
    index = model.buildIndex(graph);
    if (state.focus && !graph.byId[state.focus]) state.focus = null;
    recompute(state.autoFit !== false);
    render();
    return api;
  }

  function setConfig(patch) {
    if (!patch || typeof patch !== 'object') return api;
    var needsRecompute = false;
    Object.keys(patch).forEach(function (key) {
      if (key === 'categoryColors') {
        state.categoryColors = Object.assign({}, state.categoryColors, patch[key] || {});
        dom.writeSetting(bridge, prefix + 'categoryColors', state.categoryColors);
      } else {
        state[key] = patch[key];
        if (PERSISTED_KEYS.indexOf(key) >= 0) dom.writeSetting(bridge, prefix + key, patch[key]);
      }
      if (['density', 'depth', 'category', 'source', 'yearFrom', 'yearTo', 'relationship', 'hideUnrelated', 'query'].indexOf(key) >= 0) needsRecompute = true;
    });
    if (needsRecompute) recompute(false);
    if (patch.physics !== undefined) patch.physics ? startPhysics() : stopPhysics();
    render();
    return api;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopPhysics();
    disposers.forEach(function (fn) { dom.safeCall(fn); });
    disposers = [];
    [toolbar && toolbar.root, overlay, tooltip].forEach(function (node) { if (node) dom.remove(node); });
    toolbar = null; overlay = null; tooltip = null;
    if (ownsParentPosition && canvas && canvas.parentNode && canvas.parentNode.style) {
      canvas.parentNode.style.position = '';
    }
    listeners = Object.create(null);
  }

  function nudgePhysics() {
    if (!visible.nodes.length) return;
    var nodes = visible.nodes;
    for (var i = 0; i < nodes.length; i++) {
      var a = nodes[i];
      var ax = 0, ay = 0;
      for (var j = 0; j < nodes.length && j < 120; j++) {
        if (i === j) continue;
        var b = nodes[j];
        var dx = a.x - b.x, dy = a.y - b.y;
        var d2 = Math.max(100, dx * dx + dy * dy);
        ax += dx / d2 * 55; ay += dy / d2 * 55;
      }
      if (!overrides[a.id]) { a.x += ax * 0.04; a.y += ay * 0.04; }
    }
  }

  function physicsLoop() {
    if (destroyed || !state.physics) return;
    nudgePhysics();
    render();
    var rafFn = globalThis.requestAnimationFrame || globalThis.webkitRequestAnimationFrame;
    if (rafFn) raf = rafFn(physicsLoop);
    else raf = 0;
  }

  function startPhysics() {
    if (destroyed || !state.physics || raf) return;
    var rafFn = globalThis.requestAnimationFrame || globalThis.webkitRequestAnimationFrame;
    if (!rafFn) return;
    raf = rafFn(physicsLoop);
  }

  function stopPhysics() {
    if (raf && globalThis.cancelAnimationFrame) dom.safeCall(globalThis.cancelAnimationFrame, raf);
    raf = 0;
  }

  function makeButton(label, title, handler) {
    var btn = dom.el(doc, 'button', { text: label, attrs: { type: 'button', title: title, 'aria-label': title } });
    dom.setStyle(btn, {
      background: 'rgba(30,38,54,0.92)', color: '#DCE6F5', border: '1px solid rgba(140,165,200,0.28)',
      borderRadius: '5px', padding: '3px 7px', fontSize: '11px', cursor: 'pointer', fontFamily: 'system-ui, sans-serif'
    });
    disposers.push(dom.on(btn, 'click', function (event) { dom.safeCall(handler, event); }));
    return btn;
  }

  function makeRange(label, key, min, max, step) {
    var wrap = dom.el(doc, 'label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '10px', color: '#AABBD2' } });
    var input = dom.el(doc, 'input', { attrs: { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': label } });
    try { input.value = String(state[key]); } catch (_) { /* stub */ }
    var out = dom.el(doc, 'span', { text: String(state[key]), style: { minWidth: '24px' } });
    disposers.push(dom.on(input, 'input', function () {
      var v = Number(input.value);
      out.textContent = String(v);
      applySetting(key, v);
    }));
    dom.append(wrap, dom.el(doc, 'span', { text: label }));
    dom.append(wrap, input);
    dom.append(wrap, out);
    return wrap;
  }

  function makeSelect(label, key, values) {
    var wrap = dom.el(doc, 'label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '10px', color: '#AABBD2' } });
    var selectEl = dom.el(doc, 'select', { attrs: { 'aria-label': label } });
    values.forEach(function (value) {
      var opt = dom.el(doc, 'option', { text: typeof value === 'string' ? value : value.label });
      try { opt.value = typeof value === 'string' ? value : value.value; } catch (_) { /* stub */ }
      dom.append(selectEl, opt);
    });
    try { selectEl.value = String(state[key]); } catch (_) { /* stub */ }
    disposers.push(dom.on(selectEl, 'change', function () { applySetting(key, selectEl.value); }));
    dom.append(wrap, dom.el(doc, 'span', { text: label }));
    dom.append(wrap, selectEl);
    return wrap;
  }

  function buildToolbar() {
    if (!doc || typeof doc.createElement !== 'function') return;
    var parent = options.controlsHost || (canvas && canvas.parentNode);
    if (!parent || typeof parent.appendChild !== 'function') return;
    if (parent.style && !parent.style.position) { parent.style.position = 'relative'; ownsParentPosition = true; }
    toolbar = { root: null, search: null };
    var root = dom.el(doc, 'div', { attrs: { role: 'toolbar', 'aria-label': options.label || 'Graph controls' } });
    dom.setStyle(root, {
      position: 'absolute', top: '8px', left: '8px', right: '8px', zIndex: '5',
      display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center',
      padding: '6px', background: 'rgba(12,18,30,0.88)', border: '1px solid rgba(140,165,200,0.22)',
      borderRadius: '8px', fontFamily: 'system-ui, sans-serif'
    });
    toolbar.root = root;
    var search = dom.el(doc, 'input', { attrs: { type: 'search', placeholder: 'Search nodes…', 'aria-label': 'Search nodes' } });
    dom.setStyle(search, { background: '#111827', color: '#E5EEFB', border: '1px solid #344054', borderRadius: '5px', padding: '3px 6px', fontSize: '11px', minWidth: '120px' });
    toolbar.search = search;
    disposers.push(dom.on(search, 'input', function () {
      applySetting('query', search.value || '');
      var first = visible.nodes.find(function (n) { return String(n.label).toLowerCase().indexOf(String(search.value || '').toLowerCase()) >= 0; });
      if (first && search.value) focusNode(first.id);
    }));
    dom.append(root, search);
    dom.append(root, makeButton('+', 'Zoom in', function () { zoom(0.18); }));
    dom.append(root, makeButton('−', 'Zoom out', function () { zoom(-0.18); }));
    dom.append(root, makeButton('↺', 'Rotate left', function () { state.rotate = (state.rotate || 0) - 15; render(); }));
    dom.append(root, makeButton('↻', 'Rotate right', function () { state.rotate = (state.rotate || 0) + 15; render(); }));
    dom.append(root, makeButton('X−', 'Tilt X down', function () { state.rotateX = Math.max(-80, (state.rotateX || 0) - 10); render(); }));
    dom.append(root, makeButton('X+', 'Tilt X up', function () { state.rotateX = Math.min(80, (state.rotateX || 0) + 10); render(); }));
    dom.append(root, makeButton('Y−', 'Tilt Y left', function () { state.rotateY = Math.max(-80, (state.rotateY || 0) - 10); render(); }));
    dom.append(root, makeButton('Y+', 'Tilt Y right', function () { state.rotateY = Math.min(80, (state.rotateY || 0) + 10); render(); }));
    dom.append(root, makeButton('⌂', 'Reset view', function () { reset(); }));
    dom.append(root, makeButton('⛶', 'Fullscreen', function () {
      var target = canvas && typeof canvas.requestFullscreen === 'function' ? canvas : parent;
      if (target && typeof target.requestFullscreen === 'function') dom.safeCall(target.requestFullscreen);
      else emit('fullscreen', { canvas: canvas });
    }));
    dom.append(root, makeButton('⚙', 'Toggle physics', function () { applySetting('physics', !state.physics); state.physics ? startPhysics() : stopPhysics(); }));
    dom.append(root, makeButton('Aa', 'Toggle labels', function () { applySetting('labels', !state.labels); }));
    dom.append(root, makeButton('↔', 'Toggle edges', function () { applySetting('showEdges', !state.showEdges); }));
    dom.append(root, makeRange('Size', 'nodeSize', 3, 18, 1));
    dom.append(root, makeRange('Edges', 'edgeWidth', 0.4, 4, 0.2));
    dom.append(root, makeSelect('Density', 'density', ['low', 'medium', 'high']));
    dom.append(root, makeSelect('Depth', 'depth', [1, 2, 3, 4, 5, 6]));
    dom.append(root, makeSelect('Category', 'category', [{ value: 'all', label: 'All categories' }].concat(model.CATEGORIES.map(function (c) { return { value: c.id, label: c.label }; }))));
    dom.append(root, makeSelect('Edge type', 'relationship', [{ value: 'all', label: 'All edges' }].concat(model.EDGE_TYPES.map(function (t) { return { value: t, label: t }; }))));
    var colors = dom.el(doc, 'div', { style: { display: 'inline-flex', gap: '3px' } });
    model.CATEGORIES.forEach(function (category) {
      var input = dom.el(doc, 'input', { attrs: { type: 'color', 'aria-label': category.label + ' color', title: category.label + ' color' } });
      try { input.value = state.categoryColors[category.id] || category.color; } catch (_) { /* stub */ }
      disposers.push(dom.on(input, 'change', function () {
        state.categoryColors[category.id] = input.value;
        dom.writeSetting(bridge, prefix + 'categoryColors', state.categoryColors);
        render();
      }));
      dom.append(colors, input);
    });
    dom.append(root, colors);
    if (typeof hooks.extraControls === 'function') dom.safeCall(hooks.extraControls, api, root, doc, dom);
    dom.append(parent, root);

    tooltip = dom.el(doc, 'div', { attrs: { role: 'tooltip' } });
    dom.setStyle(tooltip, {
      position: 'absolute', zIndex: '6', display: 'none', pointerEvents: 'none', maxWidth: '240px',
      padding: '5px 7px', borderRadius: '5px', background: 'rgba(8,12,20,0.94)', color: '#E6EEF9',
      border: '1px solid rgba(140,165,200,0.3)', fontSize: '11px', fontFamily: 'system-ui, sans-serif'
    });
    dom.append(parent, tooltip);
  }

  function updateOverlay() {
    if (!overlay || !doc) return;
    // Rebuilt on recompute: a bounded set of CSS 3D layered label nodes.
    try { while (overlay.firstChild) overlay.removeChild(overlay.firstChild); } catch (_) { /* stub */ }
    if (typeof hooks.css3d !== 'function') return;
    var nodes = visible.nodes.slice().sort(function (a, b) { return (b.degree || 0) - (a.degree || 0); }).slice(0, 24);
    nodes.forEach(function (node) {
      var p = project(node);
      var s = worldToScreen(p);
      var chip = dom.el(doc, 'div', {
        text: String(node.label).slice(0, 24),
        style: {
          position: 'absolute', left: s.x + 'px', top: (s.y - 14) + 'px',
          transform: 'translate3d(0,0,' + Math.round(p.z) + 'px) rotateX(' + (state.rotateX || 0) + 'deg) rotateY(' + (state.rotateY || 0) + 'deg)',
          transformStyle: 'preserve-3d', color: colorOf(node), fontSize: '10px',
          textShadow: '0 1px 3px #000', whiteSpace: 'nowrap', opacity: p.z > 120 ? '0.45' : '0.9'
        }
      });
      dom.append(overlay, chip);
    });
  }

  function updateTooltip() {
    if (!tooltip || !hovered) { if (tooltip) tooltip.style.display = 'none'; return; }
    var node = visible.ids[hovered];
    if (!node) { tooltip.style.display = 'none'; return; }
    tooltip.textContent = node.label + ' · ' + (model.CATEGORY_MAP[node.category] || {}).label + (node.year ? ' · ' + node.year : '');
    tooltip.style.display = 'block';
    var p = worldToScreen(project(node));
    tooltip.style.left = (p.x + 12) + 'px';
    tooltip.style.top = (p.y + 12) + 'px';
  }

  function attachEvents() {
    if (!canvas) return;
    disposers.push(dom.on(canvas, 'pointerdown', function (event) {
      var pt = eventPoint(event);
      var region = typeof hooks.hitTestRegion === 'function' ? dom.safeCall(hooks.hitTestRegion, pt.x, pt.y, api) : null;
      if (region && region.nodeId) { selectNode(region.nodeId, event.shiftKey || event.metaKey); focusNode(region.nodeId); return; }
      var node = pickNode(pt.x, pt.y);
      drag = { x: pt.x, y: pt.y, node: node, moved: false, additive: !!(event.shiftKey || event.metaKey) };
      if (node) {
        overrides[node.id] = { x: node.x, y: node.y };
        selectNode(node.id, drag.additive);
      }
    }));
    disposers.push(dom.on(canvas, 'pointermove', function (event) {
      var pt = eventPoint(event);
      if (drag) {
        var dx = pt.x - drag.x, dy = pt.y - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
        if (drag.node && overrides[drag.node.id]) {
          overrides[drag.node.id].x += dx / Math.max(0.1, view.scale);
          overrides[drag.node.id].y += dy / Math.max(0.1, view.scale);
          drag.node.x = overrides[drag.node.id].x;
          drag.node.y = overrides[drag.node.id].y;
          emit('drag', { id: drag.node.id, pinned: true });
        } else if (!drag.node) {
          view.tx += dx; view.ty += dy;
        }
        drag.x = pt.x; drag.y = pt.y;
        render();
        return;
      }
      var node = pickNode(pt.x, pt.y);
      var id = node ? node.id : null;
      if (id !== hovered) { hovered = id; render(); }
    }));
    disposers.push(dom.on(canvas, 'pointerup', function () {
      if (drag && drag.node && drag.moved) emit('pin', { id: drag.node.id, pinned: true });
      drag = null;
    }));
    disposers.push(dom.on(canvas, 'pointercancel', function () { drag = null; }));
    disposers.push(dom.on(canvas, 'pointerleave', function () { if (hovered) { hovered = null; render(); } }));
    disposers.push(dom.on(canvas, 'dblclick', function (event) {
      var pt = eventPoint(event);
      var node = pickNode(pt.x, pt.y);
      if (!node) return;
      if (typeof hooks.onDoubleClick === 'function') dom.safeCall(hooks.onDoubleClick, node, api);
      else expandNode(node.id);
    }));
    disposers.push(dom.on(canvas, 'wheel', function (event) {
      if (event && typeof event.preventDefault === 'function') dom.safeCall(event.preventDefault);
      zoom((Number(event && event.deltaY) || 0) > 0 ? -0.1 : 0.1);
    }));
  }

  var api = {
    id: options.id || 'graph',
    canvas: canvas,
    el: canvas,
    settings: settings,
    render: render,
    setData: setData,
    setConfig: setConfig,
    zoom: zoom,
    pan: pan,
    reset: reset,
    destroy: destroy,
    on: on,
    focusNode: focusNode,
    selectNode: selectNode,
    expandNode: expandNode,
    toggleCollapse: toggleCollapse,
    fit: fit,
    getVisibleNodes: function () { return visible.nodes.slice(); },
    getVisibleEdges: function () { return visible.edges.slice(); },
    getSelection: function () { return Object.keys(selection); },
    getState: function () { return Object.assign({}, state, { view: Object.assign({}, view), count: visible.nodes.length, total: visible.total }); }
  };

  if (overlay && canvas && canvas.parentNode) dom.append(canvas.parentNode, overlay);
  // Overlay is created lazily by css3d hook in buildToolbar path.
  buildToolbar();
  if (typeof hooks.css3d === 'function') {
    var parent = (canvas && canvas.parentNode) || options.controlsHost;
    if (parent && typeof parent.appendChild === 'function') {
      overlay = dom.el(doc, 'div', { attrs: { 'aria-hidden': 'true' } });
      dom.setStyle(overlay, {
        position: 'absolute', inset: '0', zIndex: '4', pointerEvents: 'none',
        perspective: '900px', transformStyle: 'preserve-3d'
      });
      dom.append(parent, overlay);
    }
  }
  attachEvents();
  recompute(true);
  render();
  if (state.physics) startPhysics();
  return api;
}

module.exports = { createBaseVisualization: createBaseVisualization, drawShape: drawShape, ctxCall: ctxCall, DEFAULTS: DEFAULTS };
