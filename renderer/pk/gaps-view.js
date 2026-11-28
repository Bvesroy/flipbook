(function () {
  'use strict';

  var PK = window.PK;
  if (!PK) return;

  PK.Views = PK.Views || {};

  var CAVEAT = 'This is not evidence you lack the knowledge';

  var state = { host: null, items: [], mode: 'all' };

  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function pick(obj) {
    var keys = Array.prototype.slice.call(arguments, 1);
    for (var i = 0; i < keys.length; i += 1) {
      if (!obj) break;
      var v = obj[keys[i]];
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return null;
  }

  function list(value) {
    if (value === undefined || value === null) return [];
    return Array.isArray(value) ? value : [value];
  }

  function extract(res) {
    if (Array.isArray(res)) return res;
    if (!res || typeof res !== 'object') return [];
    var v = pick(res, 'items', 'gaps', 'results', 'data', 'result');
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      var nested = pick(v, 'items', 'gaps', 'results');
      if (Array.isArray(nested)) return nested;
    }
    return [];
  }

  function api() { return PK.api || {}; }

  function call(method, args) {
    if (typeof method !== 'function') return Promise.resolve(null);
    try {
      return Promise.resolve(method(args || {}));
    } catch (err) {
      return Promise.reject(err);
    }
  }

  function refLabel(ref) {
    if (ref === undefined || ref === null) return '';
    if (typeof ref === 'string' || typeof ref === 'number') return String(ref);
    var label = pick(ref, 'title', 'label', 'name', 'source', 'sourceId', 'id');
    return label === null ? 'Source' : String(label);
  }

  function openSource(ref) {
    if (ref === undefined || ref === null) return;
    if (typeof PK.openSource === 'function') {
      try {
        PK.openSource(ref);
      } catch (err) {
        setStatus('Could not open source.', true);
      }
    }
  }

  function setStatus(message, isError) {
    if (!state.host) return;
    var bar = state.host.querySelector('.pk-gaps-status');
    if (!bar) return;
    bar.textContent = message || '';
    bar.setAttribute('data-error', isError ? 'true' : 'false');
  }

  function section(title) {
    var wrap = node('section', 'pk-gap-section');
    wrap.appendChild(node('h4', 'pk-gap-section-title', title));
    return wrap;
  }

  function recs(item) {
    return list(pick(item, 'recommendedBooks', 'recommendedPapers', 'recommended', 'recommendedRefs', 'references', 'resources'));
  }

  function badge(kind) {
    var isLibrary = String(kind || '') === 'library-gap';
    var label = isLibrary
      ? 'No matching document in this library'
      : 'Concept referenced but not studied';
    var b = node('span', 'pk-gap-badge pk-gap-badge--' + (isLibrary ? 'library' : 'knowledge'), label);
    b.setAttribute('data-kind', String(kind || ''));
    return b;
  }

  function priorityText(priority) {
    if (priority === null || priority === undefined) return '';
    if (typeof priority === 'object') {
      var level = pick(priority, 'level', 'label', 'rank', 'value');
      var score = pick(priority, 'score', 'rating');
      var why = pick(priority, 'rationale', 'reason', 'note');
      var out = level === null && score === null
        ? 'Priority recorded'
        : String(level === null ? 'Priority' : level) + (score === null ? '' : ' (' + score + ')');
      if (why !== null) out += ' — ' + String(why);
      return out;
    }
    return String(priority);
  }

  function refButton(ref) {
    var btn = node('button', 'pk-gap-ref', refLabel(ref));
    btn.type = 'button';
    btn.setAttribute('data-source', typeof ref === 'object' && ref
      ? String(pick(ref, 'id', 'sourceId', 'key') || refLabel(ref))
      : String(ref));
    btn.addEventListener('click', function () { openSource(ref); });
    return btn;
  }

  function gapCard(item) {
    var card = node('article', 'pk-gap-card');
    var kind = pick(item, 'kind', 'type');
    card.setAttribute('data-kind', kind === null ? '' : String(kind));

    var head = node('div', 'pk-gap-head');
    head.appendChild(node('h3', 'pk-gap-subject', pick(item, 'subject', 'title', 'topic', 'name') || 'Untitled gap'));
    head.appendChild(badge(kind));
    card.appendChild(head);

    var reason = pick(item, 'reason', 'description', 'why', 'explanation', 'note');
    if (reason !== null) card.appendChild(node('p', 'pk-gap-reason', reason));

    card.appendChild(node('p', 'pk-gap-caveat', CAVEAT));

    var verbatim = pick(item, 'caveat');
    if (verbatim !== null) {
      var cv = node('p', 'pk-gap-caveat-verbatim', verbatim);
      cv.setAttribute('data-role', 'caveat');
      card.appendChild(cv);
    }

    var topics = list(pick(item, 'suggestedNextTopics', 'nextTopics', 'suggestedTopics', 'suggestions'));
    if (topics.length) {
      var tSec = section('Suggested next topics');
      var ul = node('ul', 'pk-gap-list');
      topics.forEach(function (t) { ul.appendChild(node('li', null, refLabel(t))); });
      tSec.appendChild(ul);
      card.appendChild(tSec);
    }

    var recommended = recs(item);
    if (recommended.length) {
      var rSec = section('Recommended books & papers');
      var rList = node('div', 'pk-gap-refs');
      recommended.forEach(function (ref) { rList.appendChild(refButton(ref)); });
      rSec.appendChild(rList);
      card.appendChild(rSec);
    }

    var priority = pick(item, 'explorationPriority', 'priority');
    if (priority !== null) {
      var p = node('p', 'pk-gap-priority', 'Exploration priority: ' + priorityText(priority));
      p.setAttribute('data-role', 'priority');
      card.appendChild(p);
    }

    return card;
  }

  function endpoint(item) {
    var from = pick(item, 'from', 'fromSubject', 'source');
    var to = pick(item, 'to', 'toSubject', 'target');
    if (from === null && to === null) return null;
    return { from: from === null ? '' : String(from), to: to === null ? '' : String(to) };
  }

  function hasGraphData(items) {
    return items.some(function (item) {
      var e = endpoint(item);
      return !!e && !!e.from && !!e.to;
    });
  }

  function renderGraph(host, items) {
    var holder = node('div', 'pk-gaps-graph');
    host.appendChild(holder);

    var nodes = [];
    var links = [];
    var seen = Object.create(null);
    items.forEach(function (item) {
      var e = endpoint(item);
      if (!e || !e.from || !e.to) return;
      [e.from, e.to].forEach(function (name) {
        if (!seen[name]) {
          seen[name] = true;
          nodes.push({ id: name, label: name });
        }
      });
      links.push({
        from: e.from,
        to: e.to,
        label: String(pick(item, 'kind', 'type') || 'gap'),
        item: item
      });
    });

    try {
      var result = PK.graph2d(holder, { nodes: nodes, links: links, edges: links });
      if (result && typeof result.appendChild === 'function' && result !== holder && !result.parentNode) {
        holder.appendChild(result);
      }
      if (holder.childNodes.length) return;
    } catch (err) {
      // fall through to the grouped list
    }

    if (holder.parentNode) holder.parentNode.removeChild(holder);
    renderGrouped(host, items);
  }

  function renderGrouped(host, items) {
    var groups = [
      { key: 'library-gap', title: 'Library gaps', list: [] },
      { key: 'knowledge-gap', title: 'Knowledge gaps', list: [] },
      { key: 'other', title: 'Other gaps', list: [] }
    ];
    items.forEach(function (item) {
      var kind = String(pick(item, 'kind', 'type') || 'other');
      var target = groups.filter(function (g) { return g.key === kind; })[0] || groups[2];
      target.list.push(item);
    });
    groups.forEach(function (g) {
      if (!g.list.length) return;
      var wrap = node('section', 'pk-gaps-group');
      wrap.setAttribute('data-group', g.key);
      wrap.appendChild(node('h2', 'pk-gaps-group-title', g.title + ' (' + g.list.length + ')'));
      g.list.forEach(function (item) { wrap.appendChild(gapCard(item)); });
      host.appendChild(wrap);
    });
  }

  function recommendationsSection(items) {
    var enriched = items.filter(function (item) { return recs(item).length > 0; });
    if (!enriched.length) return null;
    var wrap = node('section', 'pk-gaps-recommendations');
    wrap.appendChild(node('h2', 'pk-gaps-recommendations-title', 'Recommendations'));
    enriched.forEach(function (item) {
      var row = node('div', 'pk-gaps-recommendation');
      row.appendChild(node('h3', null, String(pick(item, 'subject', 'title', 'topic', 'name') || 'Untitled gap')));
      recs(item).forEach(function (ref) { row.appendChild(refButton(ref)); });
      wrap.appendChild(row);
    });
    return wrap;
  }

  function render(items) {
    if (!state.host) return;
    state.items = items || [];
    var host = state.host;
    while (host.firstChild) host.removeChild(host.firstChild);

    var toolbar = node('div', 'pk-gaps-toolbar');
    var prereq = node('button', 'pk-btn pk-gaps-prereq', 'Prerequisites');
    prereq.type = 'button';
    prereq.addEventListener('click', loadPrerequisites);

    var refresh = node('button', 'pk-btn pk-gaps-refresh', 'Refresh');
    refresh.type = 'button';
    refresh.addEventListener('click', function () {
      setStatus('Refreshing gaps…');
      call(api().gapsRefresh, {}).then(load, fail);
    });

    var all = node('button', 'pk-btn pk-gaps-all', 'All gaps');
    all.type = 'button';
    all.addEventListener('click', load);

    toolbar.appendChild(prereq);
    toolbar.appendChild(refresh);
    toolbar.appendChild(all);
    toolbar.appendChild(node('span', 'pk-gaps-status', ''));
    host.appendChild(toolbar);

    if (!state.items.length) {
      host.appendChild(node('p', 'pk-gaps-empty', 'No gaps to display.'));
      return;
    }

    if (hasGraphData(state.items) && typeof PK.graph2d === 'function') renderGraph(host, state.items);
    else renderGrouped(host, state.items);

    var recSection = recommendationsSection(state.items);
    if (recSection) host.appendChild(recSection);
  }

  function fail(err) {
    setStatus('Unable to load gaps' + (err && err.message ? ': ' + err.message : '') + '.', true);
  }

  function load() {
    state.mode = 'all';
    setStatus('Loading gaps…');
    return call(api().gapsList, {}).then(function (res) {
      var items = extract(res);
      render(items);
      setStatus(items.length + ' gap' + (items.length === 1 ? '' : 's') + ' loaded.');
      return items;
    }, fail);
  }

  function loadPrerequisites() {
    setStatus('Refreshing prerequisite gaps…');
    return call(api().gapsRefresh, {}).then(function () {
      return call(api().gapsList, { kind: 'prerequisite' });
    }).then(function (res) {
      var items = extract(res);
      if (!items.length) return load();
      state.mode = 'prerequisite';
      render(items);
      setStatus(items.length + ' prerequisite gap' + (items.length === 1 ? '' : 's') + ' loaded.');
      return items;
    }, fail);
  }

  PK.Views.gaps = {
    mount: function (host) {
      state.host = host && typeof host.appendChild === 'function' ? host : document.body;
      render([]);
      return load();
    },
    destroy: function () {
      if (state.host) {
        while (state.host.firstChild) state.host.removeChild(state.host.firstChild);
      }
      state.host = null;
      state.items = [];
      state.mode = 'all';
    },
    refresh: function () { return load(); }
  };
})();
