'use strict';

/**
 * Shared graph normalization, indexing, visibility budgeting and deterministic
 * layouts. Consumed by graph-view and all eight visualization modes.
 * No DOM, no Electron, no external dependencies.
 */

var CATEGORIES = [
  { id: 'topic',       label: 'Topic',       color: '#5CC8FF', shape: 'circle',   glyph: 'T', border: 'solid' },
  { id: 'book',        label: 'Book',        color: '#FFB86B', shape: 'book',     glyph: 'B', border: 'solid' },
  { id: 'paper',       label: 'Paper',       color: '#9D8CFF', shape: 'diamond',  glyph: 'P', border: 'solid' },
  { id: 'author',      label: 'Author',      color: '#6EE7A8', shape: 'square',   glyph: 'A', border: 'solid' },
  { id: 'researcher',  label: 'Researcher',  color: '#43D6B4', shape: 'hexagon',  glyph: 'R', border: 'solid' },
  { id: 'institution', label: 'Institution', color: '#F58FB2', shape: 'triangle', glyph: 'I', border: 'double' },
  { id: 'technology',  label: 'Technology',  color: '#FFD166', shape: 'gear',     glyph: '⚙', border: 'solid' },
  { id: 'discipline',  label: 'Discipline',  color: '#C792EA', shape: 'star',     glyph: 'D', border: 'double' },
  { id: 'collection',  label: 'Collection',  color: '#FF9F6B', shape: 'stack',    glyph: 'C', border: 'dashed' },
  { id: 'citation',    label: 'Citation',    color: '#A0B4C8', shape: 'ring',     glyph: '“', border: 'dashed' }
];

var CATEGORY_IDS = CATEGORIES.map(function (c) { return c.id; });
var CATEGORY_MAP = CATEGORIES.reduce(function (acc, c) { acc[c.id] = c; return acc; }, Object.create(null));

var KIND_TO_CATEGORY = {
  topic: 'topic', concept: 'topic', keyword: 'topic', subject: 'topic',
  book: 'book', article: 'paper', paper: 'paper', dataset: 'paper', document: 'paper', webpage: 'paper',
  code: 'technology', software: 'technology',
  author: 'author', researcher: 'researcher', institution: 'institution', organization: 'institution',
  technology: 'technology', discipline: 'discipline', field: 'discipline',
  collection: 'collection', folder: 'collection', citation: 'citation', reference: 'citation'
};

var EDGE_TYPES = ['cites', 'related', 'authored', 'published_at', 'part_of', 'same_as', 'derived_from'];

