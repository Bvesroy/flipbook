/* ============================================================================
   Local Deep Research bridge — renderer panel.

   This is a *view*. Every engine, strategy, run, chat, digest, metric and
   setting comes from `window.flipbook.ldr`, which is the only privileged door
   into the main process. This file never imports Node or Electron, never
   computes a relevance score, never verifies a result and never invents
   progress: a number shown here is a number main reported.

   The panel registers with the right-hand drawer through the same host API
   renderer/deep-research.js uses. It is a drawer surface, not a reader overlay:
   nothing here is fixed-position or portalled to <body>, so the archival paper
   grain, floor shadow, custom cursor and page-flip engine are untouched.

   Product rules carried over from the rest of the app:

     * an empty state is a sentence, not a spinner;
     * status is a word plus a dot, never colour alone;
     * every control is labelled and reachable, progress is announced through
       one polite live region, and Esc closes the drawer;
     * subscriptions to main-process events are torn down when the panel closes.
   ========================================================================== */
(() => {
  'use strict';

  const PANEL = 'ldr';
  const VERSION = '1.0.0';
  const REFRESH_MS = 180;

  /** Egress vocabulary mirrored from main/ldr/contracts.js (data, not logic). */
  const EGRESS_SCOPES = ['private', 'strict', 'adaptive', 'public', 'unprotected'];

  const TABS = [
    { id: 'engines', label: 'Engines', icon: 'globe' },
    { id: 'research', label: 'Research', icon: 'flask' },
    { id: 'chat', label: 'Chat', icon: 'chat' },
    { id: 'subscriptions', label: 'Subscriptions', icon: 'bell' },
    { id: 'analytics', label: 'Analytics', icon: 'chart' },
    { id: 'settings', label: 'Settings', icon: 'gear' }
  ];

  const STATUS_WORD = {
    queued: 'Queued',
    running: 'Running',
    retrying: 'Retrying',
    completed: 'Complete',
    complete: 'Complete',
    done: 'Complete',
    failed: 'Failed',
    error: 'Failed',
    cancelled: 'Cancelled',
    canceled: 'Cancelled',
    paused: 'Paused',
    active: 'Active',
    inactive: 'Inactive',
    enabled: 'Enabled',
    disabled: 'Disabled',
    stopped: 'Stopped',
    starting: 'Starting',
    available: 'Available',
    unavailable: 'Unavailable',
    ready: 'Ready'
  };

  const TERMINAL = new Set(['completed', 'complete', 'done', 'failed', 'error', 'cancelled', 'canceled']);

  /** Candidate names per action: service names first, IPC-style aliases after. */
  const METHODS = {
    status: ['status'],
    engines: ['engines', 'listEngines'],
    engineSearch: ['engineSearch', 'search', 'searchEngine'],
    strategies: ['strategies', 'listStrategies'],
    run: ['run', 'startRun'],
    cancelRun: ['cancelRun', 'runCancel', 'cancel'],
    runs: ['runs', 'listRuns'],
    runGet: ['runGet', 'getRun'],
    chatStart: ['chatStart', 'startChat'],
    chatSend: ['chatSend', 'sendChat'],
    chatList: ['chatList', 'listChats', 'chats'],
    chatGet: ['chatGet', 'getChat'],
    chatCancel: ['chatCancel', 'cancelChat'],
    subscriptionsCreate: ['subscriptionsCreate', 'createSubscription'],
    subscriptionsList: ['subscriptionsList', 'listSubscriptions'],
    subscriptionsUpdate: ['subscriptionsUpdate', 'updateSubscription'],
    subscriptionsRemove: ['subscriptionsRemove', 'removeSubscription', 'deleteSubscription'],
    subscriptionsRun: ['subscriptionsRun', 'runSubscription'],
    digests: ['digests', 'listDigests'],
    analytics: ['analytics', 'getAnalytics'],
    egressGet: ['egressGet', 'getEgress'],
    egressSet: ['egressSet', 'setEgress'],
    configGet: ['configGet', 'getConfig'],
    configSet: ['configSet', 'setConfig'],
    providers: ['providers', 'listProviders'],
    apiStatus: ['apiStatus', 'getApiStatus'],
    apiStart: ['apiStart', 'startApi'],
    apiStop: ['apiStop', 'stopApi'],
    mcpStatus: ['mcpStatus', 'getMcpStatus'],
    mcpStart: ['mcpStart', 'startMcp'],
    mcpStop: ['mcpStop', 'stopMcp'],
    exportPdf: ['exportPdf'],
    evalsRun: ['evalsRun', 'runEvals'],
    evalsList: ['evalsList', 'listEvals'],
    evalsGet: ['evalsGet', 'getEvals'],
    evalsCompare: ['evalsCompare', 'compareEvals']
  };

  const state = {
    mounted: false,
    host: null,
    ctx: null,
    tab: 'engines',
    data: {
      status: null,
      engines: null,
      engineResults: null,
      strategies: null,
      runs: null,
      runDetail: null,
      chats: null,
      chatMessages: null,
      subscriptions: null,
      digests: null,
      analytics: null,
      benchmarks: null,
      egress: null,
      config: null,
      providers: null,
      api: null,
      mcp: null
    },
    loading: {},
    errors: {},
    drafts: {
      engineQuery: '',
      engineLimit: '10',
      engineChoice: 'meta',
      strategy: 'quick-summary',
      scope: 'adaptive',
      researchQuery: '',
      chatText: '',
      subName: '',
      subQuery: '',
      subStrategy: 'quick-summary',
      subCadence: 'daily',
      benchmarkQuery: '',
      config: {}
    },
    activeRunId: null,
    activeChatId: null,
    liveRun: null,
    chatStream: { chatId: null, text: '' },
    busy: {},
    unsubs: [],
    refreshTimer: null,
    renderTimer: null,
    announcement: '',
    liveEl: null
  };

  /* ------------------------------------------------------------- helpers -- */

  function bridge() {
    return (window.flipbook && window.flipbook.ldr) || null;
  }

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && typeof window.Icons.icon === 'function') {
      try { return window.Icons.icon(name, { size: size || 13 }); } catch (_) { /* fall through */ }
    }
    const span = node('span', 'ldr-icon');
    span.dataset.icon = name || 'dot';
    return span;
  }

  function ensureStylesheet() {
    if (typeof document === 'undefined') return;
    if (document.querySelector('link[data-ldr-style]')) return;
    const linked = Array.from(document.querySelectorAll('link[rel="stylesheet"]'))
      .some((link) => /ldr\/ldr\.css(\?|$)/.test(link.getAttribute('href') || ''));
    if (linked) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'ldr/ldr.css';
    link.dataset.ldrStyle = '1';
    document.head.appendChild(link);
  }

  function toast(message) {
    if (window.Spaces && typeof window.Spaces.toast === 'function') {
      try { window.Spaces.toast(message); return; } catch (_) { /* fall through */ }
    }
    if (window.FB && typeof window.FB.toast === 'function') {
      try { window.FB.toast(message); return; } catch (_) { /* fall through */ }
    }
  }

  function failure(message) {
    return { ok: false, error: message || 'The request failed.' };
  }

  /** Unwrap the canonical `{ok, value}` envelope without changing its data. */
  function unwrap(result) {
    if (!result || typeof result !== 'object') return result;
    if (result.ok === false) {
      throw new Error(result.error || result.message || 'The request failed.');
    }
    if (result.ok === true && Object.prototype.hasOwnProperty.call(result, 'value')) return result.value;
    return result;
  }

  function invoke(action, ...args) {
    const api = bridge();
    if (!api) return Promise.resolve(failure('Local Deep Research is not available in this build.'));
    const names = METHODS[action] || [action];
    for (const name of names) {
      if (typeof api[name] === 'function') {
        try {
          return Promise.resolve(api[name](...args)).then(unwrap);
        } catch (err) {
          return Promise.resolve(failure((err && err.message) || 'The request failed.'));
        }
      }
    }
    return Promise.resolve(failure(`The ${action} capability is not available in this build.`));
  }

  function asList(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      for (const key of ['items', 'results', 'messages', 'engines', 'strategies', 'runs', 'chats', 'subscriptions', 'digests', 'findings', 'providers']) {
        if (Array.isArray(value[key])) return value[key];
      }
    }
    return [];
  }

  function text(value) {
    if (value == null) return '';
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    if (typeof value === 'object') {
      return String(value.content || value.text || value.message || value.title || value.label || value.name || '');
    }
    return String(value);
  }

  function number(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  function word(value, fallback) {
    const key = String(value == null ? '' : value).toLowerCase();
    if (STATUS_WORD[key]) return STATUS_WORD[key];
    if (!key) return fallback || 'Unknown';
    return key.charAt(0).toUpperCase() + key.slice(1);
  }

  function toneFor(status) {
    const key = String(status == null ? '' : status).toLowerCase();
    if (key === 'running' || key === 'starting' || key === 'retrying') return 'busy';
    if (['completed', 'complete', 'done', 'ready', 'available', 'active', 'enabled'].includes(key)) return 'ready';
    if (['failed', 'error', 'blocked', 'unavailable'].includes(key)) return 'bad';
    if (['queued', 'paused', 'inactive', 'disabled'].includes(key)) return 'warn';
    return 'idle';
  }

  function when(iso) {
    if (!iso) return '';
    const at = typeof iso === 'number' ? iso : Date.parse(String(iso));
    if (!Number.isFinite(at)) return '';
    const diff = Date.now() - at;
    if (diff < 60_000) return 'just now';
    if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
    return new Date(at).toLocaleDateString();
  }

  function openExternal(url) {
    const raw = String(url || '');
    if (!/^https?:\/\//i.test(raw)) return;
    const api = window.flipbook || {};
    if (api.discovery && typeof api.discovery.openExternal === 'function') {
      void api.discovery.openExternal(raw);
      return;
    }
    if (api.research && typeof api.research.openExternal === 'function') {
      void api.research.openExternal(raw);
      return;
    }
    window.open(raw, '_blank', 'noopener');
  }

  function announce(message) {
    state.announcement = String(message || '');
    if (!state.mounted || !state.liveEl) return;
    state.liveEl.textContent = state.announcement;
  }

  /* --------------------------------------------------------------- data -- */

  async function load(key, action, args) {
    state.loading[key] = true;
    state.errors[key] = null;
    try {
      const value = await invoke(action, ...(args || []));
      state.data[key] = value;
      return value;
    } catch (err) {
      state.data[key] = null;
      state.errors[key] = (err && err.message) || 'The data could not be read.';
      return null;
    } finally {
      state.loading[key] = false;
      renderSoon();
    }
  }

  function loadForTab(tab) {
    if (tab === 'engines') return Promise.all([load('engines', 'engines')]);
    if (tab === 'research') {
      return Promise.all([
        load('runs', 'runs'),
        load('strategies', 'strategies'),
        load('egress', 'egressGet')
      ]);
    }
    if (tab === 'chat') {
      const jobs = [load('chats', 'chatList')];
      if (state.activeChatId) jobs.push(load('chatMessages', 'chatGet', [state.activeChatId]));
      return Promise.all(jobs);
    }
    if (tab === 'subscriptions') {
      return Promise.all([
        load('subscriptions', 'subscriptionsList'),
        load('digests', 'digests'),
        load('strategies', 'strategies')
      ]);
    }
    if (tab === 'analytics') return Promise.all([load('analytics', 'analytics'), load('benchmarks', 'evalsList')]);
    return Promise.all([
      load('egress', 'egressGet'),
      load('config', 'configGet'),
      load('providers', 'providers'),
      load('api', 'apiStatus'),
      load('mcp', 'mcpStatus')
    ]);
  }

  function refresh() {
    if (!bridge()) {
      renderSoon();
      return Promise.resolve();
    }
    return loadForTab(state.tab);
  }

  function scheduleRefresh() {
    if (state.refreshTimer) return;
    state.refreshTimer = setTimeout(() => {
      state.refreshTimer = null;
      void refresh();
    }, REFRESH_MS);
  }

  function renderSoon() {
    if (!state.mounted || !state.host) return;
    if (state.renderTimer) return;
    state.renderTimer = setTimeout(() => {
      state.renderTimer = null;
      render();
    }, 0);
  }

  /* ------------------------------------------------------------- events -- */

  function subscribe() {
    unsubscribe();
    const api = bridge();
    if (!api) return;
    if (typeof api.onEvent === 'function') state.unsubs.push(safeSub(api.onEvent, onRunEvent));
    if (typeof api.onChatEvent === 'function') state.unsubs.push(safeSub(api.onChatEvent, onChatEvent));
    if (typeof api.onDigestEvent === 'function') state.unsubs.push(safeSub(api.onDigestEvent, onDigestEvent));
  }

  function safeSub(register, handler) {
    try {
      const off = register(handler);
      return typeof off === 'function' ? off : null;
    } catch (_) {
      return null;
    }
  }

  function unsubscribe() {
    for (const off of state.unsubs) {
      try { if (typeof off === 'function') off(); } catch (_) { /* best effort */ }
    }
    state.unsubs = [];
  }

  function onRunEvent(event) {
    if (!event || typeof event !== 'object') return;
    const patch = {};
    if (event.runId != null) patch.runId = event.runId;
    if (event.state != null) patch.status = event.state;
    if (event.stage != null) patch.stage = event.stage;
    if (event.counters && typeof event.counters === 'object') patch.counters = event.counters;
    if (event.progress != null) patch.progress = event.progress;
    state.liveRun = Object.assign({}, state.liveRun, patch);
    const label = word(patch.status || 'running');
    announce(`Research ${label}${patch.stage ? `, ${text(patch.stage)}` : ''}.`);
    if (patch.status && TERMINAL.has(String(patch.status).toLowerCase())) {
      state.data.runDetail = null;
    }
    scheduleRefresh();
  }

  function deltaText(event) {
    if (!event || typeof event !== 'object') return '';
    const type = String(event.type || '').toLowerCase();
    if (!/delta|chunk|token|stream|partial/.test(type)) return '';
    return text(event.delta || event.text || event.content ||
      (event.message && (event.message.content || event.message.text)) ||
      (event.payload && (event.payload.delta || event.payload.text)));
  }

  function eventChatId(event) {
    if (!event || typeof event !== 'object') return null;
    const id = event.chatId || event.sessionId || event.conversationId ||
      (event.chat && (event.chat.id || event.chat.chatId)) || null;
    return id == null ? null : String(id);
  }

  function onChatEvent(event) {
    if (!event || typeof event !== 'object') return;
    const chunk = deltaText(event);
    const chatId = eventChatId(event);
    if (chunk) {
      if (!state.chatStream.chatId || (chatId && state.chatStream.chatId === chatId)) {
        state.chatStream.chatId = chatId || state.chatStream.chatId || state.activeChatId;
        state.chatStream.text += chunk;
        updateStreamBubble();
      }
      announce('Chat response is streaming.');
    } else {
      state.chatStream = { chatId: null, text: '' };
      announce(`Chat ${word(event.type === 'done' ? 'complete' : event.status || 'running')}.`);
    }
    scheduleRefresh();
  }

  function onDigestEvent(event) {
    if (!event || typeof event !== 'object') return;
    announce(`Digest ${word(event.type || event.status || 'ready')}.`);
    scheduleRefresh();
  }

  function updateStreamBubble() {
    if (!state.mounted || state.tab !== 'chat') return;
    const bubble = state.host && state.host.querySelector('[data-ldr-stream]');
    if (!bubble) return;
    bubble.textContent = state.chatStream.text || 'The assistant is writing…';
    const log = state.host.querySelector('[data-ldr-log]');
    if (log) log.scrollTop = log.scrollHeight;
  }

  /* ------------------------------------------------------------ building -- */

  function status(label, tone) {
    const wrap = node('span', 'ldr-status');
    const dot = node('span', `ldr-status__dot is-${tone || toneFor(label)}`);
    dot.setAttribute('aria-hidden', 'true');
    wrap.append(dot, node('span', 'ldr-status__word', label));
    return wrap;
  }

  function empty(message) {
    return node('p', 'ldr-empty', message);
  }

  function note(message) {
    return node('p', 'ldr-note', message);
  }

  function button(label, className, onClick, options = {}) {
    const el = node('button', `ldr-btn ${className || ''}`.trim(), label);
    el.type = 'button';
    if (options.title) el.title = options.title;
    if (options.ariaLabel) el.setAttribute('aria-label', options.ariaLabel);
    if (options.disabled) el.disabled = true;
    if (options.focusKey) el.dataset.ldrFocus = options.focusKey;
    el.addEventListener('click', onClick);
    return el;
  }

  function control(tag, className, focusKey, value, onEvent) {
    const el = node(tag, className);
    if (focusKey) el.dataset.ldrFocus = focusKey;
    if (value != null) el.value = String(value);
    el.addEventListener('input', onEvent);
    el.addEventListener('change', onEvent);
    return el;
  }

  function field(labelText, controlEl) {
    const label = node('label', 'ldr-field');
    label.append(node('span', 'ldr-field__label', labelText), controlEl);
    return label;
  }

  function sectionTitle(title, meta) {
    const row = node('div', 'ldr-section-title');
    row.append(node('span', null, title));
    if (meta != null && meta !== '') row.append(node('span', 'ldr-section-title__meta', String(meta)));
    return row;
  }

  function head(title, subtitle) {
    const wrap = node('div', 'ldr-head');
    const textBox = node('div', 'ldr-head__text');
    textBox.append(node('h2', 'ldr-title', title));
    textBox.append(node('p', 'ldr-sub', subtitle));
    wrap.append(textBox);
    return wrap;
  }

  function errorLine(key) {
    const message = state.errors[key];
    return message ? node('p', 'ldr-error', message) : null;
  }

  function busyLine(key, message) {
    return state.loading[key] ? node('p', 'ldr-note', message) : null;
  }

  function strategyOptions() {
    const list = asList(state.data.strategies).map((entry) => {
      if (typeof entry === 'string') return { id: entry, label: word(entry) };
      return {
        id: text(entry.id || entry.name || entry.strategy),
        label: text(entry.label || entry.title || entry.name || entry.id)
      };
    }).filter((entry) => entry.id);
    return list.length ? list : [
      { id: 'quick-summary', label: 'Quick Summary' },
      { id: 'detailed-research', label: 'Detailed Research' },
      { id: 'report-generation', label: 'Report Generation' },
      { id: 'document-analysis', label: 'Document Analysis' },
      { id: 'adaptive-agent', label: 'Adaptive Agent' }
    ];
  }

  function select(options, selected, focusKey, ariaLabel) {
    const el = control('select', 'ldr-select', focusKey, null, () => {});
    if (ariaLabel) el.setAttribute('aria-label', ariaLabel);
    for (const option of options) {
      const item = node('option', null, option.label);
      item.value = String(option.id);
      if (String(option.id) === String(selected)) item.selected = true;
      el.append(item);
    }
    return el;
  }

  /* --------------------------------------------------------------- links -- */

  function link(url, label) {
    const raw = text(url);
    if (!/^https?:\/\//i.test(raw)) return null;
    const el = node('button', 'ldr-btn ldr-btn--link ldr-btn--sm', label || 'Open source');
    el.type = 'button';
    el.addEventListener('click', () => openExternal(raw));
    return el;
  }

  function sourceRow(item) {
    if (!item || typeof item !== 'object') return empty('This result has no readable fields.');
    const row = node('article', 'ldr-card');
    row.append(node('div', 'ldr-card__title', text(item.title || item.name)));
    const meta = node('div', 'ldr-card__meta');
    if (item.source) meta.append(node('span', 'ldr-chip', text(item.source)));
    if (item.publishedAt) meta.append(node('span', null, text(item.publishedAt)));
    if (item.score != null) meta.append(node('span', 'ldr-chip', `score ${text(item.score)}`));
    if (item.url) {
      const action = link(item.url);
      if (action) meta.append(action);
    }
    if (meta.childNodes.length) row.append(meta);
    const snippet = text(item.snippet || item.summary || item.content || item.description);
    if (snippet) row.append(node('p', 'ldr-card__snippet', snippet));
    return row;
  }

  /* ---------------------------------------------------------- tab: engines */

  function renderEngines() {
    const wrap = node('div', 'ldr-section');
    wrap.append(head('Engines', 'The search engines main reports. Keys and network access stay in the main process.'));

    const api = bridge();
    if (!api) {
      wrap.append(empty('Local Deep Research is not available in this build, so no engine list can be read.'));
      return wrap;
    }

    const engines = asList(state.data.engines);
    wrap.append(sectionTitle('Registered engines', engines.length || null));
    const err = errorLine('engines');
    if (err) wrap.append(err);
    const loading = busyLine('engines', 'Reading the engine list…');
    if (loading) wrap.append(loading);
    if (!state.loading.engines && !engines.length && !state.errors.engines) {
      wrap.append(empty('No engines are registered yet. The main process will list them here when the bridge is ready.'));
    } else {
      const list = node('div', 'ldr-list');
      for (const engine of engines) {
        const entry = typeof engine === 'string' ? { id: engine } : (engine || {});
        const row = node('div', 'ldr-row');
        const main = node('div', 'ldr-row__main');
        main.append(node('div', 'ldr-row__title', text(entry.label || entry.id || entry.name || 'Unnamed engine')));
        const chips = node('div', 'ldr-card__meta');
        if (entry.id) chips.append(node('span', 'ldr-chip', text(entry.id)));
        if (entry.kind) chips.append(node('span', 'ldr-chip', text(entry.kind)));
        if (entry.public === true) chips.append(node('span', 'ldr-chip', 'public'));
        if (entry.public === false) chips.append(node('span', 'ldr-chip', 'local'));
        if (chips.childNodes.length) main.append(chips);
        row.append(main);
        let stateWord = 'Ready';
        if (entry.available === false || entry.enabled === false) stateWord = 'Unavailable';
        else if (entry.requiresKey && !entry.hasKey) stateWord = 'Needs key';
        row.append(status(stateWord, stateWord === 'Ready' ? 'ready' : 'warn'));
        list.append(row);
      }
      wrap.append(list);
    }

    wrap.append(sectionTitle('Raw engine search'));
    const form = node('div', 'ldr-form');
    const choices = [{ id: 'meta', label: 'All engines (meta)' }]
      .concat(engines.map((entry) => {
        const id = text(typeof entry === 'string' ? entry : (entry && (entry.id || entry.name)));
        return { id, label: text((entry && (entry.label || entry.name)) || id) };
      }).filter((option) => option.id));
    const selectEl = select(choices, state.drafts.engineChoice, 'engine-choice', 'Engine');
    selectEl.addEventListener('change', () => {
      state.drafts.engineChoice = selectEl.value;
    });
    form.append(field('Engine', selectEl));

    const queryInput = control('input', 'ldr-input', 'engine-query', state.drafts.engineQuery, () => {
      state.drafts.engineQuery = queryInput.value;
    });
    queryInput.type = 'text';
    queryInput.placeholder = 'Search the engines directly';
    queryInput.maxLength = 500;
    form.append(field('Query', queryInput));

    const limitInput = control('input', 'ldr-input', 'engine-limit', state.drafts.engineLimit, () => {
      state.drafts.engineLimit = limitInput.value;
    });
    limitInput.type = 'number';
    limitInput.min = '1';
    limitInput.max = '50';
    form.append(field('Result limit', limitInput));

    const busy = Boolean(state.busy.engineSearch);
    const searchBtn = button(busy ? 'Searching…' : 'Search engines', 'ldr-btn--primary', () => void engineSearch(), {
      disabled: busy,
      focusKey: 'engine-search'
    });
    form.append(searchBtn);
    wrap.append(form);

    const searchError = state.errors.engineResults;
    if (searchError) wrap.append(node('p', 'ldr-error', searchError));

    const results = asList(state.data.engineResults);
    wrap.append(sectionTitle('Results', state.data.engineResults ? results.length : null));
    if (!state.data.engineResults) {
      wrap.append(empty('No search has run yet. Choose an engine, enter a query, and the reported results will appear here.'));
    } else if (!results.length) {
      wrap.append(empty('The engine reported no results for that query. No result has been added or verified here.'));
    } else {
      const list = node('div', 'ldr-list');
      for (const item of results.slice(0, 40)) list.append(sourceRow(item));
      wrap.append(list);
    }
    return wrap;
  }

  async function engineSearch() {
    const query = String(state.drafts.engineQuery || '').trim();
    if (!query) {
      toast('Enter a query before searching the engines.');
      return;
    }
    state.busy.engineSearch = true;
    state.errors.engineResults = null;
    renderSoon();
    const engines = state.drafts.engineChoice === 'meta' ? ['meta'] : [state.drafts.engineChoice];
    const limit = Math.max(1, Math.min(50, number(state.drafts.engineLimit) || 10));
    const result = await load('engineResults', 'engineSearch', [{ query, engines, limit }]);
    state.busy.engineSearch = false;
    announce(`Engine search reported ${asList(result).length} results.`);
    renderSoon();
  }

  /* --------------------------------------------------------- tab: research */

  function runStatus(run) {
    const raw = (run && (run.status || run.state)) || 'unknown';
    return word(raw);
  }

  function mergeRun(run) {
    if (!state.liveRun || String(state.liveRun.runId || '') !== String(run && run.id)) return run || null;
    return Object.assign({}, run, {
      status: state.liveRun.status || run.status || run.state,
      stage: state.liveRun.stage || run.stage,
      counters: state.liveRun.counters || run.counters
    });
  }

  function counterLine(counters) {
    if (!counters || typeof counters !== 'object') return '';
    const labels = {
      queued: 'queued', running: 'running', retrying: 'retrying',
      completed: 'complete', failed: 'failed', cancelled: 'cancelled',
      total: 'total', active: 'active', findings: 'findings'
    };
    const parts = [];
    for (const [key, label] of Object.entries(labels)) {
      const value = counters[key];
      if (number(value) > 0) parts.push(`${number(value)} ${label}`);
    }
    return parts.join(' · ');
  }

  function renderResearch() {
    const wrap = node('div', 'ldr-section');
    wrap.append(head('Research', 'Start a documented strategy, watch the stage main reports, and read only the findings it returns.'));

    const api = bridge();
    if (!api) {
      wrap.append(empty('Local Deep Research is not available in this build, so no research can be started.'));
      return wrap;
    }

    const form = node('div', 'ldr-form');
    const strategySelect = select(strategyOptions(), state.drafts.strategy, 'research-strategy', 'Strategy');
    strategySelect.addEventListener('change', () => { state.drafts.strategy = strategySelect.value; });
    form.append(field('Strategy', strategySelect));

    const queryInput = control('textarea', 'ldr-textarea', 'research-query', state.drafts.researchQuery, () => {
      state.drafts.researchQuery = queryInput.value;
    });
    queryInput.rows = 3;
    queryInput.maxLength = 500;
    queryInput.placeholder = 'The question to research';
    form.append(field('Question', queryInput));

    const scopeSelect = select(
      EGRESS_SCOPES.map((scope) => ({ id: scope, label: word(scope) })),
      state.drafts.scope,
      'research-scope',
      'Egress scope'
    );
    scopeSelect.addEventListener('change', () => { state.drafts.scope = scopeSelect.value; });
    form.append(field('Egress scope', scopeSelect));

    const actions = node('div', 'ldr-actions');
    const busy = Boolean(state.busy.run);
    actions.append(button(busy ? 'Starting…' : 'Start research', 'ldr-btn--primary', () => void startRun(), {
      disabled: busy,
      focusKey: 'research-start'
    }));
    const running = state.liveRun && !TERMINAL.has(String(state.liveRun.status || '').toLowerCase());
    actions.append(button('Cancel run', 'ldr-btn--danger', () => void cancelRun(), {
      disabled: !running,
      focusKey: 'research-cancel'
    }));
    form.append(actions);
    wrap.append(form);

    const live = state.liveRun;
    if (live) {
      const stage = node('div', 'ldr-stage');
      stage.append(status(word(live.status || 'running'), toneFor(live.status)));
      if (live.stage) stage.append(node('span', 'ldr-stage__label', text(live.stage)));
      const counters = counterLine(live.counters);
      if (counters) stage.append(node('span', 'ldr-stage__detail', counters));
      wrap.append(stage);
    }

    const err = errorLine('runs');
    if (err) wrap.append(err);
    const loading = busyLine('runs', 'Reading the run list…');
    if (loading) wrap.append(loading);

    const runs = asList(state.data.runs);
    wrap.append(sectionTitle('Runs', runs.length || null));
    if (!state.loading.runs && !runs.length && !state.errors.runs) {
      wrap.append(empty('No research runs yet. Enter a question above and start a strategy; its reported stages and findings will appear here.'));
    } else {
      const list = node('div', 'ldr-list');
      for (const raw of runs) {
        const run = mergeRun(raw) || {};
        const row = node('button', 'ldr-row ldr-row--button');
        row.type = 'button';
        if (String(state.activeRunId) === String(run.id)) row.classList.add('is-selected');
        const main = node('div', 'ldr-row__main');
        main.append(node('div', 'ldr-row__title', text(run.strategy ? word(run.strategy) : run.id || 'Research run')));
        const metaBits = [run.id ? text(run.id) : '', run.stage ? text(run.stage) : '', counterLine(run.counters), when(run.createdAt)].filter(Boolean);
        if (metaBits.length) main.append(node('div', 'ldr-row__meta', metaBits.join(' · ')));
        row.append(main);
        row.append(status(runStatus(run), toneFor(run.status || run.state)));
        row.addEventListener('click', () => {
          state.activeRunId = run.id;
          state.data.runDetail = null;
          renderSoon();
          void load('runDetail', 'runGet', [run.id]);
        });
        list.append(row);
      }
      wrap.append(list);
    }

    if (state.activeRunId) wrap.append(renderRunDetail());
    return wrap;
  }

  function renderRunDetail() {
    const wrap = node('div', 'ldr-detail');
    const rawDetail = state.data.runDetail;
    const detail = rawDetail && rawDetail.run && typeof rawDetail.run === 'object' ? rawDetail.run : rawDetail;
    wrap.append(sectionTitle('Selected run', text(state.activeRunId)));
    if (state.loading.runDetail) {
      wrap.append(note('Reading the run from main…'));
      return wrap;
    }
    if (!detail || typeof detail !== 'object') {
      wrap.append(empty('This run has no readable detail yet. Select it again to ask main for its record.'));
      return wrap;
    }
    wrap.append(status(runStatus(detail), toneFor(detail.status || detail.state)));
    if (detail.stage) wrap.append(note(`Stage: ${text(detail.stage)}.`));
    const counters = counterLine(detail.counters);
    if (counters) wrap.append(note(`Counters: ${counters}.`));

    const result = detail.result && typeof detail.result === 'object' ? detail.result : detail;
    const summary = text(result.summary || detail.summary);
    if (summary) wrap.append(node('p', 'ldr-summary', summary));
    if (detail.error) wrap.append(node('p', 'ldr-error', text(detail.error.message || detail.error)));

    const findings = asList(result.findings || detail.findings);
    wrap.append(sectionTitle('Findings', findings.length || null));
    if (!findings.length) {
      wrap.append(empty('No findings have been reported for this run. Nothing has been added or verified here.'));
    } else {
      const list = node('div', 'ldr-list');
      for (const item of findings.slice(0, 40)) list.append(sourceRow(item));
      wrap.append(list);
    }

    // Export is main-owned: the buttons name a format, main writes the file.
    const runId = state.activeRunId || detail.id;
    const exportRow = node('div', 'ldr-row__actions');
    exportRow.append(button(state.busy['export:markdown'] ? 'Saving\u2026' : 'Save Markdown', 'ldr-btn--sm ldr-btn--quiet', () => void saveExport(runId, 'markdown'), {
      focusKey: 'export-markdown',
      disabled: !runId || !!state.busy['export:markdown']
    }));
    exportRow.append(button(state.busy['export:pdf'] ? 'Saving\u2026' : 'Save PDF', 'ldr-btn--sm ldr-btn--quiet', () => void saveExport(runId, 'pdf'), {
      focusKey: 'export-pdf',
      disabled: !runId || !!state.busy['export:pdf']
    }));
    wrap.append(sectionTitle('Export'));
    wrap.append(exportRow);
    return wrap;
  }

  async function startRun() {
    const query = String(state.drafts.researchQuery || '').trim();
    if (!query) {
      toast('Enter a question before starting research.');
      return;
    }
    state.busy.run = true;
    announce('Starting research.');
    renderSoon();
    try {
      const result = await invoke('run', {
        query,
        strategy: state.drafts.strategy,
        scope: state.drafts.scope
      });
      const id = result && typeof result === 'object'
        ? (result.runId || result.id || (result.run && result.run.id) || null)
        : null;
      if (id != null) {
        state.activeRunId = String(id);
        state.liveRun = { runId: String(id), status: 'queued', stage: 'submitted' };
      }
      announce('Research submitted to main.');
    } catch (err) {
      state.errors.runs = (err && err.message) || 'The research run could not start.';
      announce('The research run could not start.');
    } finally {
      state.busy.run = false;
      renderSoon();
      void refresh();
    }
  }

  async function cancelRun() {
    const id = state.liveRun && state.liveRun.runId ? state.liveRun.runId : state.activeRunId;
    if (id == null) return;
    state.busy.cancel = true;
    try {
      await invoke('cancelRun', id);
      announce('Cancellation sent to main.');
    } catch (err) {
      state.errors.runs = (err && err.message) || 'The run did not accept the cancellation.';
      announce('The run did not accept the cancellation.');
    } finally {
      state.busy.cancel = false;
      void refresh();
    }
  }

  /* ------------------------------------------------------------- tab: chat */

  function normalizedMessages() {
    return asList(state.data.chatMessages).map((message) => {
      if (typeof message === 'string') return { role: 'assistant', content: message };
      const entry = message || {};
      return {
        role: String(entry.role || entry.author || 'assistant').toLowerCase(),
        content: text(entry.content || entry.text || entry.message),
        createdAt: entry.createdAt
      };
    });
  }

  function renderChat() {
    const wrap = node('div', 'ldr-section ldr-chat');
    wrap.append(head('Chat', 'A multi-turn session with accumulated context. Streamed text is shown as main reports it.'));

    const api = bridge();
    if (!api) {
      wrap.append(empty('Local Deep Research is not available in this build, so no chat session can be opened.'));
      return wrap;
    }

    const chats = asList(state.data.chats);
    const bar = node('div', 'ldr-actions');
    const chatChoices = [{ id: '', label: 'No chat selected' }].concat(chats.map((chat) => {
      const entry = chat || {};
      const id = text(entry.id || entry.chatId || entry.sessionId);
      return { id, label: text(entry.title || entry.name || id || 'Chat') };
    }).filter((option) => option.id));
    const chatSelect = select(chatChoices, state.activeChatId || '', 'chat-choice', 'Chat session');
    chatSelect.addEventListener('change', () => {
      state.activeChatId = chatSelect.value || null;
      state.chatStream = { chatId: null, text: '' };
      state.data.chatMessages = null;
      renderSoon();
      if (state.activeChatId) void load('chatMessages', 'chatGet', [state.activeChatId]);
    });
    bar.append(field('Session', chatSelect));
    bar.append(button('New chat', 'ldr-btn--sm', () => void newChat(), { focusKey: 'chat-new' }));
    wrap.append(bar);

    const err = errorLine('chats') || errorLine('chatMessages');
    if (err) wrap.append(err);

    const log = node('div', 'ldr-chat__log');
    log.dataset.ldrLog = '1';
    log.setAttribute('role', 'log');
    log.setAttribute('aria-label', 'Chat messages');
    const messages = normalizedMessages();
    if (!messages.length && !state.chatStream.text) {
      log.append(empty('No messages yet. Start a chat and ask a question; the conversation will appear here.'));
    } else {
      for (const message of messages) {
        const bubble = node('div', `ldr-chat__bubble is-${message.role === 'user' ? 'user' : 'assistant'}`);
        bubble.append(node('div', 'ldr-chat__role', message.role === 'user' ? 'You' : 'Assistant'));
        bubble.append(node('div', 'ldr-chat__content', message.content || '…'));
        if (message.createdAt) bubble.append(node('div', 'ldr-chat__when', when(message.createdAt)));
        log.append(bubble);
      }
      if (state.chatStream.text) {
        const bubble = node('div', 'ldr-chat__bubble is-assistant is-streaming');
        bubble.append(node('div', 'ldr-chat__role', 'Assistant'));
        const stream = node('div', 'ldr-chat__content', state.chatStream.text);
        stream.dataset.ldrStream = '1';
        bubble.append(stream);
        log.append(bubble);
      }
    }
    wrap.append(log);

    const composer = node('div', 'ldr-chat__composer');
    const input = control('textarea', 'ldr-textarea', 'chat-text', state.drafts.chatText, () => {
      state.drafts.chatText = input.value;
    });
    input.rows = 2;
    input.placeholder = 'Ask a question';
    input.setAttribute('aria-label', 'Message');
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void sendChat();
      }
    });
    composer.append(input);
    const actions = node('div', 'ldr-actions');
    const busy = Boolean(state.busy.chatSend);
    actions.append(button(busy ? 'Sending…' : 'Send', 'ldr-btn--primary', () => void sendChat(), {
      disabled: busy || !state.activeChatId,
      focusKey: 'chat-send'
    }));
    actions.append(button('Cancel stream', 'ldr-btn--quiet', () => void cancelChat(), {
      disabled: !state.activeChatId,
      focusKey: 'chat-cancel'
    }));
    composer.append(actions);
    wrap.append(composer);
    return wrap;
  }

  function chatIdFrom(result) {
    if (!result || typeof result !== 'object') return null;
    return result.chatId || result.id || result.sessionId ||
      (result.chat && (result.chat.id || result.chat.chatId)) || null;
  }

  async function newChat() {
    state.busy.chatStart = true;
    try {
      const result = await invoke('chatStart', {});
      const id = chatIdFrom(result);
      if (id != null) {
        state.activeChatId = String(id);
        state.chatStream = { chatId: null, text: '' };
        state.data.chatMessages = null;
        announce('A new chat session is ready.');
      } else {
        announce('A new chat session was requested.');
      }
    } catch (err) {
      state.errors.chats = (err && err.message) || 'The chat session could not start.';
      announce('The chat session could not start.');
    } finally {
      state.busy.chatStart = false;
      void refresh();
    }
  }

  async function sendChat() {
    const message = String(state.drafts.chatText || '').trim();
    if (!message || !state.activeChatId) return;
    state.drafts.chatText = '';
    state.busy.chatSend = true;
    state.chatStream = { chatId: String(state.activeChatId), text: '' };
    announce('Message sent. Waiting for the response.');
    try {
      await invoke('chatSend', { chatId: state.activeChatId, sessionId: state.activeChatId, message, text: message });
    } catch (err) {
      state.errors.chatMessages = (err && err.message) || 'The message could not be sent.';
      announce('The message could not be sent.');
      state.chatStream = { chatId: null, text: '' };
    } finally {
      state.busy.chatSend = false;
      renderSoon();
      void load('chatMessages', 'chatGet', [state.activeChatId]);
      void load('chats', 'chatList');
    }
  }

  async function cancelChat() {
    if (!state.activeChatId) return;
    try {
      await invoke('chatCancel', state.activeChatId);
      state.chatStream = { chatId: null, text: '' };
      announce('Chat cancellation sent to main.');
    } catch (err) {
      state.errors.chatMessages = (err && err.message) || 'The chat did not accept the cancellation.';
    }
    void refresh();
  }

  /* --------------------------------------------------- tab: subscriptions */

  function renderSubscriptions() {
    const wrap = node('div', 'ldr-section');
    wrap.append(head('Subscriptions', 'Recurring research and the digests main has produced. Nothing is scheduled from this window.'));

    const api = bridge();
    if (!api) {
      wrap.append(empty('Local Deep Research is not available in this build, so no subscriptions can be read.'));
      return wrap;
    }

    wrap.append(sectionTitle('Create a subscription'));
    const form = node('div', 'ldr-form');
    const nameInput = control('input', 'ldr-input', 'sub-name', state.drafts.subName, () => {
      state.drafts.subName = nameInput.value;
    });
    nameInput.type = 'text';
    nameInput.maxLength = 120;
    nameInput.placeholder = 'A short name';
    form.append(field('Name', nameInput));

    const queryInput = control('input', 'ldr-input', 'sub-query', state.drafts.subQuery, () => {
      state.drafts.subQuery = queryInput.value;
    });
    queryInput.type = 'text';
    queryInput.maxLength = 500;
    queryInput.placeholder = 'What to watch for';
    form.append(field('Query', queryInput));

    const strategySelect = select(strategyOptions(), state.drafts.subStrategy, 'sub-strategy', 'Strategy');
    strategySelect.addEventListener('change', () => { state.drafts.subStrategy = strategySelect.value; });
    form.append(field('Strategy', strategySelect));

    const cadence = select(
      ['hourly', 'daily', 'weekly'].map((id) => ({ id, label: word(id) })),
      state.drafts.subCadence,
      'sub-cadence',
      'Cadence'
    );
    cadence.addEventListener('change', () => { state.drafts.subCadence = cadence.value; });
    form.append(field('Cadence', cadence));

    form.append(button('Create subscription', 'ldr-btn--primary', () => void createSubscription(), {
      disabled: Boolean(state.busy.subscriptionsCreate),
      focusKey: 'sub-create'
    }));
    wrap.append(form);

    const err = errorLine('subscriptions');
    if (err) wrap.append(err);
    const loading = busyLine('subscriptions', 'Reading subscriptions…');
    if (loading) wrap.append(loading);

    const subscriptions = asList(state.data.subscriptions);
    wrap.append(sectionTitle('Subscriptions', subscriptions.length || null));
    if (!state.loading.subscriptions && !subscriptions.length && !state.errors.subscriptions) {
      wrap.append(empty('No subscriptions yet. Create one above and main will report it here with its reported state.'));
    } else {
      const list = node('div', 'ldr-list');
      for (const raw of subscriptions) {
        const entry = raw || {};
        const row = node('div', 'ldr-row');
        const main = node('div', 'ldr-row__main');
        main.append(node('div', 'ldr-row__title', text(entry.name || entry.title || entry.query || entry.id)));
        const meta = [entry.query ? text(entry.query) : '', entry.id ? text(entry.id) : ''].filter(Boolean);
        if (meta.length) main.append(node('div', 'ldr-row__meta', meta.join(' · ')));
        row.append(main);
        row.append(status(word(entry.status || entry.state || 'active'), toneFor(entry.status || entry.state || 'active')));
        const actions = node('div', 'ldr-row__actions');
        actions.append(button('Run now', 'ldr-btn--sm', () => void runSubscription(entry), {
          focusKey: `sub-run-${text(entry.id)}`
        }));
        actions.append(button('Remove', 'ldr-btn--sm ldr-btn--quiet', () => void removeSubscription(entry), {
          focusKey: `sub-remove-${text(entry.id)}`
        }));
        row.append(actions);
        list.append(row);
      }
      wrap.append(list);
    }

    const digestErr = errorLine('digests');
    if (digestErr) wrap.append(digestErr);
    const digests = asList(state.data.digests);
    wrap.append(sectionTitle('Digests', digests.length || null));
    if (!state.loading.digests && !digests.length && !state.errors.digests) {
      wrap.append(empty('No digests have been produced yet. When a subscription runs, main will report its digest here.'));
    } else {
      const list = node('div', 'ldr-list');
      for (const raw of digests.slice(0, 30)) {
        const digest = typeof raw === 'string' ? { title: raw } : (raw || {});
        const row = node('article', 'ldr-card');
        row.append(node('div', 'ldr-card__title', text(digest.title || digest.name || digest.topic || 'Digest')));
        const meta = node('div', 'ldr-card__meta');
        if (digest.subscriptionId) meta.append(node('span', 'ldr-chip', text(digest.subscriptionId)));
        if (digest.createdAt) meta.append(node('span', null, when(digest.createdAt)));
        if (meta.childNodes.length) row.append(meta);
        const body = text(digest.summary || digest.text || digest.content);
        if (body) row.append(node('p', 'ldr-card__snippet', body));
        const findings = asList(digest.findings);
        if (findings.length) {
          const sources = node('div', 'ldr-card__meta');
          for (const finding of findings.slice(0, 5)) {
            const item = typeof finding === 'string' ? { title: finding } : (finding || {});
            const action = link(item.url);
            sources.append(action || node('span', 'ldr-chip', text(item.title || item.source)));
          }
          row.append(sources);
        }
        list.append(row);
      }
      wrap.append(list);
    }
    return wrap;
  }

  async function createSubscription() {
    const name = String(state.drafts.subName || '').trim();
    const query = String(state.drafts.subQuery || '').trim();
    if (!query) {
      toast('Enter a query for the subscription.');
      return;
    }
    state.busy.subscriptionsCreate = true;
    renderSoon();
    try {
      await invoke('subscriptionsCreate', {
        name: name || query.slice(0, 60),
        query,
        strategy: state.drafts.subStrategy,
        cadence: state.drafts.subCadence
      });
      state.drafts.subName = '';
      state.drafts.subQuery = '';
      announce('Subscription creation sent to main.');
    } catch (err) {
      state.errors.subscriptions = (err && err.message) || 'The subscription could not be created.';
      announce('The subscription could not be created.');
    } finally {
      state.busy.subscriptionsCreate = false;
      void refresh();
    }
  }

  async function runSubscription(entry) {
    const id = entry && (entry.id || entry.subscriptionId);
    if (id == null) return;
    try {
      await invoke('subscriptionsRun', id);
      announce('Subscription run sent to main.');
    } catch (err) {
      state.errors.subscriptions = (err && err.message) || 'The subscription did not accept a run.';
      announce('The subscription did not accept a run.');
    }
    void refresh();
  }

  async function removeSubscription(entry) {
    const id = entry && (entry.id || entry.subscriptionId);
    if (id == null) return;
    try {
      await invoke('subscriptionsRemove', id);
      announce('Subscription removal sent to main.');
    } catch (err) {
      state.errors.subscriptions = (err && err.message) || 'The subscription could not be removed.';
      announce('The subscription could not be removed.');
    }
    void refresh();
  }

  /* ------------------------------------------------------- tab: analytics */

  function breakdown(value, preferred) {
    if (!value) return [];
    if (Array.isArray(value)) {
      return value.map((row) => {
        const entry = row && typeof row === 'object' ? row : { value: row };
        const label = entry.label || entry.key || entry.name || entry.id || entry.strategy ||
          entry.engine || entry.day || entry.date || '';
        const raw = entry.count != null ? entry.count : entry.value != null ? entry.value :
          entry.total != null ? entry.total : entry.runs != null ? entry.runs : 0;
        return { label: text(label) || 'Unnamed', value: number(raw) };
      });
    }
    if (typeof value === 'object') {
      return Object.keys(value).map((key) => {
        const entry = value[key];
        const raw = entry && typeof entry === 'object'
          ? (entry.count != null ? entry.count : entry.value != null ? entry.value : entry.total)
          : entry;
        return { label: key, value: number(raw) };
      });
    }
    return [];
  }

  function renderBreakdown(title, value, emptySentence) {
    const wrap = node('div', 'ldr-metrics');
    wrap.append(sectionTitle(title));
    const rows = breakdown(value);
    if (!rows.length) {
      wrap.append(empty(emptySentence));
      return wrap;
    }
    const max = Math.max.apply(null, rows.map((row) => Math.abs(row.value)).concat([1]));
    const list = node('div', 'ldr-bars');
    for (const row of rows.slice(0, 30)) {
      const item = node('div', 'ldr-bars__row');
      item.append(node('span', 'ldr-bars__label', row.label));
      const bar = node('div', 'ldr-bars__bar');
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', `${row.label}: ${row.value}`);
      const fill = node('div', 'ldr-bars__fill');
      fill.style.width = `${Math.round((Math.abs(row.value) / max) * 100)}%`;
      bar.append(fill);
      item.append(bar);
      item.append(node('span', 'ldr-bars__value', String(row.value)));
      list.append(item);
    }
    wrap.append(list);
    return wrap;
  }

  function renderAnalytics() {
    const wrap = node('div', 'ldr-section');
    wrap.append(head('Analytics', 'Usage, cost, latency and source health exactly as main counted them.'));

    const api = bridge();
    if (!api) {
      wrap.append(empty('Local Deep Research is not available in this build, so no analytics can be read.'));
      return wrap;
    }
    const err = errorLine('analytics');
    if (err) wrap.append(err);
    const loading = busyLine('analytics', 'Reading the dashboard…');
    if (loading) wrap.append(loading);

    const data = state.data.analytics;
    if (!data || typeof data !== 'object') {
      if (!state.loading.analytics && !state.errors.analytics) {
        wrap.append(empty('No analytics have been recorded yet. Run a search or research strategy and main will report its totals here.'));
      }
      wrap.append(renderBenchmark());
      return wrap;
    }

    const totals = data.totals && typeof data.totals === 'object' ? data.totals : data;
    const cells = node('div', 'ldr-counters');
    let shown = 0;
    for (const [key, value] of Object.entries(totals)) {
      if (value && typeof value === 'object') continue;
      if (typeof value !== 'number' && typeof value !== 'string') continue;
      const cell = node('div', 'ldr-counter');
      cell.append(node('div', 'ldr-counter__value', String(value)));
      cell.append(node('div', 'ldr-counter__label', word(key.replace(/([a-z])([A-Z])/g, '$1 $2'))));
      cells.append(cell);
      shown += 1;
      if (shown >= 12) break;
    }
    wrap.append(sectionTitle('Totals'));
    if (!shown) wrap.append(empty('No total counters were reported in the dashboard.'));
    else wrap.append(cells);

    wrap.append(renderBreakdown('By strategy', data.byStrategy, 'No strategy breakdown has been reported yet.'));
    wrap.append(renderBreakdown('By engine', data.byEngine, 'No engine breakdown has been reported yet.'));
    wrap.append(renderBreakdown('By day', data.byDay, 'No daily breakdown has been reported yet.'));

    const sources = data.sources || data.sourceHealth;
    if (sources) wrap.append(renderBreakdown('Source health', sources, 'No source health data has been reported yet.'));
    wrap.append(renderBenchmark());
    return wrap;
  }

  /* -------------------------------------------------- benchmark (analytics) */

  const BENCHMARK_METRICS = ['latencyMs', 'findingsCount', 'sourcesCount'];

  function metricMean(suite, key) {
    const metrics = suite && suite.summary && suite.summary.metrics;
    const entry = metrics && metrics[key];
    const mean = entry && Number(entry.mean);
    return Number.isFinite(mean) ? mean : null;
  }

  function renderSuiteRow(suite) {
    const row = node('div', 'ldr-row');
    const body = node('div', 'ldr-row__main');
    const created = suite && suite.createdAt ? String(suite.createdAt).replace('T', ' ').slice(0, 16) : 'unknown time';
    body.append(node('div', 'ldr-row__title', `${suite.caseCount || 0} case${suite.caseCount === 1 ? '' : 's'} \u00d7 ${suite.strategyCount || 0} strateg${suite.strategyCount === 1 ? 'y' : 'ies'}`));
    const facts = [];
    for (const key of BENCHMARK_METRICS) {
      const value = metricMean(suite, key);
      if (value !== null) facts.push(`${word(key)} ${key === 'latencyMs' ? `${Math.round(value)} ms` : value}`);
    }
    const passRate = suite && suite.summary && Number(suite.summary.expectationPassRate);
    if (Number.isFinite(passRate)) facts.push(`expectations ${Math.round(passRate * 100)}%`);
    body.append(node('div', 'ldr-row__meta', `${created}${facts.length ? ` \u00b7 ${facts.join(' \u00b7 ')}` : ''}`));
    row.append(body);
    return row;
  }

  function renderBenchmark() {
    const wrap = node('div', 'ldr-section');
    wrap.append(sectionTitle('Benchmarking'));
    wrap.append(node('p', 'ldr-note', 'Run one question through several strategies and compare what main measured. These are internal sanity metrics, not a scientific benchmark, and no score is computed here.'));

    const input = control('input', 'ldr-input', 'benchmark-query', state.drafts.benchmarkQuery, (event) => {
      state.drafts.benchmarkQuery = event.target.value;
    });
    input.type = 'text';
    input.placeholder = 'A question to benchmark, e.g. sparse attention transformers';
    input.setAttribute('aria-label', 'Benchmark question');
    wrap.append(field('Question', input));

    const actions = node('div', 'ldr-row__actions');
    const running = !!state.busy.benchmark;
    // Not disabled on empty input: typing must not force a re-render here. An
    // empty question is refused by runBenchmark with a sentence instead.
    actions.append(button(running ? 'Running\u2026' : 'Run benchmark', 'ldr-btn--sm', () => void runBenchmark(), {
      focusKey: 'benchmark-run',
      disabled: running
    }));
    wrap.append(actions);

    const suites = Array.isArray(state.data.benchmarks) ? state.data.benchmarks : [];
    const err = errorLine('benchmarks');
    if (err) wrap.append(err);
    if (!suites.length) {
      wrap.append(empty('No benchmark suite has run yet. Enter a question above and main will record one.'));
      return wrap;
    }

    for (const suite of suites.slice(0, 5)) wrap.append(renderSuiteRow(suite));

    if (suites.length >= 2) {
      const newer = suites[0] && suites[0].id;
      const older = suites[1] && suites[1].id;
      wrap.append(button('Compare the two most recent suites', 'ldr-btn--sm ldr-btn--quiet', () => void compareBenchmarks(older, newer), {
        focusKey: 'benchmark-compare'
      }));
    }
    return wrap;
  }

  /* ------------------------------------------------------- tab: settings */

  function serviceStatus(value) {
    if (value === true) return 'Running';
    if (value === false || value == null) return 'Stopped';
    if (typeof value === 'string') return word(value);
    if (typeof value === 'object') {
      if (value.running === true || value.enabled === true || value.started === true) return 'Running';
      if (value.status != null) return word(value.status);
    }
    return 'Stopped';
  }

  function renderServiceRow(title, value, startName, stopName) {
    const row = node('div', 'ldr-row');
    const main = node('div', 'ldr-row__main');
    main.append(node('div', 'ldr-row__title', title));
    row.append(main);
    const label = serviceStatus(value);
    row.append(status(label, toneFor(String(label).toLowerCase())));
    const actions = node('div', 'ldr-row__actions');
    actions.append(button('Start', 'ldr-btn--sm', () => void toggleService(startName), {
      focusKey: `${startName}-start`
    }));
    actions.append(button('Stop', 'ldr-btn--sm ldr-btn--quiet', () => void toggleService(stopName), {
      focusKey: `${stopName}-stop`
    }));
    row.append(actions);
    return row;
  }

  function renderSettings() {
    const wrap = node('div', 'ldr-section');
    wrap.append(head('Settings', 'Egress, provider configuration and the opt-in local servers. Secrets stay in the main process.'));

    const api = bridge();
    if (!api) {
      wrap.append(empty('Local Deep Research is not available in this build, so no settings can be read.'));
      return wrap;
    }

    const egress = state.data.egress && typeof state.data.egress === 'object' ? state.data.egress : {};
    const current = egress.scope || egress.requested || state.drafts.scope || 'adaptive';
    state.drafts.scope = String(current);
    wrap.append(sectionTitle('Egress scope'));
    const scopeSelect = select(
      EGRESS_SCOPES.map((scope) => ({ id: scope, label: word(scope) })),
      current,
      'settings-scope',
      'Egress scope'
    );
    scopeSelect.addEventListener('change', () => {
      state.drafts.scope = scopeSelect.value;
      void setEgress(scopeSelect.value);
    });
    wrap.append(field('Allowed egress', scopeSelect));
    const effective = egress.effective ? `Effective scope: ${word(egress.effective)}.` : '';
    if (effective) wrap.append(note(effective));
    if (state.errors.egress) wrap.append(node('p', 'ldr-error', state.errors.egress));

    wrap.append(sectionTitle('Providers'));
    const err = errorLine('providers');
    if (err) wrap.append(err);
    const providers = asList(state.data.providers);
    if (!state.loading.providers && !providers.length && !state.errors.providers) {
      wrap.append(empty('No local inference providers are configured yet. Main will list them here when one is available.'));
    } else {
      const list = node('div', 'ldr-list');
      for (const raw of providers) {
        const entry = typeof raw === 'string' ? { id: raw } : (raw || {});
        const row = node('div', 'ldr-row');
        row.append(node('div', 'ldr-row__main'));
        const main = row.firstChild;
        main.append(node('div', 'ldr-row__title', text(entry.label || entry.name || entry.id)));
        const meta = node('div', 'ldr-row__meta');
        if (entry.id) meta.append(node('span', 'ldr-chip', text(entry.id)));
        if (entry.model) meta.append(node('span', null, text(entry.model)));
        if (meta.childNodes.length) main.append(meta);
        const available = entry.available !== false && entry.status !== 'unavailable';
        row.append(status(available ? 'Available' : 'Unavailable', available ? 'ready' : 'warn'));
        list.append(row);
      }
      wrap.append(list);
    }

    wrap.append(sectionTitle('Provider configuration'));
    const configErr = errorLine('config');
    if (configErr) wrap.append(configErr);
    const config = state.data.config && typeof state.data.config === 'object' ? state.data.config : {};
    const editable = Object.keys(config).filter((key) =>
      !/key|token|secret|password|credential/i.test(key) &&
      ['string', 'number', 'boolean'].includes(typeof config[key])
    );
    if (!editable.length) {
      wrap.append(empty('No editable configuration values are exposed. Credentials and paths are managed in the main process.'));
    } else {
      const form = node('div', 'ldr-form');
      for (const key of editable) {
        if (state.drafts.config[key] == null) state.drafts.config[key] = String(config[key]);
        const input = control('input', 'ldr-input', `config-${key}`, state.drafts.config[key], () => {
          state.drafts.config[key] = input.value;
        });
        input.type = 'text';
        form.append(field(word(key.replace(/([a-z])([A-Z])/g, '$1 $2')), input));
      }
      form.append(button('Save configuration', 'ldr-btn--primary', () => void saveConfig(), {
        focusKey: 'config-save'
      }));
      wrap.append(form);
    }

    wrap.append(sectionTitle('Local servers'));
    wrap.append(renderServiceRow('REST API', state.data.api, 'apiStart', 'apiStop'));
    wrap.append(renderServiceRow('MCP server', state.data.mcp, 'mcpStart', 'mcpStop'));
    wrap.append(note('These servers are opt-in and local. Start and stop commands are sent to main; no port, token or key is exposed in this window.'));
    return wrap;
  }

  async function setEgress(scope) {
    try {
      await invoke('egressSet', scope);
      announce(`Egress scope ${word(scope)} sent to main.`);
      await load('egress', 'egressGet');
    } catch (err) {
      state.errors.egress = (err && err.message) || 'The egress scope could not be changed.';
      announce('The egress scope could not be changed.');
      renderSoon();
    }
  }

  async function saveConfig() {
    const patch = {};
    for (const [key, value] of Object.entries(state.drafts.config)) patch[key] = value;
    try {
      await invoke('configSet', patch);
      announce('Configuration sent to main.');
      await load('config', 'configGet');
    } catch (err) {
      state.errors.config = (err && err.message) || 'The configuration could not be saved.';
      announce('The configuration could not be saved.');
      renderSoon();
    }
  }

  /* ------------------------------------------------------- benchmark + export */

  async function runBenchmark() {
    const query = String(state.drafts.benchmarkQuery || '').trim();
    if (!query) {
      toast('Enter a question to benchmark.');
      return;
    }
    state.busy.benchmark = true;
    announce('Running the benchmark.');
    renderSoon();
    try {
      const result = await invoke('evalsRun', {
        cases: [{ query }],
        strategies: ['quick-summary', 'detailed-research']
      });
      const id = result && typeof result === 'object'
        ? (result.suiteId || (result.suite && result.suite.id) || null)
        : null;
      announce(id ? `Benchmark recorded as ${String(id)}.` : 'Benchmark finished.');
    } catch (err) {
      state.errors.benchmarks = (err && err.message) || 'The benchmark could not run.';
      announce('The benchmark could not run.');
    } finally {
      state.busy.benchmark = false;
      void load('benchmarks', 'evalsList');
    }
  }

  async function compareBenchmarks(olderId, newerId) {
    if (!olderId || !newerId) return;
    try {
      const diff = await invoke('evalsCompare', { a: olderId, b: newerId });
      const metrics = diff && diff.metrics && typeof diff.metrics === 'object' ? diff.metrics : {};
      const parts = [];
      for (const key of BENCHMARK_METRICS) {
        const entry = metrics[key];
        const delta = entry ? Number(entry.delta) : NaN;
        if (!Number.isFinite(delta)) continue;
        parts.push(`${word(key)} ${delta >= 0 ? '+' : ''}${delta}`);
      }
      announce(parts.length
        ? `Change from the older suite to the newer one: ${parts.join(', ')}.`
        : 'No measured metric changed between those suites.');
    } catch (err) {
      state.errors.benchmarks = (err && err.message) || 'The suites could not be compared.';
      announce('The suites could not be compared.');
      renderSoon();
    }
  }

  async function saveExport(runId, format) {
    if (!runId) {
      toast('Select a run before exporting it.');
      return;
    }
    const key = `export:${format}`;
    state.busy[key] = true;
    announce(`Writing the ${format === 'pdf' ? 'PDF' : 'Markdown'} export.`);
    renderSoon();
    try {
      const saved = await invoke('exportSave', { id: runId, format });
      const at = saved && typeof saved === 'object' ? (saved.path || saved.filePath) : null;
      announce(at ? `Exported to ${String(at)}.` : `The ${format} export finished.`);
    } catch (err) {
      state.errors.runDetail = (err && err.message) || 'The export could not be written.';
      announce('The export could not be written.');
    } finally {
      state.busy[key] = false;
      renderSoon();
    }
  }

  async function toggleService(action) {
    try {
      await invoke(action);
      announce(`${action} command sent to main.`);
    } catch (err) {
      state.errors.api = (err && err.message) || 'The server did not accept that command.';
      announce('The server did not accept that command.');
      renderSoon();
    }
    void Promise.all([load('api', 'apiStatus'), load('mcp', 'mcpStatus')]);
  }

  /* ------------------------------------------------------------- tab bar -- */

  function renderTabs(tablist) {
    for (const tab of TABS) {
      const el = node('button', `ldr-tab${state.tab === tab.id ? ' is-active' : ''}`, tab.label);
      el.type = 'button';
      el.setAttribute('role', 'tab');
      el.id = `ldr-tab-${tab.id}`;
      el.setAttribute('aria-controls', `ldr-panel-${tab.id}`);
      el.setAttribute('aria-selected', state.tab === tab.id ? 'true' : 'false');
      el.tabIndex = state.tab === tab.id ? 0 : -1;
      el.dataset.ldrTab = tab.id;
      el.title = tab.label;
      el.append(icon(tab.icon, 13));
      el.append(node('span', null, tab.label));
      el.addEventListener('click', () => setTab(tab.id));
      el.addEventListener('keydown', (event) => {
        const index = TABS.findIndex((entry) => entry.id === tab.id);
        let next = index;
        if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = TABS.length - 1;
        else return;
        event.preventDefault();
        setTab(TABS[next].id);
        const target = state.host && state.host.querySelector(`[data-ldr-tab="${TABS[next].id}"]`);
        if (target) target.focus({ preventScroll: true });
      });
      tablist.append(el);
    }
  }

  function setTab(id) {
    if (!TABS.some((tab) => tab.id === id) || state.tab === id) return;
    state.tab = id;
    render();
    void refresh();
  }

  /* --------------------------------------------------------------- render */

  function renderContent() {
    if (state.tab === 'engines') return renderEngines();
    if (state.tab === 'research') return renderResearch();
    if (state.tab === 'chat') return renderChat();
    if (state.tab === 'subscriptions') return renderSubscriptions();
    if (state.tab === 'analytics') return renderAnalytics();
    return renderSettings();
  }

  function render() {
    if (!state.mounted || !state.host) return;
    const host = state.host;
    const active = document.activeElement;
    const focusKey = active && host.contains(active) && active.dataset ? active.dataset.ldrFocus : null;
    let selection = null;
    try {
      if (focusKey && typeof active.selectionStart === 'number') selection = [active.selectionStart, active.selectionEnd];
    } catch (_) { /* selection is a nicety, not a requirement */ }

    const root = node('div', 'ldr-panel');
    root.dataset.ldr = '1';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Local Deep Research');

    const live = node('div', 'ldr-live');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    live.textContent = state.announcement;
    state.liveEl = live;
    root.append(live);

    const tablist = node('div', 'ldr-tabs');
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', 'Local Deep Research sections');
    renderTabs(tablist);
    root.append(tablist);

    const panel = node('div', 'ldr-tabpanel');
    panel.id = `ldr-panel-${state.tab}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', `ldr-tab-${state.tab}`);
    panel.tabIndex = 0;
    panel.append(renderContent());
    root.append(panel);

    host.textContent = '';
    host.append(root);

    if (focusKey) {
      const replacement = Array.from(host.querySelectorAll('[data-ldr-focus]'))
        .find((el) => el.dataset.ldrFocus === focusKey);
      if (replacement) {
        replacement.focus({ preventScroll: true });
        if (selection) {
          try { replacement.setSelectionRange(selection[0], selection[1]); } catch (_) { /* not a text field */ }
        }
      }
    }
  }

  /* -------------------------------------------------------------- keyboard */

  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    if (!state.mounted) return;
    if (window.Spaces && window.Spaces.activePanel === PANEL) {
      if (typeof window.Spaces.close === 'function') window.Spaces.close();
    }
  }

  /* ---------------------------------------------------------------- panel -- */

  function mount(host, ctx) {
    state.host = host;
    state.ctx = ctx || null;
    state.mounted = true;
    ensureStylesheet();
    subscribe();
    document.addEventListener('keydown', onKeyDown);
    render();
    void refresh();
    return {
      refresh: () => void refresh(),
      destroy: () => {
        unsubscribe();
        document.removeEventListener('keydown', onKeyDown);
        if (state.refreshTimer) {
          clearTimeout(state.refreshTimer);
          state.refreshTimer = null;
        }
        if (state.renderTimer) {
          clearTimeout(state.renderTimer);
          state.renderTimer = null;
        }
        state.mounted = false;
        state.host = null;
        state.ctx = null;
        state.liveEl = null;
        state.chatStream = { chatId: null, text: '' };
      }
    };
  }

  function register() {
    if (!window.Spaces) return false;
    if (typeof window.Spaces.registerOverlay === 'function') {
      window.Spaces.registerOverlay(PANEL, {
        title: 'Local Deep Research',
        icon: 'flask',
        width: Math.min(window.innerWidth - 48, 1180),
        mount: (host, ctx) => mount(host, ctx)
      });
    }
    if (typeof window.Spaces.registerPanel !== 'function') return true;
    if (window.Spaces._panels && window.Spaces._panels.has(PANEL)) return true;
    window.Spaces.registerPanel(PANEL, {
      title: 'Local Deep Research',
      icon: 'flask',
      order: 8,
      mount
    });
    return true;
  }

  /** Open LDR where the user actually is: a full overlay from the library,
   *  the reader drawer when a document is open. */
  function openHere() {
    ensureStylesheet();
    register();
    // Always open the full overlay. The reader drawer only paints when a
    // document is open and the reader shell is visible; from the library it
    // is a zero-size container, so the drawer silently did nothing.
    if (window.Spaces && typeof window.Spaces.overlay === 'function') {
      try { window.Spaces.overlay(PANEL, {}); return; } catch (_) { /* fall through */ }
    }
    open();
  }

  function open() {
    ensureStylesheet();
    register();
    if (!window.Spaces || typeof window.Spaces.open !== 'function') return;
    try { window.Spaces.open(PANEL); } catch (_) { /* the host is not mounted yet */ }
  }

  function init() {
    ensureStylesheet();
    register();
    window.LDR = {
      open: openHere,
      openDrawer: open,
      /**
       * Open the engine search with one source pre-selected. Used by the
       * per-engine Discovery sidebar entries.
       */
      openEngine: (id) => {
        state.drafts.engineChoice = String(id || 'meta');
        state.drafts.engineQuery = '';
        state.tab = 'engines';
        openHere();
        // The overlay mounts synchronously, but defer the redraw once so the
        // pre-selected engine is reflected in the freshly built form.
        setTimeout(() => { refresh(); }, 0);
      },
      panel: PANEL,
      refresh: () => void refresh(),
      version: VERSION
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
