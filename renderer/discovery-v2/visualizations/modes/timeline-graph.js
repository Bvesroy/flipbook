'use strict';

/** Timeline Graph — publication year on X, category lane on Y. */
var base = require('../core/base');
var model = require('../core/graph-model');
var c = base.ctxCall;

var descriptor = {
  id: 'timeline-graph',
  label: 'Timeline Graph',
  description: 'Chronological graph with categorical lanes, year gridlines and citation arcs.',
  capabilities: ['zoom', 'pan', 'rotate', 'node-sizing', 'edge-thickness', 'category-colors', 'labels', 'search-focus', 'density', 'depth', 'fullscreen'],
  defaults: { nodeSize: 7, depth: 4, density: 'medium' },
  layoutMode: 'timeline'
};

var hooks = {
  background: function (ctx, info) {
    var years = Object.create(null);
    info.visible.nodes.forEach(function (node) {
      var y = model.num(node.year, null);
      if (y !== null) years[y] = true;
    });
    Object.keys(years).sort().forEach(function (year) {
      var node = info.visible.nodes.find(function (n) { return model.num(n.year, null) === Number(year); });
      if (!node) return;
      var x = info.worldToScreen(info.project(node)).x;
      c(ctx, 'beginPath');
      c(ctx, 'moveTo', x, 0);
      c(ctx, 'lineTo', x, info.height);
      c(ctx, 'strokeStyle', 'rgba(130,165,215,0.12)');
      c(ctx, 'setLineDash', [3, 5]);
      c(ctx, 'stroke');
      c(ctx, 'setLineDash', []);
      c(ctx, 'fillStyle', 'rgba(150,175,210,0.55)');
      c(ctx, 'font', '10px system-ui, sans-serif');
      c(ctx, 'fillText', year, x + 4, 14);
    });
  },
  decorateEdge: function (ctx, edge, a, b, info) {
    if (edge.type !== 'cites') return false;
    var sa = info.worldToScreen(info.project(a));
    var sb = info.worldToScreen(info.project(b));
    c(ctx, 'beginPath');
    c(ctx, 'moveTo', sa.x, sa.y);
    c(ctx, 'quadraticCurveTo', (sa.x + sb.x) / 2, Math.min(sa.y, sb.y) - 60, sb.x, sb.y);
    c(ctx, 'strokeStyle', 'rgba(157,140,255,0.42)');
    c(ctx, 'lineWidth', Math.max(0.5, info.state.edgeWidth || 1));
    c(ctx, 'stroke');
    return true;
  }
};

function create(opts) {
  var options = Object.assign({}, opts || {});
  return base.createBaseVisualization(Object.assign(options, {
    id: descriptor.id,
    label: descriptor.label,
    defaults: Object.assign({}, descriptor.defaults, options.config && options.config.defaults),
    layoutMode: descriptor.layoutMode,
    hooks: hooks
  }));
}

module.exports = Object.assign({}, descriptor, { create: create, hooks: hooks });
