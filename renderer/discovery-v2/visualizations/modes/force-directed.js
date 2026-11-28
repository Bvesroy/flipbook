'use strict';

/** Force-Directed Network — deterministic spring layout with live physics toggle. */
var base = require('../core/base');
var c = base.ctxCall;

var descriptor = {
  id: 'force-directed',
  label: 'Force-Directed Network',
  description: 'Deterministic force layout with optional live relaxation, drag-to-pin and degree-sized nodes.',
  capabilities: ['zoom', 'pan', 'rotate', 'drag', 'pin', 'physics', 'node-sizing', 'edge-thickness', 'category-colors', 'labels', 'search-focus', 'density', 'depth', 'fullscreen'],
  defaults: { nodeSize: 7, depth: 4, density: 'medium', physics: false },
  layoutMode: 'force'
};

var hooks = {
  decorateNode: function (ctx, node, info) {
    if (!info.state.physics) return;
    c(ctx, 'beginPath');
    c(ctx, 'arc', info.screen.x, info.screen.y, info.radius + 5, 0, Math.PI * 2);
    c(ctx, 'strokeStyle', 'rgba(110,231,168,0.25)');
    c(ctx, 'lineWidth', 1);
    c(ctx, 'stroke');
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
