/* pk/graph-view.js — graph explorer view. Classic script, registers window.PK.Views.graph. */
(function () {
  'use strict';

  var PK = window.PK;
  if (!PK || !PK.api) return;

  // ---------------------------------------------------------------------------
  // Local constants
  // ---------------------------------------------------------------------------
  var RELATIONSHIP_KINDS = [
    'explains',
    'depends-on',
    'contradicts',
    'extends',
    'cites',
    'applies-to',
    'similar-to',
    'derived-from',
    'discovered-through',
    'related-to'
  ];
  var SNAPSHOT_LIMIT = 600;
  var SEARCH_LIMIT = 40;
  var HISTORY_LIMIT = 20;

  // ---------------------------------------------------------------------------
  // Module state
  // ---------------------------------------------------------------------------
  var S = {
    root: null,
    host: null,
    graph: null,
    inspector: null,
    searchDrop: null,
    historyBody: null,
    scope: 'local',
    depth: 2,
    layout: 'cluster',
    focusId: null,
    listeners: []
  };

  // ---------------------------------------------------------------------------
  // DOM / listener helpers
  // ---------------------------------------------------------------------------
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function on(target, type, fn) {
    if (!target || typeof target.addEventListener !== 'function') return fn;
    target.addEventListener(type, fn);
    S.listeners.push([target, type, fn]);
    return fn;
  }

  function dropListeners() {
    for (var i = 0; i < S.listeners.length; i++) {
      var l = S.listeners[i];
      if (l[0] && typeof l[0].removeEventListener === 'function') {
        l[0].removeEventListener(l[1], l[2]);
      }
    }
    S.listeners.length = 0;
  }

  function valOf(v, fallback) {
    return v === undefined || v === null || v === '' ? fallback : v;
  }

  function labelOf(node) {
    if (!node) return '';
    return String(valOf(node.label, valOf(node.title, valOf(node.name, valOf(node.id, '')))));
  }

  function kindOf(node) {
    if (!node) return '';
    return String(valOf(node.kind, valOf(node.type, '')));
  }

  // Best-effort extraction of a book/source id from a node without mutating it.
  function extractBookId(node) {
    if (!node) return null;
    var candidates = [
      node.bookId,
      node.book_id,
      node.sourceId,
      node.source_id,
      node.source,
      node.originId,
      node.origin_id,
      node.docId,
      node.doc_id,
      node.documentId,
      node.ref
    ];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (typeof c === 'string' && c) return c.replace(/^book[:#\/]/, '');
      if (typeof c === 'number') return String(c);
      if (c && typeof c === 'object') {
        var b = valOf(c.bookId, valOf(c.id, null));
        if (b !== null) return String(b).replace(/^book[:#\/]/, '');
      }
    }
    if (typeof node.id === 'string') {
      var m = node.id.match(/^book[:#\/](.+)$/);
      if (m) return m[1];
    }
    return null;
  }

  function peerOf(edge, id) {
    if (!edge) return '';
    var a = valOf(edge.from, valOf(edge.source, valOf(edge.src, null)));
    var b = valOf(edge.to, valOf(edge.target, valOf(edge.dst, null)));
    var peerId = String(a) === String(id) ? b : a;
    var peer = (edge.peers && typeof edge.peers === 'object')
      ? (edge.peers[String(peerId)] || null)
      : null;
    return labelOf(peer || { id: peerId });
  }

  function verdictText(verdict) {
    return String(verdict) === 'inferred' ? 'Inferred — not verified' : 'Asserted';
  }

  function isInference(edge) {
    if (!edge) return false;
    if (String(valOf(edge.verdict, '')).toLowerCase() === 'inferred') return true;
    return String(valOf(edge.origin, '')).toLowerCase() === 'inferred';
  }

  function edgeIdOf(edge) {
    if (!edge) return null;
    return valOf(edge.edgeId, valOf(edge.edge_id, valOf(edge.id, null)));
  }

  // ---------------------------------------------------------------------------
  // API wrappers — tolerate missing methods
  // ---------------------------------------------------------------------------
  function call(name, params) {
    var api = PK.api;
    if (!api || typeof api[name] !== 'function') return Promise.resolve(null);
    try {
      var r = api[name](params);
      return (r && typeof r.then === 'function') ? r : Promise.resolve(r);
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function bodyOf(res) {
    if (!res) return {};
    if (res.body && typeof res.body === 'object') return res.body;
    return res;
  }

  function graphMethod(name) {
    var g = S.graph;
    return (g && typeof g[name] === 'function') ? g[name].bind(g) : null;
  }

  // ---------------------------------------------------------------------------
  // Build the toolbar + hosts
  // ---------------------------------------------------------------------------
  function buildShell(root) {
    clear(root);
    root.classList.add('pk-view', 'pk-graph-view');

    var toolbar = el('div', 'pk-graph-toolbar');

    // Search
    var searchWrap = el('div', 'pk-graph-search');
    var search = el('input', 'pk-graph-search-input');
    search.type = 'search';
    search.placeholder = 'Search nodes…';
    search.setAttribute('aria-label', 'Search graph nodes');
    var drop = el('div', 'pk-graph-search-results');
    drop.hidden = true;
    S.searchDrop = drop;
    searchWrap.appendChild(search);
    searchWrap.appendChild(drop);
    toolbar.appendChild(searchWrap);

    // Scope
    var scopeWrap = el('label', 'pk-graph-field');
    scopeWrap.appendChild(el('span', 'pk-graph-label', 'Scope'));
    var scope = el('select', 'pk-graph-scope');
    ['local', 'global'].forEach(function (v) {
      var o = el('option', null, v);
      o.value = v;
      scope.appendChild(o);
    });
    scope.value = S.scope;
    scopeWrap.appendChild(scope);
    toolbar.appendChild(scopeWrap);

    // Depth
    var depthWrap = el('label', 'pk-graph-field');
    depthWrap.appendChild(el('span', 'pk-graph-label', 'Depth'));
    var depth = el('select', 'pk-graph-depth');
    [1, 2, 3, 4].forEach(function (v) {
      var o = el('option', null, String(v));
      o.value = String(v);
      depth.appendChild(o);
    });
    depth.value = String(S.depth);
    depthWrap.appendChild(depth);
    toolbar.appendChild(depthWrap);

    // Relationship kinds
    var kinds = el('fieldset', 'pk-graph-kinds');
    kinds.appendChild(el('legend', null, 'Relationships'));
    RELATIONSHIP_KINDS.forEach(function (k) {
      var lab = el('label', 'pk-graph-kind');
      var cb = el('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.value = k;
      lab.appendChild(cb);
      lab.appendChild(el('span', null, k));
      kinds.appendChild(lab);
    });
    toolbar.appendChild(kinds);

    // Layout buttons
    var layouts = el('div', 'pk-graph-layouts');
    ['cluster', 'ring', 'force'].forEach(function (name) {
      var b = el('button', 'pk-graph-layout' + (name === S.layout ? ' is-active' : ''), name);
      b.type = 'button';
      b.dataset.layout = name;
      layouts.appendChild(b);
    });
    toolbar.appendChild(layouts);

    var refreshBtn = el('button', 'pk-graph-refresh', 'Refresh');
    refreshBtn.type = 'button';
    toolbar.appendChild(refreshBtn);

    root.appendChild(toolbar);

    // Info strip
    var info = el('div', 'pk-graph-info');
    var stats = el('div', 'pk-graph-stats');
    var truncated = el('div', 'pk-graph-truncated');
    truncated.hidden = true;
    var caveat = el('div', 'pk-graph-caveat');
    info.appendChild(stats);
    info.appendChild(truncated);
    info.appendChild(caveat);
    root.appendChild(info);

    // Body: canvas host + inspector
    var body = el('div', 'pk-graph-body');
    var host = el('div', 'pk-graph-host');
    var inspector = el('aside', 'pk-inspector');
    inspector.hidden = true;
    body.appendChild(host);
    body.appendChild(inspector);
    root.appendChild(body);

    S.host = host;
    S.inspector = inspector;
    S.statsEl = stats;
    S.truncatedEl = truncated;
    S.caveatEl = caveat;

    // ---- listeners ----
    on(search, 'input', function () {
      var q = search.value.trim();
      if (!q) { drop.hidden = true; clear(drop); return; }
      call('graphSearch', { query: q, limit: SEARCH_LIMIT }).then(function (res) {
        var b = bodyOf(res);
        var nodes = Array.isArray(b.nodes) ? b.nodes : (Array.isArray(b.results) ? b.results : []);
        clear(drop);
        if (!nodes.length) { drop.hidden = true; return; }
        nodes.forEach(function (n) {
          var item = el('button', 'pk-graph-search-item', labelOf(n));
          item.type = 'button';
          var k = kindOf(n);
          if (k) item.appendChild(el('span', 'pk-graph-search-kind', k));
          on(item, 'click', function () {
            var id = n && n.id !== undefined ? n.id : labelOf(n);
            var focus = graphMethod('focus');
            if (focus) { try { focus(id); } catch (e) {} }
            inspect(id);
            drop.hidden = true;
            search.value = '';
          });
          drop.appendChild(item);
        });
        drop.hidden = false;
      });
    });

    on(scope, 'change', function () { S.scope = scope.value; refresh(); });
    on(depth, 'change', function () { S.depth = parseInt(depth.value, 10) || 2; });

    Array.prototype.forEach.call(layouts.querySelectorAll('button'), function (b) {
      on(b, 'click', function () {
        S.layout = b.dataset.layout;
        Array.prototype.forEach.call(layouts.querySelectorAll('button'), function (x) {
          x.classList.toggle('is-active', x === b);
        });
        var setLayout = graphMethod('setLayout') || graphMethod('layout');
        if (setLayout) { try { setLayout(S.layout); } catch (e) {} }
      });
    });

    on(refreshBtn, 'click', function () { refresh(); });

    buildLinkForm(root);
    buildHistory(root);
  }

  // ---------------------------------------------------------------------------
  // Link / suggest form
  // ---------------------------------------------------------------------------
  function buildLinkForm(root) {
    var box = el('section', 'pk-graph-link');
    box.appendChild(el('h3', null, 'Link / suggest'));

    var modeWrap = el('label', 'pk-graph-field');
    var mode = el('select', 'pk-link-mode');
    var mo = el('option', null, 'Link (asserted)'); mo.value = 'link'; mode.appendChild(mo);
    var so = el('option', null, 'Suggest (AI)'); so.value = 'suggest'; mode.appendChild(so);
    modeWrap.appendChild(mode);
    box.appendChild(modeWrap);

    var notice = el('div', 'pk-link-notice');
    notice.hidden = true;
    notice.textContent = 'AI suggestion — unverified';
    box.appendChild(notice);

    var from = el('input', 'pk-link-from'); from.placeholder = 'From id'; from.setAttribute('aria-label', 'From id');
    var to = el('input', 'pk-link-to'); to.placeholder = 'To id'; to.setAttribute('aria-label', 'To id');
    box.appendChild(from); box.appendChild(to);

    var kind = el('select', 'pk-link-kind');
    RELATIONSHIP_KINDS.forEach(function (k) {
      var o = el('option', null, k); o.value = k; kind.appendChild(o);
    });
    box.appendChild(kind);

    var evidence = el('textarea', 'pk-link-evidence');
    evidence.placeholder = 'Evidence'; evidence.rows = 2;
    evidence.setAttribute('aria-label', 'Evidence');
    box.appendChild(evidence);

    var confidence = el('input', 'pk-link-confidence');
    confidence.type = 'number'; confidence.min = '0'; confidence.max = '1'; confidence.step = '0.01';
    confidence.value = '0.5'; confidence.placeholder = 'Confidence';
    confidence.setAttribute('aria-label', 'Confidence');
    box.appendChild(confidence);

    var submit = el('button', 'pk-link-submit', 'Submit');
    submit.type = 'button';
    box.appendChild(submit);

    var status = el('div', 'pk-link-status');
    box.appendChild(status);

    on(mode, 'change', function () {
      notice.hidden = mode.value !== 'suggest';
    });
    on(submit, 'click', function () {
      var params = {
        from: from.value.trim(),
        to: to.value.trim(),
        kind: kind.value,
        evidence: evidence.value.trim(),
        confidence: parseFloat(confidence.value)
      };
      if (isNaN(params.confidence)) params.confidence = 0.5;
      var name = mode.value === 'suggest' ? 'graphSuggest' : 'graphLink';
      status.textContent = 'Submitting…';
      call(name, params).then(function () {
        status.textContent = mode.value === 'suggest' ? 'Suggestion recorded — unverified.' : 'Link recorded.';
        refresh();
      });
    });

    root.appendChild(box);
  }

  // ---------------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------------
  function buildHistory(root) {
    var wrap = el('section', 'pk-graph-history');
    var head = el('button', 'pk-graph-history-head', 'Graph history');
    head.type = 'button';
    head.setAttribute('aria-expanded', 'false');
    var body = el('div', 'pk-graph-history-body');
    body.hidden = true;
    S.historyBody = body;
    on(head, 'click', function () {
      body.hidden = !body.hidden;
      head.setAttribute('aria-expanded', String(!body.hidden));
    });
    wrap.appendChild(head);
    wrap.appendChild(body);
    root.appendChild(wrap);
  }

  function renderHistory() {
    if (!S.historyBody) return;
    clear(S.historyBody);
    call('graphHistory', { limit: HISTORY_LIMIT }).then(function (res) {
      var b = bodyOf(res);
      var rows = Array.isArray(b) ? b : (Array.isArray(b.history) ? b.history : (Array.isArray(b.entries) ? b.entries : []));
      if (!rows.length) { S.historyBody.appendChild(el('div', 'pk-history-empty', 'No history.')); return; }
      rows.forEach(function (r) {
        var row = el('div', 'pk-history-row');
        row.appendChild(el('span', 'pk-history-actor', valOf(r.actor, '?')));
        row.appendChild(el('span', 'pk-history-origin', valOf(r.origin, '')));
        row.appendChild(el('span', 'pk-history-detail', valOf(r.detail, '')));
        S.historyBody.appendChild(row);
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Snapshot rendering
  // ---------------------------------------------------------------------------
  function renderInfo(body) {
    var stats = body.stats;
    if (S.statsEl) {
      clear(S.statsEl);
      if (stats && typeof stats === 'object') {
        Object.keys(stats).forEach(function (k) {
          S.statsEl.appendChild(el('span', 'pk-stat', k + ': ' + stats[k]));
        });
      } else if (stats !== undefined) {
        S.statsEl.textContent = String(stats);
      }
    }
    if (S.truncatedEl) {
      if (body.truncated) {
        S.truncatedEl.textContent = 'Results truncated — graph limited to ' + SNAPSHOT_LIMIT + ' nodes.';
        S.truncatedEl.hidden = false;
      } else {
        S.truncatedEl.hidden = true;
      }
    }
    if (S.caveatEl) {
      var text = valOf(body.caveat, null);
      var caveats = body.caveats;
      if (text === null && caveats && typeof caveats === 'object') text = caveats.graph;
      if (text) {
        S.caveatEl.textContent = String(text);
        S.caveatEl.hidden = false;
      } else {
        S.caveatEl.hidden = true;
      }
    }
  }

  function renderGraph(body) {
    var nodes = Array.isArray(body.nodes) ? body.nodes : [];
    var edges = Array.isArray(body.edges) ? body.edges : [];

    if (graphMethod('destroy')) { try { S.graph.destroy(); } catch (e) {} S.graph = null; }

    if (typeof PK.graph2d !== 'object' || typeof PK.graph2d.mount !== 'function') return;

    S.graph = PK.graph2d.mount(S.host, {
      nodes: nodes,
      edges: edges,
      onSelect: function (id) { inspect(id); }
    });

    var setLayout = graphMethod('setLayout') || graphMethod('layout');
    if (setLayout) { try { setLayout(S.layout); } catch (e) {} }

    if (S.focusId !== null) {
      var focus = graphMethod('focus');
      if (focus) { try { focus(S.focusId); } catch (e) {} }
    }
  }

  function fetchSnapshot() {
    return call('graphSnapshot', { scope: S.scope, mode: 'graph', limit: SNAPSHOT_LIMIT })
      .then(function (res) {
        var body = bodyOf(res);
        renderInfo(body);
        renderGraph(body);
        renderHistory();
      });
  }

  // ---------------------------------------------------------------------------
  // Inspector
  // ---------------------------------------------------------------------------
  function edgeActionBar(edge) {
    var bar = el('div', 'pk-edge-actions');
    var eid = edgeIdOf(edge);
    if (isInference(edge)) {
      if (eid !== null && typeof PK.api.graphConfirm === 'function') {
        var confirm = el('button', 'pk-edge-confirm', 'Confirm');
        confirm.type = 'button';
        on(confirm, 'click', function () {
          call('graphConfirm', { edgeId: eid }).then(function () { inspect(currentInspectId()); refresh(); });
        });
        bar.appendChild(confirm);
      }
      if (eid !== null && typeof PK.api.graphUnlink === 'function') {
        var unlink = el('button', 'pk-edge-unlink', 'Unlink');
        unlink.type = 'button';
        on(unlink, 'click', function () {
          call('graphUnlink', { edgeId: eid }).then(function () { inspect(currentInspectId()); refresh(); });
        });
        bar.appendChild(unlink);
      }
    }
    return bar;
  }

  var lastInspectId = null;
  function currentInspectId() { return lastInspectId; }

  function inspect(id) {
    lastInspectId = id;
    S.focusId = id;
    if (!S.inspector) return;
    S.inspector.hidden = false;
    clear(S.inspector);
    S.inspector.appendChild(el('h3', 'pk-inspector-title', 'Inspecting'));
    S.inspector.appendChild(el('div', 'pk-inspector-loading', 'Loading…'));

    call('graphInspect', { id: id }).then(function (res) {
      var b = bodyOf(res);
      var node = b.node || (b.id !== undefined ? b : null);
      clear(S.inspector);

      var head = el('div', 'pk-inspector-head');
      head.appendChild(el('span', 'pk-inspector-label', labelOf(node || b) || String(id)));
      var k = kindOf(node || b);
      if (k) head.appendChild(el('span', 'pk-inspector-kind', k));
      S.inspector.appendChild(head);

      var bookId = extractBookId(node || b);
      if (bookId && typeof PK.openSource === 'function') {
        var open = el('button', 'pk-open-source', 'Open source');
        open.type = 'button';
        on(open, 'click', function () {
          try { PK.openSource({ view: 'book', id: bookId }); } catch (e) {}
        });
        S.inspector.appendChild(open);
      }

      var expand = el('button', 'pk-expand-neighbourhood', 'Expand neighbourhood');
      expand.type = 'button';
      on(expand, 'click', function () {
        call('graphExpand', { id: id, depth: S.depth }).then(function (exp) {
          var eb = bodyOf(exp);
          var nodes = Array.isArray(eb.nodes) ? eb.nodes : [];
          var edges = Array.isArray(eb.edges) ? eb.edges : [];
          var addNodes = graphMethod('addNodes');
          var addEdges = graphMethod('addEdges');
          if (addNodes && nodes.length) { try { addNodes(nodes); } catch (e) {} }
          if (addEdges && edges.length) { try { addEdges(edges); } catch (e) {} }
        });
      });
      S.inspector.appendChild(expand);

      var edges = Array.isArray(b.edges) ? b.edges
        : (Array.isArray(b.incidents) ? b.incidents
        : (Array.isArray(b.incidentEdges) ? b.incidentEdges : []));

      var list = el('div', 'pk-inspector-edges');
      edges.forEach(function (edge) {
        var row = el('div', 'pk-inspector-edge');
        row.appendChild(el('span', 'pk-edge-kind', valOf(edge.kind, '')));
        row.appendChild(el('span', 'pk-edge-peer', peerOf(edge, id)));
        row.appendChild(el('span', 'pk-edge-origin', valOf(edge.origin, '')));
        row.appendChild(el('span', 'pk-edge-verdict', verdictText(edge.verdict)));
        row.appendChild(el('span', 'pk-edge-evidence', valOf(edge.evidence, '')));
        row.appendChild(edgeActionBar(edge));
        list.appendChild(row);
      });
      if (!edges.length) list.appendChild(el('div', 'pk-inspector-empty', 'No incident edges.'));
      S.inspector.appendChild(list);
    });
  }

  // ---------------------------------------------------------------------------
  // Public view API
  // ---------------------------------------------------------------------------
  function mount(root, params) {
    params = params || {};
    if (params.scope) S.scope = params.scope;
    if (params.depth) S.depth = parseInt(params.depth, 10) || 2;
    if (params.layout) S.layout = params.layout;
    S.focusId = params.focusId !== undefined ? params.focusId : null;
    S.root = root;
    buildShell(root);
    return fetchSnapshot();
  }

  function refresh() {
    if (!S.root) return Promise.resolve(null);
    return fetchSnapshot();
  }

  function destroy() {
    dropListeners();
    if (graphMethod('destroy')) { try { S.graph.destroy(); } catch (e) {} }
    S.graph = null;
    if (S.root) clear(S.root);
    S.root = null;
    S.host = null;
    S.inspector = null;
    S.searchDrop = null;
    S.historyBody = null;
    S.focusId = null;
    S.statsEl = null;
    S.truncatedEl = null;
    S.caveatEl = null;
    lastInspectId = null;
  }

  if (!PK.Views) PK.Views = {};
  PK.Views.graph = { mount: mount, destroy: destroy, refresh: refresh };
})();
