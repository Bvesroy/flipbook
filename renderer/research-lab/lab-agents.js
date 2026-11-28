/* ============================================================================
   Research Lab — transparent agent-process panel.

   This panel is a *view of reported work*. It never invents an agent, a stage,
   a percentage or a finding: stages come from the locked stage list, agents and
   statuses come from the session the main process hands back, and progress is
   drawn only when the engine reports a finite number.

   Two visual promises are enforced here rather than described:

     * status is a word plus a dot, never colour alone;
     * model-written text is always inside a clearly tagged hypothesis block,
       visually separate from retrieved evidence. This panel shows the *work*,
       not proof.

   Renderer has no Node access. All privileged operations go through the
   preload bridge `window.flipbook.lab`. Helpers are taken from
   `window.LabCore` when present, with local fallbacks so the panel stays
   renderable in a bare DOM harness during a parallel build.

   Global published: window.LabAgents = { mount, render, dispose }
   ========================================================================== */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LabAgents = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  /* Mirror of main/research-lab/contracts.js STAGES (lines 43-53). The
     renderer cannot require main code, so the ordered vocabulary is copied
     verbatim rather than re-derived. */
  var STAGES = [
    { id: 'objective', label: 'Understanding the objective', order: 1 },
    { id: 'decompose', label: 'Decomposing the question', order: 2 },
    { id: 'discover', label: 'Discovering sources', order: 3 },
    { id: 'retrieve', label: 'Retrieving documents', order: 4 },
    { id: 'extract', label: 'Extracting evidence', order: 5 },
    { id: 'compare', label: 'Comparing findings', order: 6 },
    { id: 'gaps', label: 'Identifying gaps', order: 7 },
    { id: 'synthesize', label: 'Synthesizing report', order: 8 },
    { id: 'done', label: 'Complete', order: 9 }
  ];

  var STATUS_WORD = {
    queued: 'Queued', running: 'Running', waiting: 'Waiting',
    paused: 'Paused', done: 'Complete', failed: 'Failed',
    cancelled: 'Cancelled', error: 'Failed'
  };
  var SESSION_WORD = {
    queued: 'Starting', running: 'Running', paused: 'Paused',
    cancelled: 'Cancelled', done: 'Complete', error: 'Failed'
  };
  var TERMINAL = { cancelled: 1, done: 1, error: 1 };
  var ACTIVE_AGENT = { queued: 1, running: 1, waiting: 1 };
  var RETRYABLE_AGENT = { failed: 1, cancelled: 1 };
  /* Events that can actually change what this panel draws. */
  var RELEVANT_EVENT = {
    session: 1, stage: 1, agent: 1, evidence: 1,
    progress: 1, done: 1, error: 1
  };
  var ROLE_LABEL = {
    physics: 'Physics specialist', chemistry: 'Chemistry specialist',
    engineering: 'Engineering specialist', academic: 'Academic researcher',
    critic: 'Critical reviewer', synthesizer: 'Synthesizer',
    general: 'Generalist'
  };
  var SYNC_DELAY_MS = 90;

  var state = {
    host: null,
    session: null,
    sessionId: null,
    subscribed: false,
    unsubscribe: null,
    syncTimer: null,
    lastSignature: 'none',
    notice: null
  };

  /* ------------------------------------------------------------- helpers -- */

  function core() {
    return (typeof window !== 'undefined' && window.LabCore) || {};
  }

  function bridge() {
    return (typeof window !== 'undefined' && window.flipbook && window.flipbook.lab) || null;
  }

  function el(tag, className, text) {
    var C = core();
    if (typeof C.el === 'function') {
      try {
        var made = C.el(tag, className, text);
        if (made && typeof made.appendChild === 'function') return made;
      } catch (_) { /* fall back to local DOM construction */ }
    }
    var node = document.createElement(tag);
    if (className) node.className = String(className);
    if (text != null && text !== '') node.textContent = String(text);
    return node;
  }

  function clear(host) {
    if (!host) return;
    var C = core();
    if (typeof C.clear === 'function') {
      try { C.clear(host); return; } catch (_) { /* fall back */ }
    }
    while (host.firstChild) host.removeChild(host.firstChild);
  }

  function escapeHtml(value) {
    var text = value == null ? '' : String(value);
    var C = core();
    if (typeof C.escapeHtml === 'function') {
      try { return String(C.escapeHtml(text)); } catch (_) { /* fall back */ }
    }
    var map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return text.replace(/[&<>"']/g, function (ch) { return map[ch]; });
  }

  /** Normalize the {ok,data,code,message} envelope through LabCore.unwrap. */
  function unwrap(result) {
    var C = core();
    if (typeof C.unwrap === 'function') {
      try {
        var value = C.unwrap(result);
        if (value && typeof value === 'object' && typeof value.ok === 'boolean') {
          return value.ok
            ? { ok: true, data: value.data }
            : { ok: false, error: value.message || value.code || 'Request failed.' };
        }
        return { ok: true, data: value };
      } catch (err) {
        if (result && result.ok === true) return { ok: true, data: result.data };
        return {
          ok: false,
          error: (err && err.message ? String(err.message) : '') ||
            (result && (result.message || result.code)) || 'Request failed.'
        };
      }
    }
    if (!result || typeof result !== 'object') {
      return { ok: false, error: 'No response from Research Lab.' };
    }
    if (typeof result.ok === 'boolean') {
      return result.ok
        ? { ok: true, data: result.data }
        : { ok: false, error: result.message || result.code || 'Request failed.' };
    }
    return { ok: true, data: result };
  }

  /** A real fraction from the engine, or null when nothing was reported. */
  function progressPercent(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) return null;
    // Schema stores a 0..1 REAL; tolerate a pre-formatted 0..100 value too.
    return Math.max(0, Math.min(100, n > 1 ? Math.round(n) : Math.round(n * 100)));
  }

  function progressLabel(value) {
    var C = core();
    if (typeof C.progress === 'function') {
      try {
        var made = C.progress(value);
        if (typeof made === 'string' || typeof made === 'number') return String(made);
      } catch (_) { /* fall back */ }
    }
    var pct = progressPercent(value);
    return pct == null ? 'Not reported' : pct + '%';
  }

  function safeStringify(value) {
    try { return JSON.stringify(value); } catch (_) { return ''; }
  }

  function short(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, 240);
  }

  function call(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    var lab = bridge();
    if (!lab || typeof lab[name] !== 'function') {
      return Promise.resolve({
        ok: false,
        code: 'unavailable',
        error: 'Research Lab bridge method "' + name + '" is unavailable in this build.'
      });
    }
    try {
      return Promise.resolve(lab[name].apply(lab, args)).then(unwrap);
    } catch (err) {
      return Promise.resolve({
        ok: false,
        code: 'internal',
        error: (err && err.message ? String(err.message) : 'Research Lab request failed.')
      });
    }
  }

  function setNotice(text, isError) {
    state.notice = text ? { text: String(text), error: !!isError } : null;
    if (!state.host) return;
    var node = state.host.querySelector('.rl-agents__notice');
    if (!node) return;
    clear(node);
    node.className = 'rl-agents__notice' + (state.notice && state.notice.error ? ' rl-agents__notice--error' : '');
    if (state.notice) node.appendChild(el('span', 'rl-agents__notice-text', state.notice.text));
  }

  function invoke(name, args, successText) {
    return call.apply(null, [name].concat(args || [])).then(function (result) {
      if (!result.ok) {
        setNotice(result.error, true);
        return false;
      }
      setNotice(successText, false);
      syncNow(true);
      return true;
    });
  }

  /* ------------------------------------------------------------ rendering -- */

  function statusPill(status) {
    var value = String(status || 'queued');
    var pill = el('span', 'rl-agents__status');
    pill.setAttribute('data-status', value);
    pill.appendChild(el('span', 'rl-agents__status-dot', ''));
    pill.appendChild(el('span', 'rl-agents__status-word', STATUS_WORD[value] || value.replace(/-/g, ' ')));
    return pill;
  }

  function labeledText(label, value, className) {
    var row = el('div', className);
    row.appendChild(el('span', 'rl-agents__field-label', label));
    var body = el('span', 'rl-agents__field-value', '');
    // Escaped assignment: engine/model text can contain markup characters.
    body.innerHTML = escapeHtml(value);
    row.appendChild(body);
    return row;
  }

  function taskSummary(task) {
    if (task == null) return 'No task detail was reported.';
    if (typeof task === 'string') return short(task) || 'No task detail was reported.';
    if (Array.isArray(task)) {
      var parts = task.slice(0, 5).map(short).filter(Boolean);
      return parts.length ? parts.join(' · ') : 'No task detail was reported.';
    }
    if (typeof task === 'object') {
      var keys = ['summary', 'description', 'goal', 'objective', 'question', 'title', 'text', 'task'];
      for (var i = 0; i < keys.length; i++) {
        if (short(task[keys[i]])) return short(task[keys[i]]);
      }
      if (Array.isArray(task.subtasks)) {
        var subs = task.subtasks.slice(0, 5).map(short).filter(Boolean);
        if (subs.length) return subs.join(' · ');
      }
    }
    return 'No task detail was reported.';
  }

  function findingsText(findings) {
    if (findings == null) return '';
    if (typeof findings === 'string') return short(findings);
    if (typeof findings === 'object') {
      var keys = ['summary', 'analysis', 'text', 'conclusion'];
      for (var i = 0; i < keys.length; i++) {
        if (short(findings[keys[i]])) return short(findings[keys[i]]);
      }
      if (Array.isArray(findings.claims)) {
        return findings.claims.slice(0, 3).map(short).filter(Boolean).join(' · ');
      }
    }
    return '';
  }

  function errorText(error) {
    if (error == null) return '';
    if (typeof error === 'string') return short(error);
    if (typeof error === 'object') {
      return short(error.message || error.reason || error.code) || short(safeStringify(error)) || 'Unknown error';
    }
    return short(error);
  }

  function progressBar(value, className) {
    var wrap = el('div', className);
    var pct = progressPercent(value);
    if (pct == null) {
      wrap.appendChild(el('span', 'rl-agents__progress-unreported', 'Progress not reported by the engine'));
      return wrap;
    }
    var track = el('div', 'rl-agents__progress-track');
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.setAttribute('aria-valuenow', String(pct));
    var fill = el('div', 'rl-agents__progress-fill', '');
    fill.style.width = pct + '%';
    track.appendChild(fill);
    wrap.appendChild(track);
    wrap.appendChild(el('span', 'rl-agents__progress-label', progressLabel(value)));
    return wrap;
  }

  function button(label, className, enabled, handler) {
    var node = el('button', className, label);
    node.setAttribute('type', 'button');
    if (!enabled) node.disabled = true;
    if (enabled && typeof handler === 'function') {
      node.addEventListener('click', function () { handler(); });
    }
    return node;
  }

  function legend() {
    var box = el('div', 'rl-agents__legend');
    var fact = el('span', 'rl-agents__legend-item rl-agents__legend-fact');
    fact.appendChild(el('span', 'rl-agents__legend-swatch', ''));
    fact.appendChild(el('span', 'rl-agents__legend-text', 'Retrieved evidence — reported source facts'));
    var hypothesis = el('span', 'rl-agents__legend-item rl-agents__legend-hypothesis');
    hypothesis.appendChild(el('span', 'rl-agents__legend-swatch', ''));
    hypothesis.appendChild(el('span', 'rl-agents__legend-text', 'Agent analysis — hypotheses, not verified evidence'));
    box.appendChild(fact);
    box.appendChild(hypothesis);
    return box;
  }

  function stagesBlock(session) {
    var box = el('section', 'rl-agents__stages-block');
    box.appendChild(el('h3', 'rl-agents__section-title', 'Research stages'));
    var currentIndex = -1;
    var reported = String(session.stage || '');
    for (var i = 0; i < STAGES.length; i++) {
      if (STAGES[i].id === reported) currentIndex = i;
    }
    var list = el('ol', 'rl-agents__stages');
    for (var j = 0; j < STAGES.length; j++) {
      var stage = STAGES[j];
      var item = el('li', 'rl-agents__stage');
      item.setAttribute('data-stage', stage.id);
      if (j === currentIndex) item.className += ' rl-agents__stage--current';
      else if (currentIndex >= 0 && j < currentIndex) item.className += ' rl-agents__stage--done';
      else item.className += ' rl-agents__stage--pending';
      item.appendChild(el('span', 'rl-agents__stage-order', String(stage.order)));
      item.appendChild(el('span', 'rl-agents__stage-label', stage.label));
      if (j === currentIndex) item.appendChild(el('span', 'rl-agents__stage-current-tag', 'Current'));
      list.appendChild(item);
    }
    box.appendChild(list);
    if (currentIndex < 0 && reported) {
      box.appendChild(el('p', 'rl-agents__stage-note',
        'Current stage was reported as "' + reported + '", which is outside the standard sequence.'));
    }
    return box;
  }

  function sessionControls(session) {
    var row = el('div', 'rl-agents__controls');
    var id = session.id;
    var status = String(session.status || 'queued');
    var canPause = status === 'queued' || status === 'running';
    var canResume = status === 'paused';
    var canCancel = !TERMINAL[status];
    row.appendChild(button('Pause session', 'rl-agents__btn rl-agents__btn--pause', canPause, function () {
      void invoke('pause', [id], 'Pause request sent.');
    }));
    row.appendChild(button('Resume session', 'rl-agents__btn rl-agents__btn--resume', canResume, function () {
      void invoke('resume', [id], 'Resume request sent.');
    }));
    row.appendChild(button('Cancel session', 'rl-agents__btn rl-agents__btn--cancel', canCancel, function () {
      void invoke('cancel', [id], 'Cancel request sent. Work already reported stays available.');
    }));
    return row;
  }

  function agentCard(agent, sessionId) {
    var data = agent || {};
    var status = String(data.status || 'queued');
    var card = el('article', 'rl-agents__agent');
    card.setAttribute('data-agent-id', data.id || '');
    card.setAttribute('data-role', data.role || 'general');
    card.setAttribute('data-status', status);

    var head = el('div', 'rl-agents__agent-head');
    head.appendChild(el('span', 'rl-agents__role', ROLE_LABEL[data.role] || data.role || 'Agent'));
    head.appendChild(el('span', 'rl-agents__agent-label', data.label || data.role || 'Agent'));
    head.appendChild(statusPill(status));
    card.appendChild(head);

    card.appendChild(progressBar(data.progress, 'rl-agents__agent-progress'));
    card.appendChild(labeledText('Task', taskSummary(data.task), 'rl-agents__task'));

    var findings = findingsText(data.findings);
    if (findings) {
      var hypothesis = el('div', 'rl-agents__hypothesis');
      hypothesis.appendChild(el('span', 'rl-agents__hypothesis-tag',
        'Hypothesis — agent analysis, not verified evidence'));
      hypothesis.appendChild(labeledText('Analysis', findings, 'rl-agents__findings'));
      card.appendChild(hypothesis);
    }

    var error = errorText(data.error);
    if (error) {
      var errRow = el('div', 'rl-agents__error');
      errRow.appendChild(el('span', 'rl-agents__field-label', 'Error'));
      var errBody = el('span', 'rl-agents__field-value', '');
      errBody.innerHTML = escapeHtml(error);
      errRow.appendChild(errBody);
      card.appendChild(errRow);
    }

    var evidenceIds = Array.isArray(data.evidence) ? data.evidence.length : 0;
    card.appendChild(el('p', 'rl-agents__evidence-ref',
      'Referenced evidence ids: ' + evidenceIds + ' (see the Evidence panel for retrieved text)'));

    var actions = el('div', 'rl-agents__agent-actions');
    var lab = bridge();
    var canCancelAgent = !!ACTIVE_AGENT[status] && !!lab &&
      typeof lab.cancelAgent === 'function';
    var canRetry = !!RETRYABLE_AGENT[status] && !!lab &&
      typeof lab.retryAgent === 'function';
    actions.appendChild(button('Cancel agent', 'rl-agents__btn rl-agents__btn--agent-cancel',
      canCancelAgent, function () {
        void invoke('cancelAgent', [sessionId, data.id], 'Cancel request sent for this agent.');
      }));
    actions.appendChild(button('Retry agent', 'rl-agents__btn rl-agents__btn--agent-retry',
      canRetry, function () {
        void invoke('retryAgent', [sessionId, data.id], 'Retry request sent for this agent.');
      }));
    if (lab && !canCancelAgent && !!ACTIVE_AGENT[status]) {
      actions.appendChild(el('span', 'rl-agents__action-note',
        'Per-agent cancellation is not available in this build.'));
    }
    card.appendChild(actions);
    return card;
  }

  function emptyState() {
    var box = el('div', 'rl-agents__empty');
    box.appendChild(el('p', 'rl-agents__empty-title', 'No research session is running.'));
    box.appendChild(el('p', 'rl-agents__empty-detail',
      'Start a Research Lab session to watch each stage and each specialist as the main process reports them. Nothing is shown here until a session exists.'));
    return box;
  }

  /* --------------------------------------------------------- live updates -- */

  function signature(session) {
    if (!session) return 'none';
    var parts = [session.id, session.status, session.stage, session.progress];
    var agents = Array.isArray(session.agents) ? session.agents : [];
    var evidence = Array.isArray(session.evidence) ? session.evidence : [];
    parts.push('a' + agents.length, 'e' + evidence.length);
    for (var i = 0; i < agents.length; i++) {
      var a = agents[i] || {};
      parts.push(a.id, a.status, a.progress, a.updatedAt,
        a.error ? safeStringify(a.error) : '');
    }
    return parts.join('|');
  }

  function syncNow(force) {
    if (!state.sessionId) return Promise.resolve(false);
    var id = state.sessionId;
    return call('get', id).then(function (result) {
      if (!result.ok || !result.data) {
        setNotice(result.error || 'The session could not be refreshed.', true);
        return false;
      }
      var nextSignature = signature(result.data);
      if (!force && nextSignature === state.lastSignature) return false;
      state.lastSignature = nextSignature;
      render(result.data);
      return true;
    });
  }

  function scheduleSync() {
    if (state.syncTimer) return;
    state.syncTimer = setTimeout(function () {
      state.syncTimer = null;
      void syncNow(false);
    }, SYNC_DELAY_MS);
  }

  function onLabEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (!state.sessionId) return;
    if (event.sessionId != null && String(event.sessionId) !== String(state.sessionId)) return;
    var type = String(event.type || '');
    if (!RELEVANT_EVENT[type]) return;

    // A full session in the event is cheaper and fresher than another IPC read.
    var payload = event.payload;
    if (type === 'session' && payload && payload.id && (payload.status || payload.agents)) {
      var nextSignature = signature(payload);
      if (nextSignature !== state.lastSignature) {
        state.lastSignature = nextSignature;
        render(payload);
      }
      return;
    }
    scheduleSync();
  }

  function subscribe() {
    if (state.subscribed) return;
    var lab = bridge();
    if (!lab || typeof lab.onEvent !== 'function') return;
    state.subscribed = true;
    var off = lab.onEvent(onLabEvent);
    if (typeof off === 'function') state.unsubscribe = off;
    else if (off && typeof off.unsubscribe === 'function') {
      state.unsubscribe = function () { off.unsubscribe(); };
    }
  }

  /* ------------------------------------------------------------ public API -- */

  function render(session) {
    if (session && typeof session === 'object') {
      state.session = session;
      if (session.id != null) state.sessionId = String(session.id);
    } else if (arguments.length) {
      state.session = null;
      state.sessionId = null;
    }
    var current = state.session;
    if (current) state.lastSignature = signature(current);
    if (!state.host) return;

    clear(state.host);
    var rootBox = el('div', 'rl-agents');
    if (!current) {
      rootBox.appendChild(emptyState());
      state.host.appendChild(rootBox);
      return;
    }

    var header = el('header', 'rl-agents__header');
    header.appendChild(el('h2', 'rl-agents__question', current.question || 'Untitled research question'));
    var meta = el('div', 'rl-agents__meta');
    var pill = el('span', 'rl-agents__session-status');
    pill.setAttribute('data-status', String(current.status || 'queued'));
    pill.appendChild(el('span', 'rl-agents__status-dot', ''));
    pill.appendChild(el('span', 'rl-agents__status-word',
      SESSION_WORD[String(current.status || 'queued')] ||
      String(current.status || 'queued').replace(/-/g, ' ')));
    meta.appendChild(pill);
    meta.appendChild(el('span', 'rl-agents__mode', 'Mode: ' + (current.mode || 'detailed')));
    header.appendChild(meta);
    header.appendChild(progressBar(current.progress, 'rl-agents__session-progress'));
    header.appendChild(sessionControls(current));
    var notice = el('div', 'rl-agents__notice', '');
    if (state.notice) {
      notice.className = 'rl-agents__notice' + (state.notice.error ? ' rl-agents__notice--error' : '');
      notice.appendChild(el('span', 'rl-agents__notice-text', state.notice.text));
    }
    header.appendChild(notice);
    rootBox.appendChild(header);

    rootBox.appendChild(stagesBlock(current));
    rootBox.appendChild(legend());

    var agents = Array.isArray(current.agents) ? current.agents : [];
    var list = el('section', 'rl-agents__agents');
    list.appendChild(el('h3', 'rl-agents__section-title',
      'Specialists (' + agents.length + ')'));
    if (!agents.length) {
      list.appendChild(el('p', 'rl-agents__agents-empty',
        'No specialist has been assigned yet. Agents appear here as soon as the main process creates them.'));
    } else {
      for (var i = 0; i < agents.length; i++) {
        list.appendChild(agentCard(agents[i], current.id));
      }
    }
    rootBox.appendChild(list);

    state.host.appendChild(rootBox);
  }

  function mount(host) {
    if (!host) return api;
    state.host = host;
    subscribe();
    render(state.session || null);
    return api;
  }

  function dispose() {
    if (state.syncTimer) {
      clearTimeout(state.syncTimer);
      state.syncTimer = null;
    }
    if (typeof state.unsubscribe === 'function') {
      try { state.unsubscribe(); } catch (_) { /* already detached */ }
    }
    state.unsubscribe = null;
    state.subscribed = false;
    state.session = null;
    state.sessionId = null;
    state.lastSignature = 'none';
    state.notice = null;
    if (state.host) clear(state.host);
    state.host = null;
  }

  var api = { mount: mount, render: render, dispose: dispose };
  return api;
});
