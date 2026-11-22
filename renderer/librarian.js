/* ============================================================================
   Research Librarian: the interface.

   A self-contained workspace mounted from this file. It is deliberately not a
   sixth Discovery tab: the librarian's main job is reviewing proposals, which
   needs room for evidence, confidence and a diff, not a one-column list inside
   the reader's side panel.

   Design rules taken from the rest of Flipbook:

     - a confidence number is never shown alone; it is always followed by the
       word the band means and by the reason the proposal exists;
     - evidence is shown as the document's own words with a page number, and a
       proposal with no verified quote says so instead of hiding it;
     - the disclosure is rendered from the payload, so it cannot drift from the
       engine that produced it;
     - nothing is applied by looking at it. Accept, Edit and Reject are the only
       writes, and each one is named as an action rather than a toggle.

   All text is inserted with textContent. Model output is untrusted input.
   ========================================================================== */

(() => {
  const api = window.flipbook && window.flipbook.librarian;
  if (!api) return;
  const { toast } = window.FB || {};

  const TABS = [
    { id: 'overview', label: 'Overview' },
    { id: 'review', label: 'Review' },
    { id: 'connections', label: 'Connections' },
    { id: 'recommendations', label: 'Recommendations' },
    { id: 'interests', label: 'Interests' },
    { id: 'activity', label: 'Activity' },
    { id: 'settings', label: 'Settings' }
  ];

  const KIND_LABELS = {
    classification: 'Classification',
    metadata: 'Metadata',
    tag: 'Tags',
    concept: 'Concepts',
    category: 'Category',
    duplicate: 'Possible duplicate',
    relationship: 'Relationship',
    recommendation: 'Recommendation'
  };

  const EDGE_LABELS = {
    'same-subject': 'Same subject',
    'shared-concept': 'Shared concept',
    citation: 'Citation',
    'same-author': 'Same author',
    'similar-methodology': 'Similar methodology',
    'related-research': 'Related research',
    'shared-keyword': 'Shared keyword',
    prerequisite: 'Prerequisite',
    'user-link': 'Your link',
    'ai-link': 'AI connection'
  };

  const state = {
    open: false,
    tab: 'overview',
    filter: 'all',
    status: null,
    overview: null,
    settingsPayload: null,
    decisions: [],
    edges: [],
    books: [],
    recommendations: [],
    interests: null,
    usage: null,
    events: [],
    loading: {},
    loadToken: {},
    error: null,
    progress: null,
    dirty: new Set(),
    unsubscribers: []
  };

  let dom = null;

  // ------------------------------------------------------------- primitives --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function icon(name, className = '') {
    const span = el('span', `librarian-icon ${className}`.trim());
    span.dataset.icon = name;
    if (window.Icons && typeof window.Icons.render === 'function') window.Icons.render(span, name);
    return span;
  }

  function button(label, { kind = '', iconName = null, onClick = null, title = null } = {}) {
    const node = el('button', `librarian-btn ${kind}`.trim());
    node.type = 'button';
    if (title) node.title = title;
    if (iconName) node.appendChild(icon(iconName));
    if (label) node.appendChild(el('span', null, label));
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }

  function fmtNumber(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString();
  }

  function fmtTokens(value) {
    const n = Number(value) || 0;
    if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
    return String(n);
  }

  function fmtCost(value) {
    if (value === null || value === undefined) return 'unknown';
    const n = Number(value);
    if (!Number.isFinite(n)) return 'unknown';
    if (n === 0) return '$0.00';
    if (n < 0.01) return `$${n.toFixed(4)}`;
    return `$${n.toFixed(2)}`;
  }

  function fmtDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const now = Date.now();
    const diff = now - date.getTime();
    if (diff >= 0 && diff < 90 * 1000) return 'just now';
    if (diff >= 0 && diff < 60 * 60 * 1000) return `${Math.max(1, Math.round(diff / 60000))} min ago`;
    if (diff >= 0 && diff < 24 * 60 * 60 * 1000) return `${Math.round(diff / 3600000)} h ago`;
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }

  function confidenceOf(value) {
    const n = Number(value);
    const score = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
    if (score >= 0.8) return { id: 'high', label: 'High', score };
    if (score >= 0.55) return { id: 'medium', label: 'Medium', score };
    return { id: 'low', label: 'Low', score };
  }

  function confidenceChip(value) {
    const band = confidenceOf(value);
    const chip = el('span', `librarian-confidence librarian-confidence--${band.id}`);
    chip.appendChild(el('span', 'librarian-confidence__dot'));
    chip.appendChild(el('span', null, `${band.label} confidence`));
    chip.appendChild(el('span', 'librarian-confidence__score', band.score.toFixed(2)));
    return chip;
  }

  function statCard(label, value, hint = null) {
    const card = el('div', 'librarian-stat');
    card.appendChild(el('div', 'librarian-stat__value', value));
    card.appendChild(el('div', 'librarian-stat__label', label));
    if (hint) card.appendChild(el('div', 'librarian-stat__hint', hint));
    return card;
  }

  function section(title, hint = null) {
    const wrap = el('section', 'librarian-section');
    const head = el('div', 'librarian-section__head');
    head.appendChild(el('h3', null, title));
    if (hint) head.appendChild(el('p', null, hint));
    wrap.appendChild(head);
    return wrap;
  }

  function disclosureNote() {
    const text = (state.status && state.status.disclosure)
      || (state.settingsPayload && state.settingsPayload.settings && state.settingsPayload.settings.disclosure)
      || null;
    return text ? el('p', 'librarian-note librarian-disclosure', text) : null;
  }

  function empty(message, actionLabel = null, onAction = null) {
    const box = el('div', 'librarian-empty');
    box.appendChild(icon('sparkles'));
    box.appendChild(el('p', null, message));
    if (actionLabel && onAction) box.appendChild(button(actionLabel, { kind: 'is-primary', onClick: onAction }));
    return box;
  }

  function spinner(label) {
    const box = el('div', 'librarian-loading');
    box.appendChild(el('span', 'librarian-spinner'));
    box.appendChild(el('span', null, label || 'Loading…'));
    return box;
  }

  function errorBox(message, retry = null) {
    const box = el('div', 'librarian-error');
    box.appendChild(icon('info'));
    box.appendChild(el('p', null, message));
    if (retry) box.appendChild(button('Try again', { onClick: retry }));
    return box;
  }

  async function call(fn) {
    const result = await fn();
    if (!result || result.ok !== true) {
      const err = new Error((result && result.message) || 'The librarian could not complete that.');
      err.code = result && result.code;
      err.detail = result && result.detail;
      throw err;
    }
    return result.data;
  }

  function notify(message, kind) {
    if (typeof toast === 'function') toast(message, kind ? { kind } : undefined);
  }

  function confirmAction(message) {
    return window.FB && typeof window.FB.confirm === 'function'
      ? window.FB.confirm({ title: 'Are you sure?', message, confirmLabel: 'Continue' })
      : Promise.resolve(window.confirm(message));
  }

  // ------------------------------------------------------------------ shell --

  function build() {
    if (dom) return dom;
    const scrim = el('div', 'sheet-scrim librarian-scrim');
    scrim.hidden = true;
    scrim.setAttribute('data-librarian-overlay', '');
    const sheet = el('div', 'sheet librarian-sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-labelledby', 'librarianTitle');

    const head = el('header', 'sheet__head librarian-head');
    const heading = el('div', 'librarian-head__text');
    heading.appendChild(el('h2', 'sheet__title', 'Research Librarian'));
    heading.appendChild(el('p', 'librarian-subtitle', 'Background classification, metadata, connections and recommendations for your library.'));
    head.appendChild(heading);

    const headActions = el('div', 'librarian-head__actions');
    const live = el('div', 'librarian-live');
    live.hidden = true;
    headActions.appendChild(live);
    const analyzeBtn = button('Analyze Library', { kind: 'is-primary', iconName: 'sparkles', onClick: () => runScan(analyzeBtn) });
    headActions.appendChild(analyzeBtn);
    const closeBtn = el('button', 'iconbtn iconbtn--xs');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close Research Librarian');
    closeBtn.appendChild(icon('xmark'));
    closeBtn.addEventListener('click', close);
    headActions.appendChild(closeBtn);
    head.appendChild(headActions);
    sheet.appendChild(head);

    const tabs = el('div', 'sheet__tabs librarian-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const tab of TABS) {
      const btn = el('button', 'sheet__tab');
      btn.type = 'button';
      btn.dataset.tab = tab.id;
      btn.setAttribute('role', 'tab');
      btn.appendChild(el('span', null, tab.label));
      const badge = el('span', 'librarian-tab__badge');
      badge.hidden = true;
      btn.appendChild(badge);
      btn.addEventListener('click', () => switchTab(tab.id));
      tabs.appendChild(btn);
    }
    sheet.appendChild(tabs);

    const body = el('div', 'sheet__body librarian-body');
    body.setAttribute('role', 'tabpanel');
    sheet.appendChild(body);
    scrim.appendChild(sheet);
    document.body.appendChild(scrim);

    dom = { scrim, sheet, body, tabs, live, analyzeBtn };
    scrim.addEventListener('mousedown', (event) => {
      if (event.target === scrim) close();
    });
    document.addEventListener('keydown', onKeydown);
    return dom;
  }

  function onKeydown(event) {
    if (!state.open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  }

  function subscribe() {
    if (state.unsubscribers.length) return;
    const push = (name, handler) => {
      try {
        const off = api[name](handler);
        if (typeof off === 'function') state.unsubscribers.push(off);
      } catch (err) {
        /* an event channel that is not present in this build */
      }
    };
    push('onProgress', (payload) => {
      state.progress = payload;
      paintLive();
    });
    push('onBook', () => {
      if (!state.open) return;
      state.dirty.add('overview');
      state.dirty.add('review');
      state.dirty.add('connections');
      state.dirty.add('recommendations');
      void loadTab(state.tab, { quiet: true });
      void paintNavCount();
    });
    push('onQueue', (payload) => {
      if (!state.open || !state.status) return;
      state.status.queue = { ...state.status.queue, ...payload };
      paintLive();
    });
    push('onSettings', () => {
      if (state.open && state.tab === 'settings') void loadTab('settings');
    });
    push('onEdge', () => {
      if (state.open && (state.tab === 'connections' || state.tab === 'review')) void loadTab(state.tab, { quiet: true });
    });
    push('onInterests', () => {
      if (state.open && state.tab === 'interests') void loadTab('interests', { quiet: true });
    });
  }

  function unsubscribe() {
    for (const off of state.unsubscribers) {
      try { off(); } catch (err) { /* already gone */ }
    }
    state.unsubscribers = [];
  }

  function paintLive() {
    if (!dom) return;
    const progress = state.progress;
    const queue = (state.status && state.status.queue) || {};
    const running = queue.runningCount || (queue.running ? queue.running.length : 0);
    const queued = queue.queuedCount || 0;
    const busy = running > 0 || queued > 0;
    dom.live.hidden = !busy;
    if (!busy) {
      dom.live.replaceChildren();
      return;
    }
    dom.live.replaceChildren();
    dom.live.appendChild(el('span', 'librarian-spinner librarian-spinner--sm'));
    const text = progress && progress.stage && progress.stage !== 'done'
      ? `Reading ${String(progress.stage).replace(/s$/, '')} — one document`
      : `${running} running · ${queued} queued`;
    dom.live.appendChild(el('span', null, text));
  }

  // ---------------------------------------------------------------- loading --

  async function loadStatus() {
    state.status = await call(() => api.status());
    if (!state.settingsPayload) state.settingsPayload = { settings: state.status.settings, providers: null, aiSettings: null };
    paintNavCount();
  }

  async function loadTab(tab, { quiet = false } = {}) {
    if (state.loading[tab] && quiet) return;
    const token = (state.loadToken[tab] || 0) + 1;
    state.loadToken[tab] = token;
    state.loading[tab] = true;
    if (!quiet) render();
    // A review action and a broadcast can both refresh the same tab. The older
    // response must not overwrite the newer list, so every await re-checks that
    // this call is still the current one for the tab.
    const current = () => state.loadToken[tab] === token;
    try {
      if (!state.status) await loadStatus();
      if (tab === 'overview') {
        const [overview, settingsPayload] = await Promise.all([
          call(() => api.overview()),
          state.settingsPayload && state.settingsPayload.providers ? Promise.resolve(state.settingsPayload) : call(() => api.getSettings())
        ]);
        if (!current()) return;
        state.overview = overview;
        state.settingsPayload = settingsPayload;
      } else if (tab === 'review') {
        const [data, status] = await Promise.all([
          call(() => api.decisions({ status: 'pending', limit: 300 })),
          call(() => api.status())
        ]);
        if (!current()) return;
        state.decisions = data.decisions || [];
        state.status = status;
      } else if (tab === 'connections') {
        const data = await call(() => api.edges({ status: 'suggested', limit: 300 }));
        if (!current()) return;
        state.edges = data.edges || [];
        if (!state.books.length) {
          const books = await call(() => api.books({ limit: 500 }));
          if (!current()) return;
          state.books = books.books || [];
        }
      } else if (tab === 'recommendations') {
        const data = await call(() => api.recommendations({ limit: 300 }));
        if (!current()) return;
        state.recommendations = data.recommendations || [];
      } else if (tab === 'interests') {
        const interests = await call(() => api.interests());
        if (!current()) return;
        state.interests = interests;
      } else if (tab === 'activity') {
        const [usage, events, status] = await Promise.all([
          call(() => api.usage({ days: 30 })),
          call(() => api.events({ limit: 80 })),
          call(() => api.status())
        ]);
        if (!current()) return;
        state.usage = usage;
        state.events = events.events || [];
        state.status = status;
      } else if (tab === 'settings') {
        const settingsPayload = await call(() => api.getSettings());
        if (!current()) return;
        state.settingsPayload = settingsPayload;
      }
      state.error = null;
      state.dirty.delete(tab);
    } catch (err) {
      if (current()) state.error = err;
    } finally {
      if (current()) {
        state.loading[tab] = false;
        render();
      }
    }
  }

  async function runScan(trigger = null) {
    const target = trigger || (dom && dom.analyzeBtn);
    if (target) target.disabled = true;
    try {
      const result = await call(() => api.analyzeAll({}));
      notify(result.enqueued ? `Queued ${result.enqueued} document${result.enqueued === 1 ? '' : 's'} for analysis.` : 'Everything readable has already been analyzed.');
      state.status = await call(() => api.status());
      paintLive();
      if (state.tab === 'overview') void loadTab('overview', { quiet: true });
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      if (target) target.disabled = false;
    }
  }

  function paintNavCount() {
    const badge = document.getElementById('countLibrarianReview');
    if (!badge) return;
    const counts = state.status && state.status.counts;
    const count = counts ? Number(counts.pendingDecisions || 0) : 0;
    badge.textContent = count > 0 ? String(count) : '';
  }

  // ------------------------------------------------------------------ paint --

  function render() {
    if (!state.open || !dom) return;
    for (const btn of dom.tabs.querySelectorAll('[data-tab]')) {
      const active = btn.dataset.tab === state.tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      const badge = btn.querySelector('.librarian-tab__badge');
      if (!badge) continue;
      let count = 0;
      if (btn.dataset.tab === 'review') count = state.decisions.length || (state.status && state.status.counts ? state.status.counts.pendingDecisions : 0);
      if (btn.dataset.tab === 'connections') count = state.edges.length || (state.status && state.status.counts ? state.status.counts.suggestedEdges : 0);
      badge.hidden = !count;
      badge.textContent = count ? String(count) : '';
    }
    paintLive();

    dom.body.replaceChildren();
    if (state.error && !state.loading[state.tab]) {
      dom.body.appendChild(errorBox(state.error.message, () => {
        state.error = null;
        void loadTab(state.tab);
      }));
      return;
    }
    if (state.loading[state.tab] && !hasData(state.tab)) {
      dom.body.appendChild(spinner());
      return;
    }
    switch (state.tab) {
      case 'overview': dom.body.appendChild(paintOverview()); break;
      case 'review': dom.body.appendChild(paintReview()); break;
      case 'connections': dom.body.appendChild(paintConnections()); break;
      case 'recommendations': dom.body.appendChild(paintRecommendations()); break;
      case 'interests': dom.body.appendChild(paintInterests()); break;
      case 'activity': dom.body.appendChild(paintActivity()); break;
      case 'settings': dom.body.appendChild(paintSettings()); break;
      default: break;
    }
  }

  function hasData(tab) {
    if (tab === 'overview') return Boolean(state.overview);
    if (tab === 'review') return state.decisions.length > 0 || Boolean(state.status);
    if (tab === 'connections') return Boolean(state.status);
    if (tab === 'recommendations') return Boolean(state.status);
    if (tab === 'interests') return Boolean(state.interests);
    if (tab === 'activity') return Boolean(state.usage);
    if (tab === 'settings') return Boolean(state.settingsPayload);
    return false;
  }

  // --------------------------------------------------------------- overview --

  function paintOverview() {
    const wrap = el('div', 'librarian-stack');
    const data = state.overview || {};
    const counts = data.counts || (state.status && state.status.counts) || {};
    const queue = (state.status && state.status.queue) || {};
    const usage = data.usage || (state.status && state.status.usage) || {};

    const stats = el('div', 'librarian-stats');
    stats.appendChild(statCard('Documents', fmtNumber(counts.total), `${fmtNumber((counts.byStatus && counts.byStatus.ready) || 0)} analyzed`));
    stats.appendChild(statCard('Needs review', fmtNumber(counts.review), `${fmtNumber(counts.pendingDecisions)} proposals`));
    stats.appendChild(statCard('Suggested connections', fmtNumber(counts.suggestedEdges), 'awaiting your decision'));
    stats.appendChild(statCard('Tokens today', fmtTokens(usage.today ? usage.today.totalTokens : 0), `cost ${fmtCost(usage.today ? usage.today.costUsd : 0)}`));
    wrap.appendChild(stats);

    const queueCard = section('Background queue', queue.runningCount || queue.queuedCount
      ? 'Analysis runs in the background. Opening a document is never blocked by it.'
      : 'Idle. New imports are picked up automatically.');
    const queueLine = el('div', 'librarian-queue');
    queueLine.appendChild(el('span', 'librarian-queue__pill', `${queue.runningCount || 0} running`));
    queueLine.appendChild(el('span', 'librarian-queue__pill', `${queue.queuedCount || 0} queued`));
    if (queue.maxConcurrent) queueLine.appendChild(el('span', 'librarian-queue__hint', `${queue.maxConcurrent} at a time`));
    if (queue.queuedCount || queue.runningCount) {
      queueLine.appendChild(button('Cancel all', { kind: 'is-quiet', onClick: async () => {
        await call(() => api.cancelAll());
        state.status = await call(() => api.status());
        paintLive();
        notify('Background analysis cancelled.');
      } }));
    }
    queueCard.appendChild(queueLine);
    wrap.appendChild(queueCard);

    const routing = section('Models', 'The fast tier classifies; the deep tier only audits a weak answer. Both follow Flipbook AI settings.');
    const providers = state.settingsPayload && state.settingsPayload.providers;
    if (providers) {
      const grid = el('div', 'librarian-routing');
      for (const [tier, label] of [['fast', 'Fast'], ['deep', 'Deep'], ['embed', 'Embeddings']]) {
        const entry = providers[tier] || { candidates: [], skipped: [] };
        const card = el('div', 'librarian-route');
        card.appendChild(el('div', 'librarian-route__tier', label));
        const primary = entry.candidates && entry.candidates[0];
        card.appendChild(el('div', 'librarian-route__model', primary ? `${primary.label} · ${primary.model || 'default model'}` : 'No usable provider'));
        card.appendChild(el('div', 'librarian-route__meta', primary ? (primary.local ? 'On this machine' : 'Remote endpoint') : (entry.skipped && entry.skipped[0] ? entry.skipped[0].message : 'Add a provider in Settings → Flipbook AI')));
        grid.appendChild(card);
      }
      wrap.appendChild(grid);
    } else {
      routing.appendChild(button('Open settings', { onClick: () => switchTab('settings') }));
      wrap.appendChild(routing);
    }

    if (data.decisions && data.decisions.length) {
      const review = section('Waiting for you', 'Proposals do not change your library until you accept them.');
      const list = el('div', 'librarian-minilist');
      for (const decision of data.decisions.slice(0, 6)) {
        const row = el('button', 'librarian-minirow');
        row.type = 'button';
        row.addEventListener('click', () => switchTab('review'));
        row.appendChild(el('span', 'librarian-kind', KIND_LABELS[decision.kind] || decision.kind));
        row.appendChild(el('span', 'librarian-minirow__title', decision.bookTitle || `Book ${decision.bookId}`));
        row.appendChild(confidenceChip(decision.confidence));
        list.appendChild(row);
      }
      review.appendChild(list);
      wrap.appendChild(review);
    }

    if (data.interests && data.interests.length) {
      const interests = section('Current interests', 'Weighted by sustained engagement, not by import count.');
      const chips = el('div', 'librarian-chips');
      for (const interest of data.interests.slice(0, 8)) {
        const chip = el('span', `librarian-chip librarian-chip--trend-${interest.trend}`);
        chip.appendChild(el('span', null, interest.label));
        if (interest.trend && interest.trend !== 'steady') chip.appendChild(el('span', 'librarian-chip__meta', interest.trend));
        chips.appendChild(chip);
      }
      interests.appendChild(chips);
      if (data.observation && data.observation.observation) {
        interests.appendChild(el('p', 'librarian-note', data.observation.observation));
      }
      wrap.appendChild(interests);
    }

    const about = section('What this does', data.disclosure || (state.settingsPayload && state.settingsPayload.disclosure));
    const list = el('ul', 'librarian-bullets');
    for (const line of [
      'Reads a bounded sample of text and the metadata already in your library. Your PDFs are never uploaded and never modified.',
      'Writes proposals only. Tags, categories and book fields change when you accept a proposal.',
      'Falls back to local text analysis when no model is configured, consented or available.',
      'Never presents a suggested connection as a verified citation or a scientific fact.'
    ]) {
      const item = el('li', null, line);
      list.appendChild(item);
    }
    about.appendChild(list);
    wrap.appendChild(about);
    return wrap;
  }

  // ----------------------------------------------------------------- review --

  function reviewPayloadSummary(decision) {
    const payload = decision.payload || {};
    const wrap = el('div', 'librarian-payload');
    if (decision.kind === 'classification') {
      if (payload.primarySubject) {
        const row = el('div', 'librarian-payload__row');
        row.appendChild(el('span', 'librarian-payload__key', 'Subject'));
        row.appendChild(el('span', 'librarian-payload__value', payload.primarySubject));
        wrap.appendChild(row);
      }
      if (Array.isArray(payload.secondarySubjects) && payload.secondarySubjects.length) {
        const row = el('div', 'librarian-payload__row');
        row.appendChild(el('span', 'librarian-payload__key', 'Also'));
        row.appendChild(el('span', 'librarian-payload__value', payload.secondarySubjects.map((entry) => entry.label || entry).join(', ')));
        wrap.appendChild(row);
      }
      if (payload.summary) wrap.appendChild(el('p', 'librarian-payload__summary', payload.summary));
      if (Array.isArray(payload.tags) && payload.tags.length) wrap.appendChild(chipRow(payload.tags.map((tag) => (typeof tag === 'string' ? tag : tag.name))));
      if (Array.isArray(payload.keywords) && payload.keywords.length) wrap.appendChild(chipRow(payload.keywords, 'keyword'));
    } else if (decision.kind === 'tag') {
      wrap.appendChild(chipRow((payload.tags || []).map((tag) => (typeof tag === 'string' ? tag : tag.name))));
    } else if (decision.kind === 'concept') {
      wrap.appendChild(conceptList(payload.concepts || []));
    } else if (decision.kind === 'category') {
      const row = el('div', 'librarian-payload__row');
      row.appendChild(el('span', 'librarian-payload__key', 'Recommend'));
      row.appendChild(el('span', 'librarian-payload__value', payload.recommended || '—'));
      wrap.appendChild(row);
      if (payload.secondary && payload.secondary.length) {
        const second = el('div', 'librarian-payload__row');
        second.appendChild(el('span', 'librarian-payload__key', 'Also'));
        second.appendChild(el('span', 'librarian-payload__value', payload.secondary.map((entry) => entry.label || entry).join(', ')));
        wrap.appendChild(second);
      }
    } else if (decision.kind === 'metadata') {
      wrap.appendChild(metadataDiff(payload.changes || {}));
    } else if (decision.kind === 'duplicate') {
      wrap.appendChild(el('p', 'librarian-payload__summary', `Candidate: ${payload.title || payload.candidate}`));
    }
    return wrap;
  }

  function chipRow(values, variant = '') {
    const row = el('div', 'librarian-chips');
    for (const value of values) {
      if (!value) continue;
      row.appendChild(el('span', `librarian-chip ${variant ? `librarian-chip--${variant}` : ''}`.trim(), value));
    }
    return row;
  }

  function conceptList(concepts) {
    const list = el('div', 'librarian-concepts');
    for (const concept of concepts) {
      const row = el('div', 'librarian-concept');
      const head = el('div', 'librarian-concept__head');
      head.appendChild(el('span', 'librarian-concept__term', concept.term));
      head.appendChild(el('span', `librarian-concept__evidence ${concept.evidenceVerified ? 'is-verified' : 'is-unverified'}`,
        concept.evidenceVerified ? 'quoted' : 'not found in text'));
      row.appendChild(head);
      if (concept.evidenceQuote) {
        const quote = el('blockquote', 'librarian-quote');
        quote.appendChild(el('span', null, `“${concept.evidenceQuote}”`));
        if (concept.page) quote.appendChild(el('cite', null, `p. ${concept.page}`));
        row.appendChild(quote);
      }
      list.appendChild(row);
    }
    return list;
  }

  function metadataDiff(changes) {
    const table = el('div', 'librarian-diff');
    for (const [field, change] of Object.entries(changes)) {
      const row = el('div', 'librarian-diff__row');
      row.appendChild(el('span', 'librarian-diff__field', field));
      row.appendChild(el('span', 'librarian-diff__from', change && change.from ? String(change.from) : 'empty'));
      row.appendChild(icon('arrowLeft', 'librarian-diff__arrow'));
      row.appendChild(el('span', 'librarian-diff__to', change && change.to ? String(Array.isArray(change.to) ? change.to.join(', ') : change.to) : 'empty'));
      table.appendChild(row);
    }
    return table;
  }

  function evidenceBlock(decision) {
    const evidence = (decision.evidence || []).filter((entry) => entry && entry.quote);
    if (!evidence.length) return null;
    const details = el('details', 'librarian-evidence');
    const summary = el('summary', null, `Evidence · ${evidence.length} quote${evidence.length === 1 ? '' : 's'}`);
    details.appendChild(summary);
    for (const entry of evidence.slice(0, 6)) {
      const quote = el('blockquote', 'librarian-quote');
      quote.appendChild(el('span', null, `“${entry.quote}”`));
      if (entry.page) quote.appendChild(el('cite', null, `p. ${entry.page}`));
      details.appendChild(quote);
    }
    return details;
  }

  function provenance(decision) {
    const line = el('div', 'librarian-provenance');
    line.appendChild(icon('clock'));
    line.appendChild(el('span', null, `${decision.provider || 'unknown'} · ${decision.model || 'unknown model'} · ${fmtDate(decision.createdAt)}`));
    if (decision.promptVersion) line.appendChild(el('span', 'librarian-provenance__version', decision.promptVersion));
    return line;
  }

  function decisionCard(decision) {
    const card = el('article', 'librarian-card');
    card.dataset.id = decision.id;
    const head = el('div', 'librarian-card__head');
    const who = el('div', 'librarian-card__who');
    who.appendChild(el('span', 'librarian-kind', KIND_LABELS[decision.kind] || decision.kind));
    const title = el('button', 'librarian-card__title');
    title.type = 'button';
    title.textContent = decision.bookTitle || `Book ${decision.bookId}`;
    title.addEventListener('click', () => openBookById(decision.bookId));
    who.appendChild(title);
    head.appendChild(who);
    head.appendChild(confidenceChip(decision.confidence));
    card.appendChild(head);

    if (decision.explanation) card.appendChild(el('p', 'librarian-explanation', decision.explanation));
    card.appendChild(reviewPayloadSummary(decision));
    const evidence = evidenceBlock(decision);
    if (evidence) card.appendChild(evidence);
    card.appendChild(provenance(decision));

    const footer = el('div', 'librarian-card__actions');
    if (!decision.evidence || !decision.evidence.length) {
      footer.appendChild(el('span', 'librarian-warning', 'No verified quote. Review carefully.'));
    }
    const editHost = el('div', 'librarian-edit');
    editHost.hidden = true;
    card.appendChild(editHost);

    footer.appendChild(button('Accept', { kind: 'is-primary is-small', iconName: 'check', onClick: () => resolve(decision, 'accept') }));
    footer.appendChild(button('Edit', { kind: 'is-small', iconName: 'pencil', onClick: () => openEditor(decision, editHost) }));
    footer.appendChild(button('Reject', { kind: 'is-small is-quiet', iconName: 'xmark', onClick: () => resolve(decision, 'reject') }));
    card.appendChild(footer);
    return card;
  }

  function openEditor(decision, host) {
    host.replaceChildren();
    host.hidden = false;
    const payload = { ...(decision.payload || {}) };
    const fields = {};
    const addField = (key, label, value, multiline = false) => {
      const row = el('label', 'librarian-field');
      row.appendChild(el('span', 'librarian-field__label', label));
      const input = multiline ? document.createElement('textarea') : document.createElement('input');
      input.className = 'input librarian-field__input';
      if (multiline) {
        input.rows = 3;
        input.value = value || '';
      } else {
        input.type = 'text';
        input.value = value || '';
      }
      row.appendChild(input);
      host.appendChild(row);
      fields[key] = input;
    };

    if (decision.kind === 'classification') {
      addField('primarySubject', 'Primary subject', payload.primarySubject);
      addField('methodology', 'Methodology', payload.methodology);
      addField('summary', 'Summary', payload.summary, true);
    } else if (decision.kind === 'category') {
      addField('recommended', 'Category name', payload.recommended);
    } else if (decision.kind === 'tag') {
      addField('tags', 'Tags, comma separated', (payload.tags || []).map((tag) => (typeof tag === 'string' ? tag : tag.name)).join(', '));
    } else if (decision.kind === 'metadata') {
      for (const [field, change] of Object.entries(payload.changes || {})) {
        addField(`meta:${field}`, field, Array.isArray(change.to) ? change.to.join(', ') : change.to);
      }
    } else {
      addField('note', 'Note to yourself', decision.reviewNote || '');
    }

    const actions = el('div', 'librarian-edit__actions');
    actions.appendChild(button('Save and accept', { kind: 'is-primary is-small', onClick: () => {
      const patch = {};
      if (decision.kind === 'classification') {
        if (fields.primarySubject) patch.primarySubject = fields.primarySubject.value.trim();
        if (fields.methodology) patch.methodology = fields.methodology.value.trim();
        if (fields.summary) patch.summary = fields.summary.value.trim();
      } else if (decision.kind === 'category') {
        patch.recommended = fields.recommended.value.trim();
      } else if (decision.kind === 'tag') {
        patch.tags = fields.tags.value.split(',').map((name) => name.trim()).filter(Boolean).map((name) => ({ name, confidence: 1 }));
      } else if (decision.kind === 'metadata') {
        const changes = { ...(payload.changes || {}) };
        for (const [key, input] of Object.entries(fields)) {
          if (!key.startsWith('meta:')) continue;
          const field = key.slice(5);
          const value = input.value.trim();
          changes[field] = { ...(changes[field] || {}), to: value };
        }
        patch.changes = changes;
        patch.proposed = { ...(payload.proposed || {}) };
      } else {
        patch.note = fields.note.value.trim();
      }
      void resolve(decision, 'edit', patch);
    } }));
    actions.appendChild(button('Cancel', { kind: 'is-quiet is-small', onClick: () => { host.hidden = true; } }));
    host.appendChild(actions);
  }

  async function resolve(decision, action, patch = null) {
    try {
      const result = await call(() => api.decide({ id: decision.id, action, patch, note: patch && patch.note ? patch.note : null }));
      // Cancel any refresh that started before this decision, so its stale list
      // cannot put the resolved card back on screen.
      state.loadToken[state.tab] = (state.loadToken[state.tab] || 0) + 1;
      state.loading[state.tab] = false;
      state.decisions = state.decisions.filter((entry) => entry.id !== decision.id);
      notify(action === 'accept' ? 'Proposal accepted and applied.' : action === 'reject' ? 'Proposal rejected. It stays in the audit log.' : 'Correction saved.');
      if (result.applied && result.applied.length) notify(`Applied: ${result.applied.join(', ')}.`);
      state.status = await call(() => api.status());
      paintNavCount();
      render();
      void loadTab(state.tab, { quiet: true });
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function paintReview() {
    const wrap = el('div', 'librarian-stack');
    const counts = (state.status && state.status.counts) || {};
    const header = section('Review queue', 'Low-confidence proposals are marked. Accepting writes to your library; rejecting keeps the record.');
    const filters = el('div', 'segmented librarian-filter');
    const kinds = [['all', 'All'], ['classification', 'Subjects'], ['tag', 'Tags'], ['category', 'Categories'], ['metadata', 'Metadata'], ['concept', 'Concepts'], ['duplicate', 'Duplicates']];
    for (const [id, label] of kinds) {
      const btn = el('button', 'segmented__btn');
      btn.type = 'button';
      btn.classList.toggle('is-active', state.filter === id);
      btn.appendChild(el('span', null, label));
      btn.addEventListener('click', () => { state.filter = id; render(); });
      filters.appendChild(btn);
    }
    header.appendChild(filters);
    header.appendChild(el('p', 'librarian-note', `${fmtNumber(counts.pendingDecisions || state.decisions.length)} pending · ${fmtNumber(counts.review)} document${Number(counts.review) === 1 ? '' : 's'} flagged.`));
    wrap.appendChild(header);
    const reviewDisclosure = disclosureNote();
    if (reviewDisclosure) wrap.appendChild(reviewDisclosure);

    const visible = state.decisions.filter((decision) => state.filter === 'all' || decision.kind === state.filter);
    if (!visible.length) {
      wrap.appendChild(empty(
        state.decisions.length ? 'No proposals of that kind are waiting.' : 'Nothing is waiting for review. Import a document or run analysis to fill the queue.',
        'Analyze Library',
        () => runScan()
      ));
      return wrap;
    }
    const list = el('div', 'librarian-cards');
    for (const decision of visible) list.appendChild(decisionCard(decision));
    wrap.appendChild(list);
    return wrap;
  }

  // ------------------------------------------------------------ connections --

  function edgeCard(edge) {
    const card = el('article', 'librarian-card');
    const head = el('div', 'librarian-card__head');
    head.appendChild(el('span', 'librarian-kind', EDGE_LABELS[edge.kind] || edge.kind));
    head.appendChild(confidenceChip(edge.confidence));
    card.appendChild(head);

    const link = el('div', 'librarian-linkline');
    const from = el('button', 'librarian-card__title');
    from.type = 'button';
    from.textContent = edge.fromTitle;
    from.addEventListener('click', () => openBookById(Number(String(edge.fromKey).replace('book:', ''))));
    const arrow = icon('link');
    const to = el('span', 'librarian-linkline__to', edge.toTitle);
    link.appendChild(from);
    link.appendChild(arrow);
    link.appendChild(to);
    card.appendChild(link);

    if (edge.explanation) card.appendChild(el('p', 'librarian-explanation', edge.explanation));
    const evidence = (edge.evidence || []).filter((entry) => entry && (entry.quote || entry.value));
    if (evidence.length) {
      const details = el('details', 'librarian-evidence');
      details.appendChild(el('summary', null, `Evidence · ${evidence.length}`));
      for (const item of evidence.slice(0, 5)) {
        if (item.quote) {
          const quote = el('blockquote', 'librarian-quote');
          quote.appendChild(el('span', null, `“${item.quote}”`));
          if (item.page) quote.appendChild(el('cite', null, `p. ${item.page}`));
          details.appendChild(quote);
        } else if (item.value) {
          details.appendChild(el('p', 'librarian-note', Array.isArray(item.value) ? item.value.join(', ') : String(item.value)));
        }
      }
      card.appendChild(details);
    }
    const provenanceLine = el('div', 'librarian-provenance');
    provenanceLine.appendChild(icon('clock'));
    provenanceLine.appendChild(el('span', null, `${edge.source === 'user' ? 'You' : `${edge.provider || 'local'} · ${edge.model || 'rules'}`} · ${fmtDate(edge.createdAt)}`));
    card.appendChild(provenanceLine);

    const footer = el('div', 'librarian-card__actions');
    footer.appendChild(button('Confirm connection', { kind: 'is-primary is-small', iconName: 'check', onClick: () => decideEdge(edge, 'accept') }));
    footer.appendChild(button('Reject', { kind: 'is-small is-quiet', iconName: 'xmark', onClick: () => decideEdge(edge, 'reject') }));
    card.appendChild(footer);
    return card;
  }

  async function decideEdge(edge, action) {
    try {
      await call(() => api.decideEdge({ id: edge.id, action }));
      state.edges = state.edges.filter((entry) => entry.id !== edge.id);
      notify(action === 'accept' ? 'Connection confirmed. The graph engine will show it as yours.' : 'Connection rejected.');
      state.status = await call(() => api.status());
      paintNavCount();
      render();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function customEdgeForm() {
    const card = section('Create a connection', 'A connection you make is confirmed immediately and marked as yours, not as an AI inference.');
    const form = el('div', 'librarian-form');
    const from = document.createElement('select');
    from.className = 'input librarian-select';
    const to = document.createElement('select');
    to.className = 'input librarian-select';
    from.setAttribute('aria-label', 'First document');
    to.setAttribute('aria-label', 'Second document');
    for (const book of state.books) {
      const option = document.createElement('option');
      option.value = String(book.bookId);
      option.textContent = book.title || `Book ${book.bookId}`;
      from.appendChild(option);
      const second = option.cloneNode(true);
      to.appendChild(second);
    }
    const kind = document.createElement('select');
    kind.className = 'input librarian-select';
    kind.setAttribute('aria-label', 'Relationship type');
    for (const [value, label] of Object.entries(EDGE_LABELS)) {
      if (['user-link', 'ai-link'].includes(value)) continue;
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      kind.appendChild(option);
    }
    const note = document.createElement('input');
    note.className = 'input librarian-field__input';
    note.placeholder = 'Why are these connected?';
    note.setAttribute('aria-label', 'Connection note');

    const row1 = el('div', 'librarian-form__row');
    row1.appendChild(labelledSelect('From', from));
    row1.appendChild(labelledSelect('To', to));
    form.appendChild(row1);
    const row2 = el('div', 'librarian-form__row');
    row2.appendChild(labelledSelect('Type', kind));
    const noteWrap = el('label', 'librarian-field librarian-field--grow');
    noteWrap.appendChild(el('span', 'librarian-field__label', 'Note'));
    noteWrap.appendChild(note);
    row2.appendChild(noteWrap);
    form.appendChild(row2);

    const actions = el('div', 'librarian-form__actions');
    actions.appendChild(button('Create connection', { kind: 'is-primary', iconName: 'plus', onClick: async () => {
      if (from.value === to.value) {
        notify('Choose two different documents.', 'error');
        return;
      }
      try {
        await call(() => api.createEdge({ fromBookId: Number(from.value), toBookId: Number(to.value), kind: kind.value, note: note.value.trim() || null }));
        notify('Connection created.');
        note.value = '';
        state.status = await call(() => api.status());
        void loadTab('connections', { quiet: true });
      } catch (err) {
        notify(err.message, 'error');
      }
    } }));
    form.appendChild(actions);
    card.appendChild(form);
    return card;
  }

  function labelledSelect(label, select) {
    const wrap = el('label', 'librarian-field librarian-field--grow');
    wrap.appendChild(el('span', 'librarian-field__label', label));
    wrap.appendChild(select);
    return wrap;
  }

  function paintConnections() {
    const wrap = el('div', 'librarian-stack');
    const counts = (state.status && state.status.counts) || {};
    wrap.appendChild(section('Suggested connections', `${fmtNumber(counts.suggestedEdges || state.edges.length)} inferred relationship${Number(counts.suggestedEdges) === 1 ? '' : 's'} awaiting review. A suggestion is never a verified citation.`));
    const connectionDisclosure = disclosureNote();
    if (connectionDisclosure) wrap.appendChild(connectionDisclosure);

    if (!state.edges.length) {
      wrap.appendChild(empty('No suggested connections. Analyze more documents, or create one yourself below.'));
    } else {
      const list = el('div', 'librarian-cards');
      for (const edge of state.edges) list.appendChild(edgeCard(edge));
      wrap.appendChild(list);
    }
    if (state.books.length >= 2) wrap.appendChild(customEdgeForm());
    return wrap;
  }

  // -------------------------------------------------------- recommendations --

  const RECOMMENDATION_GROUPS = [
    ['similar', 'Similar papers', 'Closely related research questions, methods or models.'],
    ['foundational', 'Foundational reading', 'Earlier work that shares this document’s concepts.'],
    ['advanced', 'More advanced research', 'Newer work in the same subject.'],
    ['adjacent-discipline', 'Related disciplines', 'A different subject that shares concepts with this document.'],
    ['missing-foundation', 'Concepts not yet covered', 'A concept this document uses that no other document in your library covers.'],
    ['emerging-interest', 'Emerging interest', 'A subject your reading has been moving toward.']
  ];

  function recommendationCard(item) {
    const card = el('article', 'librarian-rec');
    const head = el('div', 'librarian-rec__head');
    const title = el('button', 'librarian-rec__title');
    title.type = 'button';
    title.textContent = item.title;
    if (item.bookId) title.addEventListener('click', () => openBookById(item.bookId));
    head.appendChild(title);
    if (item.score !== null && item.score !== undefined) {
      head.appendChild(el('span', 'librarian-rec__score', `${Math.round(Number(item.score) * 100)}%`));
    }
    card.appendChild(head);
    card.appendChild(el('p', 'librarian-explanation', item.reason));
    const meta = el('div', 'librarian-rec__meta');
    meta.appendChild(el('span', null, `${item.bookTitle ? `For ${item.bookTitle} · ` : ''}${fmtDate(item.createdAt)}`));
    if (item.status === 'saved') meta.appendChild(el('span', 'librarian-chip librarian-chip--saved', 'saved'));
    card.appendChild(meta);
    const actions = el('div', 'librarian-card__actions');
    if (item.status !== 'saved') {
      actions.appendChild(button('Save', { kind: 'is-small', iconName: 'bookmark', onClick: () => setRecommendation(item, 'saved') }));
    }
    if (item.status !== 'dismissed') {
      actions.appendChild(button('Dismiss', { kind: 'is-small is-quiet', iconName: 'xmark', onClick: () => setRecommendation(item, 'dismissed') }));
    }
    card.appendChild(actions);
    return card;
  }

  async function setRecommendation(item, status) {
    try {
      await call(() => api.setRecommendationStatus({ id: item.id, status }));
      state.recommendations = state.recommendations.map((entry) => entry.id === item.id ? { ...entry, status } : entry);
      notify(status === 'saved' ? 'Recommendation saved.' : 'Recommendation dismissed.');
      render();
    } catch (err) {
      notify(err.message, 'error');
    }
  }

  function paintRecommendations() {
    const wrap = el('div', 'librarian-stack');
    const visible = state.recommendations.filter((item) => item.status !== 'dismissed');
    wrap.appendChild(section('Recommendations', 'Each item explains why it exists. Similarity is an estimate, not a measurement of scientific importance.'));
    const recommendationDisclosure = disclosureNote();
    if (recommendationDisclosure) wrap.appendChild(recommendationDisclosure);
    if (!visible.length) {
      wrap.appendChild(empty('No recommendations yet. They appear after a document has been analyzed and the library has more than one document.', 'Analyze Library', () => runScan()));
      return wrap;
    }
    for (const [kind, label, hint] of RECOMMENDATION_GROUPS) {
      const items = visible.filter((item) => item.kind === kind);
      if (!items.length) continue;
      const group = section(label, hint);
      const list = el('div', 'librarian-recs');
      for (const item of items) list.appendChild(recommendationCard(item));
      group.appendChild(list);
      wrap.appendChild(group);
    }
    return wrap;
  }

  // -------------------------------------------------------------- interests --

  function paintInterests() {
    const wrap = el('div', 'librarian-stack');
    const data = state.interests || {};
    const interests = data.interests || [];
    const header = section('Research interests', 'Inferred from sustained engagement: returning to a document, annotating it, finishing it. Opening once is not an interest.');
    header.appendChild(button('Recompute', { kind: 'is-small', iconName: 'refresh', onClick: async () => {
      try {
        await call(() => api.recomputeInterests({ allowModel: true }));
        state.interests = await call(() => api.interests());
        notify('Interests recomputed from current activity.');
        render();
      } catch (err) {
        notify(err.message, 'error');
      }
    } }));
    wrap.appendChild(header);
    const interestDisclosure = disclosureNote();
    if (interestDisclosure) wrap.appendChild(interestDisclosure);

    if (data.observation && data.observation.observation) {
      const observation = el('div', 'librarian-observation');
      observation.appendChild(icon('sparkles'));
      observation.appendChild(el('p', null, data.observation.observation));
      if (data.observation.primary && data.observation.primary.length) {
        observation.appendChild(chipRow(data.observation.primary.map((entry) => entry.label)));
      }
      wrap.appendChild(observation);
    }

    if (!interests.length) {
      wrap.appendChild(empty('No interests yet. Read and annotate a few documents; the profile needs engagement, not imports.'));
      return wrap;
    }
    const max = Math.max(...interests.map((entry) => Number(entry.weight) || 0), 0.001);
    const list = el('div', 'librarian-interestlist');
    for (const interest of interests) {
      const row = el('div', 'librarian-interest');
      const head = el('div', 'librarian-interest__head');
      head.appendChild(el('span', 'librarian-interest__label', interest.label));
      head.appendChild(el('span', `librarian-trend librarian-trend--${interest.trend}`, interest.trend));
      head.appendChild(el('span', 'librarian-interest__count', `${interest.documentCount} document${interest.documentCount === 1 ? '' : 's'}`));
      row.appendChild(head);
      const bar = el('div', 'librarian-bar');
      const fill = el('div', 'librarian-bar__fill');
      fill.style.width = `${Math.max(4, Math.round((Number(interest.weight) / max) * 100))}%`;
      bar.appendChild(fill);
      row.appendChild(bar);
      if (interest.evidence && interest.evidence.length) {
        const details = el('details', 'librarian-evidence');
        details.appendChild(el('summary', null, 'Why this weight'));
        for (const item of interest.evidence.slice(0, 4)) {
          // Reading time comes from the analytics owner (Feature 05). A legacy
          // library without those rows falls back to navigation opens, and the
          // label says so instead of calling an open "reading".
          const signal = item.source === 'reading_document_stats'
            ? `${Math.round(item.activeMinutes || 0)} min reading`
            : `${item.opens} opens (navigation)`;
          details.appendChild(el('p', 'librarian-note', `${item.title || `Book ${item.bookId}`} · ${signal} · ${item.annotations} annotations · ${Math.round((item.progress || 0) * 100)}% read`));
        }
        row.appendChild(details);
      }
      list.appendChild(row);
    }
    wrap.appendChild(list);
    return wrap;
  }

  // --------------------------------------------------------------- activity --

  function paintActivity() {
    const wrap = el('div', 'librarian-stack');
    const usage = state.usage || {};
    const stats = el('div', 'librarian-stats');
    stats.appendChild(statCard('Calls today', fmtNumber(usage.today ? usage.today.calls : 0), `${fmtTokens(usage.today ? usage.today.totalTokens : 0)} tokens`));
    stats.appendChild(statCard('Cost today', fmtCost(usage.today ? usage.today.costUsd : 0), 'priced models only'));
    stats.appendChild(statCard('Last 30 days', fmtNumber(usage.calls), `${fmtTokens(usage.totalTokens)} tokens`));
    stats.appendChild(statCard('Errors', fmtNumber(usage.errors), 'retried or fell back'));
    wrap.appendChild(stats);

    if (usage.models && usage.models.length) {
      const models = section('By model', 'Cost is unknown for a hosted model with no configured price; it is not reported as zero.');
      const table = el('div', 'librarian-table');
      const header = el('div', 'librarian-table__row librarian-table__row--head');
      header.appendChild(el('span', null, 'Model'));
      header.appendChild(el('span', null, 'Calls'));
      header.appendChild(el('span', null, 'Tokens'));
      header.appendChild(el('span', null, 'Cost'));
      table.appendChild(header);
      for (const entry of usage.models) {
        const row = el('div', 'librarian-table__row');
        row.appendChild(el('span', null, `${entry.provider || '—'} · ${entry.model || '—'}`));
        row.appendChild(el('span', null, fmtNumber(entry.calls)));
        row.appendChild(el('span', null, fmtTokens(entry.totalTokens)));
        row.appendChild(el('span', null, fmtCost(entry.costUsd)));
        table.appendChild(row);
      }
      models.appendChild(table);
      wrap.appendChild(models);
    }

    if (usage.recent && usage.recent.length) {
      const recent = section('Recent calls', 'A cache hit is recorded too, so the ledger explains a quiet period without pretending nothing happened.');
      const list = el('div', 'librarian-events');
      for (const entry of usage.recent.slice(0, 20)) {
        const row = el('div', 'librarian-event');
        row.appendChild(el('span', `librarian-event__dot ${entry.ok ? '' : 'is-error'} ${entry.cached ? 'is-cached' : ''}`.trim()));
        row.appendChild(el('span', 'librarian-event__kind', entry.task));
        row.appendChild(el('span', 'librarian-event__text', `${entry.provider || '—'} · ${entry.model || '—'} · ${fmtTokens(entry.totalTokens)} tokens${entry.cached ? ' · cached' : ''}`));
        row.appendChild(el('span', 'librarian-event__time', fmtDate(entry.createdAt)));
        list.appendChild(row);
      }
      recent.appendChild(list);
      wrap.appendChild(recent);
    }

    if (state.status && state.status.runs && state.status.runs.length) {
      const runs = section('Last runs');
      const list = el('div', 'librarian-events');
      for (const run of state.status.runs) {
        const row = el('div', 'librarian-event');
        row.appendChild(el('span', `librarian-event__dot ${run.status === 'completed' ? '' : 'is-error'}`.trim()));
        row.appendChild(el('span', 'librarian-event__kind', run.kind));
        row.appendChild(el('span', 'librarian-event__text', run.counts ? JSON.stringify(run.counts) : run.status));
        row.appendChild(el('span', 'librarian-event__time', fmtDate(run.startedAt)));
        list.appendChild(row);
      }
      runs.appendChild(list);
      wrap.appendChild(runs);
    }

    if (state.events.length) {
      const events = section('Document events', 'Every accepted, rejected and analyzed change is recorded locally.');
      const list = el('div', 'librarian-events');
      for (const event of state.events.slice(0, 40)) {
        const row = el('div', 'librarian-event');
        row.appendChild(el('span', 'librarian-event__dot'));
        row.appendChild(el('span', 'librarian-event__kind', event.kind));
        row.appendChild(el('span', 'librarian-event__text', event.bookId ? `Book ${event.bookId}` : 'Library'));
        row.appendChild(el('span', 'librarian-event__time', fmtDate(event.createdAt)));
        list.appendChild(row);
      }
      events.appendChild(list);
      wrap.appendChild(events);
    }
    return wrap;
  }

  // --------------------------------------------------------------- settings --

  function toggleRow(key, label, hint, checked, onChange) {
    const row = el('div', 'librarian-setrow');
    const text = el('div', 'librarian-setrow__text');
    text.appendChild(el('span', 'librarian-setrow__label', label));
    if (hint) text.appendChild(el('span', 'librarian-setrow__hint', hint));
    row.appendChild(text);
    const toggle = el('label', 'librarian-toggle');
    const input = document.createElement('input');
    input.type = 'checkbox';
    if (key) input.dataset.setting = key;
    input.checked = Boolean(checked);
    input.addEventListener('change', () => onChange(input.checked));
    toggle.appendChild(input);
    toggle.appendChild(el('span', 'librarian-toggle__track'));
    row.appendChild(toggle);
    return row;
  }

  function numberRow(key, label, value, { min = 0, max = 1000000, step = 1, hint = null } = {}) {
    const row = el('label', 'librarian-setrow');
    const text = el('div', 'librarian-setrow__text');
    text.appendChild(el('span', 'librarian-setrow__label', label));
    if (hint) text.appendChild(el('span', 'librarian-setrow__hint', hint));
    row.appendChild(text);
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'input librarian-number';
    input.dataset.setting = key;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    row.appendChild(input);
    return row;
  }

  function selectRow(key, label, value, options, hint = null) {
    const row = el('label', 'librarian-setrow');
    const text = el('div', 'librarian-setrow__text');
    text.appendChild(el('span', 'librarian-setrow__label', label));
    if (hint) text.appendChild(el('span', 'librarian-setrow__hint', hint));
    row.appendChild(text);
    const select = document.createElement('select');
    select.className = 'input librarian-select';
    select.dataset.setting = key;
    for (const option of options) {
      const node = document.createElement('option');
      node.value = option.value;
      node.textContent = option.label;
      if (String(option.value) === String(value)) node.selected = true;
      select.appendChild(node);
    }
    row.appendChild(select);
    return row;
  }

  function textRow(key, label, value, hint = null) {
    const row = el('label', 'librarian-setrow');
    const text = el('div', 'librarian-setrow__text');
    text.appendChild(el('span', 'librarian-setrow__label', label));
    if (hint) text.appendChild(el('span', 'librarian-setrow__hint', hint));
    row.appendChild(text);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'input librarian-text';
    input.dataset.setting = key;
    input.value = value || '';
    row.appendChild(input);
    return row;
  }

  function collectSettings(host) {
    const patch = {};
    for (const input of host.querySelectorAll('[data-setting]')) {
      const key = input.dataset.setting;
      if (!key) continue;
      if (input.type === 'checkbox') patch[key] = input.checked;
      else if (input.type === 'number') {
        const value = Number(input.value);
        if (Number.isFinite(value)) patch[key] = value;
      } else patch[key] = input.value;
    }
    for (const toggle of host.querySelectorAll('[data-toggle]')) {
      patch[toggle.dataset.toggle] = Boolean(toggle.checked);
    }
    for (const agent of host.querySelectorAll('[data-agent]')) {
      patch.enabledAgents = { ...(patch.enabledAgents || {}), [agent.dataset.agent]: Boolean(agent.checked) };
    }
    return patch;
  }

  function paintSettings() {
    const wrap = el('div', 'librarian-stack');
    const payload = state.settingsPayload || {};
    const settings = payload.settings || {};
    const form = el('div', 'librarian-settings');

    // Behaviour
    const behaviour = section('Behaviour');
    form.appendChild(behaviour);
    const toggles = el('div', 'librarian-setlist');
    toggles.appendChild(toggleRow('enabled', 'Enable the librarian', 'Turns background analysis off without deleting anything already learned.', settings.enabled, (value) => { settings.enabled = value; }));
    toggles.appendChild(toggleRow('autoProcess', 'Analyze documents in the background', 'New imports are queued. Opening a document never waits for this.', settings.autoProcess, (value) => { settings.autoProcess = value; }));
    toggles.appendChild(toggleRow('processOnImport', 'Start on import', 'Queue a document as soon as it is imported.', settings.processOnImport, (value) => { settings.processOnImport = value; }));
    toggles.appendChild(toggleRow('escalateLowConfidence', 'Escalate weak classifications', 'Ask the deep model to audit a proposal below the confidence floor. This costs one extra call.', settings.escalateLowConfidence, (value) => { settings.escalateLowConfidence = value; }));
    toggles.appendChild(toggleRow('autoApplyTags', 'Apply high-confidence tags automatically', 'Off by default. Tags are still proposals unless you turn this on.', settings.autoApplyTags, (value) => { settings.autoApplyTags = value; }));
    toggles.appendChild(toggleRow('autoApplyCategories', 'Apply high-confidence categories automatically', 'Off by default. A folder is created only when a proposal is accepted or this is on.', settings.autoApplyCategories, (value) => { settings.autoApplyCategories = value; }));
    behaviour.appendChild(toggles);

    // Privacy
    const privacy = section('Privacy', 'A remote endpoint needs both of these; a local endpoint needs neither.');
    form.appendChild(privacy);
    const privacyList = el('div', 'librarian-setlist');
    privacyList.appendChild(toggleRow('useRemoteProviders', 'Allow remote providers', 'Send a bounded excerpt to a remote model. Off means local models only.', settings.useRemoteProviders, (value) => { settings.useRemoteProviders = value; }));
    privacyList.appendChild(toggleRow('requireConsent', 'Require per-provider consent', 'Honour the consent recorded in Settings → Flipbook AI.', settings.requireConsent, (value) => { settings.requireConsent = value; }));
    privacy.appendChild(privacyList);

    // Models
    const models = section('Models', 'Provider ids come from Flipbook AI. `auto` follows the active provider there.');
    form.appendChild(models);
    const modelList = el('div', 'librarian-setlist');
    const providerOptions = [ { value: 'auto', label: 'Auto (active provider)' } ];
    const aiProviders = (payload.aiSettings && payload.aiSettings.providers) || {};
    for (const [id, provider] of Object.entries(aiProviders)) {
      providerOptions.push({ value: id, label: `${provider.label}${provider.enabled ? '' : ' (disabled)'}` });
    }
    modelList.appendChild(selectRow('fastProviderId', 'Fast tier', settings.fastProviderId, providerOptions, 'Routine classification and metadata.'));
    modelList.appendChild(textRow('fastModel', 'Fast model override', settings.fastModel, 'Leave empty for the provider’s default model.'));
    modelList.appendChild(selectRow('deepProviderId', 'Deep tier', settings.deepProviderId, providerOptions, 'Used only to audit a weak proposal.'));
    modelList.appendChild(textRow('deepModel', 'Deep model override', settings.deepModel));
    modelList.appendChild(selectRow('embedProviderId', 'Embeddings', settings.embedProviderId, providerOptions, 'Used for semantic relationships and similarity.'));
    modelList.appendChild(textRow('embedModel', 'Embedding model override', settings.embedModel));
    models.appendChild(modelList);

    const routes = el('div', 'librarian-routing librarian-routing--settings');
    for (const [tier, label] of [['fast', 'Fast'], ['deep', 'Deep'], ['embed', 'Embeddings']]) {
      const entry = payload.providers && payload.providers[tier];
      if (!entry) continue;
      const card = el('div', 'librarian-route');
      card.appendChild(el('div', 'librarian-route__tier', label));
      const primary = (entry.candidates || [])[0];
      card.appendChild(el('div', 'librarian-route__model', primary ? `${primary.label} · ${primary.model || 'default'}` : 'No usable provider'));
      if (entry.skipped && entry.skipped.length) {
        card.appendChild(el('div', 'librarian-route__meta', entry.skipped[0].message));
      }
      routes.appendChild(card);
    }
    models.appendChild(routes);

    // Thresholds
    const thresholds = section('Thresholds and limits');
    form.appendChild(thresholds);
    const limits = el('div', 'librarian-setlist');
    limits.appendChild(numberRow('reviewThreshold', 'Review below', settings.reviewThreshold, { min: 0.05, max: 0.99, step: 0.01, hint: 'A proposal below this confidence is flagged.' }));
    limits.appendChild(numberRow('relationshipFloor', 'Relationship floor', settings.relationshipFloor, { min: 0.05, max: 1, step: 0.01 }));
    limits.appendChild(numberRow('duplicateThreshold', 'Duplicate title similarity', settings.duplicateThreshold, { min: 0.5, max: 1, step: 0.01 }));
    limits.appendChild(numberRow('maxConcurrent', 'Documents at a time', settings.maxConcurrent, { min: 1, max: 8, step: 1 }));
    limits.appendChild(numberRow('batchSize', 'Scan batch size', settings.batchSize, { min: 1, max: 100, step: 1 }));
    limits.appendChild(numberRow('maxTextChars', 'Text sent per document', settings.maxTextChars, { min: 2000, max: 40000, step: 500, hint: 'Characters, not pages. The PDF itself is never sent.' }));
    limits.appendChild(numberRow('timeoutMs', 'Provider timeout (ms)', settings.timeoutMs, { min: 3000, max: 180000, step: 1000 }));
    limits.appendChild(numberRow('retries', 'Retries per provider', settings.retries, { min: 0, max: 3, step: 1 }));
    limits.appendChild(numberRow('dailyTokenBudget', 'Daily token budget', settings.dailyTokenBudget, { min: 0, max: 100000000, step: 10000, hint: '0 means no limit. Heuristic analysis continues when a budget is spent.' }));
    limits.appendChild(numberRow('dailyCostBudgetUsd', 'Daily cost budget (USD)', settings.dailyCostBudgetUsd, { min: 0, max: 1000, step: 0.1 }));
    thresholds.appendChild(limits);

    // Agents
    const agentSection = section('Agents', 'Independent workers over one data layer. Turning one off stops its proposals, not the pipeline.');
    const agentList = el('div', 'librarian-setlist');
    const agentLabels = {
      classification: 'Classification',
      metadata: 'Metadata',
      relationship: 'Relationships',
      recommendation: 'Recommendations',
      quality: 'Quality control',
      interest: 'Research interests'
    };
    for (const [id, label] of Object.entries(agentLabels)) {
      const row = el('div', 'librarian-setrow');
      row.appendChild(el('span', 'librarian-setrow__label', label));
      const toggle = el('label', 'librarian-toggle');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.agent = id;
      input.checked = settings.enabledAgents ? settings.enabledAgents[id] !== false : true;
      toggle.appendChild(input);
      toggle.appendChild(el('span', 'librarian-toggle__track'));
      row.appendChild(toggle);
      agentList.appendChild(row);
    }
    agentSection.appendChild(agentList);
    form.appendChild(agentSection);

    // Actions
    const actions = el('div', 'librarian-form__actions librarian-form__actions--sticky');
    actions.appendChild(button('Save settings', { kind: 'is-primary', iconName: 'check', onClick: async () => {
      const patch = collectSettings(form);
      try {
        const updated = await call(() => api.updateSettings(patch));
        state.settingsPayload = await call(() => api.getSettings());
        notify('Librarian settings saved.');
        state.status = await call(() => api.status());
        render();
        return updated;
      } catch (err) {
        notify(err.message, 'error');
      }
    } }));
    actions.appendChild(button('Recompute interests', { iconName: 'refresh', onClick: async () => {
      try {
        await call(() => api.recomputeInterests({ allowModel: true }));
        notify('Interests recomputed.');
      } catch (err) {
        notify(err.message, 'error');
      }
    } }));
    form.appendChild(actions);

    const note = el('p', 'librarian-note', payload.settings && payload.settings.disclosure ? payload.settings.disclosure : '');
    form.appendChild(note);
    wrap.appendChild(form);
    return wrap;
  }

  // ------------------------------------------------------------------ hooks --

  function openBookById(bookId) {
    if (!bookId) return;
    Promise.resolve(window.flipbook.openBook(bookId))
      .then((book) => {
        if (book && window.Library && window.Library.openBook) {
          window.Library.openBook(book);
          close();
        } else {
          notify('That book is no longer in the library.', 'error');
        }
      })
      .catch((err) => notify(err.message, 'error'));
  }

  function switchTab(tab) {
    if (!TABS.some((entry) => entry.id === tab)) return;
    state.tab = tab;
    state.error = null;
    render();
    void loadTab(tab);
  }

  function open(initialTab = null) {
    build();
    state.open = true;
    dom.scrim.hidden = false;
    if (initialTab) state.tab = initialTab;
    subscribe();
    void loadStatus().then(() => {
      render();
      void loadTab(state.tab);
    }).catch((err) => {
      state.error = err;
      render();
    });
    const active = dom.tabs.querySelector('.sheet__tab.is-active') || dom.tabs.querySelector('.sheet__tab');
    if (active) active.focus();
  }

  function close() {
    if (!dom) return;
    state.open = false;
    dom.scrim.hidden = true;
    unsubscribe();
    if (state.progress) {
      state.progress = null;
      paintLive();
    }
  }

  // Bind the sidebar entry. The button deliberately has no `data-view` so the
  // library router does not try to paint a view it does not own.
  function bind() {
    const nav = document.getElementById('librarianOpen');
    if (nav) {
      const iconHost = nav.querySelector('[data-icon]');
      if (iconHost && window.Icons && typeof window.Icons.render === 'function' && !iconHost.childElementCount) {
        window.Icons.render(iconHost, 'sparkles');
      }
      nav.addEventListener('click', () => open());
    }
    // A reader can also reach the review queue from anywhere with the shortcut.
    document.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        if (state.open) close();
        else open('review');
      }
    });
    void loadStatus().catch(() => {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();

  window.Librarian = {
    open,
    close,
    openReview: () => open('review'),
    refresh: () => loadStatus().then(paintNavCount)
  };
})();
