/* Recall view — classic script IIFE, window.PK.Views.recall */
(function () {
  'use strict';

  var PK = (window.PK = window.PK || {});
  PK.Views = PK.Views || {};

  var SCORE_NOTE = 'ranking, not a measure of what you should know';

  var state = {
    host: null,
    root: null,
    cards: null,
    status: null,
    frequency: null,
    maxShown: null,
    enabled: null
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

  function setStatus(msg) {
    if (state.status) state.status.textContent = msg || '';
  }

  function callApi(name, params) {
    var api = PK.api;
    if (!api || typeof api[name] !== 'function') return null;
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

  function scoreBits(raw) {
    var n = Number(raw);
    if (raw === undefined || raw === null || raw === '' || !isFinite(n)) {
      return { pct: 0, label: raw === undefined || raw === null ? '' : String(raw) };
    }
    var pct = n <= 1 ? n * 100 : n;
    pct = Math.max(0, Math.min(100, pct));
    return { pct: Math.round(pct), label: String(raw) };
  }

  function openSource(ref) {
    if (!ref) return;
    if (typeof PK.openSource === 'function') PK.openSource(ref);
  }

  function act(name, params, msg) {
    var res = callApi(name, params);
    if (res === null && (!PK.api || typeof PK.api[name] !== 'function')) {
      setStatus(name + ' is not available.');
      return;
    }
    resolve(res, function () {
      setStatus(msg);
      load();
    });
  }

  function card(item) {
    var el = mk('div', 'pk-recall-card');
    var id = textOf(item, ['id']);
    var ref = textOf(item, ['ref', 'source', 'sourceRef']);
    var title = textOf(item, ['title', 'label', 'name']);
    var reason = textOf(item, ['reason']);
    var explanation = textOf(item, ['relevanceExplanation', 'explanation', 'why']);
    var caveat = textOf(item, ['caveat', 'caveats', 'note']);
    var score = scoreBits(item.score === undefined ? item.relevance : item.score);

    el.appendChild(mk('h3', 'pk-recall-title', title || '(untitled suggestion)'));
    if (ref) el.appendChild(mk('div', 'pk-recall-ref', ref));
    if (reason) el.appendChild(mk('p', 'pk-recall-reason', reason));
    if (explanation) el.appendChild(mk('p', 'pk-recall-explanation', explanation));

    var scoreRow = mk('div', 'pk-recall-score-row');
    var track = mk('div', 'pk-recall-score-track');
    var fill = mk('div', 'pk-recall-score-fill');
    fill.style.width = score.pct + '%';
    track.appendChild(fill);
    scoreRow.appendChild(track);
    if (score.label) scoreRow.appendChild(mk('span', 'pk-recall-score-value', score.label));
    el.appendChild(scoreRow);
    el.appendChild(mk('p', 'pk-recall-score-note', SCORE_NOTE));

    if (caveat) el.appendChild(mk('p', 'pk-recall-caveat', caveat));

    var actions = mk('div', 'pk-recall-actions');
    if (id) {
      actions.appendChild(btn('Dismiss', 'pk-btn', function () {
        act('recallDismiss', { id: id }, 'Dismissed.');
      }));
      actions.appendChild(btn('Snooze 7 days', 'pk-btn', function () {
        act('recallSnooze', { id: id, duration: '7d' }, 'Snoozed for 7 days.');
      }));
      actions.appendChild(btn('Save', 'pk-btn', function () {
        act('recallSave', { id: id }, 'Saved.');
      }));
    }
    if (ref && /^(book:|note:|concept:)/.test(ref)) {
      actions.appendChild(btn('Open source', 'pk-btn pk-btn-link', function () { openSource(ref); }));
    } else if (ref) {
      actions.appendChild(btn('Open source', 'pk-btn pk-btn-link', function () { openSource(ref); }));
    }
    el.appendChild(actions);
    return el;
  }

  function applySettings(payload) {
    if (!payload || typeof payload !== 'object') return;
    var s = payload.settings || payload;
    if (s.frequency !== undefined && state.frequency) state.frequency.value = String(s.frequency);
    if (s.maxShown !== undefined && state.maxShown) state.maxShown.value = String(s.maxShown);
    if (s.enabled !== undefined && state.enabled) state.enabled.checked = !!s.enabled;
  }

  function saveSettings() {
    var patch = {
      frequency: state.frequency ? state.frequency.value : 'on-demand',
      maxShown: state.maxShown ? Number(state.maxShown.value) : 0,
      enabled: state.enabled ? !!state.enabled.checked : false
    };
    var res = callApi('recallSettings', patch);
    if (!res && (!PK.api || typeof PK.api.recallSettings !== 'function')) {
      setStatus('recallSettings is not available.');
      return;
    }
    resolve(res, function () { setStatus('Settings saved.'); });
  }

  function evaluateNow() {
    var api = PK.api;
    if (!api || typeof api.recallEvaluate !== 'function') {
      setStatus('Evaluation is not available.');
      return;
    }
    var res = callApi('recallEvaluate', {});
    resolve(res, function () {
      setStatus('Evaluation complete.');
      load();
    });
  }

  function render(payload) {
    clear(state.cards);
    applySettings(payload);
    var items = pickArray(payload, ['suggestions', 'items', 'recalls', 'results']);
    if (!items.length) {
      state.cards.appendChild(mk('p', 'pk-empty', 'No recall suggestions returned.'));
      return;
    }
    for (var i = 0; i < items.length; i++) {
      if (items[i] && typeof items[i] === 'object') state.cards.appendChild(card(items[i]));
    }
  }

  function load() {
    setStatus('Loading suggestions…');
    resolve(callApi('recallList', {}), function (payload) {
      setStatus('');
      render(payload);
    });
  }

  function buildShell() {
    var settings = mk('div', 'pk-recall-settings');
    state.frequency = select(['off', 'daily', 'weekly', 'monthly', 'on-demand'], 'on-demand');
    state.maxShown = mk('input', 'pk-input');
    state.maxShown.type = 'number';
    state.maxShown.min = '0';
    state.maxShown.value = '10';
    state.enabled = mk('input', 'pk-input');
    state.enabled.type = 'checkbox';
    state.enabled.checked = true;

    state.frequency.addEventListener('change', saveSettings);
    state.maxShown.addEventListener('change', saveSettings);
    state.enabled.addEventListener('change', saveSettings);

    settings.appendChild(field('Frequency', state.frequency));
    settings.appendChild(field('Max shown', state.maxShown));
    settings.appendChild(field('Enabled', state.enabled));
    settings.appendChild(btn('Evaluate now', 'pk-btn', evaluateNow));

    state.status = mk('p', 'pk-status');
    state.cards = mk('div', 'pk-recall-cards');
    append(state.host, settings, state.status, state.cards);
  }

  function mount(root) {
    if (!root) root = document.body;
    destroy();
    state.root = root;
    state.host = mk('section', 'pk-view pk-recall-view');
    root.appendChild(state.host);
    buildShell();
    load();
  }

  function destroy() {
    if (state.host && state.host.parentNode) state.host.parentNode.removeChild(state.host);
    state.host = null;
    state.root = null;
    state.cards = null;
    state.status = null;
    state.frequency = null;
    state.maxShown = null;
    state.enabled = null;
  }

  PK.Views.recall = {
    mount: mount,
    destroy: destroy,
    refresh: load
  };
})();
