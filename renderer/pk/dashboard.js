(function () {
  'use strict';

  var PK = window.PK;
  if (!PK) return;

  PK.Views = PK.Views || {};
  PK.h = PK.h || {};

  var IDS = [
    'graph', 'interests', 'recentConcepts', 'projects', 'ideas',
    'timeline', 'recall', 'gaps', 'connections', 'assistant'
  ];

  var LABELS = {
    graph: 'Graph',
    interests: 'Interests',
    recentConcepts: 'Recent concepts',
    projects: 'Projects',
    ideas: 'Ideas',
    timeline: 'Timeline',
    recall: 'Recall',
    gaps: 'Gaps',
    connections: 'Connections',
    assistant: 'Assistant'
  };

  var S = {
    root: null,
    section: null,
    params: null,
    tiles: null,
    request: 0,
    listeners: [],
    graph: null,
    graphCanvas: null,
    savedY: null,
    savedRootTop: null,
    savedSectionTop: null
  };

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function listen(node, type, fn) {
    node.addEventListener(type, fn);
    S.listeners.push(function () {
      node.removeEventListener(type, fn);
    });
  }

  function navigate(view) {
    if (PK && typeof PK.navigate === 'function') PK.navigate(view);
  }

  function openSource(target) {
    if (PK && typeof PK.openSource === 'function') PK.openSource(target);
  }

  function reportError(err) {
    if (PK.h && typeof PK.h.error === 'function') {
      try {
        PK.h.error(err);
      } catch (ignored) {}
    }
  }

  function destroyGraph() {
    if (!S.graph) {
      S.graph = null;
      S.graphCanvas = null;
      return;
    }
    try {
      if (PK.graph2d && typeof PK.graph2d.destroy === 'function') {
        PK.graph2d.destroy(S.graph);
      } else if (typeof S.graph.destroy === 'function') {
        S.graph.destroy();
      }
    } catch (ignored) {}
    S.graph = null;
    S.graphCanvas = null;
  }

  function clearContent() {
    destroyGraph();
    for (var i = 0; i < S.listeners.length; i++) {
      try {
        S.listeners[i]();
      } catch (ignored) {}
    }
    S.listeners.length = 0;
    if (S.section) {
      while (S.section.firstChild) S.section.removeChild(S.section.firstChild);
    }
  }

  function restoreScroll() {
    if (S.savedRootTop != null && S.root) S.root.scrollTop = S.savedRootTop;
    if (S.savedSectionTop != null && S.section) S.section.scrollTop = S.savedSectionTop;
    if (S.savedY != null) {
      var y = S.savedY;
      try {
        window.scrollTo(0, y);
      } catch (ignored) {}
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(function () {
          try {
            window.scrollTo(0, y);
          } catch (ignored) {}
        });
      }
    }
  }

  function renderLoading() {
    clearContent();
    var box = el('div', 'pk-loading', 'Loading dashboard…');
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    S.section.appendChild(box);
  }

  function renderError(err) {
    clearContent();
    var box = el('div', 'pk-error', 'Dashboard could not be loaded.');
    var message = err && err.message ? err.message : String(err || '');
    if (message) box.appendChild(el('p', 'pk-error__detail', message));
    var retry = el('button', 'pk-retry', 'Retry');
    retry.type = 'button';
    listen(retry, 'click', function () {
      load();
    });
    box.appendChild(retry);
    S.section.appendChild(box);
  }

  function renderItem(item, tile) {
    var data = item || {};
    var label = data.title || data.label || data.name || data.text || data.id || 'Open item';
    var btn = el('button', 'pk-tile__item', label);
    btn.type = 'button';
    var target = data.navigate || (tile && tile.navigate);
    listen(btn, 'click', function () {
      openSource(target);
    });
    if (data.source) {
      btn.appendChild(el('span', 'pk-tile__item-source', data.source));
    }
    return btn;
  }

  function renderGraph(tile) {
    var wrap = el('div', 'pk-tile__graph');
    var canvas = document.createElement('canvas');
    canvas.className = 'pk-tile__graph-canvas';
    canvas.width = 320;
    canvas.height = 180;
    wrap.appendChild(canvas);

    var mounted = false;
    try {
      if (PK.graph2d && typeof PK.graph2d.mount === 'function') {
        S.graph = PK.graph2d.mount(canvas, {
          nodes: tile.nodes,
          edges: tile.edges,
          interactive: true
        });
        S.graphCanvas = canvas;
        mounted = true;
      }
    } catch (ignored) {}
    if (!mounted) {
      wrap.appendChild(el('div', 'pk-tile__graph-fallback', 'Graph preview unavailable'));
    }

    var open = el('button', 'pk-tile__graph-open', 'Open full graph');
    open.type = 'button';
    listen(open, 'click', function () {
      navigate('graph');
    });
    wrap.appendChild(open);
    return wrap;
  }

  function renderTile(tile) {
    var id = tile && tile.id != null ? String(tile.id) : '';
    var article = el('article', 'pk-tile');
    if (id) article.setAttribute('data-tile', id);

    var header = el('header', 'pk-tile__header');
    header.appendChild(el('h3', 'pk-tile__title', (tile && tile.title) || LABELS[id] || id || 'Tile'));
    var viewBtn = el('button', 'pk-tile__view', 'Open');
    viewBtn.type = 'button';
    var view = (tile && tile.view) || id;
    listen(viewBtn, 'click', function () {
      navigate(view);
    });
    header.appendChild(viewBtn);
    article.appendChild(header);

    if (tile && tile.summary) {
      article.appendChild(el('p', 'pk-tile__summary', tile.summary));
    }

    if (tile && tile.unavailable) {
      article.appendChild(el('span', 'pk-tile__unavailable',
        typeof tile.unavailable === 'string' ? tile.unavailable : 'Unavailable'));
    }

    if (tile && tile.source) {
      article.appendChild(el('div', 'pk-tile__source',
        typeof tile.source === 'string' ? tile.source : ''));
    }

    var items = tile && Array.isArray(tile.items) ? tile.items.slice(0, 5) : [];
    if (items.length) {
      var list = el('div', 'pk-tile__items');
      for (var i = 0; i < items.length; i++) {
        list.appendChild(renderItem(items[i], tile));
      }
      article.appendChild(list);
    }

    if (tile && tile.kind === 'graph' && Array.isArray(tile.nodes) && Array.isArray(tile.edges)) {
      article.appendChild(renderGraph(tile));
    }

    if (tile && tile.caveat) {
      article.appendChild(el('small', 'pk-caveat', tile.caveat));
    }

    return article;
  }

  function renderTiles(tiles) {
    clearContent();

    var map = {};
    for (var i = 0; i < tiles.length; i++) {
      var t = tiles[i];
      if (t && t.id != null) map[String(t.id)] = t;
    }

    var ordered = [];
    for (var j = 0; j < IDS.length; j++) {
      var id = IDS[j];
      if (map[id]) {
        ordered.push(map[id]);
        delete map[id];
      } else {
        ordered.push({
          id: id,
          title: LABELS[id] || id,
          kind: id,
          items: [],
          unavailable: true
        });
      }
    }
    for (var key in map) {
      if (Object.prototype.hasOwnProperty.call(map, key)) ordered.push(map[key]);
    }

    var grid = el('div', 'pk-dashboard-grid');
    for (var k = 0; k < ordered.length; k++) {
      grid.appendChild(renderTile(ordered[k]));
    }
    S.section.appendChild(grid);
    S.tiles = tiles;
  }

  function load() {
    var id = ++S.request;
    renderLoading();

    var call;
    try {
      if (!PK.api || typeof PK.api.dashboard !== 'function') {
        throw new Error('PK.api.dashboard is unavailable');
      }
      call = Promise.resolve(PK.api.dashboard({}));
    } catch (err) {
      call = Promise.reject(err);
    }

    call.then(function (res) {
      if (id !== S.request) return;
      if (!res || res.ok !== true || !Array.isArray(res.tiles)) {
        var msg = res && res.ok === false
          ? (res.error || res.message || 'Dashboard unavailable')
          : 'Invalid dashboard response';
        reportError(msg);
        renderError(msg);
        restoreScroll();
        return;
      }
      renderTiles(res.tiles);
      restoreScroll();
    }, function (err) {
      if (id !== S.request) return;
      reportError(err && err.message ? err.message : String(err));
      renderError(err);
      restoreScroll();
    });
  }

  function mount(root, params) {
    if (!root) return null;
    clearContent();
    if (S.section && S.section.parentNode) {
      S.section.parentNode.removeChild(S.section);
    }

    S.root = root;
    S.params = params || null;
    S.tiles = null;
    S.savedY = null;
    S.savedRootTop = null;
    S.savedSectionTop = null;

    var section = el('section', 'pk-view pk-view--dashboard');
    section.setAttribute('data-view', 'dashboard');
    S.section = section;
    root.appendChild(section);
    load();
    return section;
  }

  function refresh() {
    if (!S.root || !S.section) return;
    S.savedY = window.pageYOffset || window.scrollY || 0;
    S.savedRootTop = S.root.scrollTop || 0;
    S.savedSectionTop = S.section.scrollTop || 0;
    load();
  }

  function destroy() {
    S.request++;
    clearContent();
    if (S.section && S.section.parentNode) {
      S.section.parentNode.removeChild(S.section);
    }
    S.root = null;
    S.section = null;
    S.params = null;
    S.tiles = null;
    S.savedY = null;
    S.savedRootTop = null;
    S.savedSectionTop = null;
  }

  PK.Views.dashboard = { mount: mount, destroy: destroy, refresh: refresh };
  PK.Dashboard = { mount: mount, refresh: refresh, destroy: destroy };
})();
