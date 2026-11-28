/* Timeline view — classic script IIFE, window.PK.Views.timeline */
(function () {
  'use strict';

  var PK = (window.PK = window.PK || {});
  PK.Views = PK.Views || {};

  var BASIS = {
    'external-discovery': 'External discovery date',
    'user-encounter': 'When you first saw it',
    'user-authored': 'When you wrote it'
  };

  var state = {
    host: null,
    root: null,
    list: null,
    caveats: null,
    point: null,
    status: null,
    quick: 'none',
    granularity: null,
    subject: null,
    project: null,
    from: null,
    to: null,
    pastPoint: null,
    quickButtons: {}
  };

  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function append(parent) {
    for (var i = 1; i < arguments.length; i++) {
      if (arguments[i]) parent.appendChild(arguments[i]);
    }
    return parent;
  }

  function btn(text, cls, onClick) {
    var b = mk('button', cls || 'pk-btn', text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  function field(labelText, control) {
    var wrap = mk('label', 'pk-field');
    wrap.appendChild(mk('span', 'pk-field-label', labelText));
    wrap.appendChild(control);
    return wrap;
  }

  function select(options, value) {
    var s = mk('select', 'pk-select');
    for (var i = 0; i < options.length; i++) {
      var o = options[i];
      var val = typeof o === 'string' ? o : o.value;
      var lab = typeof o === 'string' ? o : (o.label || o.value);
      var opt = mk('option', null, lab);
      opt.value = val;
      if (String(val) === String(value)) opt.selected = true;
      s.appendChild(opt);
    }
    return s;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function textOf(obj, keys) {
    if (!obj || typeof obj !== 'object') return '';
    for (var i = 0; i < keys.length; i++) {
      var v = obj[keys[i]];
      if (v !== undefined && v !== null && v !== '') return String(v);
    }
    return '';
  }

  function pickArray(payload, keys) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== 'object') return [];
    for (var i = 0; i < keys.length; i++) {
      if (Array.isArray(payload[keys[i]])) return payload[keys[i]];
    }
    if (payload.data && typeof payload.data === 'object' && payload.data !== payload) {
      return pickArray(payload.data, keys);
    }
    return [];
  }

  function basisInfo(raw) {
    var v = String(raw || '').toLowerCase().replace(/[\s_]+/g, '-');
    if (v.indexOf('external') >= 0 || v.indexOf('publication') >= 0 || v.indexOf('published') >= 0) {
      return { slug: 'external-discovery', label: BASIS['external-discovery'] };
    }
    if (v.indexOf('encounter') >= 0 || v.indexOf('first-saw') >= 0 || v.indexOf('first-seen') >= 0 || v.indexOf('first-sight') >= 0) {
      return { slug: 'user-encounter', label: BASIS['user-encounter'] };
    }
    if (v.indexOf('authored') >= 0 || v.indexOf('wrote') >= 0 || v.indexOf('written') >= 0) {
      return { slug: 'user-authored', label: BASIS['user-authored'] };
    }
    if (BASIS[v]) return { slug: v, label: BASIS[v] };
    return { slug: 'unknown', label: raw ? String(raw) : 'Unspecified basis' };
  }

  function openSource(ref) {
    if (!ref) return;
    if (typeof PK.openSource === 'function') PK.openSource(ref);
  }

  function callApi(name, params) {
    var api = PK.api;
    if (!api || typeof api[name] !== 'function') {
      setStatus(name + ' is not available.');
      return null;
    }
    try {
      return api[name](params);
    } catch (err) {
      setStatus('Error: ' + (err && err.message ? err.message : String(err)));
      return null;
    }
  }

  function resolve(result, ok) {
    if (result && typeof result.then === 'function') {
      result.then(ok, function (err) {
        setStatus('Error: ' + (err && err.message ? err.message : String(err)));
      });
    } else {
      ok(result);
    }
  }

  function setStatus(msg) {
    if (state.status) state.status.textContent = msg || '';
  }

  function renderCaveats(target, payload) {
    var arr;
    if (payload && typeof payload === 'object' && typeof payload.caveats === 'string') {
      arr = [payload.caveats];
    } else {
      arr = pickArray(payload, ['caveats', 'notes', 'warnings']);
    }
    for (var i = 0; i < arr.length; i++) {
      var c = arr[i];
      if (c === undefined || c === null) continue;
      var text = typeof c === 'string' ? c : textOf(c, ['text', 'message', 'note', 'label']);
      target.appendChild(mk('p', 'pk-caveat', text));
    }
  }

  function eventRow(ev) {
    var row = mk('div', 'pk-timeline-event');
    var main = mk('div', 'pk-event-main');
    var label = textOf(ev, ['label', 'title', 'name', 'text']);
    var kind = textOf(ev, ['kind', 'type', 'eventType']);
    var basisRaw = textOf(ev, ['timeBasis', 'basis', 'clock', 'basisLabel']);
    var actor = textOf(ev, ['actor', 'author', 'by', 'user']);
    var at = textOf(ev, ['at', 'date', 'timestamp', 'time', 'occurredAt']);
    var ref = textOf(ev, ['ref', 'sourceRef', 'source', 'href']);

    main.appendChild(mk('span', 'pk-event-label', label || '(untitled event)'));
    if (kind) main.appendChild(mk('span', 'pk-event-kind', 'kind: ' + kind));
    if (basisRaw) main.appendChild(mk('span', 'pk-event-basis-raw', 'timeBasis: ' + basisRaw));
    if (actor) main.appendChild(mk('span', 'pk-event-actor', 'actor: ' + actor));
    if (at) main.appendChild(mk('span', 'pk-event-time', at));

    var info = basisInfo(basisRaw || kind || ev && ev.timeBasis);
    var badge = mk('span', 'pk-basis-badge pk-basis-' + info.slug, info.label);
    badge.setAttribute('title', info.label);
    row.appendChild(main);
    row.appendChild(badge);

    if (ref) {
      row.appendChild(btn('Open source', 'pk-btn pk-btn-link', function () { openSource(ref); }));
    }
    return row;
  }

  function bucketKey(at, granularity) {
    var s = String(at || '');
    if (granularity === 'monthly' || granularity === 'long-term' || granularity === 'yearly') {
      return s.length >= 7 ? s.slice(0, 7) : (s || 'undated');
    }
    return s.length >= 10 ? s.slice(0, 10) : (s || 'undated');
  }

  function renderTimeline(payload) {
    clear(state.list);
    clear(state.caveats);

    var events = pickArray(payload, ['events', 'items', 'timeline', 'entries']);
    var granularity = state.granularity ? state.granularity.value : 'daily';
    var groups = {};
    var order = [];

    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (!ev || typeof ev !== 'object') continue;
      var at = textOf(ev, ['at', 'date', 'timestamp', 'time', 'occurredAt']);
      var key = bucketKey(at, granularity);
      if (!groups[key]) {
        groups[key] = [];
        order.push(key);
      }
      groups[key].push(ev);
    }
    order.sort();

    if (!order.length) {
      state.list.appendChild(mk('p', 'pk-empty', 'No timeline events returned.'));
    }

    for (var g = 0; g < order.length; g++) {
      var key2 = order[g];
      var section = mk('div', 'pk-bucket');
      section.appendChild(mk('h3', 'pk-bucket-heading', key2));
      var items = groups[key2];
      items.sort(function (a, b) {
        var aa = textOf(a, ['at', 'date', 'timestamp', 'time', 'occurredAt']);
        var bb = textOf(b, ['at', 'date', 'timestamp', 'time', 'occurredAt']);
        return aa < bb ? -1 : (aa > bb ? 1 : 0);
      });
      for (var j = 0; j < items.length; j++) section.appendChild(eventRow(items[j]));
      state.list.appendChild(section);
    }

    renderCaveats(state.caveats, payload);
  }

  function renderPoint(payload) {
    clear(state.point);
    var at = state.pastPoint ? state.pastPoint.value : '';
    state.point.appendChild(mk('h3', 'pk-point-heading', 'Past point · ' + at));
    var items = pickArray(payload, ['events', 'items', 'snapshot', 'memories', 'entries']);
    if (!items.length) {
      state.point.appendChild(mk('p', 'pk-empty', 'No snapshot returned for this date.'));
    }
    for (var i = 0; i < items.length; i++) {
      if (items[i] && typeof items[i] === 'object') state.point.appendChild(eventRow(items[i]));
    }
    var pc = mk('div', 'pk-point-caveats');
    renderCaveats(pc, payload);
    state.point.appendChild(pc);
  }

  function load() {
    var params = {
      granularity: state.granularity ? state.granularity.value : 'daily',
      subject: state.subject ? state.subject.value.trim() : '',
      project: state.project ? state.project.value.trim() : '',
      from: state.from ? state.from.value : '',
      to: state.to ? state.to.value : ''
    };
    if (state.quick === 'subject') params.project = '';
    if (state.quick === 'project') params.subject = '';
    setStatus('Loading timeline…');
    resolve(callApi('timelineGet', params), function (payload) {
      setStatus('');
      renderTimeline(payload);
    });
  }

  function setQuick(mode) {
    state.quick = state.quick === mode ? 'none' : mode;
    for (var k in state.quickButtons) {
      if (Object.prototype.hasOwnProperty.call(state.quickButtons, k)) {
        state.quickButtons[k].className = 'pk-btn pk-btn-quick' + (state.quick === k ? ' active' : '');
      }
    }
    load();
  }

  function buildShell() {
    var toolbar = mk('div', 'pk-toolbar');
    state.granularity = select(
      ['daily', 'weekly', 'monthly', 'long-term'],
      'daily'
    );
    state.subject = mk('input', 'pk-input');
    state.subject.type = 'text';
    state.subject.placeholder = 'subject';
    state.project = mk('input', 'pk-input');
    state.project.type = 'text';
    state.project.placeholder = 'project';
    state.from = mk('input', 'pk-input');
    state.from.type = 'date';
    state.to = mk('input', 'pk-input');
    state.to.type = 'date';

    toolbar.appendChild(field('Granularity', state.granularity));
    toolbar.appendChild(field('Subject', state.subject));
    toolbar.appendChild(field('Project', state.project));
    toolbar.appendChild(field('From', state.from));
    toolbar.appendChild(field('To', state.to));
    toolbar.appendChild(btn('Apply', 'pk-btn pk-btn-primary', load));

    var quick = mk('div', 'pk-quick');
    state.quickButtons.subject = btn('Subject timeline', 'pk-btn pk-btn-quick', function () { setQuick('subject'); });
    state.quickButtons.project = btn('Project timeline', 'pk-btn pk-btn-quick', function () { setQuick('project'); });
    quick.appendChild(state.quickButtons.subject);
    quick.appendChild(state.quickButtons.project);

    var legend = mk('div', 'pk-legend');
    legend.appendChild(mk('h3', 'pk-legend-heading', 'Three different clocks'));
    legend.appendChild(mk('p', 'pk-legend-text',
      'These badges mark three different clocks — they are not the same thing. ' +
      'External discovery date: when the item surfaced outside your own memory. ' +
      'When you first saw it: when you first encountered it. ' +
      'When you wrote it: when you authored it. ' +
      'An external publication date is shown only as an external discovery date, never as your memory.'));
    var legendRow = mk('div', 'pk-legend-badges');
    legendRow.appendChild(mk('span', 'pk-basis-badge pk-basis-external-discovery', BASIS['external-discovery']));
    legendRow.appendChild(mk('span', 'pk-basis-badge pk-basis-user-encounter', BASIS['user-encounter']));
    legendRow.appendChild(mk('span', 'pk-basis-badge pk-basis-user-authored', BASIS['user-authored']));
    legend.appendChild(legendRow);

    state.pastPoint = mk('input', 'pk-input');
    state.pastPoint.type = 'date';
    state.status = mk('p', 'pk-status');
    state.list = mk('div', 'pk-timeline-list');
    state.caveats = mk('div', 'pk-caveats');
    state.point = mk('div', 'pk-point');

    var pointBar = mk('div', 'pk-point-bar');
    pointBar.appendChild(field('Past point', state.pastPoint));
    pointBar.appendChild(btn('Show snapshot', 'pk-btn', function () {
      var at = state.pastPoint.value;
      if (!at) {
        clear(state.point);
        state.point.appendChild(mk('p', 'pk-empty', 'Choose a past point date.'));
        return;
      }
      resolve(callApi('timelinePoint', { at: at }), renderPoint);
    }));
    state.pastPoint.addEventListener('change', function () {
      var at = state.pastPoint.value;
      if (!at) { clear(state.point); return; }
      resolve(callApi('timelinePoint', { at: at }), renderPoint);
    });

    append(state.host, toolbar, quick, legend, pointBar, state.status, state.list, state.caveats, state.point);
  }

  function mount(root) {
    if (!root) root = document.body;
    destroy();
    state.root = root;
    state.host = mk('section', 'pk-view pk-timeline-view');
    root.appendChild(state.host);
    buildShell();
    load();
  }

  function destroy() {
    if (state.host && state.host.parentNode) state.host.parentNode.removeChild(state.host);
    state.host = null;
    state.root = null;
    state.list = null;
    state.caveats = null;
    state.point = null;
    state.status = null;
    state.granularity = null;
    state.subject = null;
    state.project = null;
    state.from = null;
    state.to = null;
    state.pastPoint = null;
    state.quick = 'none';
    state.quickButtons = {};
  }

  PK.Views.timeline = {
    mount: mount,
    destroy: destroy,
    refresh: load
  };
})();
