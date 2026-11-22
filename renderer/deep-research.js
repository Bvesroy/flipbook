/* ============================================================================
   Deep Research — the renderer.

   This is the dashboard for a live research session. It is a *view*: it starts
   a session, watches `agents:event`, and draws what the main process reports.
   It computes no progress, invents no agent, and never marks a paper verified
   on its own.

   Three product rules are enforced here rather than described:

     * an empty state is a sentence, not a spinner — before a session exists the
       panel says what Deep Research does and how long it takes;
     * status is word + dot, never colour alone;
     * the collection is separated from the rejected list, and the rejected list
       says why each record was left out. A shorter list with reasons is more
       trustworthy than a longer one without them.

   The module registers itself as the `deepResearch` drawer panel and injects a
   single `Start Deep Research` button into the Discover surface's action row.
   It reads the active document from the app's existing model — it does not keep
   its own idea of "the open book".
   ========================================================================== */
(() => {
  'use strict';

  const PANEL = 'deepResearch';
  const REFRESH_MS = 160;

  const state = {
    sessionId: null,
    session: null,
    sessions: [],
    loading: false,
    error: null,
    expanded: new Set(),
    findings: new Map(),
    host: null,
    ctx: null,
    timer: null,
    elapsedTimer: null,
    refreshTimer: null,
    startedAt: 0,
    startButton: null,
    subscribed: false
  };

  const listeners = new Set();
  let unsubscribe = null;

  function api() {
    return (window.flipbook && window.flipbook.agents) || null;
  }

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) {
      try { return window.Icons.icon(name, { size: size || 13 }); } catch (_) { /* fall through */ }
    }
    const span = document.createElement('span');
    span.dataset.icon = name || 'dot';
    span.style.width = `${size || 13}px`;
    span.style.height = `${size || 13}px`;
    return span;
  }

  /** The document the reader is actually looking at. */
  function activeBookId() {
    const spaces = window.Spaces;
    if (spaces && spaces.ctx && spaces.ctx.activeBookId != null) return Number(spaces.ctx.activeBookId);
    if (window.Reader && typeof window.Reader.isOpen === 'function' && window.Reader.isOpen()) return Number(window.Reader.bookId);
    if (window.Store && window.Store.state && window.Store.state.bookId != null) return Number(window.Store.state.bookId);
    return null;
  }

  function toast(message) {
    if (window.Spaces && typeof window.Spaces.toast === 'function') {
      try { window.Spaces.toast(message); return; } catch (_) { /* fall through */ }
    }
    if (window.FB && typeof window.FB.toast === 'function') {
      try { window.FB.toast(message); return; } catch (_) { /* fall through */ }
    }
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.round(Number(ms) / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return minutes ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`;
  }

  function when(iso) {
    if (!iso) return '';
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) return '';
    const diff = Date.now() - at;
    if (diff < 60_000) return 'just now';
    if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
    return new Date(at).toLocaleDateString();
  }

  const STATUS_WORD = {
    queued: 'Queued',
    running: 'Running',
    waiting: 'Waiting',
    paused: 'Paused',
    done: 'Complete',
    failed: 'Failed',
    cancelled: 'Cancelled',
    skipped: 'Skipped'
  };

  const SESSION_WORD = {
    queued: 'Starting',
    profiling: 'Analysing',
    researching: 'Researching',
    verifying: 'Verifying',
    synthesizing: 'Consolidating',
    done: 'Complete',
    paused: 'Paused',
    cancelled: 'Cancelled',
    error: 'Failed'
  };

  const TERMINAL = new Set(['done', 'cancelled', 'error']);

  /* ------------------------------------------------------------- events -- */

  function subscribe() {
    if (state.subscribed) return;
    const bridge = api();
    if (!bridge || typeof bridge.onEvent !== 'function') return;
    state.subscribed = true;
    unsubscribe = bridge.onEvent((event) => {
      if (!event || typeof event !== 'object') return;
      // A session event tells us which session this window is watching.
      if (event.type === 'session' && event.session && !state.sessionId) {
        state.sessionId = event.session.id;
      }
      if (state.sessionId && event.sessionId && event.sessionId !== state.sessionId) return;
      if (event.type === 'done') {
        if (event.session) state.session = event.session;
        render();
        return;
      }
      if (event.type === 'session' && event.session && event.session.id === state.sessionId) {
        state.session = event.session;
        render();
        return;
      }
      scheduleRefresh();
    });
  }

  function scheduleRefresh() {
    if (state.refreshTimer) return;
    state.refreshTimer = setTimeout(() => {
      state.refreshTimer = null;
      void refresh({ quiet: true });
    }, REFRESH_MS);
  }

  /* ---------------------------------------------------------- data layer -- */

  async function refresh({ quiet = false } = {}) {
    const bridge = api();
    if (!bridge) return;
    if (!state.sessionId) {
      const bookId = activeBookId();
      if (bookId == null) {
        state.session = null;
        state.sessions = await loadSessions(bridge);
        render();
        return;
      }
      // Adopt a running session for this document, if one exists.
      const sessions = await loadSessions(bridge);
      state.sessions = sessions;
      const live = sessions.find((entry) => entry.live && Number(entry.bookId) === bookId);
      if (live) state.sessionId = live.id;
      else {
        state.session = null;
        render();
        return;
      }
    }
    if (!quiet) state.loading = true;
    render();
    const result = await bridge.session(state.sessionId);
    state.loading = false;
    if (!result || result.ok === false) {
      state.error = (result && result.error) || 'The research session could not be read.';
      state.session = null;
      render();
      return;
    }
    state.error = null;
    state.session = result.session;
    state.sessions = await loadSessions(bridge);
    render();
  }

  async function loadSessions(bridge) {
    try {
      const list = await bridge.sessions({ limit: 12 });
      return Array.isArray(list) ? list : [];
    } catch (err) {
      return [];
    }
  }

  async function inspect(agentId) {
    const bridge = api();
    if (!bridge || !state.sessionId) return;
    if (!state.findings.has(agentId)) {
      state.findings.set(agentId, { loading: true });
      render();
      const result = await bridge.inspect({ sessionId: state.sessionId, agentId, limit: 40 });
      state.findings.set(agentId, result && result.ok ? result : { error: (result && result.error) || 'No findings.' });
      render();
    }
    if (state.expanded.has(agentId)) state.expanded.delete(agentId);
    else state.expanded.add(agentId);
    render();
  }

  async function start() {
    const bridge = api();
    if (!bridge) {
      toast('Deep research is not available in this build.');
      return;
    }
    const bookId = activeBookId();
    if (bookId == null) {
      toast('Open a paper first — Deep Research works from the document you are reading.');
      return;
    }
    if (state.starting) return;
    state.starting = true;
    renderStartButton();
    const result = await bridge.start({ bookId });
    state.starting = false;
    if (!result || result.ok === false) {
      toast((result && result.error) || 'The research session could not start.');
      renderStartButton();
      return;
    }
    state.sessionId = result.sessionId;
    state.session = result.session;
    state.findings.clear();
    state.expanded.clear();
    openPanel();
    void refresh();
  }

  async function control(action) {
    const bridge = api();
    if (!bridge || !state.sessionId) return;
    try {
      if (action === 'pause') await bridge.pause(state.sessionId);
      else if (action === 'resume') await bridge.resume(state.sessionId);
      else if (action === 'cancel') await bridge.cancel(state.sessionId);
    } catch (err) {
      toast('The research session did not accept that command.');
    }
    void refresh();
  }

  async function agentAction(agentId, action) {
    const bridge = api();
    if (!bridge || !state.sessionId) return;
    try {
      if (action === 'retry') await bridge.retryAgent(state.sessionId, agentId);
      else if (action === 'cancel') await bridge.cancelAgent(state.sessionId, agentId);
    } catch (err) {
      toast('That agent did not accept the command.');
    }
    void refresh();
  }

  function openExternal(url) {
    const safe = String(url || '');
    if (!/^https?:\/\//i.test(safe)) return;
    const bridge = window.flipbook && window.flipbook.discovery;
    if (bridge && typeof bridge.openExternal === 'function') {
      void bridge.openExternal(safe);
      return;
    }
    window.open(safe, '_blank', 'noopener');
  }

  function openPanel() {
    if (window.Spaces && typeof window.Spaces.open === 'function') {
      try { window.Spaces.open(PANEL); return; } catch (_) { /* panel not registered yet */ }
    }
  }

  /* ------------------------------------------------------------- render -- */

  function render() {
    renderStartButton();
    const host = state.host;
    if (!host) return;
    const session = state.session;
    if (!session) {
      host.textContent = '';
      host.append(renderIdle());
      return;
    }
    host.textContent = '';
    host.append(renderSession(session));
    startElapsed(session);
  }

  function renderIdle() {
    const wrap = node('div', 'dr-panel');
    wrap.dataset.drIdle = '1';

    const head = node('div', 'dr-head');
    const text = node('div', 'dr-head__text');
    text.append(node('h2', 'dr-title', 'Deep Research'));
    text.append(node('p', 'dr-sub', 'A team of research agents reads the open paper, searches the configured academic sources, verifies what it finds, and builds a collection you can check.'));
    head.append(text);
    wrap.append(head);

    const bookId = activeBookId();
    const actions = node('div', 'dr-actions');
    const startBtn = node('button', 'dr-btn dr-btn--primary', state.starting ? 'Starting…' : 'Start Deep Research');
    startBtn.type = 'button';
    startBtn.disabled = bookId == null || state.starting;
    startBtn.addEventListener('click', () => void start());
    actions.append(startBtn);
    wrap.append(actions);

    if (bookId == null) {
      wrap.append(node('p', 'dr-note', 'Open a paper to start. The session uses the document on screen, its extracted text and its identifiers.'));
    }

    const empty = node('div', 'dr-empty');
    empty.append(node('span', 'dr-empty__title', 'What runs'));
    empty.append(node('span', null, 'Paper analysis · Semantic discovery · Citation network · arXiv · Academic databases · Archive catalogue · Web pages · Technical deep-dive · Research gaps · Verification. Extra agents appear when a new direction is found.'));
    wrap.append(empty);

    wrap.append(node('p', 'dr-note', 'Sources, API keys and archive access are the ones already configured in Settings → Research. Nothing is downloaded and no key reaches this window.'));

    if (state.sessions.length) {
      wrap.append(node('div', 'dr-section-title', `Previous sessions`));
      const list = node('ul', 'dr-list');
      for (const entry of state.sessions.slice(0, 8)) {
        list.append(renderSessionRow(entry));
      }
      wrap.append(list);
    }
    return wrap;
  }

  function renderSessionRow(entry) {
    const li = node('li');
    const row = node('button', 'dr-session-row');
    row.type = 'button';
    const text = node('div', 'dr-session-row__text');
    text.append(node('div', 'dr-session-row__title', entry.title || `Document ${entry.bookId}`));
    const counters = entry.counters || {};
    const bits = [
      SESSION_WORD[entry.status] || entry.status,
      entry.live ? 'running now' : when(entry.createdAt),
      counters.discovered ? `${counters.discovered} found` : null,
      counters.papersDelivered ? `${counters.papersDelivered} delivered` : null
    ].filter(Boolean);
    text.append(node('div', 'dr-session-row__meta', bits.join(' · ')));
    row.append(text);
    row.addEventListener('click', () => {
      state.sessionId = entry.id;
      state.findings.clear();
      state.expanded.clear();
      void refresh();
      openPanel();
    });
    li.append(row);
    return li;
  }

  function renderSession(session) {
    const wrap = node('div', 'dr-panel');
    const counters = session.counters || {};
    const terminal = TERMINAL.has(session.status);

    // ---- header
    const head = node('div', 'dr-head');
    const text = node('div', 'dr-head__text');
    text.append(node('h2', 'dr-title', session.title || `Document ${session.bookId}`));
    const sub = [
      SESSION_WORD[session.status] || session.status,
      `${counters.agentsTotal || 0} agents`,
      session.model ? `model ${session.model}` : 'model-free where possible'
    ].join(' · ');
    text.append(node('p', 'dr-sub', sub));
    head.append(text);
    wrap.append(head);

    // ---- stage
    const stage = node('div', 'dr-stage');
    const dot = node('span', `dr-stage__dot${terminal ? '' : ' is-live'}`);
    stage.append(dot);
    stage.append(node('span', 'dr-stage__label', (session.stage && session.stage.label) || 'Working'));
    if (session.stageDetail) stage.append(node('span', 'dr-stage__detail', session.stageDetail));
    const elapsed = node('span', 'dr-stage__elapsed', formatDuration(session.elapsedMs));
    elapsed.dataset.drElapsed = '1';
    stage.append(elapsed);
    wrap.append(stage);

    // ---- controls
    const actions = node('div', 'dr-actions');
    if (!terminal) {
      if (session.status === 'paused') {
        actions.append(button('Resume', 'dr-btn', () => control('resume')));
      } else {
        actions.append(button('Pause', 'dr-btn', () => control('pause')));
      }
      actions.append(button('Cancel research', 'dr-btn dr-btn--danger', () => {
        if (window.confirm && !window.confirm('Cancel this research session? Results already verified are kept.')) return;
        void control('cancel');
      }));
    } else {
      const again = button('Research this paper again', 'dr-btn dr-btn--primary', () => void start());
      again.disabled = activeBookId() == null;
      actions.append(again);
      actions.append(button('New session', 'dr-btn', () => {
        state.sessionId = null;
        state.session = null;
        state.findings.clear();
        state.expanded.clear();
        void refresh();
      }));
    }
    const openDiscover = button('Open Discover', 'dr-btn dr-btn--quiet', () => {
      if (window.Store && window.Store.openDiscovery) window.Store.openDiscovery('discover');
    });
    actions.append(openDiscover);
    wrap.append(actions);

    // ---- counters
    wrap.append(renderCounters(counters));

    // ---- agents
    const agents = session.agents || [];
    const titleRow = node('div', 'dr-section-title');
    titleRow.append(node('span', null, 'Agents'));
    titleRow.append(node('span', 'dr-section-title__count', `${counters.agentsDone || 0}/${agents.length} complete`));
    wrap.append(titleRow);
    const list = node('div', 'dr-agents');
    for (const agent of agents) list.append(renderAgent(agent, session));
    wrap.append(list);

    // ---- results
    if (session.results) wrap.append(renderResults(session.results, session));
    else if (counters.discovered) {
      wrap.append(node('p', 'dr-note', `${counters.discovered} candidate papers found so far. The collection appears when verification finishes.`));
    }

    wrap.append(node('p', 'dr-note', session.disclosure || ''));
    return wrap;
  }

  function button(label, className, onClick) {
    const el = node('button', className, label);
    el.type = 'button';
    el.addEventListener('click', onClick);
    return el;
  }

  function renderCounters(counters) {
    const grid = node('div', 'dr-counters');
    const cells = [
      { label: 'Active agents', value: counters.agentsActive || 0, tone: counters.agentsActive ? 'is-accent' : '' },
      { label: 'Completed', value: counters.agentsDone || 0, tone: counters.agentsDone ? 'is-success' : '' },
      { label: 'Queued', value: counters.agentsQueued || 0 },
      { label: 'Failed', value: counters.agentsFailed || 0, tone: counters.agentsFailed ? 'is-danger' : '' },
      { label: 'Sources searched', value: counters.sourcesSearched || 0 },
      { label: 'Papers found', value: counters.discovered || 0 },
      { label: 'Verified', value: (counters.verified || 0) + (counters.corroborated || 0), tone: 'is-success' },
      { label: 'Duplicates removed', value: counters.duplicatesRemoved || 0 }
    ];
    if (counters.webPages) cells.push({ label: 'Pages read', value: counters.webPages });
    if (counters.gaps) cells.push({ label: 'Stated gaps', value: counters.gaps });
    for (const cell of cells) {
      const box = node('div', 'dr-counter');
      box.append(node('div', `dr-counter__value ${cell.tone || ''}`.trim(), String(cell.value)));
      box.append(node('div', 'dr-counter__label', cell.label));
      grid.append(box);
    }
    return grid;
  }

  function renderAgent(agent, session) {
    const card = node('article', `dr-agent is-${agent.status}`);
    card.dataset.agentId = agent.id;

    const top = node('div', 'dr-agent__top');
    top.append(node('span', `dr-agent__status is-${agent.status}`));
    top.append(node('span', 'dr-agent__name', agent.title));
    if (agent.dynamic) top.append(node('span', 'dr-agent__badge', 'spawned'));
    card.append(top);

    const task = node('div', 'dr-agent__task');
    task.append(node('span', 'dr-agent__task-text', agent.currentTask || STATUS_WORD[agent.status] || 'Queued'));
    if (agent.detail) task.append(node('span', 'dr-agent__detail', agent.detail));
    card.append(task);

    const bar = node('div', 'dr-agent__bar');
    const fill = node('div', 'dr-agent__bar-fill');
    const pct = Math.round(Math.max(0, Math.min(1, Number(agent.progress) || 0)) * 100);
    fill.style.width = `${pct}%`;
    bar.append(fill);
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(pct));
    bar.setAttribute('aria-label', `${agent.title} progress`);
    card.append(bar);

    const foot = node('div', 'dr-agent__foot');
    foot.append(node('span', 'dr-agent__counts', describeCounts(agent.counts)));
    if (agent.findings && agent.findings.length) {
      foot.append(button(`Findings ${agent.findings.length}`, 'dr-btn dr-btn--sm dr-btn--quiet', () => void inspect(agent.id)));
    }
    if (agent.status === 'failed') {
      foot.append(button('Retry', 'dr-btn dr-btn--sm', () => void agentAction(agent.id, 'retry')));
    }
    if (agent.status === 'running' || agent.status === 'queued') {
      foot.append(button('Stop', 'dr-btn dr-btn--sm', () => void agentAction(agent.id, 'cancel')));
    }
    card.append(foot);

    if (agent.summary) card.append(node('p', 'dr-agent__summary', agent.summary));
    if (agent.error) card.append(node('p', 'dr-agent__summary', `Stopped: ${agent.error}`));

    if (agent.notes && agent.notes.length) {
      const notes = node('ul', 'dr-agent__notes');
      for (const note of agent.notes.slice(-4)) notes.append(node('li', 'dr-agent__note', note));
      card.append(notes);
    }

    if (state.expanded.has(agent.id)) card.append(renderFindings(agent));
    return card;
  }

  function describeCounts(counts) {
    if (!counts || typeof counts !== 'object') return '';
    const parts = [];
    const labels = {
      submitted: 'submitted',
      verified: 'verified',
      corroborated: 'corroborated',
      rejected: 'unverified',
      queries: 'queries',
      citing: 'citing',
      cited: 'referenced',
      newer: 'newer',
      techniques: 'techniques',
      gaps: 'gaps',
      fetched: 'pages',
      answered: 'databases'
    };
    for (const [key, label] of Object.entries(labels)) {
      const value = Number(counts[key]);
      if (Number.isFinite(value) && value > 0) parts.push(`${value} ${label}`);
    }
    return parts.join(' · ');
  }

  function renderFindings(agent) {
    const box = node('div', 'dr-findings');
    const cached = state.findings.get(agent.id);
    if (!cached || cached.loading) {
      box.append(node('p', 'dr-note', 'Loading findings…'));
      return box;
    }
    if (cached.error) {
      box.append(node('p', 'dr-note', cached.error));
      return box;
    }
    if (!cached.papers || !cached.papers.length) {
      box.append(node('p', 'dr-note', 'This agent has not submitted a paper yet.'));
    } else {
      for (const paper of cached.papers.slice(0, 24)) {
        const row = node('div', 'dr-finding');
        row.append(node('div', 'dr-finding__title', paper.title));
        const meta = node('div', 'dr-finding__meta');
        if (paper.year) meta.append(node('span', null, String(paper.year)));
        if (paper.verification) meta.append(node('span', `dr-chip ${paper.verification === 'verified' ? 'dr-chip--verified' : paper.verification === 'corroborated' ? 'dr-chip--corroborated' : ''}`.trim(), paper.verification));
        if (paper.doi) meta.append(node('span', null, `doi:${paper.doi}`));
        if (paper.arxivId) meta.append(node('span', null, `arXiv:${paper.arxivId}`));
        const url = (paper.submissions || []).map((submission) => submission.url).find(Boolean);
        if (url) {
          const link = node('a', 'dr-finding__link', 'source');
          link.href = url;
          link.rel = 'noopener noreferrer';
          link.addEventListener('click', (event) => {
            event.preventDefault();
            openExternal(url);
          });
          meta.append(link);
        }
        row.append(meta);
        box.append(row);
      }
    }
    if (cached.gaps && cached.gaps.length) {
      box.append(node('div', 'dr-section-title', `Gaps reported ${cached.gaps.length}`));
      for (const gap of cached.gaps.slice(0, 6)) box.append(node('p', 'dr-agent__note', `“${gap.text}”`));
    }
    return box;
  }

  function renderResults(results, session) {
    const wrap = node('div', 'dr-category');
    wrap.append(node('div', 'dr-section-title', 'Collection'));

    const summary = results.summary;
    if (summary) {
      const box = node('div', 'dr-summary');
      box.append(node('p', 'dr-summary__text', summary.text));
      if (summary.whatItAdds && summary.whatItAdds.length) {
        const list = node('ul', 'dr-summary__list');
        for (const item of summary.whatItAdds) list.append(node('li', null, item));
        box.append(list);
      }
      if (summary.notCovered && summary.notCovered.length) {
        const list = node('ul', 'dr-summary__list');
        list.append(node('li', null, 'Not covered by this collection:'));
        for (const item of summary.notCovered) list.append(node('li', null, item));
        box.append(list);
      }
      const tag = summary.generatedBy === 'model'
        ? `Written by ${summary.model || 'a model'} from the verified collection above. Read it as a summary, not as a finding.`
        : 'Counted from the session. No model wrote this.';
      box.append(node('span', 'dr-summary__tag', tag));
      wrap.append(box);
    }

    const categories = results.categories || [];
    if (!categories.length) {
      const empty = node('div', 'dr-empty');
      empty.append(node('span', 'dr-empty__title', 'Nothing passed verification'));
      empty.append(node('span', null, 'The agents found records, but none could be substantiated by an identifier or a second independent source. They are listed under “Not included” with the reason.'));
      wrap.append(empty);
    }
    for (const category of categories) {
      const section = node('section', 'dr-category');
      const head = node('div', 'dr-category__head');
      head.append(node('h3', 'dr-category__title', category.label));
      head.append(node('span', 'dr-category__count', String(category.count)));
      section.append(head);
      for (const paper of category.items || []) section.append(renderPaper(paper));
      wrap.append(section);
    }

    if (results.rejected && results.rejected.length) {
      const details = node('details', 'dr-details');
      details.append(node('summary', null, `Not included (${results.rejected.length})`));
      const body = node('div', 'dr-details__body');
      for (const item of results.rejected.slice(0, 30)) {
        const row = node('div', 'dr-finding');
        row.append(node('div', 'dr-finding__title', item.title || item.key));
        const meta = node('div', 'dr-finding__meta');
        meta.append(node('span', null, item.reason));
        if (item.detail) meta.append(node('span', null, item.detail));
        row.append(meta);
        body.append(row);
      }
      details.append(body);
      wrap.append(details);
    }

    if (results.conflicts && results.conflicts.length) {
      const details = node('details', 'dr-details');
      details.append(node('summary', null, `Metadata conflicts (${results.conflicts.length})`));
      const body = node('div', 'dr-details__body');
      for (const conflict of results.conflicts.slice(0, 20)) {
        const row = node('div', 'dr-finding');
        row.append(node('div', 'dr-finding__title', String(conflict.key || '')));
        row.append(node('div', 'dr-finding__meta', `${conflict.field}: kept “${String(conflict.kept || '').slice(0, 120)}”, also reported “${String(conflict.seen || '').slice(0, 120)}” by ${conflict.agentId || 'an agent'}`));
        body.append(row);
      }
      body.append(node('p', 'dr-note', 'The first value wins and both submissions are kept. A conflict is reported, never applied.'));
      details.append(body);
      wrap.append(details);
    }

    if (results.gaps && results.gaps.length) {
      const details = node('details', 'dr-details');
      details.append(node('summary', null, `Gaps stated by the open paper (${results.gaps.length})`));
      const body = node('div', 'dr-details__body');
      for (const gap of results.gaps.slice(0, 12)) {
        body.append(node('p', 'dr-agent__note', `“${gap.text}”`));
      }
      body.append(node('p', 'dr-note', 'These are quoted or extracted from the open paper, not from the collection. A candidate paper appearing does not mean the gap is closed.'));
      details.append(body);
      wrap.append(details);
    }

    const sources = results.sources || {};
    if ((sources.answered && sources.answered.length) || (sources.failed && sources.failed.length)) {
      const details = node('details', 'dr-details');
      const total = (sources.answered || []).length;
      details.append(node('summary', null, `Sources (${total} answered${sources.failed && sources.failed.length ? `, ${sources.failed.length} failed` : ''})`));
      const body = node('div', 'dr-details__body');
      if (sources.answered && sources.answered.length) body.append(node('p', 'dr-note', `Answered: ${sources.answered.join(', ')}`));
      for (const failure of sources.failed || []) {
        body.append(node('p', 'dr-note', `${failure.source} — ${failure.reason}`));
      }
      details.append(body);
      wrap.append(details);
    }

    if (results.stats && results.stats.stoppedBy) {
      const words = {
        'time-budget': 'Stopped at the session time budget.',
        'round-limit': 'Stopped at the configured number of follow-up rounds.',
        'diminishing-returns': 'Stopped when a round stopped adding verified papers.'
      };
      wrap.append(node('p', 'dr-note', `${words[results.stats.stoppedBy] || results.stats.stoppedBy} ${session.partial ? 'The collection is partial.' : ''}`.trim()));
    }
    return wrap;
  }

  function renderPaper(paper) {
    const card = node('article', 'dr-paper');

    const head = node('div', 'dr-paper__head');
    head.append(node('div', 'dr-paper__title', paper.title));
    head.append(node('span', 'dr-paper__score', `${Math.round((paper.score || 0) * 100)}%`));
    card.append(head);

    const meta = node('div', 'dr-paper__meta');
    if (paper.year) meta.append(node('span', null, String(paper.year)));
    if (paper.venue) meta.append(node('span', null, paper.venue));
    if (paper.authors && paper.authors.length) meta.append(node('span', null, paper.authors.slice(0, 3).join(', ')));
    if (paper.confidence && paper.confidence.status) {
      const cls = paper.confidence.status === 'verified' ? 'dr-chip dr-chip--verified' : 'dr-chip dr-chip--corroborated';
      meta.append(node('span', cls, paper.confidence.status));
    }
    if (paper.doi) meta.append(node('span', null, `doi:${paper.doi}`));
    if (paper.arxivId) meta.append(node('span', null, `arXiv:${paper.arxivId}`));
    card.append(meta);

    if (paper.reasons && paper.reasons.length) {
      const list = node('ul', 'dr-paper__reasons');
      for (const reason of paper.reasons) list.append(node('li', null, reason));
      card.append(list);
    }

    const sourceBits = (paper.sources || []).join(', ');
    if (sourceBits) card.append(node('div', 'dr-paper__meta', `found via ${sourceBits}`));

    const actions = node('div', 'dr-paper__actions');
    const url = paper.landingUrl || paper.pdfUrl || (paper.doi ? `https://doi.org/${paper.doi}` : null) || (paper.arxivId ? `https://arxiv.org/abs/${paper.arxivId}` : null);
    if (url) {
      actions.append(button('Open source', 'dr-btn dr-btn--sm', () => openExternal(url)));
    }
    card.append(actions);
    return card;
  }

  /* --------------------------------------------------------------- timer -- */

  function startElapsed(session) {
    if (state.elapsedTimer) return;
    const startedAt = Date.parse(session.createdAt || new Date().toISOString());
    state.startedAt = startedAt;
    state.elapsedTimer = setInterval(() => {
      const el = state.host && state.host.querySelector('[data-dr-elapsed]');
      if (!el || !state.session) return;
      const done = TERMINAL.has(state.session.status);
      const end = done ? Date.parse(state.session.completedAt || new Date().toISOString()) : Date.now();
      el.textContent = formatDuration(end - startedAt);
      if (done) {
        clearInterval(state.elapsedTimer);
        state.elapsedTimer = null;
      }
    }, 1000);
  }

  /* ------------------------------------------------------ start button -- */

  function renderStartButton() {
    const btn = state.startButton;
    if (!btn || !btn.isConnected) return;
    const session = state.session;
    const running = session && !TERMINAL.has(session.status);
    btn.classList.toggle('is-running', Boolean(running));
    btn.textContent = '';
    btn.append(node('span', 'dr-dot'));
    btn.append(node('span', null, running ? 'Deep research running' : (state.starting ? 'Starting…' : 'Start Deep Research')));
    btn.disabled = Boolean(state.starting) || activeBookId() == null;
    btn.title = running ? 'Open the live research dashboard' : 'Launch the autonomous research agents for this paper';
  }

  function injectStartButton() {
    const actions = document.querySelector('.rspan__discover-actions');
    if (!actions) {
      state.startButton = null;
      return;
    }
    let btn = actions.querySelector('[data-dr-start]');
    if (!btn) {
      btn = node('button', 'dr-btn dr-btn--primary dr-start-btn');
      btn.type = 'button';
      btn.dataset.drStart = '1';
      btn.addEventListener('click', () => {
        if (state.session && !TERMINAL.has(state.session.status)) {
          openPanel();
          return;
        }
        void start();
      });
      actions.prepend(btn);
    }
    state.startButton = btn;
    renderStartButton();
  }

  function observe() {
    injectStartButton();
    if (typeof MutationObserver !== 'function') return;
    const observer = new MutationObserver(() => {
      // Only a mount point appearing or being rebuilt matters; the guard inside
      // injectStartButton keeps this from re-entering.
      if (!state.startButton || !state.startButton.isConnected) injectStartButton();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  /* --------------------------------------------------------------- panel -- */

  function mount(host, ctx) {
    state.host = host;
    state.ctx = ctx || null;
    subscribe();
    render();
    void refresh();
    return {
      refresh: () => void refresh(),
      destroy: () => {
        // The session keeps running in the main process; only the view stops.
        state.host = null;
        if (state.elapsedTimer) {
          clearInterval(state.elapsedTimer);
          state.elapsedTimer = null;
        }
        if (state.refreshTimer) {
          clearTimeout(state.refreshTimer);
          state.refreshTimer = null;
        }
      }
    };
  }

  function open() {
    if (!window.Spaces) return;
    if (window.Spaces._panels && !window.Spaces._panels.has(PANEL)) {
      register();
    }
    try { window.Spaces.open(PANEL); } catch (_) { /* the host is not mounted yet */ }
  }

  function register() {
    if (!window.Spaces || typeof window.Spaces.registerPanel !== 'function') return;
    window.Spaces.registerPanel(PANEL, {
      title: 'Deep Research',
      icon: 'sparkles',
      order: 5,
      mount
    });
  }

  function init() {
    register();
    subscribe();
    observe();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.DeepResearch = {
    open,
    start,
    refresh: () => void refresh(),
    render,
    mount,
    state,
    // Introspection for tests: the same functions the panel uses.
    _internals: { activeBookId, describeCounts, formatDuration, injectStartButton, subscribe }
  };
})();
