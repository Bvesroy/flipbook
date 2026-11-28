(function () {
  'use strict';
  if (!window.PK) window.PK = {};
  if (!window.PK.Views) window.PK.Views = {};

  var CAVEAT = 'Inferences are probabilistic and derived from observed activity; they may be wrong. Corrections you make override the inference.';

  var root = null;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function section(title) {
    var s = el('section', 'pk-profile-section');
    s.appendChild(el('h3', null, title));
    return s;
  }

  function list(items, emptyText) {
    var ul = el('ul', 'pk-profile-list');
    if (!items || !items.length) {
      ul.appendChild(el('li', 'pk-profile-empty', emptyText || 'None recorded'));
      return ul;
    }
    items.forEach(function (item) {
      var label = typeof item === 'string' || typeof item === 'number' ? item : (item.name || item.subject || item.label || item.title || JSON.stringify(item));
      ul.appendChild(el('li', null, label));
    });
    return ul;
  }

  function revoke(root) {
    if (!root || !root.__pkCleanups) return;
    root.__pkCleanups.forEach(function (fn) { try { fn(); } catch (e) {} });
    root.__pkCleanups = [];
  }

  function on(root, target, type, fn) {
    target.addEventListener(type, fn);
    root.__pkCleanups.push(function () { target.removeEventListener(type, fn); });
  }

  function destroy() {
    if (!root) return;
    revoke(root);
    if (root.parentNode) root.parentNode.removeChild(root);
    root = null;
  }

  function safeCall(name, args, cb) {
    var api = window.PK.api;
    if (!api || typeof api[name] !== 'function') {
      cb({ error: 'PK.api.' + name + ' is unavailable' }, null);
      return;
    }
    try {
      var out = api[name](args || {});
      if (out && typeof out.then === 'function') {
        out.then(function (r) { cb(null, r); }, function (e) { cb(e && e.message ? e : { error: String(e) }, null); });
      } else {
        cb(null, out);
      }
    } catch (e) {
      cb({ error: e && e.message ? e.message : String(e) }, null);
    }
  }

  function extractProfile(res) {
    if (!res) return {};
    if (res.profile) return res.profile;
    if (res.data && res.data.profile) return res.data.profile;
    return res;
  }

  function renderExplanations(profile, host) {
    var explanations = profile.explanations || (profile.interestExplanations) || [];
    if (!explanations || (Array.isArray(explanations) && !explanations.length)) return;
    var sec = section('Why these inferences');
    var pairs = [];
    if (Array.isArray(explanations)) {
      explanations.forEach(function (x) {
        pairs.push([x.subject || x.interest || x.name || 'Inference', x.why || x.reason || x.explanation || x.text || '']);
      });
    } else {
      Object.keys(explanations).forEach(function (k) {
        pairs.push([k, typeof explanations[k] === 'string' ? explanations[k] : JSON.stringify(explanations[k])]);
      });
    }
    pairs.forEach(function (pair) {
      var details = el('details', 'pk-profile-why');
      var summary = el('summary', null, 'Why: ' + pair[0]);
      details.appendChild(summary);
      details.appendChild(el('p', null, pair[1]));
      sec.appendChild(details);
    });
    host.appendChild(sec);
  }

  function renderProfile(profile, host) {
    var caveat = el('p', 'pk-profile-caveat', profile.caveat || CAVEAT);
    host.appendChild(caveat);

    var fields = [
      ['Main interests', profile.mainInterests],
      ['Emerging interests', profile.emergingInterests],
      ['Disciplines', profile.disciplines],
      ['Depth', profile.depth],
      ['Related disciplines', profile.relatedDisciplines || profile.relatedDisciplinesList],
      ['Progress', profile.progress],
      ['Unexplored', profile.unexplored],
      ['Long-term themes', profile.longTermThemes || profile.longTerm]
    ];
    fields.forEach(function (f) {
      var v = f[1];
      if (v === undefined || v === null) return;
      var sec = section(f[0]);
      if (Array.isArray(v)) {
        sec.appendChild(list(v, 'None recorded'));
      } else if (typeof v === 'object') {
        var dl = el('dl', 'pk-profile-defs');
        Object.keys(v).forEach(function (k) {
          dl.appendChild(el('dt', null, k));
          var vv = v[k];
          dl.appendChild(el('dd', null, Array.isArray(vv) ? vv.join(', ') : (vv && typeof vv === 'object' ? JSON.stringify(vv) : String(vv))));
        });
        sec.appendChild(dl);
      } else {
        sec.appendChild(el('p', null, String(v)));
      }
      host.appendChild(sec);
    });

    renderExplanations(profile, host);
  }

  function renderEditForm(host, profile) {
    var sec = section('Correct the profile');
    sec.appendChild(el('p', 'pk-profile-note', 'Your correction overrides the inference.'));
    var mainInput = el('input');
    mainInput.type = 'text';
    mainInput.placeholder = 'Comma-separated main interests';
    mainInput.value = Array.isArray(profile.mainInterests) ? profile.mainInterests.join(', ') : '';
    var discInput = el('input');
    discInput.type = 'text';
    discInput.placeholder = 'Comma-separated disciplines';
    discInput.value = Array.isArray(profile.disciplines) ? profile.disciplines.join(', ') : '';
    var save = el('button', null, 'Save correction');
    save.type = 'button';
    var msg = el('p', 'pk-profile-msg', '');
    function split(v) {
      return v.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    }
    on(root, save, 'click', function () {
      var payload = { mainInterests: split(mainInput.value) };
      if (discInput.value.trim()) payload.disciplines = split(discInput.value);
      safeCall('profileEdit', payload, function (err, res) {
        msg.textContent = err ? ('Error: ' + (err.error || err.message || String(err))) : 'Correction saved.';
        if (!err) refresh();
      });
    });
    sec.appendChild(el('label', null, 'Main interests'));
    sec.appendChild(mainInput);
    sec.appendChild(el('label', null, 'Disciplines'));
    sec.appendChild(discInput);
    sec.appendChild(save);
    sec.appendChild(msg);
    host.appendChild(sec);
  }

  function renderExclusionForm(host) {
    var sec = section('Exclude a subject');
    var input = el('input');
    input.type = 'text';
    input.placeholder = 'Subject to exclude';
    var btn = el('button', null, 'Exclude');
    btn.type = 'button';
    var msg = el('p', 'pk-profile-msg', '');
    on(root, btn, 'click', function () {
      var subject = input.value.trim();
      if (!subject) { msg.textContent = 'Enter a subject.'; return; }
      safeCall('profileExclude', { subject: subject }, function (err) {
        msg.textContent = err ? ('Error: ' + (err.error || err.message || String(err))) : ('Excluded: ' + subject);
        if (!err) refresh();
      });
    });
    sec.appendChild(input);
    sec.appendChild(btn);
    sec.appendChild(msg);
    host.appendChild(sec);
  }

  function renderSignals(host) {
    var sec = section('Signals');
    var msg = el('p', 'pk-profile-msg', '');
    safeCall('profileSignals', {}, function (err, res) {
      if (err) { msg.textContent = 'Error: ' + (err.error || err.message || String(err)); sec.appendChild(msg); return; }
      var signals = (res && (res.signals || res.data)) || (Array.isArray(res) ? res : []);
      if (!Array.isArray(signals)) signals = signals.signals || [];
      if (!signals.length) sec.appendChild(el('p', 'pk-profile-empty', 'No signals recorded'));
      signals.forEach(function (sig) {
        var row = el('div', 'pk-profile-signal');
        var kind = sig.kind || sig.type || '';
        var subject = sig.subject || sig.name || '';
        var weight = sig.weight;
        var source = sig.source || '';
        row.appendChild(el('span', 'pk-signal-kind', kind));
        row.appendChild(el('span', 'pk-signal-subject', subject));
        row.appendChild(el('span', 'pk-signal-weight', weight === undefined ? '' : String(weight)));
        row.appendChild(el('span', 'pk-signal-source', source));
        var btn = el('button', null, 'Exclude');
        btn.type = 'button';
        on(root, btn, 'click', function () {
          var subj = sig.subject || sig.name;
          if (!subj) return;
          safeCall('profileExclude', { subject: subj }, function (e) {
            msg.textContent = e ? ('Error: ' + (e.error || e.message || String(e))) : ('Excluded: ' + subj);
            if (!e) refresh();
          });
        });
        row.appendChild(btn);
        sec.appendChild(row);
      });
      sec.appendChild(msg);
    });
    host.appendChild(sec);
  }

  function renderRefreshButton(host) {
    var btn = el('button', null, 'Refresh profile');
    btn.type = 'button';
    var msg = el('p', 'pk-profile-msg', '');
    on(root, btn, 'click', function () {
      msg.textContent = 'Refreshing…';
      safeCall('profileRefresh', {}, function (err) {
        msg.textContent = err ? ('Error: ' + (err.error || err.message || String(err))) : 'Refreshed.';
        if (!err) refresh();
      });
    });
    host.appendChild(btn);
    host.appendChild(msg);
  }

  function mount(container) {
    destroy();
    root = el('div', 'pk-view pk-profile-view');
    container.appendChild(root);
    refresh();
  }

  function refresh() {
    if (!root) return;
    revoke(root);
    while (root.firstChild) root.removeChild(root.firstChild);
    root.appendChild(el('h2', null, 'Profile'));
    renderRefreshButton(root);
    safeCall('profileGet', {}, function (err, res) {
      if (err) {
        root.appendChild(el('p', 'pk-profile-error', 'Error: ' + (err.error || err.message || String(err))));
        renderEditForm(root, {});
        renderExclusionForm(root);
        renderSignals(root);
        return;
      }
      var profile = extractProfile(res);
      if (!profile || typeof profile !== 'object') profile = {};
      renderProfile(profile, root);
      renderEditForm(root, profile);
      renderExclusionForm(root);
      renderSignals(root);
    });
  }

  window.PK.Views.profile = { mount: mount, destroy: destroy, refresh: refresh };
})();
