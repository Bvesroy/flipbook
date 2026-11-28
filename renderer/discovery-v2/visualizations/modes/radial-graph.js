'use strict';

/** Radial Graph — concentric rings by graph depth. */
var base = require('../core/base');
var c = base.ctxCall;

var descriptor = {
  id: 'radial-graph',
  label: 'Radial Graph',
  description: 'Concentric rings grouped by relationship depth with a focus node at the centre.',
  capabilities: ['zoom', 'pan', 'rotate', 'node-sizing', 'edge-thickness', 'category-colors', 'labels', 'search-focus', 'density', 'depth', 'fullscreen'],
  defaults: { nodeSize: 7, depth: 4, density: 'medium' },
  layoutMode: 'radial'
};

var hooks = {
  background: function (ctx, info) {
    var cx = info.width / 2 + info.api.getState().view.tx;
    var cy = info.height / 2 + info.api.getState().view.ty;
    var scale = info.api.getState().view.scale;
    [70, 165, 260, 355, 450].forEach(function (radius, i) {
      c(ctx, 'beginPath');
      c(ctx, 'arc', cx, cy, radius * scale, 0, Math.PI * 2);
      c(ctx, 'strokeStyle', 'rgba(130,165,215,' + (0.12 - i * 0.015) + ')');
      c(ctx, 'lineWidth', 1);
      c(ctx, 'stroke');
    });
    c(ctx, 'fillStyle', 'rgba(150,175,210,0.5)');
    c(ctx, 'font', '10px system-ui, sans-serif');
    c(ctx, 'fillText', 'depth 0', cx + 5, cy - 5);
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
