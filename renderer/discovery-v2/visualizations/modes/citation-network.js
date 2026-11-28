'use strict';

/** Citation Network — citation layers with directed, weighted "cites" edges. */
var base = require('../core/base');
var c = base.ctxCall;

var descriptor = {
  id: 'citation-network',
  label: 'Citation Network',
  description: 'Directed citation layers with weighted arrows and inbound-citation clustered columns.',
  capabilities: ['zoom', 'pan', 'rotate', 'node-sizing', 'edge-thickness', 'category-colors', 'labels', 'search-focus', 'density', 'depth', 'fullscreen'],
  defaults: { nodeSize: 7, depth: 4, density: 'medium', relationship: 'cites' },
  layoutMode: 'citation'
};

function arrow(ctx, x, y, angle, size) {
  c(ctx, 'beginPath');
  c(ctx, 'moveTo', x, y);
  c(ctx, 'lineTo', x - Math.cos(angle - 0.42) * size, y - Math.sin(angle - 0.42) * size);
  c(ctx, 'lineTo', x - Math.cos(angle + 0.42) * size, y - Math.sin(angle + 0.42) * size);
  c(ctx, 'closePath');
  c(ctx, 'fill');
}

var hooks = {
  background: function (ctx, info) {
    var scale = info.api.getState().view.scale;
    var cx = info.width / 2 + info.api.getState().view.tx;
    [-250, -85, 80, 245].forEach(function (x, i) {
      c(ctx, 'beginPath');
      c(ctx, 'moveTo', cx + x * scale, 0);
      c(ctx, 'lineTo', cx + x * scale, info.height);
      c(ctx, 'strokeStyle', 'rgba(157,140,255,0.10)');
      c(ctx, 'stroke');
      c(ctx, 'fillStyle', 'rgba(157,140,255,0.4)');
      c(ctx, 'font', '10px system-ui, sans-serif');
      c(ctx, 'fillText', 'cited layer ' + i, cx + x * scale + 5, 32);
    });
  },
  decorateEdge: function (ctx, edge, a, b, info) {
    if (edge.type !== 'cites') return false;
    var sa = info.worldToScreen(info.project(a));
    var sb = info.worldToScreen(info.project(b));
    var angle = Math.atan2(sb.y - sa.y, sb.x - sa.x);
    c(ctx, 'beginPath');
    c(ctx, 'moveTo', sa.x, sa.y);
    c(ctx, 'lineTo', sb.x, sb.y);
    c(ctx, 'strokeStyle', 'rgba(157,140,255,0.62)');
    c(ctx, 'lineWidth', Math.max(0.5, (info.state.edgeWidth || 1) * Math.min(2.5, edge.weight || 1)));
    c(ctx, 'stroke');
    c(ctx, 'fillStyle', 'rgba(157,140,255,0.75)');
    arrow(ctx, sb.x - Math.cos(angle) * (info.radiusOf(b, info.project(b)) * info.api.getState().view.scale + 5), sb.y - Math.sin(angle) * (info.radiusOf(b, info.project(b)) * info.api.getState().view.scale + 5), angle, 7);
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
