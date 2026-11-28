(function () {
  'use strict';

  var PK = window.PK;
  if (!PK) return;

  PK.Views = PK.Views || {};

  var state = { host: null, items: [] };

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
    var v = pick(res, 'items', 'connections', 'results', 'data', 'result');
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      var nested = pick(v, 'items', 'connections', 'results');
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
    var bar = state.host.querySelector('.pk-conn-status');
    if (!bar) return;
    bar.textContent = message || '';
    bar.setAttribute('data-error', isError ? 'true' : 'false');
  }

  function section(title) {
    var wrap = node('section', 'pk-conn-section');
    wrap.appendChild(node('h4', 'pk-conn-section-title', title));
    return wrap;
  }

  function endpoints(item) {
    var from = pick(item, 'fromSubject', 'from', 'sourceSubject', 'source');
    var to = pick(item, 'toSubject', 'to', 'targetSubject', 'target');
    if (from === null && to === null) return null;
    return { from: from === null ? '' : String(from), to: to === null ? '' : String(to) };
  }

  function principle(item) {
    return pick(item, 'sharedPrinciple', 'principle', 'commonPrinciple');
  }

  function refs(item) {
    return list(pick(item, 'sourceReferences', 'references', 'sources', 'sourceRefs', 'evidenceRefs'));
  }

  function isEligible(item) {
    return principle(item) !== null && refs(item).length > 0;
  }

  function evidenceCount(item) {
    var v = pick(item, 'evidenceCount', 'evidence', 'supportingEvidence', 'count');
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'object' && v) {
      var n = pick(v, 'count', 'total', 'length');
      return n === null ? 0 : n;
    }
    return v === null ? 0 : v;
  }

  function verdictText(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'object') {
      var t = pick(value, 'label', 'kind', 'type', 'status', 'value');
      return t === null ? 'inferred' : String(t);
    }
    return String(value);
  }

  function verdictBadge(item) {
    var text = verdictText(pick(item, 'verdict', 'status'));
    var inferred = text !== null && /infer/i.test(text);
    var label = inferred ? 'Inferred — not verified' : (text === null ? 'Verified' : text);
    var b = node('span', 'pk-conn-verdict pk-conn-verdict--' + (inferred ? 'inferred' : 'verified'), label);
    b.setAttribute('data-verdict', inferred ? 'inferred' : 'verified');
    return b;
  }

  function refButton(ref) {
    var btn = node('button', 'pk-conn-ref', refLabel(ref));
    btn.type = 'button';
    btn.setAttribute('data-source', typeof ref === 'object' && ref
      ? String(pick(ref, 'id', 'sourceId', 'key') || refLabel(ref))
      : String(ref));
    btn.addEventListener('click', function () { openSource(ref); });
    return btn;
  }

  function projectText(project) {
    if (typeof project !== 'object' || project === null) return String(project);
    var title = pick(project, 'title', 'name', 'label');
    var detail = pick(project, 'description', 'summary', 'detail');
    if (title === null) return detail === null ? 'Suggested project' : String(detail);
    return String(title) + (detail === null ? '' : ' — ' + String(detail));
  }

  function renderExplanation(panel, res) {
    var mechanism = pick(res, 'mechanism', 'explanation', 'howItWorks', 'description');
    if (mechanism !== null) {
      var mSec = section('Mechanism');
      mSec.appendChild(node('p', null, typeof mechanism === 'object' ? refLabel(mechanism) : String(mechanism)));
      panel.appendChild(mSec);
    }

    var supporting = list(pick(res, 'supportingBooks', 'supportingResearch', 'supportingReferences', 'books', 'research', 'references'));
    if (supporting.length) {
      var sSec = section('Supporting books & research');
      supporting.forEach(function (ref) { sSec.appendChild(refButton(ref)); });
      panel.appendChild(sSec);
    }

    var apps = list(pick(res, 'practicalApplications', 'applications', 'uses'));
    if (apps.length) {
      var aSec = section('Practical applications');
      var aList = node('ul', 'pk-conn-list');
      apps.forEach(function (a) { aList.appendChild(node('li', null, refLabel(a))); });
      aSec.appendChild(aList);
      panel.appendChild(aSec);
    }

    var project = pick(res, 'suggestedProject', 'interdisciplinaryProject', 'suggestedInterdisciplinaryProject', 'project');
    if (project !== null) {
      var pSec = section('Suggested interdisciplinary project');
      pSec.appendChild(node('p', null, projectText(project)));
      panel.appendChild(pSec);
    }

    var questions = list(pick(res, 'newResearchQuestions', 'researchQuestions', 'questions'));
    if (questions.length) {
      var qSec = section('New research questions');
      var qList = node('ul', 'pk-conn-list');
      questions.forEach(function (q) { qList.appendChild(node('li', null, refLabel(q))); });
      qSec.appendChild(qList);
      panel.appendChild(qSec);
    }

    var parts = [];
    ['generated', 'provider', 'model'].forEach(function (key) {
      var v = pick(res, key, key === 'generated' ? 'isGenerated' : key);
      if (v !== null) parts.push(key + ': ' + (Array.isArray(v) ? v.join(', ') : String(v)));
    });
    if (parts.length) panel.appendChild(node('p', 'pk-conn-labels', parts.join(' · ')));

    var caveat = pick(res, 'caveat');
    if (caveat !== null) panel.appendChild(node('p', 'pk-conn-caveat', caveat));
  }

  function explainConnection(item, card) {
    var panel = card.querySelector('.pk-conn-explain-panel');
    if (!panel) return;
    if (!panel.hidden) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    while (panel.firstChild) panel.removeChild(panel.firstChild);
    panel.appendChild(node('p', 'pk-conn-explain-status', 'Loading explanation…'));

    var id = pick(item, 'id', 'connectionId', 'key');
    if (id === null) {
      panel.textContent = 'No connection id available for this item.';
      return;
    }

    call(api().connectionsExplain, { id: id }).then(function (res) {
      while (panel.firstChild) panel.removeChild(panel.firstChild);
      if (!res || typeof res !== 'object') {
        panel.appendChild(node('p', null, 'No explanation available.'));
        return;
      }
      renderExplanation(panel, res);
    }, function (err) {
      while (panel.firstChild) panel.removeChild(panel.firstChild);
      panel.appendChild(node('p', 'pk-conn-explain-error',
        'Unable to explain this connection' + (err && err.message ? ': ' + err.message : '') + '.'));
    });
  }

  function connectionCard(item) {
    var card = node('article', 'pk-conn-card');
    var e = endpoints(item);
    var title = e
      ? e.from + ' ↔ ' + e.to
      : String(pick(item, 'subject', 'title', 'name') || 'Connection');
    card.appendChild(node('h3', 'pk-conn-title', title));
    card.appendChild(verdictBadge(item));

    var p = principle(item);
    if (p !== null) card.appendChild(node('p', 'pk-conn-principle', 'Shared principle: ' + String(p)));

    card.appendChild(node('p', 'pk-conn-evidence', 'Evidence count: ' + String(evidenceCount(item))));

    var apps = list(pick(item, 'applications', 'practicalApplications', 'uses'));
    if (apps.length) {
      var aSec = section('Applications');
      var aList = node('ul', 'pk-conn-list');
      apps.forEach(function (a) { aList.appendChild(node('li', null, refLabel(a))); });
      aSec.appendChild(aList);
      card.appendChild(aSec);
    }

    var sourceRefs = refs(item);
    if (sourceRefs.length) {
      var rSec = section('Source references');
      sourceRefs.forEach(function (ref) { rSec.appendChild(refButton(ref)); });
      card.appendChild(rSec);
    }

    var caveat = pick(item, 'caveat');
    if (caveat !== null) card.appendChild(node('p', 'pk-conn-caveat', caveat));

    var explain = node('button', 'pk-conn-explain', 'Explain');
    explain.type = 'button';
    explain.addEventListener('click', function () { explainConnection(item, card); });
    card.appendChild(explain);

    var panel = node('div', 'pk-conn-explain-panel');
    panel.hidden = true;
    card.appendChild(panel);

    return card;
  }

  function renderMap(host, items) {
    if (typeof PK.graph2d !== 'function') return;
    var graphItems = items.filter(function (item) {
      var e = endpoints(item);
      return !!e && !!e.from && !!e.to;
    });
    if (!graphItems.length) return;

    var holder = node('div', 'pk-conn-map');
    host.appendChild(holder);

    var nodes = [];
    var links = [];
    var seen = Object.create(null);
    graphItems.forEach(function (item) {
      var e = endpoints(item);
      [e.from, e.to].forEach(function (name) {
        if (!seen[name]) {
          seen[name] = true;
          nodes.push({ id: name, label: name });
        }
      });
      links.push({ from: e.from, to: e.to, label: principle(item), item: item });
    });

    try {
      var result = PK.graph2d(holder, { nodes: nodes, links: links, edges: links });
      if (result && typeof result.appendChild === 'function' && result !== holder && !result.parentNode) {
        holder.appendChild(result);
      }
      if (holder.childNodes.length) return;
    } catch (err) {
      // fall back to the card view below
    }

    if (holder.parentNode) holder.parentNode.removeChild(holder);
  }

  function render(items) {
    if (!state.host) return;
    state.items = items || [];
    var host = state.host;
    while (host.firstChild) host.removeChild(host.firstChild);

    var toolbar = node('div', 'pk-conn-toolbar');
    var refresh = node('button', 'pk-btn pk-conn-refresh', 'Refresh');
    refresh.type = 'button';
    refresh.addEventListener('click', function () {
      setStatus('Refreshing connections…');
      call(api().connectionsRefresh, {}).then(load, fail);
    });
    toolbar.appendChild(refresh);
    toolbar.appendChild(node('span', 'pk-conn-status', ''));
    host.appendChild(toolbar);

    if (!state.items.length) {
      host.appendChild(node('p', 'pk-conn-empty',
        'No cross-disciplinary connections with a shared principle and source references.'));
      return;
    }

    renderMap(host, state.items);

    var details = node('section', 'pk-conn-details');
    details.appendChild(node('h2', 'pk-conn-details-title', 'Connections'));
    state.items.forEach(function (item) { details.appendChild(connectionCard(item)); });
    host.appendChild(details);
  }

  function fail(err) {
    setStatus('Unable to load connections' + (err && err.message ? ': ' + err.message : '') + '.', true);
  }

  function load() {
    setStatus('Loading connections…');
    return call(api().connectionsList, {}).then(function (res) {
      var items = extract(res).filter(isEligible);
      render(items);
      setStatus(items.length + ' connection' + (items.length === 1 ? '' : 's') + ' loaded.');
      return items;
    }, fail);
  }

  PK.Views.connections = {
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
    },
    refresh: function () { return load(); }
  };
})();
