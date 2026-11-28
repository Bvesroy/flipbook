'use strict';

/**
 * Interactive categorized graph view (additive). Canvas 2D only.
 * createGraphView({state, actions}) -> { el, update(graph), destroy(), on() }
 *
 * Actions are injected: a named method wins, else actions.emit(event, payload),
 * else actions.onEvent(event, payload). Nothing imports Electron or session A.
 */

var dom = require('../visualizations/core/dom');
var model = require('../visualizations/core/graph-model');
var base = require('../visualizations/core/base');

var C = base.ctxCall;

function createGraphView(options) {
  var opts = options || {};
  var actions = opts.actions || {};
  var initialState = opts.state || {};
  var doc = dom.getDocument(opts.config || opts);
  var settingsBridge = (opts.config && opts.config.settingsBridge) || opts.settingsBridge || null;
  var runtime = { controls: {}, sources: [], years: [], history: [], historyIndex: -1, listeners: Object.create(null) };
  var destroyed = false;

  function invoke(name, event, payload) {
    var direct = actions[name];
    if (typeof direct === 'function') { dom.safeCall(direct, payload); return; }
    if (typeof actions.emit === 'function') { dom.safeCall(actions.emit, event, payload); return; }
    if (typeof actions.onEvent === 'function') dom.safeCall(actions.onEvent, event, payload);
  }

  function emitLocal(type, payload) {
    (runtime.listeners[type] || []).slice().forEach(function (fn) { dom.safeCall(fn, payload); });
  }

  function nodePayload(id) {
    var v = runtime.viz;
    var node = v && v.getVisibleNodes().find(function (n) { return n.id === id; });
    return { id: id, node: node || null, selection: v ? v.getSelection() : [] };
  }

  function pushHistory(id) {
    if (!id) return;
    var h = runtime.history;
    if (h[runtime.historyIndex] === id) return;
    h.length = runtime.historyIndex + 1;
    h.push(id);
    if (h.length > 50) h.shift();
    runtime.historyIndex = h.length - 1;
    updateNavButtons();
  }

  function updateNavButtons() {
    if (runtime.controls.back) runtime.controls.back.disabled = runtime.historyIndex <= 0;
    if (runtime.controls.forward) runtime.controls.forward.disabled = runtime.historyIndex >= runtime.history.length - 1;
  }

  function selectedIds() {
    return runtime.viz ? runtime.viz.getSelection() : [];
  }

  function documentForSelection() {
    var ids = selectedIds();
    if (!ids.length) return null;
    var nodes = runtime.viz.getVisibleNodes();
    var node = nodes.find(function (n) { return ids.indexOf(n.id) >= 0 && n.raw && (n.raw.sourceUrl || n.raw.url || n.props.documentId); });
    if (!node) return null;
    var raw = node.raw || {};
    return {
      id: node.id,
      documentId: node.props && node.props.documentId,
      url: raw.sourceUrl || raw.url || null,
      title: node.label,
      source: node.source
    };
  }

  function refreshFilterOptions(graph) {
    var sources = Object.create(null);
    var years = Object.create(null);
    (graph.nodes || []).forEach(function (node) {
      var s = node.source || node.sourceName || (node.props && node.props.source);
      if (s) sources[s] = true;
      var y = model.num(node.year !== undefined ? node.year : (node.props && node.props.year), null);
      if (y !== null) years[y] = true;
    });
    runtime.sources = Object.keys(sources).sort();
    runtime.years = Object.keys(years).map(Number).sort(function (a, b) { return a - b; });
    var source = runtime.controls.source;
    if (source) {
      var current = source.value;
      while (source.firstChild) source.removeChild(source.firstChild);
      ['all'].concat(runtime.sources).forEach(function (value) {
        var opt = dom.el(doc, 'option', { text: value === 'all' ? 'All sources' : value });
        try { opt.value = value; } catch (_) { /* stub */ }
        dom.append(source, opt);
      });
      if (runtime.sources.indexOf(current) >= 0 || current === 'all') source.value = current;
    }
  }

  var hooks = {
    onDoubleClick: function (node, api) {
      api.expandNode(node.id);
      invoke('expandNode', 'graph:node:expand', { id: node.id, node: node.raw });
      emitLocal('expand', { id: node.id });
    },
    decorateNode: function (ctx, node, info) {
      var meta = model.CATEGORY_MAP[node.category];
      if (!meta) return;
      if (meta.border === 'dashed') {
        ctx.setLineDash && ctx.setLineDash([2, 2]);
        ctx.beginPath && ctx.beginPath();
        ctx.arc && ctx.arc(info.screen.x, info.screen.y, info.radius + 3, 0, Math.PI * 2);
        ctx.strokeStyle = info.color;
        ctx.stroke && ctx.stroke();
        ctx.setLineDash && ctx.setLineDash([]);
      } else if (meta.border === 'double') {
        ctx.beginPath && ctx.beginPath();
        ctx.arc && ctx.arc(info.screen.x, info.screen.y, info.radius + 3, 0, Math.PI * 2);
        ctx.strokeStyle = info.color;
        ctx.lineWidth = 1;
        ctx.stroke && ctx.stroke();
      }
    },
    extraControls: function (api, root, d, dHelper) {
      var ctrls = runtime.controls;
      var select = function (label, key, values) {
        var wrap = dHelper.el(d, 'label', { style: { display: 'inline-flex', gap: '4px', alignItems: 'center', fontSize: '10px', color: '#AABBD2' } });
        var node = dHelper.el(d, 'select', { attrs: { 'aria-label': label } });
        values.forEach(function (value) {
          var text = typeof value === 'string' ? value : value.label;
          var opt = dHelper.el(d, 'option', { text: text });
          try { opt.value = typeof value === 'string' ? value : value.value; } catch (_) { /* stub */ }
          dHelper.append(node, opt);
        });
        dHelper.append(wrap, dHelper.el(d, 'span', { text: label }));
        dHelper.append(wrap, node);
        dHelper.append(root, wrap);
        ctrls[key] = node;
        return node;
      };

      ctrls.source = select('Source', 'source', ['all']);
      var yearFrom = dHelper.el(d, 'input', { attrs: { type: 'number', placeholder: 'Year from', 'aria-label': 'Year from', min: '0', step: '1' } });
      var yearTo = dHelper.el(d, 'input', { attrs: { type: 'number', placeholder: 'Year to', 'aria-label': 'Year to', min: '0', step: '1' } });
      [yearFrom, yearTo].forEach(function (input) {
        dHelper.setStyle(input, { width: '72px', background: '#111827', color: '#E5EEFB', border: '1px solid #344054', borderRadius: '4px', fontSize: '11px' });
        dHelper.append(root, input);
      });
      ctrls.yearFrom = yearFrom; ctrls.yearTo = yearTo;
      [yearFrom, yearTo].forEach(function (input) {
        dHelper.on(input, 'change', function () {
          api.setConfig({ yearFrom: input.value || null, yearTo: yearTo.value || null });
          invoke('filterGraph', 'graph:filter', api.getState());
        });
      });
      dHelper.on(ctrls.source, 'change', function () {
        api.setConfig({ source: ctrls.source.value });
        invoke('filterGraph', 'graph:filter', api.getState());
      });

      function addButton(label, title, handler, key) {
        var btn = dHelper.el(d, 'button', { text: label, attrs: { type: 'button', title: title, 'aria-label': title } });
        dHelper.setStyle(btn, { background: 'rgba(30,38,54,0.92)', color: '#DCE6F5', border: '1px solid rgba(140,165,200,0.28)', borderRadius: '5px', padding: '3px 7px', fontSize: '11px', cursor: 'pointer' });
        dHelper.on(btn, 'click', function () { dHelper.safeCall(handler); });
        dHelper.append(root, btn);
        if (key) ctrls[key] = btn;
        return btn;
      }
      addButton('◀', 'Back to previous focused node', function () {
        if (runtime.historyIndex <= 0) return;
        runtime.historyIndex--;
        api.focusNode(runtime.history[runtime.historyIndex]);
        updateNavButtons();
        invoke('navigateGraph', 'graph:navigate', { index: runtime.historyIndex, id: runtime.history[runtime.historyIndex] });
      }, 'back');
      addButton('▶', 'Forward to next focused node', function () {
        if (runtime.historyIndex >= runtime.history.length - 1) return;
        runtime.historyIndex++;
        api.focusNode(runtime.history[runtime.historyIndex]);
        updateNavButtons();
        invoke('navigateGraph', 'graph:navigate', { index: runtime.historyIndex, id: runtime.history[runtime.historyIndex] });
      }, 'forward');
      addButton('◎', 'Hide unrelated nodes', function () {
        api.setConfig({ hideUnrelated: !api.getState().hideUnrelated });
        invoke('filterGraph', 'graph:filter', api.getState());
      }, 'hideUnrelated');
      addButton('⊕', 'Create collection from selection', function () {
        var ids = selectedIds();
        invoke('createCollection', 'graph:collection:create', { ids: ids, nodes: ids.map(nodePayload) });
        emitLocal('collection', { ids: ids });
      });
      addButton('↗', 'Open selected document', function () {
        var docInfo = documentForSelection();
        if (docInfo) invoke('openDocument', 'openDocument', docInfo);
      });
      addButton('↓', 'Import from selected node', function () {
        var docInfo = documentForSelection();
        if (docInfo) invoke('importDocument', 'discovery:import', docInfo);
      });
      updateNavButtons();
    }
  };

  var el = dom.el(doc, 'div', { attrs: { role: 'region', 'aria-label': 'Discovery graph' } });
  dom.setStyle(el, { position: 'relative', width: '100%', minHeight: '480px', background: '#0B1120', overflow: 'hidden', borderRadius: '8px' });
  var canvas = dom.el(doc, 'canvas', {
    className: 'fde-graph-canvas',
    attrs: {
      'aria-label': 'Interactive knowledge graph. Use the arrow keys to move between nodes, Enter to select, Escape to leave.',
      role: 'application',
      tabindex: '0',
      width: '900',
      height: '620'
    }
  });
  dom.setStyle(canvas, { display: 'block', width: '100%', height: '100%', minHeight: '480px', touchAction: 'none' });
  dom.append(el, canvas);

  // A canvas paints pixels, so a screen reader needs a real, focusable text
  // mirror of the same data. It is built from the graph the visualisation
  // actually received - never from a separate invented dataset - and clicking
  // an entry selects the same node as clicking the canvas would.
  var a11yList = dom.el(doc, 'div', { className: 'fde-sr-only', attrs: { role: 'group', 'aria-label': 'Graph nodes, text alternative' } });
  dom.append(el, a11yList);

  function refreshTextAlternative(graph) {
    if (!a11yList) return;
    if (typeof a11yList.textContent === 'string') a11yList.textContent = '';
    else if (a11yList.replaceChildren) a11yList.replaceChildren();
    // Mirror what can actually be selected: hidden/filtered nodes are not in
    // the renderer's visible set, and selecting them would be a silent no-op.
    var nodes = [];
    if (runtime.viz && typeof runtime.viz.getVisibleNodes === 'function') {
      nodes = runtime.viz.getVisibleNodes() || [];
    }
    if (!nodes.length) nodes = (graph && graph.nodes) || [];
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i] || {};
      var label = String(node.label || node.id || 'Unnamed node');
      var kind = String(node.kind || 'topic');
      var item = dom.el(doc, 'button', {
        className: 'fde-a11y-node',
        text: label + ' (' + kind + ')',
        attrs: { type: 'button', 'data-node-id': node.id == null ? '' : String(node.id) }
      });
      dom.on(item, 'click', function () {
        var id = this && this.getAttribute ? this.getAttribute('data-node-id') : null;
        if (id) runtime.viz.selectNode(id);
      });
      dom.append(a11yList, item);
    }
  }

  function onCanvasKey(event) {
    if (!event || typeof event.key !== 'string') return;
    var ids = (runtime.viz.getVisibleNodes() || []).map(function (node) { return node && node.id; }).filter(Boolean);
    if (!ids.length) return;
    var selected = runtime.viz.getSelection() || [];
    var current = ids.indexOf(selected[0]);
    var key = event.key;
    var next = current;
    if (key === 'ArrowRight' || key === 'ArrowDown') next = Math.min(ids.length - 1, current + 1);
    else if (key === 'ArrowLeft' || key === 'ArrowUp') next = Math.max(0, current <= 0 ? 0 : current - 1);
    else if (key === 'Enter' || key === ' ') {
      if (current >= 0) runtime.viz.selectNode(ids[current]);
      try { event.preventDefault(); } catch (_) { /* stub event */ }
      return;
    } else if (key === 'Escape') {
      try { canvas.blur(); } catch (_) { /* stub event */ }
      emitLocal('clear', {});
      return;
    } else return;
    try { event.preventDefault(); } catch (_) { /* stub event */ }
    if (next >= 0 && ids[next] && ids[next] !== ids[current]) runtime.viz.selectNode(ids[next]);
  }
  var offCanvasKeys = dom.on(canvas, 'keydown', onCanvasKey);

  var viz = base.createBaseVisualization({
    canvas: canvas,
    controlsHost: el,
    document: doc,
    id: 'discovery-graph-view',
    label: 'Discovery graph controls',
    data: initialState.graph || null,
    config: Object.assign({ settingsBridge: settingsBridge, autoFit: true }, initialState.graphConfig || {}),
    defaults: { nodeSize: 8, depth: 4, density: 'high', labels: true },
    layoutMode: 'force',
    hooks: hooks
  });
  runtime.viz = viz;

  var offEvents = [
    viz.on('select', function (payload) {
      emitLocal('select', payload);
      invoke('inspectNode', 'graph:node:inspect', payload);
    }),
    viz.on('focus', function (payload) { pushHistory(payload.id); emitLocal('focus', payload); }),
    viz.on('pin', function (payload) { invoke('pinNode', 'graph:node:pin', payload); }),
    viz.on('collapse', function (payload) { invoke('collapseNode', 'graph:node:collapse', payload); })
  ];

  function update(graph) {
    if (destroyed) return api;
    var safeGraph = graph || { nodes: [], edges: [] };
    runtime.viz.setData(safeGraph);
    refreshFilterOptions(safeGraph);
    refreshTextAlternative(safeGraph);
    emitLocal('update', safeGraph);
    return api;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    offEvents.forEach(function (fn) { dom.safeCall(fn); });
    dom.safeCall(offCanvasKeys);
    runtime.viz.destroy();
    dom.remove(el);
    runtime.listeners = Object.create(null);
  }

  var api = {
    el: el,
    canvas: canvas,
    update: update,
    destroy: destroy,
    on: function (type, fn) {
      (runtime.listeners[type] = runtime.listeners[type] || []).push(fn);
      return function () { runtime.listeners[type] = (runtime.listeners[type] || []).filter(function (f) { return f !== fn; }); };
    },
    selectNode: function (id, additive) { runtime.viz.selectNode(id, additive); return api; },
    focusNode: function (id) { runtime.viz.focusNode(id); return api; },
    getSelection: function () { return runtime.viz.getSelection(); },
    getVisibleNodes: function () { return runtime.viz.getVisibleNodes(); },
    getState: function () { return runtime.viz.getState(); }
  };
  if (initialState.graph) update(initialState.graph);
  return api;
}

module.exports = { createGraphView: createGraphView };
