/* ============================================================================
   Research Lab — three-panel workspace view.

   Owns the shell only. Each functional panel (agents, evidence, comparison,
   graph, chat, notebook) mounts itself into a slot this file creates and is
   never re-created by a refresh. All text is escaped; no model output is
   presented as verified fact.
   ========================================================================== */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LabView = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var MODES = [
    { id: 'quick', label: 'Quick' },
    { id: 'detailed', label: 'Detailed' },
    { id: 'deep', label: 'Deep' },
    { id: 'literature', label: 'Literature' },
    { id: 'technical', label: 'Technical' },
    { id: 'comparative', label: 'Comparative' }
  ];
  var STAGES = ['objective', 'decompose', 'discover', 'retrieve', 'extract', 'compare', 'gaps', 'synthesize', 'done'];
  var STAGE_LABEL = {
    objective: 'Objective', decompose: 'Decompose', discover: 'Discover', retrieve: 'Retrieve',
    extract: 'Extract', compare: 'Compare', gaps: 'Gaps', synthesize: 'Synthesize', done: 'Done'
  };

  var state = {
    host: null,
    mode: 'detailed',
    question: '',
    sessions: [],
    activeId: null,
    session: null,
    sources: [],
    tab: 'investigation',
    mounted: {},
    unsub: null
  };

  function core() { return (window.LabCore || {}); }
  function el(tag, cls, text) {
    var C = core();
    if (typeof C.el === 'function') return C.el(tag, cls, text);
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function clear(host) {
    if (!host) return;
    var C = core();
    if (typeof C.clear === 'function') return C.clear(host);
    while (host.firstChild) host.removeChild(host.firstChild);
  }
  function bus() { return (window.flipbook && window.flipbook.lab) || null; }
  function call(method, args) { return core().call(bus(), method, args); }

  function shell() {
    var rootEl = el('div', 'rl-root');
    var left = el('aside', 'rl-left');
    var main = el('section', 'rl-main');
    var right = el('aside', 'rl-right');

    var lh = el('div', 'rl-pane__head', 'Research Lab');
    left.appendChild(lh);
    var nav = el('nav', 'rl-nav');
    nav.setAttribute('aria-label', 'Research Lab sections');
    ['projects', 'recent', 'reports', 'sources', 'notebook'].forEach(function (name) {
      var b = el('button', 'rl-nav__item', name.charAt(0).toUpperCase() + name.slice(1));
      b.type = 'button';
      b.dataset.rlNav = name;
      b.addEventListener('click', function () { setLeftSection(name); });
      nav.appendChild(b);
    });
    left.appendChild(nav);
    var leftBody = el('div', 'rl-pane__body');
    leftBody.dataset.rlSlot = 'left';
    left.appendChild(leftBody);

    var toolbar = el('div', 'rl-toolbar');
    var question = el('textarea', 'rl-question');
    question.rows = 2;
    question.placeholder = 'Investigate a research question…';
    question.setAttribute('aria-label', 'Research question');
    question.value = state.question;
    question.addEventListener('input', function () { state.question = question.value; });
    question.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); startInvestigation(); }
    });
    toolbar.appendChild(question);

    var controls = el('div', 'rl-toolbar__controls');
    var modes = el('div', 'rl-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Research mode');
    MODES.forEach(function (mode) {
      var b = el('button', 'rl-mode' + (mode.id === state.mode ? ' is-active' : ''), mode.label);
      b.type = 'button';
      b.dataset.mode = mode.id;
      b.setAttribute('aria-pressed', mode.id === state.mode ? 'true' : 'false');
      b.addEventListener('click', function () {
        state.mode = mode.id;
        Array.prototype.forEach.call(modes.children, function (child) {
          var active = child.dataset.mode === mode.id;
          child.classList.toggle('is-active', active);
          child.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      });
      modes.appendChild(b);
    });
    controls.appendChild(modes);
    var start = el('button', 'rl-btn rl-btn--primary', 'Investigate');
    start.type = 'button';
    start.addEventListener('click', startInvestigation);
    controls.appendChild(start);
    toolbar.appendChild(controls);

    var stage = el('div', 'rl-stages');
    stage.dataset.rlSlot = 'stage';
    var tabs = el('div', 'rl-tabs');
    tabs.setAttribute('role', 'tablist');
    [
      ['investigation', 'Investigation'], ['agents', 'Agents'], ['evidence', 'Evidence'],
      ['review', 'Review'], ['compare', 'Compare'], ['verify', 'Verify'],
      ['citations', 'Citations'], ['questions', 'Questions'], ['chat', 'Chat'], ['notebook', 'Notebook']
    ].forEach(function (pair) {
      var b = el('button', 'rl-tab', pair[1]);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.dataset.tab = pair[0];
      b.setAttribute('aria-selected', pair[0] === state.tab ? 'true' : 'false');
      if (pair[0] === state.tab) b.classList.add('is-active');
      b.addEventListener('click', function () { setTab(pair[0]); });
      tabs.appendChild(b);
    });

    var content = el('div', 'rl-main__body');
    content.dataset.rlSlot = 'main';
    main.appendChild(toolbar);
    main.appendChild(stage);
    main.appendChild(tabs);
    main.appendChild(content);

    var rh = el('div', 'rl-pane__head', 'Context');
    right.appendChild(rh);
    var rightBody = el('div', 'rl-pane__body');
    rightBody.dataset.rlSlot = 'right';
    right.appendChild(rightBody);

    var resizerA = el('div', 'rl-resizer');
    resizerA.dataset.rlResize = 'left';
    resizerA.setAttribute('role', 'separator');
    resizerA.setAttribute('aria-orientation', 'vertical');
    resizerA.tabIndex = 0;
    var resizerB = el('div', 'rl-resizer');
    resizerB.dataset.rlResize = 'right';
    resizerB.setAttribute('role', 'separator');
    resizerB.setAttribute('aria-orientation', 'vertical');
    resizerB.tabIndex = 0;
    wireResizer(resizerA, 'left');
    wireResizer(resizerB, 'right');
    rootEl.appendChild(left);
    rootEl.appendChild(resizerA);
    rootEl.appendChild(main);
    rootEl.appendChild(resizerB);
    rootEl.appendChild(right);
    rootEl.dataset.rlSection = 'projects';
    return rootEl;
  }

  function slot(name) {
    if (!state.host) return null;
    return state.host.querySelector('[data-rl-slot="' + name + '"]');
  }

  function wireResizer(node, side) {
    if (!node || !node.addEventListener) return;
    var KEY = side === 'left' ? '--rl-left-w' : '--rl-right-w';
    var start = function (clientX) {
      var rootEl = state.host;
      if (!rootEl) return;
      var current = Math.round(parseFloat(getComputedStyle(rootEl).getPropertyValue(KEY)) || 260);
      node.classList.add('is-dragging');
      var move = function (event) {
        var x = event.clientX == null ? clientX : event.clientX;
        var delta = side === 'left' ? (x - clientX) : (clientX - x);
        var next = Math.max(180, Math.min(520, current + delta));
        rootEl.style.setProperty(KEY, next + 'px');
      };
      var up = function () {
        node.classList.remove('is-dragging');
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    };
    node.addEventListener('pointerdown', function (event) { start(event.clientX); });
    node.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      if (!state.host) return;
      var current = Math.round(parseFloat(getComputedStyle(state.host).getPropertyValue(KEY)) || 260);
      var step = event.key === 'ArrowRight' ? 16 : -16;
      var next = Math.max(180, Math.min(520, current + step));
      state.host.style.setProperty(KEY, next + 'px');
    });
  }

  function setLeftSection(name) {
    state.host.dataset.rlSection = name;
    Array.prototype.forEach.call(state.host.querySelectorAll('[data-rl-nav]'), function (node) {
      node.classList.toggle('is-active', node.dataset.rlNav === name);
    });
    if (name === 'notebook') setTab('notebook');
    renderLeft();
  }

  function setTab(name) {
    state.tab = name;
    Array.prototype.forEach.call(state.host.querySelectorAll('[data-tab]'), function (node) {
      var active = node.dataset.tab === name;
      node.classList.toggle('is-active', active);
      node.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    renderMain();
  }

  function startInvestigation() {
    var question = (state.question || '').trim();
    if (!question) { core().toast('Enter a research question first.'); return; }
    var btn = state.host.querySelector('.rl-btn--primary');
    if (btn) { btn.disabled = true; btn.textContent = 'Starting…'; }
    call('start', [{ question: question, mode: state.mode }]).then(function (res) {
      if (btn) { btn.disabled = false; btn.textContent = 'Investigate'; }
      if (!res.ok) { core().toast(res.error); return; }
      var session = res.data;
      state.activeId = session && session.id;
      state.session = session;
      setTab('investigation');
      renderAll();
      if (state.activeId) refreshSession();
    });
  }

  function refreshSession() {
    if (!state.activeId) return;
    call('get', [state.activeId]).then(function (res) {
      if (!res.ok) return;
      state.session = res.data;
      renderStage();
      renderRight();
      if (state.tab === 'investigation' || state.tab === 'agents' || state.tab === 'evidence') renderMain();
    });
  }

  function renderStage() {
    var host = slot('stage');
    if (!host) return;
    clear(host);
    var stage = state.session && state.session.stage;
    var idx = STAGES.indexOf(stage);
    STAGES.forEach(function (id, i) {
      var node = el('span', 'rl-stage' + (i === idx ? ' is-current' : '') + (i < idx ? ' is-done' : ''), STAGE_LABEL[id] || id);
      host.appendChild(node);
    });
    if (state.session && state.session.progress != null) {
      host.appendChild(core().progressBar(state.session.progress));
    }
  }

  function renderLeft() {
    var host = slot('left');
    if (!host) return;
    clear(host);
    var section = state.host.dataset.rlSection || 'projects';
    if (section === 'projects' || section === 'recent') {
      var head = el('div', 'rl-list__head', section === 'projects' ? 'Recent investigations' : 'All sessions');
      host.appendChild(head);
      if (!state.sessions.length) {
        host.appendChild(core().empty('No investigations yet', 'Enter a question to begin.'));
        return;
      }
      state.sessions.forEach(function (s) {
        var row = el('button', 'rl-list__row' + (s.id === state.activeId ? ' is-active' : ''));
        row.type = 'button';
        row.appendChild(el('span', 'rl-list__title', s.question || 'Untitled investigation'));
        row.appendChild(el('span', 'rl-list__meta', (s.status || '') + ' · ' + (s.mode || '')));
        row.addEventListener('click', function () {
          state.activeId = s.id;
          state.session = s;
          refreshSession();
          renderLeft();
        });
        host.appendChild(row);
      });
      return;
    }
    if (section === 'reports') {
      call('reportList', [{}]).then(function (res) {
        if (!res.ok || host !== slot('left')) return;
        var list = Array.isArray(res.data) ? res.data : [];
        if (!list.length) { host.appendChild(core().empty('No reports yet')); return; }
        list.forEach(function (r) {
          var row = el('div', 'rl-list__row');
          row.appendChild(el('span', 'rl-list__title', r.title || 'Untitled report'));
          row.appendChild(el('span', 'rl-list__meta', r.format || ''));
          host.appendChild(row);
        });
      });
      return;
    }
    if (section === 'sources') {
      if (!state.sources.length) {
        call('status', []).then(function (res) {
          if (!res.ok || host !== slot('left')) return;
          state.sources = (res.data && res.data.sources) || [];
          renderLeft();
        });
        host.appendChild(core().empty('Loading sources…'));
        return;
      }
      state.sources.forEach(function (source) {
        var row = el('div', 'rl-list__row');
        row.appendChild(el('span', 'rl-list__title', source.label || source.id));
        row.appendChild(el('span', 'rl-list__meta', [source.enabled ? 'enabled' : 'disabled', source.configured ? 'configured' : 'no key', source.ready ? 'ready' : 'offline'].join(' · ')));
        host.appendChild(row);
      });
      return;
    }
    if (section === 'notebook') {
      var btn = el('button', 'rl-btn', 'Open notebook');
      btn.type = 'button';
      btn.addEventListener('click', function () { setTab('notebook'); });
      host.appendChild(btn);
    }
  }

  function renderRight() {
    var host = slot('right');
    if (!host) return;
    clear(host);
    var payload = (state.session && state.session.payload) || {};
    var sections = [
      ['Sources discovered', payload.sourcesDiscovered || payload.sources_discovered || payload.sources],
      ['Documents analysed', payload.documentsAnalyzed || payload.documents_analysed || payload.documents],
      ['Questions remaining', payload.questionsRemaining || payload.questions_remaining || payload.remainingQuestions],
      ['Evidence collected', payload.evidenceCount || payload.evidence_collected || (state.session && state.session.evidence && state.session.evidence.length)]
    ];
    sections.forEach(function (pair) {
      var card = el('div', 'rl-card rl-card--stat');
      card.appendChild(el('div', 'rl-card__label', pair[0]));
      var value = Array.isArray(pair[1]) ? pair[1].length : pair[1];
      card.appendChild(el('div', 'rl-card__value', value == null || value === '' ? '—' : String(value)));
      host.appendChild(card);
    });
    var findings = payload.keyFindings || payload.key_findings || [];
    if (Array.isArray(findings) && findings.length) {
      host.appendChild(el('div', 'rl-pane__subhead', 'Key findings'));
      findings.slice(0, 8).forEach(function (f) {
        var text = typeof f === 'string' ? f : (f && (f.text || f.claim || f.label)) || '';
        host.appendChild(el('div', 'rl-finding', String(text)));
      });
    }
    var errors = payload.errors || (state.session && state.session.errors) || [];
    if (Array.isArray(errors) && errors.length) {
      host.appendChild(el('div', 'rl-pane__subhead', 'Unavailable sources & errors'));
      errors.slice(0, 8).forEach(function (e) {
        var text = typeof e === 'string' ? e : (e && (e.message || e.reason)) || '';
        host.appendChild(el('div', 'rl-alert', String(text)));
      });
    }
  }

  function mountPanel(name, host) {
    var map = {
      agents: 'LabAgents', evidence: 'LabEvidence', compare: 'LabCompare',
      citations: 'LabGraph', chat: 'LabChat', notebook: 'LabNotebook'
    };
    var globalName = map[name];
    if (!globalName || !window[globalName] || typeof window[globalName].mount !== 'function') {
      host.appendChild(core().empty(globalName ? globalName + ' is not available' : 'Panel not available'));
      return;
    }
    var key = name;
    if (!state.mounted[key] || state.mounted[key].host !== host) {
      try { window[globalName].mount(host); } catch (err) { /* panel reports its own error */ }
      state.mounted[key] = { host: host, panel: window[globalName] };
    }
  }

  function renderMain() {
    var host = slot('main');
    if (!host) return;
    clear(host);
    var tab = state.tab;
    if (tab === 'investigation' || tab === 'review' || tab === 'verify' || tab === 'questions') {
      var panel = el('div', 'rl-investigation');
      var session = state.session;
      if (!session && !state.activeId) {
        panel.appendChild(core().empty('No active investigation', 'Ask a question above to start one.'));
      } else if (!session) {
        panel.appendChild(core().empty('Loading investigation…'));
      } else {
        panel.appendChild(el('h3', 'rl-section__title', session.question || 'Investigation'));
        panel.appendChild(el('div', 'rl-meta', 'Mode: ' + (session.mode || 'detailed') + ' · Status: ' + (session.status || 'unknown') + ' · Stage: ' + (session.stage || 'objective')));
        var payload = session.payload || {};
        var report = payload.report || payload.synthesis || {};
        if (typeof report === 'string') {
          panel.appendChild(el('pre', 'rl-report', report));
        } else if (report && typeof report === 'object') {
          Object.keys(report).forEach(function (key) {
            var value = report[key];
            var section = el('section', 'rl-report__section');
            section.appendChild(el('h4', 'rl-report__heading', key.replace(/[-_]/g, ' ')));
            section.appendChild(el('div', 'rl-report__body', typeof value === 'string' ? value : JSON.stringify(value, null, 2)));
            panel.appendChild(section);
          });
        }
        var errors = payload.errors || [];
        if (Array.isArray(errors) && errors.length) {
          panel.appendChild(el('h4', 'rl-section__title', 'Errors and unavailable sources'));
          errors.forEach(function (e) {
            panel.appendChild(el('div', 'rl-alert', typeof e === 'string' ? e : ((e && e.message) || JSON.stringify(e))));
          });
        }
      }
      host.appendChild(panel);
      return;
    }
    mountPanel(tab, host);
  }

  function renderAll() {
    if (!state.host) return;
    renderStage();
    renderLeft();
    renderMain();
    renderRight();
  }

  function mount(host) {
    if (!host) return;
    state.host = host;
    clear(host);
    host.appendChild(shell());
    var first = state.host.querySelector('[data-rl-nav="projects"]');
    if (first) first.classList.add('is-active');
    var activeTab = state.host.querySelector('[data-tab="' + state.tab + '"]');
    if (activeTab) activeTab.classList.add('is-active');
    renderAll();
    loadSessions();
    subscribe();
  }

  function loadSessions() {
    call('list', [{}]).then(function (res) {
      if (!res.ok) return;
      var list = res.data;
      if (list && !Array.isArray(list) && Array.isArray(list.sessions)) list = list.sessions;
      state.sessions = Array.isArray(list) ? list : [];
      if (!state.activeId && state.sessions.length) state.activeId = state.sessions[0].id;
      if (state.activeId && !state.session) refreshSession();
      renderLeft();
    });
  }

  function subscribe() {
    if (state.unsub || !bus() || typeof bus().onEvent !== 'function') return;
    state.unsub = bus().onEvent(function (event) {
      var payload = event && event.payload ? event.payload : event;
      if (!payload || (payload.sessionId && payload.sessionId !== state.activeId)) return;
      if (payload.type === 'done' || payload.type === 'error' || payload.type === 'stage' || payload.type === 'agent') {
        refreshSession();
      }
    });
  }

  function activate() { if (state.host) renderAll(); }
  function dispose() {
    if (state.unsub) { try { state.unsub(); } catch (_) {} state.unsub = null; }
  }

  return {
    mount: mount,
    render: activate,
    activate: activate,
    setTab: setTab,
    dispose: dispose,
    state: state
  };
});
