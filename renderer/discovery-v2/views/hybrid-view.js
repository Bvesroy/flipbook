'use strict';

/**
 * Synchronized split view: results on the left, graph on the right.
 * createHybridView({state, actions, standardView, graphView})
 *   -> { el, update(results, graph), destroy(), selectResult(id), selectNode(id) }
 * Additive: injected views are reused; fallback panels are built locally.
 */

var dom = require('../visualizations/core/dom');
var graphModule = require('./graph-view');
var model = require('../visualizations/core/graph-model');

function createHybridView(options) {
  var opts = options || {};
  var doc = dom.getDocument(opts.config || opts);
  var actions = opts.actions || {};
  var destroyed = false;
  var allResults = [];
  var graph = { nodes: [], edges: [] };
  var rowIds = [];
  var rowNodes = Object.create(null);
  var selectedResult = null;

  function invoke(name, event, payload) {
    if (typeof actions[name] === 'function') { dom.safeCall(actions[name], payload); return; }
    if (typeof actions.emit === 'function') { dom.safeCall(actions.emit, event, payload); return; }
    if (typeof actions.onEvent === 'function') dom.safeCall(actions.onEvent, event, payload);
  }

  var root = dom.el(doc, 'div', { attrs: { role: 'region', 'aria-label': 'Synchronized graph and results' } });
  dom.setStyle(root, { display: 'flex', gap: '8px', width: '100%', minHeight: '520px', background: 'var(--fde-surface, #ffffff)', color: 'var(--fde-ink, #0f172a)', borderRadius: '8px', padding: '8px' });

  var left = dom.el(doc, 'div', { attrs: { role: 'region', 'aria-label': 'Results' } });
  dom.setStyle(left, { flex: '1 1 42%', minWidth: '240px', overflow: 'auto', borderRadius: '6px', background: 'var(--fde-panel-bg, #ffffff)', border: '1px solid var(--fde-line, rgba(128,128,128,0.22))' });
  var right = dom.el(doc, 'div', { attrs: { role: 'region', 'aria-label': 'Graph' } });
  dom.setStyle(right, { flex: '1 1 58%', minWidth: '300px', overflow: 'hidden', borderRadius: '6px' });

  var standardView = opts.standardView || null;
  var fallbackList = null;
  var listContent = null;
  var disposers = [];
  if (standardView && standardView.el) {
    dom.append(left, standardView.el);
  } else {
    fallbackList = dom.el(doc, 'div');
    var heading = dom.el(doc, 'div', { text: 'Linked results', style: { padding: '8px 10px', fontSize: '12px', color: 'var(--fde-ink-2, #475569)', borderBottom: '1px solid var(--fde-line, rgba(128,128,128,0.22))' } });
    listContent = dom.el(doc, 'div');
    dom.append(fallbackList, heading);
    dom.append(fallbackList, listContent);
    dom.append(left, fallbackList);
    disposers.push(dom.on(fallbackList, 'click', function (event) {
      var target = event && event.target;
      var row = target;
      var guard = 0;
      while (row && row !== fallbackList && !(row && row.__discoveryId) && guard++ < 5) row = row.parentNode;
      if (row && row.__discoveryId) api.selectResult(row.__discoveryId);
    }));
  }

  var graphView = opts.graphView || null;
  var ownsGraphView = false;
  if (!graphView) {
    graphView = graphModule.createGraphView({ state: opts.state || {}, actions: actions, config: opts.config || {} });
    ownsGraphView = true;
  }
  dom.append(right, graphView.el);
  dom.append(root, left);
  dom.append(root, right);

  function resultId(doc, index) {
    return String((doc && (doc.id || doc.fingerprint || doc.sourceUrl)) || 'result:' + index);
  }

  function renderFallbackList(results) {
    if (!listContent || !doc) return;
    rowIds = [];
    try { while (listContent.firstChild) listContent.removeChild(listContent.firstChild); } catch (_) { /* stub */ }
    results.slice(0, 150).forEach(function (item, index) {
      var id = resultId(item, index);
      rowIds.push(id);
      var row = dom.el(doc, 'div', {
        text: String((item && (item.title || item.name)) || id),
        style: {
          padding: '7px 10px', fontSize: '12px', color: selectedResult === id ? 'var(--fde-ink, #0f172a)' : 'var(--fde-ink-2, #475569)',
          borderBottom: '1px solid var(--fde-line, rgba(128,128,128,0.14))', cursor: 'pointer',
          background: selectedResult === id ? 'var(--fde-accent-soft, rgba(99,102,241,0.14))' : 'transparent'
        }
      });
      row.__discoveryId = id;
      dom.append(listContent, row);
    });
    if (!results.length) dom.append(listContent, dom.el(doc, 'div', { text: 'No linked results for this selection.', style: { padding: '10px', fontSize: '12px', color: 'var(--fde-ink-3, #64748b)' } }));
  }

  function neighborIds(id) {
    var found = Object.create(null);
    if (!id || !graph.edges) return found;
    graph.edges.forEach(function (edge) {
      if (edge.source === id) found[edge.target] = true;
      if (edge.target === id) found[edge.source] = true;
    });
    return found;
  }

  function selectResult(id) {
    if (destroyed) return api;
    selectedResult = id;
    if (standardView && typeof standardView.selectResult === 'function') dom.safeCall(standardView.selectResult, id);
    if (graphView && typeof graphView.selectNode === 'function') dom.safeCall(graphView.selectNode, id);
    var nodes = (graph.nodes || []).filter(function (node) {
      return node.id === id || (node.raw && (node.raw.documentId === id || node.raw.id === id)) ||
        (node.props && (node.props.documentId === id || node.props.fingerprint === id));
    });
    if (nodes.length && graphView && typeof graphView.focusNode === 'function') dom.safeCall(graphView.focusNode, nodes[0].id);
    renderFallbackList(allResults);
    invoke('selectResult', 'hybrid:result:select', { id: id });
    return api;
  }

  function selectNode(id) {
    if (destroyed) return api;
    var node = (graph.nodes || []).find(function (n) { return n.id === id; });
    if (graphView && typeof graphView.selectNode === 'function') dom.safeCall(graphView.selectNode, id);
    if (!node) return api;
    var neighbours = neighborIds(id);
    var candidateIds = Object.create(null);
    candidateIds[id] = true;
    Object.keys(neighbours).forEach(function (nid) { candidateIds[nid] = true; });
    var raw = node.raw || {};
    var docId = (node.props && (node.props.documentId || node.props.fingerprint)) || raw.id || raw.fingerprint || null;
    if (docId) candidateIds[docId] = true;

    var filtered = allResults.filter(function (item, index) {
      var rid = resultId(item, index);
      if (candidateIds[rid] || (docId && rid === docId)) return true;
      var rawItem = item && item.raw ? item.raw : item;
      if (rawItem && candidateIds[String(rawItem.id)]) return true;
      return false;
    });
    // Only narrow the list when metadata actually links nodes to results.
    var effective = filtered.length ? filtered : allResults;
    if (standardView && typeof standardView.update === 'function') dom.safeCall(standardView.update, effective);
    else renderFallbackList(effective);
    invoke('selectNode', 'hybrid:node:select', { id: id, filtered: filtered.length, total: allResults.length, results: effective });
    return api;
  }

  if (graphView && typeof graphView.on === 'function') {
    disposers.push(graphView.on('select', function (payload) {
      if (!payload || !payload.id) return;
      var matches = allResults.filter(function (item, index) {
        return resultId(item, index) === payload.id ||
          (item && (item.id === payload.id || item.fingerprint === payload.id));
      });
      if (matches.length) selectResult(payload.id);
    }));
  }
  if (standardView && typeof standardView.on === 'function') {
    disposers.push(standardView.on('select', function (payload) { if (payload && payload.id) selectResult(payload.id); }));
  }

  function update(results, nextGraph) {
    if (destroyed) return api;
    allResults = Array.isArray(results) ? results.slice() : [];
    graph = nextGraph && Array.isArray(nextGraph.nodes) ? nextGraph : { nodes: [], edges: [] };
    if (standardView && typeof standardView.update === 'function') dom.safeCall(standardView.update, allResults);
    else renderFallbackList(allResults);
    if (graphView && typeof graphView.update === 'function') dom.safeCall(graphView.update, graph);
    return api;
  }

  function setMode(mode) {
    if (destroyed) return api;
    var activeMode = mode === 'graph' || mode === 'hybrid' ? mode : 'standard';
    if (activeMode === 'graph') {
      dom.setStyle(left, { display: 'none' });
      dom.setStyle(right, { display: '', flex: '1 1 100%' });
      if (graphView && graphView.el && graphView.el.style) graphView.el.style.display = '';
    } else if (activeMode === 'hybrid') {
      dom.setStyle(left, { display: '', flex: '1 1 42%' });
      dom.setStyle(right, { display: '', flex: '1 1 58%' });
      if (graphView && graphView.el && graphView.el.style) graphView.el.style.display = '';
    } else {
      dom.setStyle(left, { display: '', flex: '1 1 100%' });
      dom.setStyle(right, { display: 'none' });
    }
    return api;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    disposers.forEach(function (fn) { dom.safeCall(fn); });
    if (ownsGraphView && graphView && typeof graphView.destroy === 'function') dom.safeCall(graphView.destroy);
    dom.remove(root);
  }

  var api = {
    el: root,
    update: update,
    setMode: setMode,
    destroy: destroy,
    selectResult: selectResult,
    selectNode: selectNode,
    getState: function () { return { selectedResult: selectedResult, results: allResults.length, nodes: (graph.nodes || []).length }; }
  };
  if (opts.state && Array.isArray(opts.state.results)) update(opts.state.results, opts.state.graph || graph);
  return api;
}

module.exports = { createHybridView: createHybridView };
