'use strict';

/**
 * Public visualization registry for discovery-v2.
 * `VISUALIZATIONS` describes all eight Canvas 2D modes; `createVisualization`
 * constructs an unmounted renderer for one mode. No DOM access at load time.
 */

var modes = [
  require('./modes/knowledge-network-3d'),
  require('./modes/radial-graph'),
  require('./modes/hierarchical-tree'),
  require('./modes/force-directed'),
  require('./modes/timeline-graph'),
  require('./modes/citation-network'),
  require('./modes/cluster-view'),
  require('./modes/hybrid-graph-library')
];

var byId = Object.create(null);
var VISUALIZATIONS = modes.map(function (mode) {
  var entry = {
    id: mode.id,
    mode: mode.id,
    label: mode.label,
    description: mode.description,
    capabilities: (mode.capabilities || []).slice(),
    defaults: Object.assign({}, mode.defaults || {}),
    layoutMode: mode.layoutMode,
    maxVisibleNodes: 400
  };
  byId[entry.id] = entry;
  return entry;
});

function descriptorFor(mode) {
  if (mode && byId[mode.id]) return mode;
  if (typeof mode === 'string' && byId[mode]) return byId[mode];
  return byId['force-directed'] || VISUALIZATIONS[0];
}

function createVisualization(mode, options) {
  var descriptor = descriptorFor(mode);
  var target = byId[descriptor.id] || byId['force-directed'];
  var found = modes.find(function (item) { return item.id === target.id; });
  var opts = Object.assign({}, options || {});
  opts.config = Object.assign({ mode: target.id, maxVisibleNodes: 400 }, opts.config || {});
  var instance = found.create(opts);
  instance.mode = target.id;
  instance.descriptor = target;
  return instance;
}

function getModes() {
  return VISUALIZATIONS.map(function (entry) {
    return Object.assign({}, entry, { capabilities: entry.capabilities.slice(), defaults: Object.assign({}, entry.defaults) });
  });
}

module.exports = {
  VISUALIZATIONS: VISUALIZATIONS,
  createVisualization: createVisualization,
  getModes: getModes,
  MAX_VISIBLE_NODES: 400
};
