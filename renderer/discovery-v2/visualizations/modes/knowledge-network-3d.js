'use strict';

/** 3D Knowledge Network — Canvas 2D perspective projection + CSS 3D label layers. */
var base = require('../core/base');
var c = base.ctxCall;

var descriptor = {
  id: 'knowledge-network-3d',
  label: '3D Knowledge Network',
  description: 'Layered knowledge space with depth-sorted nodes, perspective controls and CSS 3D label planes.',
  capabilities: ['zoom', 'pan', 'rotate', 'tilt', 'node-sizing', 'edge-thickness', 'category-colors', 'labels', 'search-focus', 'density', 'depth', 'physics', 'fullscreen'],
  defaults: { nodeSize: 8, depth: 4, density: 'high', showEdges: true },
  layoutMode: 'knowledge-3d'
};

var hooks = {
  css3d: function () { return true; },
  background: function (ctx, info) {
    var cx = info.width / 2, cy = info.height / 2;
    for (var layer = -2; layer <= 2; layer++) {
      c(ctx, 'beginPath');
      c(ctx, 'ellipse', cx, cy, Math.max(40, 210 + layer * 22), Math.max(30, 140 + layer * 16), 0, 0, Math.PI * 2);
      c(ctx, 'strokeStyle', 'rgba(120,160,220,' + (0.05 + (2 - Math.abs(layer)) * 0.02) + ')');
      c(ctx, 'lineWidth', 1);
      c(ctx, 'stroke');
    }
  },
  decorateNode: function (ctx, node, info) {
    if (!node.z || node.z < 28) return;
    c(ctx, 'beginPath');
    c(ctx, 'arc', info.screen.x, info.screen.y, info.radius + 3, 0, Math.PI * 2);
    c(ctx, 'strokeStyle', 'rgba(255,255,255,0.16)');
    c(ctx, 'stroke');
  },
  extraControls: function (api, root, doc, dom) {
    dom.append(root, dom.el(doc, 'span', {
      text: 'Depth layers use CSS 3D transforms; X/Y tilt + rotate are persisted per mode.',
      style: { fontSize: '10px', color: '#8FA3BE' }
    }));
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