function str(value, fallback) {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

function num(value, fallback) {
  var n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function fmtYear(year) {
  var n = Number(year);
  return Number.isFinite(n) && n > 0 ? String(n) : '—';
}

function hash32(text) {
  var h = 2166136261;
  var s = String(text || '');
  for (var i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed) {
  var s = (seed >>> 0) || 1;
  return function () {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function categoryFor(kind, fallback) {
  var key = String(kind || '').toLowerCase();
  return KIND_TO_CATEGORY[key] || (CATEGORY_MAP[key] ? key : (fallback || 'topic'));
}

function documentToNodes(doc, index) {
  var nodes = [];
  var edges = [];
  var docId = str(doc.id || doc.fingerprint || doc.sourceUrl, 'node-' + index);
  var docCategory = categoryFor(doc.kind, 'paper');
  nodes.push({
    id: docId,
    kind: docCategory,
    category: docCategory,
    label: str(doc.title || doc.name, 'Untitled document'),
    source: str(doc.sourceName || doc.source, ''),
    year: num(doc.year, null),
    evidence: 'title',
    props: { documentId: docId, openAccess: !!doc.openAccess },
    raw: doc
  });
  var entities = Array.isArray(doc.entities) ? doc.entities : [];
  entities.slice(0, 12).forEach(function (entity, i) {
    var type = categoryFor(entity.type, 'topic');
    var id = str(entity.id || (type + ':' + entity.name), docId + ':entity:' + i);
    nodes.push({
      id: id, kind: type, category: type, label: str(entity.name, id),
      source: str(doc.sourceName || doc.source, ''), year: num(doc.year, null),
      evidence: 'entities[' + i + ']', props: {}, raw: entity
    });
    edges.push({ id: docId + '->' + id + ':entity', source: docId, target: id, type: 'related', weight: 0.8, evidence: 'entities[' + i + ']' });
  });
  var refs = Array.isArray(doc.references) ? doc.references : [];
  refs.slice(0, 20).forEach(function (ref, i) {
    var refId = str(ref, docId + ':ref:' + i);
    nodes.push({ id: refId, kind: 'citation', category: 'citation', label: refId, source: '', year: null, evidence: 'references[' + i + ']', props: {}, raw: ref });
    edges.push({ id: docId + '->' + refId + ':cites', source: docId, target: refId, type: 'cites', weight: 1, evidence: 'references[' + i + ']' });
  });
  return { nodes: nodes, edges: edges };
}

function normalizeGraph(input) {
  var source = input || {};
  var rawNodes = [];
  var rawEdges = [];
  if (Array.isArray(source)) {
    source.forEach(function (doc, i) {
      var converted = documentToNodes(doc || {}, i);
      rawNodes = rawNodes.concat(converted.nodes);
      rawEdges = rawEdges.concat(converted.edges);
    });
  } else {
    rawNodes = Array.isArray(source.nodes) ? source.nodes : [];
    rawEdges = Array.isArray(source.edges) ? source.edges : [];
  }
  var nodes = rawNodes.map(function (raw, i) {
    var props = raw.props && typeof raw.props === 'object' ? raw.props : {};
    var kind = str(raw.kind || raw.type || props.kind, 'topic');
    var category = categoryFor(raw.category || kind, 'topic');
    return {
      id: str(raw.id, 'node:' + i),
      kind: kind,
      category: category,
      label: str(raw.label || raw.title || raw.name || props.title, str(raw.id, 'Node ' + i)),
      source: str(raw.source || raw.sourceName || props.source, ''),
      sourceName: str(raw.sourceName || raw.source || props.sourceName, ''),
      year: num(raw.year !== undefined ? raw.year : props.year, null),
      evidence: str(raw.evidence || props.evidence, ''),
      props: props,
      parentId: raw.parentId ? str(raw.parentId) : (props.parentId ? str(props.parentId) : null),
      lazy: !!(raw.lazy || props.lazy),
      collapsed: !!(raw.collapsed || props.collapsed),
      raw: raw.raw || raw
    };
  });
  var seen = Object.create(null);
  nodes = nodes.filter(function (node) {
    if (seen[node.id]) return false;
    seen[node.id] = true;
    return true;
  });
  var byId = Object.create(null);
  nodes.forEach(function (node) { byId[node.id] = node; });
  var edges = rawEdges.map(function (raw, i) {
    var s = str(raw && (raw.source !== undefined ? raw.source : raw.from), '');
    var t = str(raw && (raw.target !== undefined ? raw.target : raw.to), '');
    var type = str(raw && (raw.type || raw.relation), 'related').toLowerCase();
    return {
      id: str(raw && raw.id, s + '->' + t + ':' + type + ':' + i),
      source: s,
      target: t,
      type: type,
      weight: num(raw && raw.weight, 1),
      evidence: str(raw && raw.evidence, ''),
      raw: raw || {}
    };
  }).filter(function (edge) { return byId[edge.source] && byId[edge.target]; });
  return { nodes: nodes, edges: edges, byId: byId, meta: source && source.meta ? source.meta : {} };
}

function buildIndex(graph) {
  var adjacency = Object.create(null);
  var reverse = Object.create(null);
  var degree = Object.create(null);
  graph.nodes.forEach(function (node) { adjacency[node.id] = []; reverse[node.id] = []; degree[node.id] = 0; });
  graph.edges.forEach(function (edge) {
    if (!adjacency[edge.source] || !reverse[edge.target]) return;
    adjacency[edge.source].push(edge.target);
    reverse[edge.target].push(edge.source);
    degree[edge.source]++;
    degree[edge.target]++;
  });
  var roots = graph.nodes.slice().sort(function (a, b) { return degree[b.id] - degree[a.id]; }).slice(0, 3).map(function (n) { return n.id; });
  return { adjacency: adjacency, reverse: reverse, degree: degree, roots: roots };
}

function bfs(index, starts, maxDepth) {
  var seen = Object.create(null);
  var depths = Object.create(null);
  var queue = [];
  (starts || []).forEach(function (id) {
    if (!seen[id]) { seen[id] = true; depths[id] = 0; queue.push(id); }
  });
  for (var head = 0; head < queue.length; head++) {
    var id = queue[head];
    var d = depths[id];
    if (d >= maxDepth) continue;
    var next = index.adjacency[id] || [];
    for (var i = 0; i < next.length; i++) {
      if (!seen[next[i]]) { seen[next[i]] = true; depths[next[i]] = d + 1; queue.push(next[i]); }
    }
  }
  return { seen: seen, depths: depths };
}

function matchesQuery(node, query) {
  if (!query) return true;
  var needle = String(query).trim().toLowerCase();
  if (!needle) return true;
  return [node.label, node.kind, node.category, node.source, fmtYear(node.year)]
    .some(function (value) { return String(value || '').toLowerCase().indexOf(needle) >= 0; });
}

function matchesFilter(node, filters) {
  if (!filters) return true;
  if (filters.category && filters.category !== 'all' && node.category !== filters.category) return false;
  if (filters.source && filters.source !== 'all' && node.source !== filters.source && node.sourceName !== filters.source) return false;
  var y = num(node.year, null);
  if (filters.yearFrom && (y === null || y < num(filters.yearFrom, -Infinity))) return false;
  if (filters.yearTo && (y === null || y > num(filters.yearTo, Infinity))) return false;
  return true;
}

/** Visibility budget: filters, depth, lazy expansion, LOD cap (<=400 nodes). */
function selectVisible(graph, index, options) {
  var opts = options || {};
  var filters = opts.filters || {};
  var density = String(opts.density || 'medium').toLowerCase();
  var densityCap = density === 'low' ? 120 : (density === 'high' ? 400 : 240);
  var cap = Math.min(num(opts.cap, 400), 400, densityCap);
  var query = str(opts.query || filters.query || '', '').trim();
  var focus = opts.focus || filters.focus || null;
  var maxDepth = filters.relationship || filters.hideUnrelated || filters.depth
    ? num(filters.depth || opts.depth || 3, 3)
    : num(opts.depth || 4, 4);
  var allowedByRelationship = null;
  if (filters.relationship && filters.relationship !== 'all') {
    allowedByRelationship = Object.create(null);
    graph.edges.forEach(function (edge) {
      if (edge.type === filters.relationship) { allowedByRelationship[edge.source] = true; allowedByRelationship[edge.target] = true; }
    });
  }
  var starts = focus && graph.byId[focus] ? [focus] : (opts.roots || index.roots);
  var reach = bfs(index, starts, maxDepth);
  var collapsed = opts.collapsed || Object.create(null);
  var expanded = opts.expanded || Object.create(null);
  var parentOf = Object.create(null);
  graph.nodes.forEach(function (node) { if (node.parentId) parentOf[node.id] = node.parentId; });
  graph.edges.forEach(function (edge) {
    if (edge.type === 'part_of' && !parentOf[edge.target]) parentOf[edge.target] = edge.source;
  });
  function hiddenByCollapse(id) {
    var parent = parentOf[id];
    var guard = 0;
    while (parent && guard++ < 32) {
      if (collapsed[parent] || (graph.byId[parent] && graph.byId[parent].collapsed)) return true;
      parent = parentOf[parent];
    }
    return false;
  }
  var candidates = graph.nodes.filter(function (node) {
    if (!matchesFilter(node, filters)) return false;
    if (!matchesQuery(node, query)) return false;
    if (allowedByRelationship && !allowedByRelationship[node.id]) return false;
    if (filters.hideUnrelated && focus && !reach.seen[node.id]) return false;
    if (hiddenByCollapse(node.id)) return false;
    if (node.lazy && !expanded[node.id] && node.id !== focus && !reach.seen[node.id]) return false;
    return true;
  });
  candidates.sort(function (a, b) {
    var sa = (a.id === focus ? 1000 : 0) + (query && matchesQuery(a, query) ? 100 : 0) + (index.degree[a.id] || 0) + (num(a.year, 0) / 1000);
    var sb = (b.id === focus ? 1000 : 0) + (query && matchesQuery(b, query) ? 100 : 0) + (index.degree[b.id] || 0) + (num(b.year, 0) / 1000);
    return sb - sa;
  });
  var visibleNodes = candidates.slice(0, cap).map(function (node) {
    return {
      id: node.id, kind: node.kind, category: node.category, label: node.label,
      source: node.source, sourceName: node.sourceName, year: node.year,
      evidence: node.evidence, props: node.props, raw: node.raw,
      degree: index.degree[node.id] || 0,
      depth: reach.depths[node.id] === undefined ? 0 : reach.depths[node.id],
      x: 0, y: 0, z: 0
    };
  });
  var visibleIds = Object.create(null);
  visibleNodes.forEach(function (node) { visibleIds[node.id] = node; });
  var relationship = filters.relationship && filters.relationship !== 'all' ? filters.relationship : null;
  var visibleEdges = graph.edges.filter(function (edge) {
    if (!visibleIds[edge.source] || !visibleIds[edge.target]) return false;
    if (relationship && edge.type !== relationship) return false;
    return true;
  });
  return {
    nodes: visibleNodes, edges: visibleEdges, ids: visibleIds,
    total: graph.nodes.length, truncated: graph.nodes.length > visibleNodes.length
  };
}

function layoutRadial(nodes, edges, opts) {
  var groups = Object.create(null);
  nodes.forEach(function (node) { (groups[node.depth] = groups[node.depth] || []).push(node); });
  Object.keys(groups).forEach(function (key) {
    var group = groups[key];
    var depth = Number(key);
    var radius = depth === 0 ? 0 : 70 + depth * 95;
    group.forEach(function (node, i) {
      var angle = (i / Math.max(1, group.length)) * Math.PI * 2 + depth * 0.37;
      node.x = Math.cos(angle) * radius;
      node.y = Math.sin(angle) * radius * 0.72;
      node.z = depth % 3 - 1;
    });
  });
  return nodes;
}

function layoutTree(nodes, edges, opts) {
  var byDepth = Object.create(null);
  nodes.forEach(function (node) { (byDepth[node.depth] = byDepth[node.depth] || []).push(node); });
  var maxDepth = 0;
  Object.keys(byDepth).forEach(function (d) { maxDepth = Math.max(maxDepth, Number(d)); });
  Object.keys(byDepth).forEach(function (key) {
    var group = byDepth[key];
    var depth = Number(key);
    var span = Math.max(220, group.length * 58);
    group.forEach(function (node, i) {
      node.x = group.length === 1 ? 0 : (i / (group.length - 1) - 0.5) * span;
      node.y = (depth - maxDepth / 2) * 115;
      node.z = 0;
    });
  });
  return nodes;
}

function layoutForce(nodes, edges, opts) {
  var random = rng(num(opts && opts.seed, 20261125));
  if (!nodes.length) return nodes;
  nodes.forEach(function (node, i) {
    var angle = (i / nodes.length) * Math.PI * 2;
    node.x = Math.cos(angle) * (120 + random() * 180);
    node.y = Math.sin(angle) * (90 + random() * 140);
    node.z = 0;
  });
  var byId = Object.create(null);
  nodes.forEach(function (n) { byId[n.id] = n; });
  var linked = edges.filter(function (e) { return byId[e.source] && byId[e.target]; });
  var iterations = opts && opts.physics ? 8 : 36;
  for (var step = 0; step < iterations; step++) {
    var cooling = 1 - step / (iterations + 1);
    for (var i = 0; i < nodes.length; i++) {
      for (var j = i + 1; j < nodes.length; j++) {
        var a = nodes[i], b = nodes[j];
        var dx = b.x - a.x, dy = b.y - a.y;
        var d2 = Math.max(120, dx * dx + dy * dy);
        var force = Math.min(9, 2600 / d2) * cooling;
        var d = Math.sqrt(d2) || 1;
        var fx = (dx / d) * force, fy = (dy / d) * force;
        a.x -= fx; a.y -= fy; b.x += fx; b.y += fy;
      }
    }
    linked.forEach(function (edge) {
      var a = byId[edge.source], b = byId[edge.target];
      var dx = b.x - a.x, dy = b.y - a.y;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      var desired = 105;
      var force = (d - desired) * 0.018 * cooling * Math.max(0.2, num(edge.weight, 1));
      var fx = (dx / d) * force, fy = (dy / d) * force;
      a.x += fx; a.y += fy; b.x -= fx; b.y -= fy;
    });
    nodes.forEach(function (node) { node.x *= 0.995; node.y *= 0.995; });
  }
  return nodes;
}

function layoutTimeline(nodes, edges, opts) {
  var years = nodes.map(function (n) { return num(n.year, null); }).filter(function (y) { return y !== null; });
  var min = years.length ? Math.min.apply(null, years) : 2000;
  var max = years.length ? Math.max.apply(null, years) : min + 1;
  var lanes = Object.create(null);
  var laneIndex = 0;
  nodes.forEach(function (node) {
    if (lanes[node.category] === undefined) lanes[node.category] = laneIndex++;
    var jitter = (hash32(node.id) % 100) / 100 - 0.5;
    var year = num(node.year, min);
    node.x = ((year - min) / Math.max(1, max - min) - 0.5) * 880;
    node.y = (lanes[node.category] - (laneIndex - 1) / 2) * 72 + jitter * 16;
    node.z = 0;
  });
  return nodes;
}

function layoutCitation(nodes, edges, opts) {
  var inbound = Object.create(null);
  nodes.forEach(function (n) { inbound[n.id] = 0; });
  edges.forEach(function (e) { if (e.type === 'cites' && inbound[e.target] !== undefined) inbound[e.target]++; });
  var layers = Object.create(null);
  nodes.forEach(function (node) {
    var layer = node.depth || Math.min(4, inbound[node.id] || 0);
    (layers[layer] = layers[layer] || []).push(node);
  });
  Object.keys(layers).forEach(function (key) {
    var group = layers[key];
    group.forEach(function (node, i) {
      node.x = (Number(key) - 1.5) * 165;
      node.y = (i - (group.length - 1) / 2) * Math.max(34, 330 / Math.max(1, group.length));
      node.z = 0;
    });
  });
  return nodes;
}

function layoutCluster(nodes, edges, opts) {
  var groups = Object.create(null);
  nodes.forEach(function (node) { (groups[node.category] = groups[node.category] || []).push(node); });
  var keys = Object.keys(groups);
  keys.forEach(function (key, k) {
    var angle = (k / keys.length) * Math.PI * 2;
    var cx = Math.cos(angle) * 260, cy = Math.sin(angle) * 190;
    var random = rng(hash32(key));
    groups[key].forEach(function (node, i) {
      var a = (i / Math.max(1, groups[key].length)) * Math.PI * 2;
      var r = 24 + Math.sqrt(i) * 17;
      node.x = cx + Math.cos(a) * r + (random() - 0.5) * 8;
      node.y = cy + Math.sin(a) * r * 0.8 + (random() - 0.5) * 8;
      node.z = 0;
      node.cluster = key;
    });
  });
  return nodes;
}

function layoutHybrid(nodes, edges, opts) {
  layoutRadial(nodes, edges, opts);
  nodes.forEach(function (node) { node.x = node.x * 0.62 + 175; node.y = node.y * 0.85; node.z = 0; });
  return nodes;
}

function layoutKnowledge3d(nodes, edges, opts) {
  var random = rng(num(opts && opts.seed, 77));
  nodes.forEach(function (node, i) {
    var ci = Math.max(0, CATEGORY_IDS.indexOf(node.category));
    var angle = (i / Math.max(1, nodes.length)) * Math.PI * 5 + ci * 0.4;
    var radius = 80 + (i % 9) * 24 + random() * 20;
    node.x = Math.cos(angle) * radius;
    node.y = Math.sin(angle) * radius * 0.68;
    node.z = (ci % 5 - 2) * 34 + node.depth * 12;
  });
  return nodes;
}

var LAYOUTS = {
  radial: layoutRadial,
  tree: layoutTree,
  force: layoutForce,
  timeline: layoutTimeline,
  citation: layoutCitation,
  cluster: layoutCluster,
  hybrid: layoutHybrid,
  'knowledge-3d': layoutKnowledge3d
};

function layoutGraph(nodes, edges, mode, opts) {
  var fn = LAYOUTS[mode] || layoutForce;
  return fn(nodes, edges, opts || {});
}

module.exports = {
  CATEGORIES: CATEGORIES,
  CATEGORY_IDS: CATEGORY_IDS,
  CATEGORY_MAP: CATEGORY_MAP,
  EDGE_TYPES: EDGE_TYPES,
  categoryFor: categoryFor,
  normalizeGraph: normalizeGraph,
  buildIndex: buildIndex,
  selectVisible: selectVisible,
  bfs: bfs,
  layoutGraph: layoutGraph,
  hash32: hash32,
  rng: rng,
  num: num,
  str: str,
  fmtYear: fmtYear
};
