'use strict';

/** Cluster View — category hulls with per-cluster density and counts. */
var base = require('../core/base');
var model = require('../core/graph-model');
var c = base.ctxCall;

var descriptor = {
  id: 'cluster-view',
  label: 'Cluster View',
  description: 'Category-coloured hulls, per-cluster counts and low-density overview of large result sets.',
  capabilities: ['zoom', 'pan', 'rotate', 'node-sizing', 'edge-thickness', 'category-colors', 'labels', 'search-focus', 'density', 'depth', 'fullscreen'],
  defaults: { nodeSize: 6, depth: 3, density: 'high', showEdges: false },
  layoutMode: 'cluster'
};

var hooks = {
  background: function (ctx, info) {
    var groups = Object.create(null);
    info.visible.nodes.forEach(function (node) { (groups[node.cluster || node.category] = groups[node.cluster || node.category] || []).push(node); });
    Object.keys(groups).forEach(function (key) {
      var points = groups[key].map(function (node) { return info.worldToScreen(info.project(node)); });
      if (!points.length) return;
      var cx = points.reduce(function (sum, p) { return sum + p.x; }, 0) / points.length;
      var cy = points.reduce(function (sum, p) { return sum + p.y; }, 0) / points.length;
      var radius = Math.max(26, Math.max.apply(null, points.map(function (p) { return Math.hypot(p.x - cx, p.y - cy); })) + 24);
      var meta = model.CATEGORY_MAP[key] || model.CATEGORY_MAP.topic;
      c(ctx, 'beginPath');
      c(ctx, 'ellipse', cx, cy, radius, radius * 0.8, 0, 0, Math.PI * 2);
      c(ctx, 'fillStyle', meta.color + '14');
      c(ctx, 'fill');
      c(ctx, 'strokeStyle', meta.color + '66');
      c(ctx, 'lineWidth', 1);
      c(ctx, 'stroke');
      c(ctx, 'fillStyle', meta.color);
      c(ctx, 'font', '11px system-ui, sans-serif');
      c(ctx, 'fillText', meta.label + ' · ' + points.length, cx - radius + 6, cy - radius * 0.8 + 14);
    });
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
