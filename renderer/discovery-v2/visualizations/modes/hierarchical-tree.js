'use strict';

/** Hierarchical Tree — breadth-first levels with curved edges. */
var base = require('../core/base');
var c = base.ctxCall;

var descriptor = {
  id: 'hierarchical-tree',
  label: 'Hierarchical Tree',
  description: 'Breadth-first tree with collapsible branches and curved relationship paths.',
  capabilities: ['zoom', 'pan', 'rotate', 'collapse', 'node-sizing', 'edge-thickness', 'category-colors', 'labels', 'search-focus', 'density', 'depth', 'fullscreen'],
  defaults: { nodeSize: 7, depth: 4, density: 'medium', labels: true },
  layoutMode: 'tree'
};

var hooks = {
  decorateEdge: function (ctx, edge, a, b, info) {
    var sa = info.worldToScreen(info.project(a));
    var sb = info.worldToScreen(info.project(b));
    var mx = (sa.x + sb.x) / 2, my = (sa.y + sb.y) / 2;
    c(ctx, 'beginPath');
    c(ctx, 'moveTo', sa.x, sa.y);
    c(ctx, 'quadraticCurveTo', mx, my - 18, sb.x, sb.y);
    c(ctx, 'strokeStyle', edge.type === 'part_of' ? 'rgba(255,190,140,0.55)' : 'rgba(150,180,220,0.34)');
    c(ctx, 'lineWidth', Math.max(0.5, (info.state.edgeWidth || 1) * (edge.weight || 1)));
    c(ctx, 'stroke');
    return true;
  },
  background: function (ctx, info) {
    var levels = Object.create(null);
    info.visible.nodes.forEach(function (node) { levels[node.depth] = true; });
    if (!Object.keys(levels).length) return;
    var scale = info.api.getState().view.scale;
    Object.keys(levels).forEach(function (key) {
      var node = info.visible.nodes.find(function (n) { return n.depth === Number(key); });
      var sy = info.worldToScreen(info.project(node)).y;
      c(ctx, 'beginPath');
      c(ctx, 'moveTo', 0, sy);
      c(ctx, 'lineTo', info.width, sy);
      c(ctx, 'strokeStyle', 'rgba(120,150,190,0.07)');
      c(ctx, 'stroke');
      c(ctx, 'fillStyle', 'rgba(150,175,210,0.45)');
      c(ctx, 'font', '10px system-ui, sans-serif');
      c(ctx, 'fillText', 'L' + key, 6, sy - 4);
    });
    void scale;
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
