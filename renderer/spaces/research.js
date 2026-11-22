/* ============================================================================
   AI Research Discovery: the panel.

   One right-hand surface with six sections, because the brief describes one
   place to work on the paper you have open:

     Ask AI · Chat with Paper · Extract Insights · Discover Related Research ·
     Research Sources · Reading Queue

   The rules the panel inherits from the rest of the app:

     - a score is never shown without its reason, and the disclosure sentence
       comes from the engine's payload rather than being hard-coded in the view;
     - a citation fact ("cites this paper") looks different from an inference
       ("shares a dataset"), because they are different things;
     - the panel paints from a stored session first and only touches the network
       when the reader asks for a run;
     - a run can be cancelled, retried, and is never allowed to block reading.

   The panel does not implement research logic. It renders what
   main/research/service.js computes and calls the same finder import path the
   rest of the app uses.
   ========================================================================== */
(() => {
  'use strict';

  const api = () => (window.flipbook && window.flipbook.discovery) || null;

  const TABS = [
    { id: 'ask', label: 'Ask AI', title: 'Ask across every open document' },
    { id: 'paper', label: 'Chat', title: 'Chat with the paper on screen' },
    { id: 'insights', label: 'Insights', title: 'Extract insights from this paper' },
    { id: 'discover', label: 'Discover', title: 'Discover related research' },
    { id: 'sources', label: 'Sources', title: 'Research sources and connectors' },
    { id: 'queue', label: 'Queue', title: 'Reading queue' }
  ];

  const QUEUE_STATUSES = [
    { id: 'to-read', label: 'To read' },
    { id: 'reading', label: 'Reading' },
    { id: 'completed', label: 'Completed' },
    { id: 'important', label: 'Important' },
    { id: 'revisit', label: 'Revisit' },
    { id: 'dismissed', label: 'Not interested' }
  ];

  const STATUS_LABELS = {
    running: 'Searching',
    done: 'Complete',
    error: 'Failed',
    cancelled: 'Cancelled'
  };

  const DISCLOSURE = "Flipbook's estimated relevance scores, not scientific measurements.";

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function icon(name, size) {
    if (window.Icons && window.Icons.icon) return window.Icons.icon(name, { size: size || 13 });
    const span = document.createElement('span');
    span.dataset.icon = name;
    return span;
  }

  function button(label, cls, iconName) {
    const el = node('button', `btn ${cls || 'btn--quiet'} btn--sm`.trim());
    el.type = 'button';
    if (iconName) el.append(icon(iconName, 12));
    if (label) el.append(node('span', null, label));
    return el;
  }

  function oneLine(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function yearOf(value) {
    const year = Number(value);
    return Number.isFinite(year) && year > 1000 ? String(year) : '';
  }

  function authorsOf(paper, limit = 3) {
    const names = (paper && paper.authors ? paper.authors : [])
      .map((entry) => (typeof entry === 'string' ? entry : entry && entry.name))
      .filter(Boolean);
    if (!names.length) return '';
    if (names.length <= limit) return names.join(', ');
    return `${names.slice(0, limit).join(', ')} +${names.length - limit}`;
  }

  function relative(iso) {
    if (!iso) return '';
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return '';
    const minutes = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.round(hours / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(then).toLocaleDateString();
  }

  function sourceLabel(id) {
    return String(id || 'source').replace(/-/g, ' ');
  }

  function paperSources(paper) {
    const list = Array.isArray(paper.sources) ? paper.sources : [];
    return list.map((entry) => (typeof entry === 'string' ? entry : entry && entry.id)).filter(Boolean);
  }

  function relationLabel(signals) {
    const kind = signals && signals.relation && signals.relation.kind;
    if (kind === 'cites-anchor') return 'Cites this paper';
    if (kind === 'anchor-cites') return 'Cited by this paper';
    const shared = signals && signals.citation && signals.citation.sharedRefs;
    if (shared > 0) return `Shares ${shared} reference${shared === 1 ? '' : 's'}`;
    return null;
  }

  function domainLabel(entry) {
    return typeof entry === 'string' ? entry.replace(/-/g, ' ') : (entry && (entry.label || entry.id)) || '';
  }

  async function call(fn) {
    try {
      const value = await fn();
      if (value && value.ok === false) return { ok: false, error: value.error || value.message || 'The request failed.', code: value.code || value.reason };
      return value;
    } catch (err) {
      return { ok: false, error: (err && err.message) || 'The request failed.' };
    }
  }

  function mount(host, ctx) {
    const state = {
      tab: 'discover',
      bookId: null,
      panel: null,
      profileOpen: false,
      loading: false,
      running: false,
      startedAt: 0,
      ticker: 0,
      error: null,
      depth: 'standard',
      expanded: new Set(),
      seen: new Set(),
      assistant: null,
      assistantMode: null,
      sources: null,
      sourcesLoading: false,
      queue: null,
      queueLoading: false,
      insights: null,
      insightsLoading: false,
      profile: null,
      destroyFns: [],
      unsubs: []
    };

    host.textContent = '';
    const root = node('div', 'rspan');
    const head = node('div', 'rspan__head');
    const titleRow = node('div', 'rspan__title-row');
    const title = node('div', 'rspan__title', 'AI Research');
    const paperLine = node('div', 'rspan__paper');
    titleRow.append(title);
    head.append(titleRow, paperLine);
    const nav = node('div', 'rspan__nav');
    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-label', 'AI research sections');
    const body = node('div', 'rspan__body');
    root.append(head, nav, body);
    host.append(root);

    // ------------------------------------------------------------- helpers --

    function activeBookId() {
      return ctx.activeBookId == null ? null : Number(ctx.activeBookId);
    }

    function paperTitle() {
      const tab = ctx.workspace && ctx.workspace.tabs
        ? ctx.workspace.tabs.find((entry) => Number(entry.bookId) === activeBookId())
        : null;
      return (state.panel && state.panel.anchor && state.panel.anchor.title)
        || (tab && tab.title)
        || (state.profile && state.profile.title)
        || 'No document open';
    }

    function paintHead() {
      paperLine.textContent = '';
      if (state.bookId == null) {
        paperLine.append(node('span', 'rspan__muted', 'Open a paper to research it'));
        return;
      }
      const anchor = (state.panel && state.panel.anchor) || state.profile || {};
      const meta = [yearOf(anchor.year), authorsOf(anchor, 2), domainLabel((anchor.domains || [])[0])].filter(Boolean);
      paperLine.append(node('span', 'rspan__paper-title', paperTitle()));
      if (meta.length) paperLine.append(node('span', 'rspan__muted', meta.join(' · ')));
    }

    function stopTicker() {
      if (state.ticker) clearInterval(state.ticker);
      state.ticker = 0;
    }

    function startTicker() {
      stopTicker();
      state.ticker = setInterval(() => {
        const el = body.querySelector('[data-elapsed]');
        if (!el || !state.running) return;
        const seconds = Math.max(0, Math.round((Date.now() - state.startedAt) / 1000));
        el.textContent = `${seconds}s`;
      }, 1000);
    }

    function paintNav() {
      nav.textContent = '';
      for (const tab of TABS) {
        const el = node('button', 'rspan__tab');
        el.type = 'button';
        el.dataset.tab = tab.id;
        el.title = tab.title;
        el.setAttribute('role', 'tab');
        el.setAttribute('aria-selected', String(state.tab === tab.id));
        if (state.tab === tab.id) el.classList.add('is-active');
        el.append(node('span', null, tab.label));
        el.addEventListener('click', () => select(tab.id));
        nav.append(el);
      }
    }

    function destroyBody() {
      for (const fn of state.destroyFns.splice(0)) {
        try { fn(); } catch (_) { /* a panel teardown must not throw */ }
      }
      if (state.assistant && state.assistant.destroy) {
        try { state.assistant.destroy(); } catch (_) {}
      }
      state.assistant = null;
      state.assistantMode = null;
      body.textContent = '';
    }

    // ----------------------------------------------------------- assistant --

    function renderAssistant(mode) {
      if (!window.AssistantPanel || typeof window.AssistantPanel.mount !== 'function') {
        body.append(node('div', 'sp-empty', 'The assistant is not loaded.'));
        return;
      }
      const wrap = node('div', 'rspan-assistant');
      const note = node('div', 'rspan-assistant__note');
      const scoped = Object.assign({}, ctx);
      if (mode === 'paper') {
        const bookId = activeBookId();
        if (bookId == null) {
          body.append(node('div', 'sp-empty', 'Open a paper to chat with it.'));
          return;
        }
        scoped.bookIds = [bookId];
        note.textContent = 'Answers come only from the paper on screen. Every citation opens its page.';
      } else {
        note.textContent = 'Answers come from every document open in this workspace. Use the chips to leave one out.';
      }
      wrap.append(note);

      // AI Research Assistant quick actions
      const actionsWrap = node('div', 'rspan-assistant__actions');
      const actionTitle = node('div', 'rspan__muted', 'Research actions:');
      actionTitle.style.marginBottom = '4px';
      actionsWrap.append(actionTitle);
      const actionChips = node('div', 'rspan-assistant__chips');
      actionChips.style.display = 'flex';
      actionChips.style.flexWrap = 'wrap';
      actionChips.style.gap = '4px';
      actionChips.style.marginBottom = '8px';

      const actions = [
        { id: 'explain-paper', label: 'Explain this paper' },
        { id: 'find-related', label: 'Find related papers' },
        { id: 'compare-papers', label: 'Compare two papers' },
        { id: 'identify-gaps', label: 'Identify research gaps' },
        { id: 'extract-equations', label: 'Extract equations' },
        { id: 'find-supporting', label: 'Find supporting research' },
        { id: 'generate-reading-list', label: 'Generate reading list' },
        { id: 'summarize-collection', label: 'Summarize collection' }
      ];

      const resultBox = node('div', 'rspan-assistant__result');
      resultBox.style.display = 'none';

      for (const act of actions) {
        const btn = button(act.label, 'btn--quiet btn--sm');
        btn.style.fontSize = '11px';
        btn.style.padding = '2px 6px';
        btn.addEventListener('click', async () => {
          resultBox.style.display = 'block';
          resultBox.textContent = '';
          resultBox.append(loadingState(`Running ${act.label}…`));
          try {
            const bId = activeBookId();
            const res = await call(() => api().analyst.action(act.id, { bookId: bId }));
            resultBox.textContent = '';
            if (!res || res.ok === false) {
              resultBox.append(errorState((res && (res.error || res.message)) || 'Action failed', () => {}));
              return;
            }
            const card = node('article', 'rspan-insight');
            const head = node('div', 'rspan-insight__title');
            head.append(node('span', 'rspan-insight__kind rspan-insight__kind--claim', 'AI Research Action'));
            head.append(node('span', 'rspan-insight__name', act.label));
            card.append(head);
            if (res.summary) card.append(node('p', 'rspan-insight__body', res.summary));
            if (res.equations && res.equations.length) {
              const eqBox = node('div', 'rspan-insight__equations');
              eqBox.style.fontFamily = 'monospace';
              eqBox.style.fontSize = '11px';
              eqBox.style.padding = '6px';
              eqBox.style.background = 'var(--bg-raised, rgba(0,0,0,0.2))';
              eqBox.style.borderRadius = '4px';
              eqBox.style.margin = '4px 0';
              for (const eq of res.equations) {
                const eqLine = node('div', null, eq.raw || eq.rendered || eq);
                eqBox.append(eqLine);
              }
              card.append(eqBox);
            }
            if (res.citations && res.citations.length) {
              const cites = node('ul', 'rspan-insight__list');
              for (const c of res.citations) {
                const li = node('li', null, `${c.title || c.canonicalKey || 'Document'}${c.year ? ` (${c.year})` : ''}${c.authors ? ` · ${c.authors.join(', ')}` : ''}`);
                cites.append(li);
              }
              card.append(cites);
            }
            if (res.caveats && res.caveats.length) {
              card.append(node('p', 'rspan-insight__cue', `Caveat: ${res.caveats.join(' · ')}`));
            }
            resultBox.append(card);
          } catch (err) {
            resultBox.textContent = '';
            resultBox.append(errorState(err.message, () => {}));
          }
        });
        actionChips.append(btn);
      }
      actionsWrap.append(actionChips, resultBox);
      wrap.append(actionsWrap);

      const mountPoint = node('div', 'rspan-assistant__mount');
      wrap.append(mountPoint);
      body.append(wrap);
      state.assistantMode = mode;
      try {
        state.assistant = window.AssistantPanel.mount(mountPoint, scoped) || null;
      } catch (err) {
        mountPoint.textContent = '';
        mountPoint.append(node('div', 'sp-empty', `Could not open the assistant: ${err.message}`));
      }
    }

    /** Switch to Chat with Paper and ask it something specific. */
    function askAboutPaper(question) {
      select('paper');
      const run = () => {
        if (state.assistant && state.assistant.ask) state.assistant.ask(question);
        else setTimeout(run, 120);
      };
      setTimeout(run, 80);
    }

    // -------------------------------------------------------------- discover --

    async function loadPanel(force) {
      const bookId = activeBookId();
      if (bookId == null) {
        state.bookId = null;
        state.panel = null;
        paintHead();
        renderDiscover();
        return;
      }
      state.bookId = bookId;
      if (!force && state.panel && state.panel.bookId === bookId) return;
      state.loading = true;
      state.error = null;
      renderDiscover();
      const result = await call(() => api().panel({ bookId }));
      // The reader may have moved to another document while the profile was
      // being read. A late answer for the old book must not paint the new one.
      if (activeBookId() !== bookId) return;
      state.loading = false;
      if (result && result.ok !== false) {
        state.panel = result;
        state.profile = result.profile || state.profile;
        if (result.depth) state.depth = result.depth;
      } else {
        state.error = (result && (result.error || result.message)) || 'Could not read this paper.';
      }
      paintHead();
      if (state.tab === 'discover') renderDiscover();
    }

    async function runDiscovery(force) {
      const bookId = activeBookId();
      if (bookId == null) return;
      state.running = true;
      state.error = null;
      state.startedAt = Date.now();
      state.tab = 'discover';
      paintNav();
      destroyBody();
      renderDiscover();
      startTicker();
      const result = await call(() => api().runPanel({ bookId, depth: state.depth, force: Boolean(force) }));
      state.running = false;
      stopTicker();
      if (activeBookId() !== bookId) return;
      if (result && result.ok !== false) {
        state.panel = result;
        state.profile = result.profile || state.profile;
      } else if (result && result.reason === 'cancelled') {
        state.error = null;
        ctx.toast('Research cancelled');
      } else {
        state.error = (result && (result.error || result.message)) || 'Discovery failed.';
      }
      paintHead();
      if (state.tab === 'discover') renderDiscover();
      if (state.tab === 'sources') renderSources();
    }

    async function cancelDiscovery() {
      const bookId = activeBookId();
      const result = await call(() => api().cancelPanel({ bookId }));
      if (!result || result.ok === false) ctx.toast('There is no run to cancel');
    }

    function profileBlock(profile) {
      if (!profile) return node('div', 'rspan__muted', 'No research profile yet.');
      const details = node('details', 'rspan-profile');
      details.open = state.profileOpen;
      const summary = node('summary', 'rspan-profile__summary');
      summary.append(node('span', null, 'Research profile'));
      const provenance = profile.provenance || {};
      const pdfFields = Object.keys(provenance).filter((key) => provenance[key] === 'pdf').length;
      summary.append(node('span', 'rspan-profile__meta',
        profile.text && profile.text.pages
          ? `${profile.text.pages} pages read${pdfFields ? ` · ${pdfFields} fields from the PDF` : ''}`
          : 'metadata only'));
      details.append(summary);
      details.addEventListener('toggle', () => { state.profileOpen = details.open; });

      const kv = node('dl', 'rspan-kv');
      const add = (label, value, options = {}) => {
        if (!value || (Array.isArray(value) && !value.length)) {
          if (!options.showEmpty) return;
        }
        const dt = node('dt', null, label);
        const dd = node('dd', options.mono ? 'rspan-kv__mono' : null);
        if (Array.isArray(value)) {
          for (const entry of value.slice(0, options.limit || 6)) dd.append(node('div', 'rspan-kv__line', oneLine(entry)));
        } else {
          dd.textContent = oneLine(value);
        }
        kv.append(dt, dd);
      };
      add('Research question', profile.problem);
      add('Domain', (profile.domains || []).map(domainLabel).slice(0, 3).join(', '));
      add('Method', profile.methodology ? profile.methodology.label : null);
      add('Models', (profile.algorithms || []).map((entry) => entry.name), { limit: 6 });
      add('Datasets', (profile.datasets || []).map((entry) => entry.name), { limit: 6 });
      add('Findings', profile.findings, { limit: 3 });
      add('Limitations', profile.limitations, { limit: 3 });
      add('Future work', profile.futureDirections, { limit: 3 });
      add('References', profile.references && profile.references.length ? [`${profile.references.length} reference entries detected in the PDF`] : null);
      add('Terminology', (profile.terminology || []).slice(0, 8), { limit: 8 });
      details.append(kv);

      const missing = (profile.missing || []).filter((field) => field !== 'doi' && field !== 'year');
      if (missing.length) {
        details.append(node('p', 'rspan-profile__missing',
          `Not found in the extracted text: ${missing.join(', ')}.`));
      }
      if (profile.textSource === 'unavailable') {
        details.append(node('p', 'rspan-profile__missing', 'This document is remote-only, so the profile was built from its metadata. Download it to read the PDF text.'));
      }
      if (profile.textSource === 'error') {
        details.append(node('p', 'rspan-profile__missing', `The PDF text could not be read${profile.textError ? `: ${profile.textError}` : ''}.`));
      }
      return details;
    }

    function statusRow(panel) {
      const wrap = node('div', 'rspan-status');
      wraplive(wrap);
      if (state.running) {
        const pulse = node('span', 'rspan-pulse');
        pulse.append(node('span'), node('span'), node('span'));
        wrap.append(pulse, node('span', 'rspan-status__text', 'Research agents are searching the enabled sources'));
        const elapsed = node('span', 'rspan-status__elapsed');
        elapsed.dataset.elapsed = '1';
        elapsed.textContent = `${Math.max(0, Math.round((Date.now() - state.startedAt) / 1000))}s`;
        wrap.append(elapsed);
        const cancel = button('Cancel', 'btn--quiet', 'xmark');
        cancel.addEventListener('click', cancelDiscovery);
        wrap.append(cancel);
        return wrap;
      }
      const session = panel && panel.session;
      const counts = (panel && panel.counts) || {};
      if (session && session.status === 'done') {
        wrap.append(node('span', 'rspan-dot rspan-dot--ok'));
        const papers = counts.papers || session.papersCount || 0;
        const sources = counts.sourcesSearched || session.sourcesCount || 0;
        const answered = counts.sourcesAnswered;
        const answeredLine = answered && answered < sources ? `, ${answered} answered` : '';
        wrap.append(node('span', 'rspan-status__text',
          `${papers} paper${papers === 1 ? '' : 's'} shown from ${sources} source${sources === 1 ? '' : 's'} searched${answeredLine}`));
        if (session.generatedAt) wrap.append(node('span', 'rspan-status__when', relative(session.generatedAt)));
      } else if (session && session.status === 'running') {
        wrap.append(node('span', 'rspan-dot rspan-dot--wait'), node('span', 'rspan-status__text', 'A research run is in progress'));
      } else if (session && session.status === 'cancelled') {
        wrap.append(node('span', 'rspan-dot rspan-dot--warn'), node('span', 'rspan-status__text', 'Last run was cancelled'));
      } else if (session && session.status === 'error') {
        wrap.append(node('span', 'rspan-dot rspan-dot--bad'), node('span', 'rspan-status__text', session.error || 'Last run failed'));
      } else {
        wrap.append(node('span', 'rspan-status__text', 'No research run yet for this paper'));
      }
      return wrap;
    }

    function wraplive(el) {
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
    }

    function depthSelect() {
      const select = node('select', 'rspan-select');
      select.setAttribute('aria-label', 'Search depth');
      const depths = (state.panel && state.panel.depths) || [
        { id: 'quick', label: 'Quick scan' },
        { id: 'standard', label: 'Standard' },
        { id: 'deep', label: 'Deep dive' }
      ];
      for (const depth of depths) {
        const option = node('option', null, depth.label);
        option.value = depth.id;
        option.title = depth.hint || '';
        if (depth.id === state.depth) option.selected = true;
        select.append(option);
      }
      select.addEventListener('change', () => { state.depth = select.value; });
      select.disabled = state.running;
      return select;
    }

    function select(tab) {
      state.tab = tab;
      paintNav();
      destroyBody();
      if (tab === 'ask' || tab === 'paper') renderAssistant(tab);
      else if (tab === 'insights') renderInsights();
      else if (tab === 'discover') renderDiscover();
      else if (tab === 'sources') renderSources();
      else if (tab === 'queue') renderQueue();
    }

    function renderDiscover() {
      body.textContent = '';
      const bookId = activeBookId();
      const panel = state.panel;
      const actions = node('div', 'rspan__actions rspan__discover-actions');
      const discoverBtn = button(state.running ? 'Searching…' : (panel && panel.session && panel.session.status === 'done' ? 'Refresh results' : 'Discover Papers'), 'btn--primary', 'sparkles');
      discoverBtn.disabled = state.running || bookId == null;
      discoverBtn.addEventListener('click', () => runDiscovery(true));
      actions.append(discoverBtn, depthSelect());
      if (panel && panel.session && (panel.session.status === 'cancelled' || panel.session.status === 'error')) {
        const retry = button('Retry', 'btn--quiet', 'refresh');
        retry.disabled = state.running;
        retry.addEventListener('click', () => runDiscovery(true));
        actions.append(retry);
      }
      body.append(actions);

      if (bookId == null) {
        state.bookId = null;
        paintHead();
        body.append(emptyState('No document open', 'Open a paper from your library. Its title, abstract and PDF text are read first, then the discovery engine searches for related work.'));
        return;
      }
      if (state.bookId !== bookId) {
        state.bookId = bookId;
        state.panel = null;
        void loadPanel(false);
      }

      if (state.loading && !panel) {
        body.append(loadingState('Reading the paper…'));
        return;
      }
      if (state.error) {
        body.append(errorState(state.error, () => { state.error = null; void loadPanel(true); }));
        return;
      }
      if (!panel) return;

      const profile = panel.profile || state.profile;
      body.append(node('p', 'rspan__explain',
        'Flipbook first reads the open paper, then searches every enabled academic source for work that is similar, foundational, citing or cited, newer, competing, a survey, or from a neighbouring field.'));

      body.append(profileBlock(profile));
      body.append(statusRow(panel));

      const categories = panel.categories || [];
      if (!categories.length) {
        if (state.running) {
          body.append(loadingState('Searching for related papers…'));
        } else {
          const empty = emptyState(
            panel.session && panel.session.status === 'cancelled' ? 'Last run was cancelled' : 'Nothing discovered yet',
            panel.session && panel.session.status === 'error'
              ? 'The last run failed. Try again, or check the Sources tab.'
              : 'Press Discover Papers. Results are cached per paper; a new run replaces the cached one.'
          );
          body.append(empty);
        }
        return;
      }

      const stats = panel.stats || {};
      const failed = Array.isArray(stats.failed) ? stats.failed : [];
      if (failed.length) {
        const line = node('p', 'rspan__failed');
        line.textContent = `${failed.length} source${failed.length === 1 ? '' : 's'} did not answer: ${failed.slice(0, 4).map((entry) => entry.label || entry.source).join(', ')}. A short list may reflect that, not an empty field.`;
        body.append(line);
      }

      for (const category of categories) body.append(categoryGroup(category, panel));
      body.append(node('p', 'rspan__disclosure', panel.disclosure || DISCLOSURE));
    }

    function categoryGroup(category, panel) {
      const details = node('details', 'rspan-group');
      details.open = true;
      details.dataset.category = category.id;
      const summary = node('summary', 'rspan-group__summary');
      summary.append(node('span', 'rspan-group__label', category.label));
      const total = category.count != null ? Number(category.count) : (category.items || []).length;
      const shown = (category.items || []).length;
      summary.append(node('span', 'rspan-group__count', shown < total ? `${shown} of ${total}` : String(total)));
      details.append(summary);
      if (category.hint) details.append(node('p', 'rspan-group__hint', category.hint));
      const list = node('div', 'rspan-cards');
      for (const paper of category.items || []) list.append(paperCard(paper, category, panel));
      details.append(list);
      return details;
    }

    function addTag(host, label, cls) {
      if (!label) return;
      const tag = node('span', `rspan-tag${cls ? ` ${cls}` : ''}`, label);
      host.append(tag);
    }

    function paperCard(paper, category, panel) {
      const card = node('article', 'rspan-card');
      card.dataset.key = paper.canonicalKey || '';
      const signals = paper.relevance && paper.relevance.signals;
      const percent = paper.relevance ? paper.relevance.percent : null;

      const top = node('div', 'rspan-card__top');
      if (Number.isFinite(percent)) {
        const score = node('span', 'rspan-score');
        score.append(node('span', 'rspan-score__value', `${percent}%`));
        score.title = panel.disclosure || DISCLOSURE;
        top.append(score);
      }
      const titles = node('div', 'rspan-card__titles');
      const heading = node('button', 'rspan-card__title');
      heading.type = 'button';
      heading.textContent = paper.title || 'Untitled';
      heading.title = 'Show the abstract';
      titles.append(heading);
      const meta = [yearOf(paper.year), authorsOf(paper, 3), paper.venue].filter(Boolean);
      if (meta.length) titles.append(node('p', 'rspan-card__meta', meta.join(' · ')));
      top.append(titles);
      card.append(top);

      const abstract = node('p', 'rspan-card__abstract');
      abstract.hidden = !state.expanded.has(paper.canonicalKey);
      if (paper.abstract) abstract.textContent = paper.abstract;
      heading.addEventListener('click', () => {
        if (!paper.abstract) {
          ctx.toast('No abstract was returned for this record');
          return;
        }
        if (state.expanded.has(paper.canonicalKey)) state.expanded.delete(paper.canonicalKey);
        else state.expanded.add(paper.canonicalKey);
        abstract.hidden = !state.expanded.has(paper.canonicalKey);
      });
      card.append(abstract);

      const reasons = (paper.relevance && paper.relevance.reasons) || [];
      if (reasons.length) {
        const list = node('ul', 'rspan-reasons');
        for (const reason of reasons.slice(0, 2)) {
          list.append(node('li', 'rspan-reason', reason.text));
        }
        card.append(list);
      }

      const tags = node('div', 'rspan-tags');
      addTag(tags, relationLabel(signals), signals && signals.relation && signals.relation.kind ? 'rspan-tag--fact' : null);
      if (paper.isOpenAccess) addTag(tags, 'Open access', 'rspan-tag--open');
      if (paper.pdfUrl) addTag(tags, 'PDF available', 'rspan-tag--pdf');
      if (paper.citationCount != null) addTag(tags, `${paper.citationCount} citations`);
      if (paper.seenBefore) addTag(tags, 'Seen before', 'rspan-tag--muted');
      addTag(tags, category.label, 'rspan-tag--category');
      for (const source of paperSources(paper).slice(0, 2)) addTag(tags, sourceLabel(source));
      if (paper.doi) addTag(tags, `DOI ${paper.doi}`, 'rspan-tag--mono');
      else if (paper.arxivId) addTag(tags, `arXiv ${paper.arxivId}`, 'rspan-tag--mono');
      card.append(tags);

      const actions = node('div', 'rspan-card__actions');
      const openSource = () => {
        const url = paper.landingUrl
          || (paper.doi ? `https://doi.org/${paper.doi}` : null)
          || (paper.arxivId ? `https://arxiv.org/abs/${paper.arxivId}` : null)
          || paper.pdfUrl;
        if (url) void api().openExternal(url);
        else ctx.toast('This record has no link to open');
      };

      let openButton = null;
      if (paper.bookId) {
        openButton = button('Open', 'btn--quiet', 'doc');
        openButton.addEventListener('click', () => ctx.openBook(paper.bookId, { force: true }));
      } else {
        const importBtn = button('Import', 'btn--quiet', 'download');
        importBtn.title = 'Download an open copy into your library';
        let importedBookId = null;
        importBtn.addEventListener('click', async () => {
          if (importedBookId != null) {
            ctx.openBook(importedBookId, { force: true });
            return;
          }
          importBtn.disabled = true;
          importBtn.textContent = '';
          importBtn.append(icon('download', 12), node('span', null, 'Importing…'));
          const result = await call(() => api().importPaper({ canonicalKey: paper.canonicalKey }));
          importBtn.disabled = false;
          importBtn.textContent = '';
          if (result && result.ok !== false && result.book) {
            importedBookId = result.book.id;
            paper.bookId = result.book.id;
            importBtn.append(icon('check', 12), node('span', null, result.alreadyInLibrary ? 'Open' : 'Imported'));
            ctx.toast(result.message || `Imported ${paper.title}`);
            ctx.refresh();
          } else {
            importBtn.append(icon('download', 12), node('span', null, 'Import'));
            ctx.toast((result && (result.message || result.error)) || 'No open copy could be fetched');
          }
        });
        openButton = importBtn;
      }
      actions.append(openButton);

      const queueBtn = button('Queue', 'btn--quiet', 'bookmark');
      queueBtn.title = 'Add to the reading queue';
      queueBtn.addEventListener('click', async () => {
        queueBtn.disabled = true;
        const result = await call(() => api().queue.add({ paper, reason: category.id }));
        queueBtn.disabled = false;
        if (result && result.ok !== false) {
          queueBtn.textContent = '';
          queueBtn.append(icon('check', 12), node('span', null, result.existing ? 'Queued' : 'Saved'));
          ctx.toast(result.existing ? 'Already in your reading queue' : 'Added to your reading queue');
        } else {
          ctx.toast((result && result.error) || 'Could not save this paper');
        }
      });
      actions.append(queueBtn);

      const collectBtn = button('Collection', 'btn--quiet', 'folder');
      collectBtn.title = 'Add to a collection';
      const collectionMenu = node('div', 'rspan-collections');
      collectionMenu.hidden = true;
      const addToCollection = async (collection) => {
        const result = await call(() => window.flipbook.collections.addItem(collection.id, {
          kind: 'external',
          refId: `paper:${paper.canonicalKey}`,
          title: paper.title,
          snapshot: {
            canonicalKey: paper.canonicalKey,
            doi: paper.doi || null,
            arxivId: paper.arxivId || null,
            year: paper.year || null,
            authors: paper.authors || [],
            url: paper.landingUrl || (paper.doi ? `https://doi.org/${paper.doi}` : null)
          }
        }));
        if (result && result.ok === false) {
          ctx.toast(result.error || 'Could not add this paper to the collection');
          return;
        }
        collectionMenu.hidden = true;
        collectBtn.textContent = '';
        collectBtn.append(icon('check', 12), node('span', null, 'Collected'));
        ctx.toast(`Added to ${collection.name}`);
      };
      collectBtn.addEventListener('click', async () => {
        if (!collectionMenu.hidden) {
          collectionMenu.hidden = true;
          return;
        }
        collectionMenu.textContent = '';
        collectionMenu.append(node('p', 'rspan-collections__label', 'Add to collection'));
        const listed = await call(() => window.flipbook.collections.list({}));
        if (listed && listed.ok === false) {
          ctx.toast(listed.error || 'Collections are unavailable');
          return;
        }
        let collections = Array.isArray(listed) ? listed : ((listed && (listed.items || listed.collections)) || []);
        if (!collections.length) {
          const created = await call(() => window.flipbook.collections.create({ name: 'Research finds' }));
          if (created && created.id) collections = [created];
        }
        for (const collection of collections) {
          const item = button(collection.name || 'Collection', 'rspan-collections__item', null);
          item.addEventListener('click', () => addToCollection(collection));
          collectionMenu.append(item);
        }
        if (!collections.length) {
          collectionMenu.append(node('p', 'rspan-collections__label', 'Create a collection in the sidebar first.'));
        }
        collectionMenu.hidden = false;
      });
      actions.append(collectBtn);

      const sourceBtn = button('Source', 'btn--quiet', 'link');
      sourceBtn.title = 'Open the publisher or repository page';
      sourceBtn.addEventListener('click', openSource);
      actions.append(sourceBtn);

      const askBtn = button('Ask AI', 'btn--quiet', 'sparkles');
      askBtn.title = 'Ask the assistant about this paper';
      askBtn.addEventListener('click', () => askAboutPaper(`How does “${oneLine(paper.title)}” relate to the paper I have open? Use only the open document where possible, and say when the relationship is not stated.`));
      actions.append(askBtn);

      const dismiss = node('button', 'rspan-link', 'Not relevant');
      dismiss.type = 'button';
      dismiss.title = 'Hide this paper from future runs';
      dismiss.addEventListener('click', async () => {
        const result = await call(() => api().dismiss(paper.canonicalKey));
        if (result && result.ok !== false) {
          card.classList.add('is-removed');
          setTimeout(() => card.remove(), 180);
        }
      });
      actions.append(dismiss);
      card.append(actions, collectionMenu);
      return card;
    }

    // -------------------------------------------------------------- insights --

    async function renderInsights() {
      body.textContent = '';
      const bookId = activeBookId();
      if (bookId == null) {
        body.append(emptyState('No document open', 'Open a paper to extract its research question, findings, limitations and future directions.'));
        return;
      }
      if (state.insightsLoading) return;
      state.insightsLoading = true;
      body.append(loadingState('Reading the paper…'));
      const result = await call(() => api().insights({ bookId }));
      state.insightsLoading = false;
      // The reader may have switched sections while the profile was read. Never
      // paint into whichever section is showing now.
      if (state.tab !== 'insights' || activeBookId() !== bookId) return;
      body.textContent = '';
      if (!result || result.ok === false) {
        body.append(errorState((result && (result.error || result.message)) || 'Could not extract insights.', () => renderInsights()));
        return;
      }
      state.insights = result;
      state.profile = result.profile || state.profile;
      paintHead();

      const profile = result.profile || {};
      const head = node('div', 'rspan-insights__head');
      head.append(node('h2', 'rspan-insights__title', 'Extracted from the paper'));
      if (profile.textSource === 'index') head.append(node('span', 'rspan__muted', `${(profile.text && profile.text.pages) || 0} indexed pages`));
      body.append(head);
      body.append(node('p', 'rspan__explain', 'Every card is a quote, a detected term or an explicit gap. Nothing here is a model opinion.'));

      for (const card of result.insights || []) {
        const el = node('article', `rspan-insight${card.empty ? ' is-empty' : ''}`);
        const titleRow = node('div', 'rspan-insight__title');
        titleRow.append(node('span', `rspan-insight__kind rspan-insight__kind--${card.kind}`, card.kind === 'gap' ? 'Not found' : card.kind === 'claim' ? 'From the text' : 'Detected'));
        titleRow.append(node('span', 'rspan-insight__name', card.title));
        el.append(titleRow);
        if (card.body) el.append(node('p', 'rspan-insight__body', card.body));
        if (Array.isArray(card.items) && card.items.length) {
          const list = node('ul', 'rspan-insight__list');
          for (const item of card.items) list.append(node('li', null, item));
          el.append(list);
        }
        if (Array.isArray(card.cues) && card.cues.length) {
          el.append(node('p', 'rspan-insight__cue', card.cues.join(' · ')));
        }
        if (card.id === 'limitations' && result.gaps && (result.gaps.candidates || []).length) {
          const gap = result.gaps;
          const gapBox = node('div', 'rspan-gap');
          gapBox.append(node('div', 'rspan-gap__title', 'Gaps in the discovered corpus'));
          for (const candidate of gap.candidates.slice(0, 3)) {
            const row = node('div', 'rspan-gap__row');
            row.append(node('span', 'rspan-gap__label', candidate.title || candidate.kind));
            if (candidate.observation) row.append(node('span', 'rspan-gap__note', candidate.observation));
            gapBox.append(row);
          }
          if (gap.caveat) gapBox.append(node('p', 'rspan-gap__caveat', gap.caveat));
          el.append(gapBox);
        }
        body.append(el);
      }

      if (!(result.insights || []).length) {
        body.append(emptyState('No structure found', 'The extracted text did not contain a recognisable abstract, finding, limitation or future-work sentence.'));
      }
      if (profile.problem) {
        const ask = button('Ask AI about the research question', 'btn--primary', 'sparkles');
        ask.addEventListener('click', () => askAboutPaper(`What research question does this paper address, and what evidence does it give for its answer? Quote the paper.`));
        body.append(ask);
      }
    }

    // --------------------------------------------------------------- sources --

    async function renderSources() {
      body.textContent = '';
      body.append(loadingState('Reading the source registry…'));
      const result = await call(() => api().sources());
      if (state.tab !== 'sources') return;
      const list = result && Array.isArray(result.value) ? result.value : (Array.isArray(result) ? result : (result && result.sources) || []);
      body.textContent = '';
      if (!list.length) {
        body.append(errorState('The source registry is unavailable.', () => renderSources()));
        return;
      }
      state.sources = list;
      const status = await call(() => api().status());
      if (state.tab !== 'sources') return;
      const settings = (status && status.settings) || {};
      const enabledCount = list.filter((source) => source.enabled).length;

      const head = node('div', 'rspan-sources__head');
      head.append(node('h2', 'rspan-sources__title', 'Research sources'));
      head.append(node('span', 'rspan__muted', `${enabledCount} of ${list.length} enabled`));
      body.append(head);
      body.append(node('p', 'rspan__explain',
        'Every paper in a result names the source that supplied it. A key is stored in the macOS Keychain and never leaves the main process; keyless sources work without one.'));

      const groups = [
        { id: 'on', label: 'Searching now', filter: (source) => source.enabled },
        { id: 'off', label: 'Not searching', filter: (source) => !source.enabled }
      ];
      for (const group of groups) {
        const entries = list.filter(group.filter);
        if (!entries.length) continue;
        const section = node('section', 'rspan-source-group');
        section.append(node('h3', 'rspan-source-group__title', `${group.label} (${entries.length})`));
        for (const source of entries) section.append(sourceRow(source, settings));
        body.append(section);
      }

      const settingsBtn = button('Research settings', 'btn--quiet', 'gear');
      settingsBtn.addEventListener('click', () => {
        if (window.Settings && window.Settings.open) window.Settings.open('research');
        else if (window.Settings && window.Settings.show) window.Settings.show('research');
        else ctx.toast('Settings are not available');
      });
      body.append(settingsBtn);
    }

    function sourceRow(source, settings) {
      const row = node('div', `rspan-source${source.enabled ? ' is-on' : ''}`);
      const top = node('div', 'rspan-source__top');
      const name = node('div', 'rspan-source__name');
      name.append(node('span', 'rspan-dot', null), node('span', null, source.label || source.id));
      name.querySelector('.rspan-dot').className = `rspan-dot ${source.enabled ? 'rspan-dot--ok' : source.ready ? 'rspan-dot--idle' : 'rspan-dot--warn'}`;
      top.append(name);
      const caps = Object.keys(source.capabilities || {}).filter((key) => source.capabilities[key]);
      top.append(node('span', 'rspan-source__caps', caps.join(' · ')));
      row.append(top);
      if (source.note) row.append(node('p', 'rspan-source__note', source.note));

      const meta = [];
      if (source.tier) meta.push(`tier ${source.tier}`);
      if (source.needs && source.needs.includes('key')) meta.push(source.configured ? 'key stored' : 'needs a free key');
      if (source.ready === false && source.enabled === false) meta.push('not ready');
      if (meta.length) row.append(node('p', 'rspan-source__meta', meta.join(' · ')));

      if (source.needs && source.needs.includes('key')) {
        const form = node('div', 'rspan-source__key');
        const input = node('input', 'rspan-input');
        input.type = 'password';
        input.placeholder = source.configured ? 'Replace API key…' : 'Paste API key…';
        input.setAttribute('aria-label', `${source.label} API key`);
        const save = button('Save', 'btn--quiet', 'check');
        save.addEventListener('click', async () => {
          const value = input.value.trim();
          if (!value) return;
          save.disabled = true;
          const result = await call(() => api().setSourceKey(source.id, value));
          save.disabled = false;
          input.value = '';
          if (result && result.ok !== false) {
            ctx.toast(`${source.label} key saved`);
            renderSources();
          } else {
            ctx.toast((result && (result.error || result.reason)) || 'Could not save the key');
          }
        });
        form.append(input, save);
        row.append(form);
      }
      return row;
    }

    // ----------------------------------------------------------------- queue --

    async function renderQueue() {
      body.textContent = '';
      body.append(loadingState('Reading your queue…'));
      const result = await call(() => api().queue.list({ limit: 200 }));
      if (state.tab !== 'queue') return;
      const items = (result && (result.items || (result.value || []))) || [];
      body.textContent = '';
      const head = node('div', 'rspan-queue__head');
      head.append(node('h2', 'rspan-queue__title', 'Reading queue'));
      head.append(node('span', 'rspan__muted', `${items.length} paper${items.length === 1 ? '' : 's'}`));
      body.append(head);

      const next = button('What should I read next?', 'btn--quiet', 'bookmark');
      next.addEventListener('click', async () => {
        const pick = await call(() => api().queue.next());
        const entry = pick && pick.next;
        if (!entry) {
          ctx.toast('Nothing queued yet');
          return;
        }
        ctx.toast(`Next up: ${(entry.snapshot && entry.snapshot.title) || entry.canonicalKey}`);
      });
      body.append(next);

      if (!items.length) {
        body.append(emptyState('Your queue is empty', 'Use “Queue” on any recommendation and it appears here, with the reason it surfaced.'));
        return;
      }
      for (const entry of items) body.append(queueRow(entry));
    }

    function queueRow(entry) {
      const snapshot = entry.snapshot || {};
      const row = node('article', 'rspan-queue');
      const title = node('div', 'rspan-queue__title-row');
      title.append(node('span', 'rspan-queue__name', snapshot.title || entry.canonicalKey));
      const meta = [yearOf(snapshot.year), authorsOf(snapshot, 2)].filter(Boolean);
      if (meta.length) title.append(node('span', 'rspan__muted', meta.join(' · ')));
      row.append(title);

      const controls = node('div', 'rspan-queue__controls');
      const select = node('select', 'rspan-select rspan-select--sm');
      select.setAttribute('aria-label', 'Reading status');
      for (const status of QUEUE_STATUSES) {
        const option = node('option', null, status.label);
        option.value = status.id;
        if (entry.status === status.id) option.selected = true;
        select.append(option);
      }
      select.addEventListener('change', async () => {
        const result = await call(() => api().queue.update({ canonicalKey: entry.canonicalKey, changes: { status: select.value } }));
        if (result && result.ok !== false) ctx.toast(`Marked ${select.options[select.selectedIndex].text.toLowerCase()}`);
      });
      controls.append(select);

      const note = node('input', 'rspan-input rspan-queue__note');
      note.value = entry.note || '';
      note.placeholder = 'Note…';
      note.setAttribute('aria-label', 'Note for this paper');
      note.addEventListener('blur', async () => {
        if ((entry.note || '') === note.value.trim()) return;
        await call(() => api().queue.update({ canonicalKey: entry.canonicalKey, changes: { note: note.value.trim() || null } }));
        entry.note = note.value.trim();
      });
      controls.append(note);

      if (snapshot.landingUrl || snapshot.doi || snapshot.arxivId || snapshot.pdfUrl) {
        const open = button('Source', 'btn--quiet', 'link');
        open.addEventListener('click', () => {
          const url = snapshot.landingUrl
            || (snapshot.doi ? `https://doi.org/${snapshot.doi}` : null)
            || (snapshot.arxivId ? `https://arxiv.org/abs/${snapshot.arxivId}` : null)
            || snapshot.pdfUrl;
          if (url) void api().openExternal(url);
        });
        controls.append(open);
      }
      if (snapshot.canonicalKey) {
        const importBtn = button('Import', 'btn--quiet', 'download');
        importBtn.addEventListener('click', async () => {
          importBtn.disabled = true;
          const result = await call(() => api().importPaper({ canonicalKey: snapshot.canonicalKey }));
          importBtn.disabled = false;
          if (result && result.ok !== false && result.book) {
            ctx.toast(result.message || 'Imported');
            ctx.openBook(result.book.id, { force: true });
          } else {
            ctx.toast((result && (result.message || result.error)) || 'No open copy could be fetched');
          }
        });
        controls.append(importBtn);
      }
      const remove = button('Remove', 'btn--quiet', 'trash');
      remove.addEventListener('click', async () => {
        const result = await call(() => api().queue.remove(entry.canonicalKey));
        if (result && result.ok !== false) {
          row.classList.add('is-removed');
          setTimeout(() => row.remove(), 160);
        }
      });
      controls.append(remove);
      row.append(controls);
      if (snapshot.abstract) row.append(node('p', 'rspan-queue__abstract', snapshot.abstract));
      return row;
    }

    // ------------------------------------------------------------ primitives --

    function loadingState(label) {
      const wrap = node('div', 'rspan-loading');
      const pulse = node('span', 'rspan-pulse');
      pulse.append(node('span'), node('span'), node('span'));
      wrap.append(pulse, node('span', null, label));
      return wrap;
    }

    function emptyState(title, detail) {
      const wrap = node('div', 'rspan-empty');
      wrap.append(node('div', 'rspan-empty__title', title));
      if (detail) wrap.append(node('p', 'rspan-empty__detail', detail));
      return wrap;
    }

    function errorState(message, retry) {
      const wrap = node('div', 'rspan-error');
      wrap.append(node('div', 'rspan-error__title', 'That did not work'));
      wrap.append(node('p', 'rspan-error__detail', message));
      const again = button('Try again', 'btn--quiet', 'refresh');
      again.addEventListener('click', retry);
      wrap.append(again);
      return wrap;
    }

    // --------------------------------------------------------------- wiring --

    const unsubs = state.unsubs;
    if (api() && api().onPanelStart) {
      unsubs.push(api().onPanelStart((event) => {
        if (!event || Number(event.bookId) !== activeBookId()) return;
        state.running = true;
        state.startedAt = Date.now();
        if (event.depth) state.depth = event.depth;
        if (state.tab === 'discover') renderDiscover();
        startTicker();
      }));
    }
    if (api() && api().onPanelDone) {
      unsubs.push(api().onPanelDone((event) => {
        if (!event || Number(event.bookId) !== activeBookId()) return;
        state.running = false;
        stopTicker();
      }));
    }
    if (api() && api().onPanelCancelled) {
      unsubs.push(api().onPanelCancelled((event) => {
        if (!event || Number(event.bookId) !== activeBookId()) return;
        state.running = false;
        stopTicker();
        if (state.tab === 'discover') renderDiscover();
      }));
    }
    state.destroyFns.push(() => {
      for (const unsub of state.unsubs.splice(0)) {
        try { unsub(); } catch (_) {}
      }
      stopTicker();
    });

    paintNav();
    paintHead();
    select('discover');

    return {
      refresh() {
        const bookId = activeBookId();
        if (bookId !== state.bookId && state.tab === 'discover') {
          state.panel = null;
          state.bookId = bookId;
          void loadPanel(true);
        }
        paintHead();
      },
      destroy() {
        destroyBody();
        for (const unsub of state.unsubs.splice(0)) {
          try { unsub(); } catch (_) {}
        }
        for (const fn of state.destroyFns.splice(0)) {
          try { fn(); } catch (_) {}
        }
        stopTicker();
        host.textContent = '';
      }
    };
  }

  if (window.Spaces) {
    window.Spaces.registerPanel('research', {
      title: 'AI Research',
      icon: 'sparkles',
      order: 5,
      mount
    });
  }

  window.ResearchPanel = { mount };
})();
