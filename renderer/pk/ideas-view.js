(function () {
  'use strict';
  if (!window.PK) window.PK = {};
  if (!window.PK.Views) window.PK.Views = {};

  var STATUSES = ['captured', 'exploring', 'researching', 'validating', 'developing', 'on-hold', 'completed', 'archived'];
  var CAVEAT = 'Suggestions are AI-generated and unverified; review before applying.';

  var root = null;
  var ideas = [];
  var suggestionState = {};

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function revoke(node) {
    if (!node || !node.__pkCleanups) return;
    node.__pkCleanups.forEach(function (fn) { try { fn(); } catch (e) {} });
    node.__pkCleanups = [];
  }

  function on(node, target, type, fn) {
    target.addEventListener(type, fn);
    node.__pkCleanups.push(function () { target.removeEventListener(type, fn); });
  }

  function destroy() {
    if (!root) return;
    revoke(root);
    if (root.parentNode) root.parentNode.removeChild(root);
    root = null;
    ideas = [];
    suggestionState = {};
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

  function errText(err) {
    return err ? ('Error: ' + (err.error || err.message || String(err))) : '';
  }

  function asList(v) {
    if (v === undefined || v === null) return [];
    return Array.isArray(v) ? v : [v];
  }

  function labelValue(v) {
    if (v && typeof v === 'object') return v.title || v.name || v.url || v.subject || JSON.stringify(v);
    return String(v);
  }

  function extractIdeas(res) {
    if (!res) return [];
    if (Array.isArray(res)) return res;
    if (res.ideas) return res.ideas;
    if (res.data && res.data.ideas) return res.data.ideas;
    if (res.data && Array.isArray(res.data)) return res.data;
    return [];
  }

  function extractSuggestions(res) {
    if (!res) return [];
    if (Array.isArray(res)) return res;
    if (res.suggestions) return res.suggestions;
    if (res.data && res.data.suggestions) return res.data.suggestions;
    if (res.data && Array.isArray(res.data)) return res.data;
    return [];
  }

  function field(label, value, cls) {
    var row = el('div', 'pk-idea-field');
    row.appendChild(el('span', 'pk-idea-label', label + ': '));
    row.appendChild(el('span', cls || 'pk-idea-value', value === undefined || value === null ? '' : String(value)));
    return row;
  }

  function linkedList(label, values) {
    var row = el('div', 'pk-idea-field');
    row.appendChild(el('span', 'pk-idea-label', label + ': '));
    var items = asList(values);
    if (!items.length) row.appendChild(el('span', 'pk-idea-value', '—'));
    else items.forEach(function (v) { row.appendChild(el('span', 'pk-idea-chip', labelValue(v))); });
    return row;
  }

  function cardsFor(status) {
    return ideas.filter(function (idea) {
      var s = (idea.status || 'captured').toLowerCase();
      return s === status;
    });
  }

  function card(idea) {
    var c = el('article', 'pk-idea-card');
    var id = idea.id;
    c.setAttribute('data-idea-id', id !== undefined && id !== null ? String(id) : '');

    c.appendChild(el('h4', 'pk-idea-title', idea.title || 'Untitled idea'));
    c.appendChild(el('p', 'pk-idea-description', idea.description || ''));
    c.appendChild(field('Priority', idea.priority));
    c.appendChild(linkedList('Tags', idea.tags));
    c.appendChild(linkedList('Related concepts', idea.relatedConcepts));
    c.appendChild(linkedList('Source links', idea.sourceLinks));
    c.appendChild(linkedList('Supporting evidence', idea.supportingEvidence));
    c.appendChild(linkedList('Applications', idea.applications));
    c.appendChild(linkedList('Next steps', idea.nextSteps));
    c.appendChild(field('Origin', idea.origin || idea.originLabel || 'user'));
    c.appendChild(field('Evidence count', (idea.evidence && idea.evidence.length !== undefined ? idea.evidence.length : asList(idea.supportingEvidence).length)));

    var evidenceCount = Array.isArray(idea.evidence) ? idea.evidence.length : (typeof idea.evidenceCount === 'number' ? idea.evidenceCount : null);
    c.appendChild(field('Evidence', evidenceCount === null ? '—' : evidenceCount));

    var statusRow = el('div', 'pk-idea-field');
    statusRow.appendChild(el('span', 'pk-idea-label', 'Status: '));
    var sel = el('select');
    STATUSES.forEach(function (s) {
      var opt = el('option', null, s);
      opt.value = s;
      if ((idea.status || 'captured') === s) opt.selected = true;
      sel.appendChild(opt);
    });
    on(root, sel, 'change', function () {
      var payload = { status: sel.value };
      if (id !== undefined && id !== null) payload.id = id;
      safeCall('ideasSave', payload, function (err) {
        if (err) { statusRow.appendChild(el('span', 'pk-error', errText(err))); return; }
        refresh();
      });
    });
    statusRow.appendChild(sel);
    c.appendChild(statusRow);

    var suggestBtn = el('button', null, 'Suggest connections');
    suggestBtn.type = 'button';
    on(root, suggestBtn, 'click', function () {
      if (id === undefined || id === null) return;
      safeCall('ideasSuggest', { id: id }, function (err, res) {
        var box = suggestionState[id] || null;
        if (!box) {
          box = el('div', 'pk-idea-suggestions');
          c.appendChild(box);
          suggestionState[id] = box;
        }
        while (box.firstChild) box.removeChild(box.firstChild);
        if (err) { box.appendChild(el('p', 'pk-error', errText(err))); return; }
        var suggestions = extractSuggestions(res);
        box.appendChild(el('p', 'pk-idea-caveat', CAVEAT));
        if (!suggestions.length) box.appendChild(el('p', 'pk-empty', 'No suggestions'));
        suggestions.forEach(function (s) {
          var row = el('div', 'pk-idea-suggestion');
          row.appendChild(el('span', 'pk-idea-suggestion-label', 'AI suggestion — unverified'));
          row.appendChild(el('span', null, labelValue(s.target || s.to || s.title || s.subject || s.idea || s)));
          if (s.kind) row.appendChild(el('span', null, s.kind));
          var apply = el('button', null, 'Apply');
          apply.type = 'button';
          on(root, apply, 'click', function () {
            var payload = {};
            if (id !== undefined && id !== null) payload.id = id;
            var to = s.target || s.to || s.targetId;
            if (to !== undefined) payload.relatedConcepts = asList(idea.relatedConcepts).concat([labelValue(to)]);
            else if (s.title) payload.title = s.title;
            else if (s.description) payload.description = s.description;
            else if (s.tags) payload.tags = asList(idea.tags).concat(asList(s.tags).map(labelValue));
            else payload.relatedConcepts = asList(idea.relatedConcepts).concat([labelValue(s)]);
            safeCall('ideasSave', payload, function (e) {
              if (e) row.appendChild(el('span', 'pk-error', errText(e)));
              else refresh();
            });
          });
          row.appendChild(apply);
          box.appendChild(row);
        });
      });
    });
    c.appendChild(suggestBtn);

    var del = el('button', null, 'Delete');
    del.type = 'button';
    on(root, del, 'click', function () {
      if (!window.confirm('Delete this idea?')) return;
      if (id === undefined || id === null) return;
      safeCall('ideasRemove', { id: id }, function (err) {
        if (err) c.appendChild(el('span', 'pk-error', errText(err)));
        else refresh();
      });
    });
    c.appendChild(del);

    return c;
  }

  function renderBoard() {
    var board = el('div', 'pk-ideas-board');
    STATUSES.forEach(function (status) {
      var group = el('section', 'pk-idea-group');
      group.appendChild(el('h3', null, status));
      var items = cardsFor(status);
      if (!items.length) group.appendChild(el('p', 'pk-empty', 'None'));
      items.forEach(function (idea) { group.appendChild(card(idea)); });
      board.appendChild(group);
    });
    root.appendChild(board);
  }

  function makeInput(placeholder, type) {
    var input = el('input');
    input.type = type || 'text';
    if (placeholder) input.placeholder = placeholder;
    return input;
  }

  function renderNewForm() {
    var sec = el('section', 'pk-ideas-new');
    sec.appendChild(el('h3', null, 'New idea'));
    var fields = [
      ['title', makeInput('Title')],
      ['description', makeInput('Description')],
      ['tags', makeInput('Tags (comma-separated)')],
      ['status', null],
      ['priority', makeInput('Priority')],
      ['relatedConcepts', makeInput('Related concepts (comma-separated)')],
      ['supportingEvidence', makeInput('Supporting evidence (comma-separated)')],
      ['sourceLinks', makeInput('Source links (comma-separated)')],
      ['applications', makeInput('Applications (comma-separated)')],
      ['nextSteps', makeInput('Next steps (comma-separated)')]
    ];
    var statusSel = el('select');
    STATUSES.forEach(function (s) {
      var opt = el('option', null, s);
      opt.value = s;
      statusSel.appendChild(opt);
    });
    fields.forEach(function (f) {
      if (f[0] === 'status') return;
      sec.appendChild(el('label', null, f[0]));
      sec.appendChild(f[1]);
    });
    sec.appendChild(el('label', null, 'status'));
    sec.appendChild(statusSel);
    var btn = el('button', null, 'Save idea');
    btn.type = 'button';
    var msg = el('p', 'pk-profile-msg', '');
    function split(v) { return v.split(',').map(function (s) { return s.trim(); }).filter(Boolean); }
    on(root, btn, 'click', function () {
      var payload = {
        title: fields[0][1].value.trim(),
        description: fields[1][1].value.trim(),
        tags: split(fields[2][1].value),
        status: statusSel.value,
        priority: fields[4][1].value.trim(),
        relatedConcepts: split(fields[5][1].value),
        supportingEvidence: split(fields[6][1].value),
        sourceLinks: split(fields[7][1].value),
        applications: split(fields[8][1].value),
        nextSteps: split(fields[9][1].value)
      };
      if (!payload.title) { msg.textContent = 'Title is required.'; return; }
      safeCall('ideasSave', payload, function (err) {
        msg.textContent = err ? errText(err) : 'Idea saved.';
        if (!err) refresh();
      });
    });
    sec.appendChild(btn);
    sec.appendChild(msg);
    root.appendChild(sec);
  }

  function renderConnectForm() {
    var sec = el('section', 'pk-ideas-connect');
    sec.appendChild(el('h3', null, 'Connect ideas'));
    var fromInput = makeInput('From idea id');
    var toInput = makeInput('To idea id');
    var kindInput = makeInput('Connection kind');
    sec.appendChild(el('label', null, 'from id'));
    sec.appendChild(fromInput);
    sec.appendChild(el('label', null, 'to id'));
    sec.appendChild(toInput);
    sec.appendChild(el('label', null, 'kind'));
    sec.appendChild(kindInput);
    var btn = el('button', null, 'Connect');
    btn.type = 'button';
    var msg = el('p', 'pk-profile-msg', '');
    on(root, btn, 'click', function () {
      var payload = {
        from: fromInput.value.trim(),
        to: toInput.value.trim(),
        kind: kindInput.value.trim()
      };
      safeCall('ideasConnect', payload, function (err) {
        msg.textContent = err ? errText(err) : 'Connected.';
        if (!err) refresh();
      });
    });
    sec.appendChild(btn);
    sec.appendChild(msg);
    root.appendChild(sec);
  }

  function mount(container) {
    destroy();
    root = el('div', 'pk-view pk-ideas-view');
    container.appendChild(root);
    refresh();
  }

  function refresh() {
    if (!root) return;
    revoke(root);
    suggestionState = {};
    while (root.firstChild) root.removeChild(root.firstChild);
    root.appendChild(el('h2', null, 'Ideas'));
    safeCall('ideasList', {}, function (err, res) {
      if (err) {
        root.appendChild(el('p', 'pk-error', errText(err)));
        renderNewForm();
        renderConnectForm();
        return;
      }
      ideas = extractIdeas(res);
      ideas.forEach(function (idea) {
        if (idea && idea.caveat) {
          var note = el('p', 'pk-idea-caveat', idea.caveat);
          root.appendChild(note);
        }
      });
      if (res && res.caveat) root.appendChild(el('p', 'pk-idea-caveat', res.caveat));
      renderBoard();
      renderNewForm();
      renderConnectForm();
    });
  }

  window.PK.Views.ideas = { mount: mount, destroy: destroy, refresh: refresh };
})();
