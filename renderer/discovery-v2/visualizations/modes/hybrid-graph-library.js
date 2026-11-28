'use strict';

/** Hybrid Graph + Library — synchronised document list and graph canvas. */
var base = require('../core/base');
var model = require('../core/graph-model');
var c = base.ctxCall;

var PANEL_W = 196;
var ROW_H = 24;
var ROW_TOP = 64;

var descriptor = {
  id: 'hybrid-graph-library',
  label: 'Hybrid Graph + Library',
  description: 'Synchronised split canvas: library rows on the left, graph on the right, selection mirrored both ways.',
  capabilities: ['zoom', 'pan', 'rotate', 'node-sizing', 'edge-thickness', 'category-colors', 'labels', 'search-focus', 'density', 'depth', 'fullscreen', 'selection-sync'],
  defaults: { nodeSize: 7, depth: 4, density: 'medium', labels: true },
  layoutMode: 'hybrid'
};

function rowsFor(api) {
  return api.getVisibleNodes().slice().sort(function (a, b) {
    return String(a.label).localeCompare(String(b.label));
  }).slice(0, 20);
}

var hooks = {
  background: function (ctx, info) {
    c(ctx, 'fillStyle', 'rgba(12,18,30,0.86)');
    c(ctx, 'fillRect', 0, 0, PANEL_W, info.height);
    c(ctx, 'fillStyle', 'rgba(220,232,248,0.9)');
    c(ctx, 'font', '600 12px system-ui, sans-serif');
    c(ctx, 'fillText', 'Library · linked nodes', 12, 24);
    c(ctx, 'font', '10px system-ui, sans-serif');
    c(ctx, 'fillStyle', 'rgba(150,175,210,0.7)');
    c(ctx, 'fillText', info.visible.total + ' nodes · ' + info.visible.nodes.length + ' visible', 12, 42);
    var selected = info.api.getSelection();
    rowsFor(info.api).forEach(function (node, i) {
      var y = ROW_TOP + i * ROW_H;
      var meta = model.CATEGORY_MAP[node.category] || model.CATEGORY_MAP.topic;
      if (selected.indexOf(node.id) >= 0 || info.state.focus === node.id) {
        c(ctx, 'fillStyle', 'rgba(92,200,255,0.18)');
        c(ctx, 'fillRect', 4, y - 15, PANEL_W - 12, ROW_H - 2);
      }
      c(ctx, 'beginPath');
      c(ctx, 'arc', 16, y - 4, 4, 0, Math.PI * 2);
      c(ctx, 'fillStyle', info.state.categoryColors[node.category] || meta.color);
      c(ctx, 'fill');
      c(ctx, 'fillStyle', 'rgba(220,232,248,0.85)');
      c(ctx, 'font', '11px system-ui, sans-serif');
      var label = String(node.label || '');
      if (label.length > 22) label = label.slice(0, 21) + '…';
      c(ctx, 'fillText', label, 26, y);
    });
  },
  foreground: function (ctx, info) {
    c(ctx, 'beginPath');
    c(ctx, 'moveTo', PANEL_W + 0.5, 0);
    c(ctx, 'lineTo', PANEL_W + 0.5, info.height);
    c(ctx, 'strokeStyle', 'rgba(140,165,200,0.3)');
    c(ctx, 'lineWidth', 1);
    c(ctx, 'stroke');
  },
  hitTestRegion: function (x, y, api) {
    if (x < 0 || x > PANEL_W || y < ROW_TOP - ROW_H) return null;
    var index = Math.floor((y - ROW_TOP + ROW_H / 2) / ROW_H);
    var rows = rowsFor(api);
    return rows[index] ? { kind: 'library-row', nodeId: rows[index].id } : null;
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
