/* Research Lab — citation network panel.
   Inline SVG only. Verified citation edges are solid; locally computed
   similarity is dashed and labelled, never presented as a citation. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LabGraph = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var state = { host: null, graph: null, selected: null, detail: null, toolbar: null, canvas: null };
  var SVG_NS = 'http://www.w3.org/2000/svg';

  function core() { return window.LabCore || {}; }
  function el(tag, cls, text) {
    var C = core();
    if (typeof C.el === 'function') return C.el(tag, cls, text);
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function svg(tag, attrs) {
    var n = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, String(attrs[k])); });
    return n;
  }
  function bridge() { return (window.flipbook && window.flipbook.lab) || null; }

  function mount(host) {
    state.host = host;
    while (host.firstChild) host.removeChild(host.firstChild);
    var toolbar = el('div', 'rl-graph__toolbar');
    var build = el('button', 'rl-btn rl-btn--sm', 'Build from active session');
    build.type = 'button';
    build.addEventListener('click', buildFromSession);
    toolbar.appendChild(build);
    var expand = el('button', 'rl-btn rl-btn--sm', 'Expand selected');
    expand.type = 'button';
    expand.addEventListener('click', expandSelected);
    toolbar.appendChild(expand);
    var legend = el('div', 'rl-graph__legend');
    legend.appendChild(el('span', 'rl-legend__item rl-legend__item--cite', 'Cites / cited-by (verified)'));
    legend.appendChild(el('span', 'rl-legend__item rl-legend__item--similar', 'Semantic similarity (local)'));
    toolbar.appendChild(legend);
    host.appendChild(toolbar);
    state.toolbar = toolbar;

    var wrap = el('div', 'rl-graph__wrap');
    var canvas = svg('svg', { viewBox: '0 0 900 520', role: 'img', 'aria-label': 'Citation network' });
    canvas.setAttribute('class', 'rl-graph__svg');
    wrap.appendChild(canvas);
    host.appendChild(wrap);
    state.canvas = canvas;

    var detail = el('div', 'rl-graph__detail');
    host.appendChild(detail);
    state.detail = detail;
    render();
  }

  function buildFromSession() {
    var labView = window.LabView;
    var id = labView && labView.state && labView.state.activeId;
    if (!id) { core().toast('Start an investigation first.'); return; }
    core().call(bridge(), 'citationsBuild', [{ sessionId: id, identifiers: [], depth: 1 }]).then(function (res) {
      if (!res.ok) { core().toast(res.error); return; }
      state.graph = res.data;
      render();
    });
  }

  function expandSelected() {
    if (!state.selected || !state.graph) return;
    core().call(bridge(), 'citationsNeighborhood', [{ nodeId: state.selected, graph: state.graph }]).then(function (res) {
      if (!res.ok) { core().toast(res.error); return; }
      var extra = res.data;
      var known = new Set((state.graph.nodes || []).map(function (n) { return String(n.id); }));
      (extra.nodes || []).forEach(function (n) { if (!known.has(String(n.id))) state.graph.nodes.push(n); });
      var edgeKeys = new Set((state.graph.edges || []).map(function (e) { return e.source + '|' + e.target + '|' + e.kind; }));
      (extra.edges || []).forEach(function (e) {
        var key = e.source + '|' + e.target + '|' + e.kind;
        if (!edgeKeys.has(key)) { state.graph.edges.push(e); edgeKeys.add(key); }
      });
      render();
    });
  }

  function positions(nodes) {
    var out = new Map();
    var n = Math.max(1, nodes.length);
    nodes.forEach(function (node, i) {
      var angle = (i / n) * Math.PI * 2;
      var year = Number(node.year);
      var radius = Number.isFinite(year) ? 120 + ((year % 10) * 22) : 180;
      out.set(String(node.id), { x: 450 + Math.cos(angle) * radius, y: 260 + Math.sin(angle) * radius * 0.6 });
    });
    return out;
  }

  function render() {
    if (!state.canvas) return;
    while (state.canvas.firstChild) state.canvas.removeChild(state.canvas.firstChild);
    var graph = state.graph;
    if (!graph || !Array.isArray(graph.nodes) || !graph.nodes.length) {
      var text = svg('text', { x: 450, y: 260, 'text-anchor': 'middle', class: 'rl-graph__empty' });
      text.textContent = 'No citation network built yet.';
      state.canvas.appendChild(text);
      return;
    }
    var pos = positions(graph.nodes);
    (graph.edges || []).forEach(function (edge) {
      var a = pos.get(String(edge.source));
      var b = pos.get(String(edge.target));
      if (!a || !b) return;
      var citation = edge.kind === 'cites' || edge.kind === 'cited-by';
      var line = svg('line', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        class: citation ? 'rl-edge rl-edge--cite' : 'rl-edge rl-edge--similar'
      });
      line.setAttribute('data-kind', edge.kind);
      state.canvas.appendChild(line);
    });
    graph.nodes.forEach(function (node) {
      var p = pos.get(String(node.id));
      var g = svg('g', { tabindex: 0, role: 'button', class: 'rl-node' });
      g.setAttribute('aria-label', (node.label || 'Paper') + (node.year ? ', ' + node.year : ''));
      var circle = svg('circle', { cx: p.x, cy: p.y, r: 12, class: 'rl-node__circle' });
      g.appendChild(circle);
      var label = svg('text', { x: p.x + 16, y: p.y + 4, class: 'rl-node__label' });
      label.textContent = (node.label || '').slice(0, 32);
      g.appendChild(label);
      g.addEventListener('click', function () { select(node, edgeListFor(node, graph)); });
      g.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(node, edgeListFor(node, graph)); }
      });
      state.canvas.appendChild(g);
    });
    if (graph.incomplete) {
      var warning = el('div', 'rl-alert', 'Partial graph: one or more citation sources were unavailable.');
      if (state.toolbar && !state.toolbar.querySelector('.rl-alert')) state.toolbar.appendChild(warning);
    }
  }

  function edgeListFor(node, graph) {
    return (graph.edges || []).filter(function (e) {
      return String(e.source) === String(node.id) || String(e.target) === String(node.id);
    });
  }

  function select(node, edges) {
    state.selected = String(node.id);
    while (state.detail.firstChild) state.detail.removeChild(state.detail.firstChild);
    state.detail.appendChild(el('h4', 'rl-section__title', node.label || 'Paper'));
    state.detail.appendChild(el('div', 'rl-meta', [node.year, node.source].filter(Boolean).join(' · ')));
    var list = el('ul', 'rl-detail-list');
    edges.forEach(function (e) {
      var item = el('li', '', e.kind + ': ' + (e.source === node.id ? e.target : e.source) +
        (e.sourceApi ? ' — ' + e.sourceApi : '') + (e.weight ? ' (similarity ' + e.weight + ')' : ''));
      list.appendChild(item);
    });
    state.detail.appendChild(list);
  }

  return { mount: mount, render: render, state: state };
});
