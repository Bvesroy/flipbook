/* ============================================================================
   Knowledge Intelligence — renderer overlay.

   This layer is additive. It never registers a view route, never rewrites the
   sidebar, never adds a global click interceptor and never writes to storage.
   It mounts one hidden overlay into the supplied host on demand, routes between
   ten panels, and talks to the main process only through the injected bridge.

   Rules inherited from the rest of Flipbook:

     - a caveat string is displayed verbatim from the payload, never retyped
       here, so the UI cannot drift from the engine that produced it;
     - a number is shown only when the payload supplies it. No percentage is
       derived from a stage name or from elapsed time;
     - a historical date is shown only with its source, and never on the same
       scale as a date recorded on this machine;
     - when a bridge method is missing the panel says so plainly. It does not
       substitute an empty success or a fabricated result.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.KintelUI = api;
    api.installGlobal(root);
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  /** Every method the preload bridge may expose. Missing ones degrade honestly. */
  const BRIDGE_METHODS = [
    'status', 'search', 'interpret', 'suggest', 'explain',
    'searchHistory', 'clearSearchHistory', 'saveSearch', 'savedSearches', 'removeSavedSearch',
    'conceptsList', 'conceptGet', 'conceptReview',
    'extractionStatus', 'extractionRun',
    'connectionsFor', 'connectionsRelated', 'connectionsList', 'connectionAdd', 'connectionRemove',
    'gapsDetect', 'gapsMastery',
    'serendipityDiscover', 'serendipityFeedback',
    'timelinePersonal', 'timelineSubject',
    'pathwaysAlternatives', 'pathwaysValidate', 'pathwayAdd',
    'recommendationsFor',
    'jobsEnqueue', 'jobsRun', 'jobsStatus', 'jobsCancel',
    'onEvent'
  ];

  const MASTERY_STATES = ['covered', 'partial', 'unexplored', 'advanced'];
  const FEEDBACK_ACTIONS = [
    ['explore', 'Explore'],
    ['save', 'Save'],
    ['hide', 'Hide'],
    ['not-interested', 'Not interested'],
    ['find-related', 'Find related books']
  ];
  const UNAVAILABLE = 'This capability is unavailable in this build. Nothing has been inferred in its place.';

  // ------------------------------------------------------------- dom utils --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function button(label, options) {
    const opts = options || {};
    const node = el('button', `ki-btn${opts.tone ? ` ki-btn--${opts.tone}` : ''}`);
    node.type = 'button';
    if (label) node.append(el('span', null, label));
    if (opts.title) node.title = opts.title;
    if (opts.label) node.setAttribute('aria-label', opts.label);
    if (opts.disabled) node.disabled = true;
    if (opts.onClick) node.addEventListener('click', opts.onClick);
    return node;
  }

  function chip(label, options) {
    const opts = options || {};
    const node = opts.onClick ? button(label, { onClick: opts.onClick }) : el('span', 'ki-chip', label);
    if (opts.onClick) node.classList.add('ki-chip');
    if (opts.state) node.setAttribute('data-ki-status', opts.state);
    if (opts.title) node.title = opts.title;
    return node;
  }

  function sectionHead(title, subtitle, actions) {
    const head = el('div', 'ki-section__head');
    const titles = el('div', 'ki-section__titles');
    titles.append(el('h2', 'ki-section__title', title));
    if (subtitle) titles.append(el('p', 'ki-section__sub', subtitle));
    head.append(titles);
    if (actions && actions.length) {
      const bar = el('div', 'ki-section__actions');
      for (const action of actions) if (action) bar.append(action);
      head.append(bar);
    }
    return head;
  }

  function empty(title, detail) {
    const box = el('div', 'ki-empty');
    box.append(el('div', 'ki-empty__title', title));
    if (detail) box.append(el('p', 'ki-empty__detail', detail));
    return box;
  }

  function notice(text, tone) {
    if (!text) return el('div', 'ki-notice');
    return el('p', `ki-notice${tone ? ` ki-notice--${tone}` : ''}`, text);
  }

  /** Payload caveats are rendered as-is. A missing one is reported as missing. */
  function caveatBlock(value) {
    const text = typeof value === 'string' && value.trim()
      ? value
      : 'No caveat was supplied with this result. Treat it as an unverified output of this build.';
    const box = el('aside', 'ki-caveat');
    box.setAttribute('aria-label', 'Caveat');
    box.append(el('span', 'ki-kicker', 'Caveat'));
    box.append(el('p', null, text));
    return box;
  }

  function kv(rows) {
    const list = el('dl', 'ki-kv');
    let any = false;
    for (const [key, value] of rows) {
      if (value === undefined || value === null || value === '') continue;
      list.append(el('dt', null, key));
      list.append(el('dd', null, value));
      any = true;
    }
    return any ? list : el('div');
  }

  function lines(value) {
    if (Array.isArray(value)) return value.map((item) => textOf(item)).filter(Boolean);
    const single = textOf(value);
    return single ? [single] : [];
  }

  function textOf(value) {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (typeof value === 'object') {
      const label = value.title || value.label || value.name || value.text || value.explanation;
      if (label !== undefined && label !== null) return String(label);
      try { return JSON.stringify(value); } catch (_) { return ''; }
    }
    return String(value);
  }

  function nameOf(item) {
    if (item === undefined || item === null) return '';
    if (typeof item !== 'object') return String(item);
    return String(item.title || item.label || item.name || item.concept || item.slug || item.key || item.id || 'Untitled');
  }

  function itemsOf(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      for (const key of ['items', 'results', 'concepts', 'edges', 'events', 'chapters', 'books', 'paths', 'chains', 'jobs', 'subjects']) {
        if (Array.isArray(value[key])) return value[key];
      }
    }
    return [];
  }

  function confidence(value) {
    const number = Number(value);
    return Number.isFinite(number) ? `${Math.round(number * 100)}% confidence` : '';
  }

  function claimRow(payload) {
    const source = payload || {};
    return kv([
      ['Origin', source.origin ? String(source.origin) : 'Origin not reported'],
      ['Confidence', confidence(source.confidence) || 'Confidence not reported'],
      ['Evidence', source.evidence && source.evidence.length ? `${source.evidence.length} recorded item(s)` : 'No evidence attached']
    ]);
  }

  function evidenceBlock(value) {
    const list = lines(value);
    if (!list.length) return el('div');
    const wrap = el('div', 'ki-evidence');
    wrap.append(el('span', 'ki-kicker', 'Evidence'));
    for (const line of list.slice(0, 12)) wrap.append(el('span', 'ki-evidence__item', line));
    return wrap;
  }

  function whyBlock(value) {
    const list = lines(value);
    if (!list.length) return el('div');
    const wrap = el('div', 'ki-why');
    wrap.append(el('span', 'ki-kicker', 'Why'));
    for (const line of list.slice(0, 8)) wrap.append(el('p', null, line));
    return wrap;
  }

  function claimCard(item, options) {
    const opts = options || {};
    const source = item || {};
    const card = el('article', 'ki-card');
    const head = el('div', 'ki-card__head');
    head.append(el('h3', 'ki-card__title', opts.title || nameOf(source) || 'Untitled'));
    const meta = [];
    if (source.kind) meta.push(String(source.kind));
    if (source.year !== undefined && source.year !== null) meta.push(String(source.year));
    if (source.origin) meta.push(String(source.origin));
    if (confidence(source.confidence)) meta.push(confidence(source.confidence));
    if (meta.length) head.append(el('span', 'ki-card__meta', meta.join(' · ')));
    card.append(head);
    const body = el('div', 'ki-card__body');
    if (opts.extra) body.append(opts.extra);
    body.append(whyBlock(source.why || source.explanation || source.reason));
    body.append(evidenceBlock(source.evidence));
    body.append(claimRow(source));
    if (opts.actions && opts.actions.length) {
      const bar = el('div', 'ki-card__actions');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', `Actions for ${opts.title || nameOf(source)}`);
      for (const action of opts.actions) if (action) bar.append(action);
      body.append(bar);
    }
    card.append(body);
    return card;
  }

  function failureBlock(name, result) {
    const cause = result && (result.message || result.error || result.reason)
      ? String(result.message || result.error || result.reason)
      : 'No reason was reported by the bridge.';
    const box = empty(`${name} is unavailable.`, cause);
    box.append(caveatBlock(result && result.caveat ? result.caveat : UNAVAILABLE));
    return box;
  }

  function field(labelText, control) {
    const wrap = el('label', 'ki-field');
    wrap.append(el('span', 'ki-field__label', labelText));
    wrap.append(control);
    return wrap;
  }

  function textInput(placeholder, value, ariaLabel) {
    const input = el('input', 'ki-input');
    input.type = 'text';
    input.placeholder = placeholder || '';
    if (value) input.value = String(value);
    if (ariaLabel) input.setAttribute('aria-label', ariaLabel);
    return input;
  }

  function selectInput(options, ariaLabel) {
    const select = el('select', 'ki-select');
    if (ariaLabel) select.setAttribute('aria-label', ariaLabel);
    for (const option of options) {
      const node = document.createElement('option');
      node.value = String(option.value);
      node.textContent = String(option.label);
      select.append(node);
    }
    return select;
  }

  // ------------------------------------------------------------ public API --

  function createKintelUI(options) {
    const opts = options || {};
    let bridge = opts.bridge || null;
    const state = {
      open: false,
      tab: 'ki-panel-overview',
      lastFocus: null,
      unsub: null,
      poll: null,
      events: [],
      notice: '',
      search: { query: '', results: [], interpretation: null, suggestions: [], history: [], saved: [], explanations: {}, debounce: null },
      connections: { ref: '', detail: null, related: [], edges: [], notice: '' },
      concepts: { items: [], selected: null, detail: null, notice: '' },
      gaps: { target: '', detail: null },
      discoveries: { items: [], feedback: {}, notice: '' },
      timelines: { personal: null, subject: null, subjectName: '' },
      dependencies: { topic: '', chains: [], validation: null, notice: '' },
      recommendations: { items: [] },
      jobs: { items: [], notice: '' }
    };

    let layer = null;
    let scrim = null;
    let rail = null;
    let main = null;
    let statusText = null;

    function has(name) {
      return Boolean(bridge && typeof bridge[name] === 'function');
    }

    async function call(name) {
      const args = Array.prototype.slice.call(arguments, 1);
      if (!has(name)) {
        return { ok: false, reason: 'bridge-unavailable', method: name, message: `${name} is not available in this build.`, caveat: UNAVAILABLE };
      }
      try {
        const result = await bridge[name].apply(bridge, args);
        if (result && typeof result === 'object') return result;
        return { ok: false, reason: 'bad-response', method: name, message: `${name} returned no data.`, caveat: UNAVAILABLE };
      } catch (err) {
        return {
          ok: false,
          reason: 'bridge-error',
          method: name,
          message: err && err.message ? err.message : String(err),
          caveat: UNAVAILABLE
        };
      }
    }

    function setStatus(text) {
      state.notice = text || '';
      if (statusText) statusText.textContent = state.notice || 'Ready. Every claim below carries its source and caveat.';
    }

    function onEvent(payload) {
      if (!payload || typeof payload !== 'object') return;
      state.events.push({ type: String(payload.type || 'event'), payload });
      if (state.events.length > 20) state.events.shift();
      if (state.open && state.tab === 'ki-panel-overview') renderPanel('ki-panel-overview');
      if (state.open && state.tab === 'ki-panel-jobs') renderPanel('ki-panel-jobs');
    }

    function build() {
      layer = el('div', 'ki-root');
      layer.id = 'ki-root';
      layer.setAttribute('role', 'dialog');
      layer.setAttribute('aria-modal', 'true');
      layer.setAttribute('aria-labelledby', 'ki-title');
      layer.hidden = true;

      scrim = el('div', 'ki-scrim');
      scrim.setAttribute('aria-hidden', 'true');
      scrim.addEventListener('click', close);

      const windowEl = el('section', 'ki-window');
      const head = el('header', 'ki-head');
      const lead = el('div', 'ki-head__lead');
      lead.append(el('p', 'ki-eyebrow', 'Knowledge intelligence'));
      const title = el('h1', 'ki-title', 'Knowledge intelligence');
      title.id = 'ki-title';
      lead.append(title);
      lead.append(el('p', 'ki-sub', 'Search, connections and recommendations — each with its origin, evidence and caveat.'));
      const actions = el('div', 'ki-head__actions');
      actions.append(button('Refresh', { tone: 'quiet', title: 'Reload the active panel', onClick: () => renderPanel(state.tab) }));
      const closeBtn = button('Close', { tone: 'primary', label: 'Close knowledge intelligence (Escape)', onClick: close });
      actions.append(closeBtn);
      head.append(lead, actions);

      const body = el('div', 'ki-body');
      rail = el('nav', 'ki-rail');
      rail.setAttribute('role', 'tablist');
      rail.setAttribute('aria-label', 'Knowledge intelligence panels');
      rail.setAttribute('aria-orientation', 'vertical');
      rail.addEventListener('keydown', onRailKeydown);

      main = el('main', 'ki-main');
      for (const panel of PANELS) {
        const tab = button(panel.label, { tone: 'quiet', title: panel.hint });
        tab.id = `ki-tab-${panel.id}`;
        tab.dataset.kiTab = panel.id;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-controls', panel.id);
        tab.setAttribute('aria-selected', String(panel.id === state.tab));
        tab.tabIndex = panel.id === state.tab ? 0 : -1;
        tab.addEventListener('click', () => activate(panel.id));
        rail.append(tab);

        const pane = el('section', 'ki-panel');
        pane.id = panel.id;
        pane.dataset.kiPanel = panel.id;
        pane.setAttribute('role', 'tabpanel');
        pane.setAttribute('aria-labelledby', tab.id);
        pane.tabIndex = 0;
        pane.hidden = panel.id !== state.tab;
        main.append(pane);
      }
      body.append(rail, main);

      const foot = el('footer', 'ki-status');
      foot.setAttribute('role', 'status');
      foot.setAttribute('aria-live', 'polite');
      const dot = el('span', 'ki-status-dot');
      dot.setAttribute('aria-hidden', 'true');
      statusText = el('span', 'ki-status-text', 'Ready. Every claim below carries its source and caveat.');
      foot.append(dot, statusText);

      windowEl.append(head, body, foot);
      layer.append(scrim, windowEl);
      const host = opts.host || document.body;
      host.append(layer);

      layer.addEventListener('keydown', onLayerKeydown);
      if (has('onEvent')) {
        try {
          const unsub = bridge.onEvent(onEvent);
          if (typeof unsub === 'function') state.unsub = unsub;
        } catch (_) {
          setStatus('Live events could not be subscribed to; panels still load on demand.');
        }
      }
      renderPanel(state.tab);
      return layer;
    }

    function onRailKeydown(event) {
      if (!event.target || !event.target.dataset || !event.target.dataset.kiTab) return;
      const tabs = Array.prototype.slice.call(rail.querySelectorAll('[role="tab"]'));
      const index = tabs.indexOf(event.target);
      if (index < 0) return;
      let next = index;
      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      else return;
      event.preventDefault();
      tabs[next].focus();
      activate(tabs[next].dataset.kiTab);
    }

    function onLayerKeydown(event) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (state.open) close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.prototype.slice.call(
        layer.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((node) => !node.hidden && !node.closest('[hidden]'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    function activate(id) {
      const panel = PANELS.find((candidate) => candidate.id === id) || PANELS[0];
      state.tab = panel.id;
      if (!layer) return;
      for (const tab of rail.querySelectorAll('[role="tab"]')) {
        const active = tab.dataset.kiTab === panel.id;
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
      }
      for (const pane of main.querySelectorAll('[role="tabpanel"]')) pane.hidden = pane.id !== panel.id;
      stopPolling();
      renderPanel(panel.id);
      if (panel.id === 'ki-panel-jobs') startPolling();
      const tab = rail.querySelector(`[data-ki-tab="${panel.id}"]`);
      if (tab && document.activeElement !== tab) tab.focus({ preventScroll: true });
    }

    function renderPanel(id) {
      if (!layer || layer.hidden) return;
      const pane = main.querySelector(`[data-ki-panel="${id}"]`);
      const definition = PANELS.find((candidate) => candidate.id === id);
      if (!pane || !definition) return;
      pane.replaceChildren();
      try {
        definition.render(pane);
      } catch (err) {
        pane.append(empty('This panel could not render.', err && err.message ? err.message : String(err)));
      }
    }

    function stopPolling() {
      if (state.poll) {
        clearInterval(state.poll);
        state.poll = null;
      }
    }

    function startPolling() {
      if (state.poll) return;
      state.poll = setInterval(() => {
        if (!state.open || state.tab !== 'ki-panel-jobs' || document.hidden) return;
        refreshJobs(false);
      }, 2000);
    }

    function mount(host) {
      if (!layer) {
        if (host) opts.host = host;
        build();
      }
      return layer;
    }

    function open(tab) {
      if (!layer) build();
      state.lastFocus = document.activeElement;
      layer.hidden = false;
      state.open = true;
      const target = PANELS.some((panel) => panel.id === tab) ? tab : state.tab;
      activate(target);
      const first = rail.querySelector('[tabindex="0"]') || rail.querySelector('button');
      if (first && typeof first.focus === 'function') first.focus({ preventScroll: true });
      return true;
    }

    function close() {
      stopPolling();
      if (!layer || layer.hidden) return false;
      layer.hidden = true;
      state.open = false;
      if (state.lastFocus && typeof state.lastFocus.focus === 'function') state.lastFocus.focus({ preventScroll: true });
      return true;
    }

    function toggle(tab) {
      if (state.open) return close();
      return open(tab);
    }

    function destroy() {
      close();
      stopPolling();
      if (state.search.debounce) clearTimeout(state.search.debounce);
      if (state.unsub) {
        try { state.unsub(); } catch (_) { /* an unsubscribe must not break teardown */ }
        state.unsub = null;
      }
      if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
      layer = null;
      scrim = null;
      rail = null;
      main = null;
      statusText = null;
      return true;
    }

    // -------------------------------------------------------------- overview --

    function renderOverview(pane) {
      pane.append(sectionHead('Overview', 'What this build can answer, and what it cannot.', [
        button('Refresh', { tone: 'quiet', onClick: () => renderPanel('ki-panel-overview') })
      ]));
      const wrap = el('div', 'ki-section');
      call('status').then((result) => {
        if (!result || result.ok === false) {
          wrap.append(failureBlock('Status', result));
          return;
        }
        wrap.append(el('p', 'ki-notice', `${result.loadedCount} of ${result.totalEngines} engines are available in this build.`));
        const list = el('ul', 'ki-list');
        for (const engine of itemsOf(result.engines || result)) {
          const row = el('li', 'ki-list__item');
          row.append(el('strong', null, nameOf(engine)));
          row.append(el('span', null, engine && engine.loaded ? ' — available' : ' — unavailable'));
          if (engine && engine.error) row.append(el('span', null, ` (${String(engine.error)})`));
          if (engine && engine.methods && engine.methods.length) {
            row.append(el('div', 'ki-card__meta', engine.methods.join(', ')));
          }
          list.append(row);
        }
        wrap.append(list);
        if (result.caveat) wrap.append(caveatBlock(result.caveat));
      });
      const events = el('div', 'ki-section');
      events.append(el('h3', 'ki-section__title', 'Live events'));
      if (!has('onEvent')) {
        events.append(empty('Live events are unavailable.', 'The bridge did not expose onEvent in this build.'));
      } else if (!state.events.length) {
        events.append(notice('No events have arrived since this overlay was mounted.'));
      } else {
        const list = el('ul', 'ki-list');
        for (const entry of state.events.slice().reverse()) {
          const row = el('li', 'ki-list__item');
          row.append(el('strong', null, entry.type));
          const detail = nameOf(entry.payload) || textOf(entry.payload.status || entry.payload.stage || '');
          if (detail && detail !== 'Untitled') row.append(el('span', null, ` — ${detail}`));
          list.append(row);
        }
        events.append(list);
      }
      pane.append(wrap, events);
    }

    // ---------------------------------------------------------------- search --

    function renderSearch(pane) {
      const s = state.search;
      pane.append(sectionHead('Search', 'Hybrid retrieval with a stated reason for every match.'));
      const form = el('form', 'ki-form');
      const input = textInput('Search documents, concepts or page text', s.query, 'Search query');
      input.type = 'search';
      const go = button('Search', { tone: 'primary', onClick: () => runSearch() });
      form.append(field('Query', input), go);
      form.addEventListener('submit', (event) => { event.preventDefault(); runSearch(); });
      input.addEventListener('input', () => {
        s.query = input.value;
        if (s.debounce) clearTimeout(s.debounce);
        s.debounce = setTimeout(() => {
          call('suggest', input.value).then((result) => {
            s.suggestions = result && result.ok !== false ? itemsOf(result) : [];
            paintSuggestions();
          });
        }, 180);
      });
      const save = button('Save this search', { tone: 'quiet', onClick: async () => {
        if (!s.query.trim()) { setStatus('Type a query before saving it.'); return; }
        const result = await call('saveSearch', { query: s.query });
        setStatus(result && result.ok !== false ? 'Search saved by the app.' : 'The search could not be saved.');
        await loadSearches();
      } });
      pane.append(form, el('div', 'ki-card__actions', ''), save);

      const interpretation = el('div', 'ki-region');
      const suggestions = el('div', 'ki-region');
      const history = el('div', 'ki-region');
      const saved = el('div', 'ki-region');
      const results = el('div', 'ki-region');
      pane.append(interpretation, suggestions, history, saved, results);

      function paintInterpretation() {
        interpretation.replaceChildren();
        interpretation.append(el('h3', 'ki-section__title', 'Query interpretation'));
        const data = s.interpretation;
        if (!data || data.ok === false) {
          interpretation.append(notice(data && data.message ? data.message : 'No interpretation was returned for this query.'));
          return;
        }
        interpretation.append(kv([
          ['Query', data.query || s.query],
          ['Intent', data.intent || data.kind],
          ['Terms', (data.terms || []).join ? (data.terms || []).join(', ') : textOf(data.terms)],
          ['Filters', textOf(data.filters)],
          ['Explanation', textOf(data.explanation || data.why)],
          ['Origin', data.origin],
          ['Confidence', confidence(data.confidence)]
        ]));
        interpretation.append(evidenceBlock(data.evidence));
        if (data.caveat) interpretation.append(caveatBlock(data.caveat));
      }

      function paintSuggestions() {
        suggestions.replaceChildren();
        if (!s.suggestions.length) return;
        suggestions.append(el('h3', 'ki-section__title', 'Suggestions'));
        const bar = el('div', 'ki-chips');
        for (const item of s.suggestions.slice(0, 12)) {
          const label = nameOf(item);
          bar.append(chip(label, { onClick: () => {
            s.query = label;
            input.value = label;
            runSearch();
          } }));
        }
        suggestions.append(bar);
      }

      function paintHistory() {
        history.replaceChildren();
        history.append(el('h3', 'ki-section__title', 'Recent searches'));
        if (!s.history.length) {
          history.append(notice('No search history is stored for this library yet.'));
          return;
        }
        const list = el('ul', 'ki-list');
        for (const item of s.history.slice(0, 12)) {
          const label = textOf(item && (item.query || item.text || item)) || 'Untitled search';
          const row = el('li', 'ki-list__item');
          row.append(chip(label, { onClick: () => { s.query = label; input.value = label; runSearch(); } }));
          list.append(row);
        }
        history.append(list);
        history.append(button('Clear history', { tone: 'quiet', onClick: async () => {
          const result = await call('clearSearchHistory');
          setStatus(result && result.ok !== false ? 'Search history cleared by the app.' : 'Search history could not be cleared.');
          await loadSearches();
        } }));
      }

      function paintSaved() {
        saved.replaceChildren();
        saved.append(el('h3', 'ki-section__title', 'Saved searches'));
        if (!s.saved.length) {
          saved.append(notice('No saved searches yet.'));
          return;
        }
        const list = el('ul', 'ki-list');
        for (const item of s.saved.slice(0, 12)) {
          const label = textOf(item && (item.query || item.label || item)) || 'Untitled search';
          const row = el('li', 'ki-list__item');
          row.append(chip(label, { onClick: () => { s.query = label; input.value = label; runSearch(); } }));
          row.append(button('Remove', { tone: 'quiet', label: `Remove saved search ${label}`, onClick: async () => {
            const result = await call('removeSavedSearch', item && (item.id || item.key || label));
            setStatus(result && result.ok !== false ? 'Saved search removed.' : 'Saved search could not be removed.');
            await loadSearches();
          } }));
          list.append(row);
        }
        saved.append(list);
      }

      function paintResults() {
        results.replaceChildren();
        results.append(el('h3', 'ki-section__title', 'Results'));
        if (!s.results.length) {
          results.append(empty('No results to show.', s.query ? 'No document matched this query in the indexed text and metadata.' : 'Run a search to see matches and the reason for each one.'));
          return;
        }
        const list = el('div', 'ki-cards');
        s.results.slice(0, 50).forEach((item, index) => {
          const key = String(item && (item.id || item.slug || index));
          const extra = el('div');
          const details = el('details', 'ki-disclosure');
          const summary = el('summary', null, 'Why this matched');
          const body = el('div', 'ki-disclosure__body');
          body.append(notice('Loading the match explanation…'));
          details.append(summary, body);
          details.addEventListener('toggle', async () => {
            if (!details.open || s.explanations[key]) return;
            const result = await call('explain', item);
            s.explanations[key] = result;
            body.replaceChildren();
            if (!result || result.ok === false) {
              body.append(notice(result && result.message ? result.message : 'No explanation was available for this match.'));
            } else {
              body.append(whyBlock(result.explanation || result.why || result.reason));
              if (result.evidence) body.append(evidenceBlock(result.evidence));
              if (result.caveat) body.append(caveatBlock(result.caveat));
            }
          });
          extra.append(details);
          list.append(claimCard(item, { extra }));
        });
        results.append(list);
        if (s.searchCaveat) results.append(caveatBlock(s.searchCaveat));
      }

      async function runSearch() {
        s.query = input.value || s.query || '';
        setStatus(`Searching for “${s.query}”…`);
        const [interpretation, found] = await Promise.all([
          call('interpret', s.query),
          call('search', s.query)
        ]);
        s.interpretation = interpretation;
        s.results = found && found.ok !== false ? itemsOf(found) : [];
        s.searchCaveat = found && found.caveat ? found.caveat : '';
        if (!found || found.ok === false) setStatus(failureText(found));
        else setStatus(`${s.results.length} result(s) for “${s.query}”.`);
        paintInterpretation();
        paintResults();
      }

      async function loadSearches() {
        const [historyResult, savedResult] = await Promise.all([call('searchHistory'), call('savedSearches')]);
        s.history = historyResult && historyResult.ok !== false ? itemsOf(historyResult) : [];
        s.saved = savedResult && savedResult.ok !== false ? itemsOf(savedResult) : [];
        paintHistory();
        paintSaved();
      }

      paintInterpretation();
      paintSuggestions();
      paintHistory();
      paintSaved();
      paintResults();
      void loadSearches();
    }

    function failureText(result) {
      if (!result) return 'The request returned no data.';
      return String(result.message || result.error || result.reason || 'The request failed.');
    }

    // ----------------------------------------------------------- connections --

    function renderConnections(pane) {
      const c = state.connections;
      pane.append(sectionHead('Connected Knowledge', 'Both source documents, chapters, concepts and page references — with the reason for the link.'));
      const form = el('form', 'ki-form');
      const input = textInput('Document, concept or node reference', c.ref, 'Connection reference');
      form.append(field('Reference', input), button('Look up', { tone: 'primary', onClick: () => { c.ref = input.value; loadDetail(); } }));
      form.addEventListener('submit', (event) => { event.preventDefault(); c.ref = input.value; loadDetail(); });
      pane.append(form);

      const detail = el('div', 'ki-region');
      const related = el('div', 'ki-region');
      const edges = el('div', 'ki-region');
      pane.append(detail, related, edges);

      function renderDetail() {
        detail.replaceChildren();
        detail.append(el('h3', 'ki-section__title', 'Connection detail'));
        const data = c.detail;
        if (!data || data.ok === false) {
          detail.append(failureBlock('Connection detail', data));
          return;
        }
        const sources = data.sources || data.documents || data.endpoints || [data.from, data.to].filter(Boolean);
        detail.append(el('h4', 'ki-kicker', 'Both source documents'));
        if (sources && sources.length) {
          const list = el('ul', 'ki-list');
          for (const source of sources.slice(0, 8)) list.append(el('li', 'ki-list__item', nameOf(source) || 'Untitled source'));
          detail.append(list);
        } else {
          detail.append(notice('Both source documents were not reported by this result.'));
        }

        const chapters = data.chapters || [];
        detail.append(el('h4', 'ki-kicker', 'Chapters'));
        if (chapters.length) {
          const list = el('ul', 'ki-list');
          for (const chapter of chapters.slice(0, 20)) list.append(el('li', 'ki-list__item', nameOf(chapter)));
          detail.append(list);
        } else detail.append(notice('No chapters were reported for this connection.'));

        const concepts = data.concepts || [];
        detail.append(el('h4', 'ki-kicker', 'Concepts'));
        if (concepts.length) {
          const bar = el('div', 'ki-chips');
          for (const concept of concepts.slice(0, 30)) bar.append(chip(nameOf(concept)));
          detail.append(bar);
        } else detail.append(notice('No shared concepts were reported.'));

        const pages = data.pageRefs || data.pages || [];
        detail.append(el('h4', 'ki-kicker', 'Page references'));
        if (pages.length) {
          const list = el('ul', 'ki-list');
          for (const page of pages.slice(0, 30)) {
            const label = typeof page === 'object' && page
              ? `${page.page || page.number || ''}${page.chapter ? ` · ${page.chapter}` : ''}${page.evidence ? ` · ${textOf(page.evidence)}` : ''}`.trim()
              : String(page);
            list.append(el('li', 'ki-list__item', label || 'Page reference not reported'));
          }
          detail.append(list);
        } else detail.append(notice('No page references were reported from indexed text.'));

        detail.append(el('h4', 'ki-kicker', 'Relationship explanation'));
        detail.append(notice(textOf(data.explanation || data.why || data.reason) || 'No relationship explanation was supplied.'));
        detail.append(claimRow(data));
        detail.append(evidenceBlock(data.evidence));
        if (data.caveat) detail.append(caveatBlock(data.caveat));
        detail.append(button('Find related', {
          tone: 'quiet',
          onClick: async () => {
            const result = await call('connectionsRelated', c.ref);
            c.related = result && result.ok !== false ? itemsOf(result) : [];
            c.relatedCaveat = result && result.caveat ? result.caveat : '';
            renderRelated();
          }
        }));
      }

      function renderRelated() {
        related.replaceChildren();
        related.append(el('h3', 'ki-section__title', 'Related documents'));
        if (!c.related.length) {
          related.append(notice('No related documents were returned for this reference.'));
          return;
        }
        const list = el('div', 'ki-cards');
        for (const item of c.related.slice(0, 20)) list.append(claimCard(item));
        related.append(list);
        if (c.relatedCaveat) related.append(caveatBlock(c.relatedCaveat));
      }

      function renderEdges() {
        edges.replaceChildren();
        edges.append(el('h3', 'ki-section__title', 'Connections in this library'));
        if (!c.edges.length) {
          edges.append(notice('No connections are stored yet.'));
          return;
        }
        const list = el('ul', 'ki-list');
        for (const edge of c.edges.slice(0, 30)) {
          const row = el('li', 'ki-list__item');
          row.append(el('span', null, `${nameOf(edge.from || edge.source || edge.a)} → ${nameOf(edge.to || edge.target || edge.b)}`));
          row.append(button('Remove', { tone: 'quiet', label: `Remove connection ${nameOf(edge)}`, onClick: async () => {
            const result = await call('connectionRemove', edge.id || edge.key);
            setStatus(result && result.ok !== false ? 'Connection removed.' : 'Connection could not be removed.');
            await loadEdges();
          } }));
          list.append(row);
        }
        edges.append(list);
        const fromInput = textInput('From document or concept', '', 'Connection source');
        const toInput = textInput('To document or concept', '', 'Connection target');
        const add = button('Add connection', { tone: 'quiet', onClick: async () => {
          const result = await call('connectionAdd', { from: fromInput.value, to: toInput.value });
          setStatus(result && result.ok !== false ? 'Connection added.' : 'Connection could not be added.');
          await loadEdges();
        } });
        edges.append(field('New connection', fromInput), field('To', toInput), add);
      }

      async function loadDetail() {
        const result = await call('connectionsFor', c.ref);
        c.detail = result;
        setStatus(result && result.ok !== false ? 'Connection loaded.' : failureText(result));
        renderDetail();
      }

      async function loadEdges() {
        const result = await call('connectionsList');
        c.edges = result && result.ok !== false ? itemsOf(result) : [];
        renderEdges();
      }

      renderDetail();
      renderRelated();
      renderEdges();
      void loadEdges();
    }

    // -------------------------------------------------------------- concepts --

    function renderConcepts(pane) {
      const c = state.concepts;
      pane.append(sectionHead('Concepts', 'Extracted concepts stay unverified until you review them.', [
        button('Refresh', { tone: 'quiet', onClick: () => loadConcepts() }),
        button('Extraction status', { tone: 'quiet', onClick: async () => {
          const result = await call('extractionStatus');
          if (!result || result.ok === false) c.notice = failureText(result);
          else c.notice = textOf(result.status || result.message || 'Extraction status reported.');
          setStatus(c.notice);
          paintNotice();
        } })
      ]));
      const noticeRegion = el('div', 'ki-region');
      const listRegion = el('div', 'ki-region');
      const detailRegion = el('div', 'ki-region');
      const extractRegion = el('div', 'ki-region');
      pane.append(noticeRegion, listRegion, detailRegion, extractRegion);

      function paintNotice() {
        noticeRegion.replaceChildren();
        if (c.notice) noticeRegion.append(notice(c.notice));
      }

      function paintList() {
        listRegion.replaceChildren();
        listRegion.append(el('h3', 'ki-section__title', 'Extracted concepts'));
        if (!c.items.length) {
          listRegion.append(empty('No concepts recorded.', 'Extraction has not produced a concept row for this library yet.'));
          return;
        }
        const list = el('ul', 'ki-list');
        for (const item of c.items.slice(0, 200)) {
          const status = String(item.status || 'unverified');
          const row = el('li', 'ki-list__item');
          row.append(chip(nameOf(item), {
            state: status,
            title: `Status: ${status}`,
            onClick: () => selectConcept(item.slug || item.id || nameOf(item))
          }));
          if (item.origin) row.append(el('span', 'ki-card__meta', String(item.origin)));
          list.append(row);
        }
        listRegion.append(list);
      }

      function paintDetail() {
        detailRegion.replaceChildren();
        detailRegion.append(el('h3', 'ki-section__title', 'Concept detail'));
        const item = c.detail;
        if (!item || item.ok === false) {
          detailRegion.append(notice(item && item.message ? item.message : 'Select a concept to see its evidence and review controls.'));
          return;
        }
        const concept = item.concept || item;
        detailRegion.append(el('p', 'ki-card__title', nameOf(concept)));
        detailRegion.append(chip(String(concept.status || 'unverified'), { state: String(concept.status || 'unverified') }));
        detailRegion.append(kv([
          ['Slug', concept.slug],
          ['Source text', textOf(concept.evidenceText || concept.quote || concept.excerpt)],
          ['Origin', concept.origin],
          ['Confidence', confidence(concept.confidence)]
        ]));
        detailRegion.append(evidenceBlock(concept.evidence));
        if (item.caveat) detailRegion.append(caveatBlock(item.caveat));
        const bar = el('div', 'ki-card__actions');
        bar.append(button('Confirm', { tone: 'quiet', onClick: () => review('confirm') }));
        bar.append(button('Reject', { tone: 'quiet', onClick: () => review('reject') }));
        const correction = textInput('Corrected label', concept.label || '', 'Corrected concept label');
        bar.append(correction);
        bar.append(button('Save correction', { tone: 'quiet', onClick: () => review('correct', correction.value) }));
        detailRegion.append(bar);
      }

      function paintExtract() {
        extractRegion.replaceChildren();
        extractRegion.append(el('h3', 'ki-section__title', 'Run extraction'));
        const input = textInput('Book id', '', 'Book id for extraction');
        extractRegion.append(field('Book', input));
        extractRegion.append(button('Extract', { tone: 'quiet', onClick: async () => {
          const result = await call('extractionRun', { bookId: input.value });
          c.notice = result && result.ok !== false
            ? textOf(result.message || 'Extraction finished.') || 'Extraction finished.'
            : failureText(result);
          setStatus(c.notice);
          paintNotice();
          await loadConcepts();
        } }));
      }

      async function selectConcept(slug) {
        const result = await call('conceptGet', slug);
        c.detail = result;
        c.selected = slug;
        paintDetail();
      }

      async function review(decision, correction) {
        if (!c.selected) return;
        const options = { decision };
        if (correction !== undefined && correction !== '') options.correction = correction;
        const result = await call('conceptReview', c.selected, options);
        c.notice = result && result.ok !== false ? `Concept ${decision} recorded.` : failureText(result);
        setStatus(c.notice);
        paintNotice();
        await loadConcepts();
        await selectConcept(c.selected);
      }

      async function loadConcepts() {
        const result = await call('conceptsList');
        c.items = result && result.ok !== false ? itemsOf(result) : [];
        if (!c.items.length) c.notice = result && result.ok === false ? failureText(result) : '';
        paintList();
        paintNotice();
      }

      paintNotice();
      paintList();
      paintDetail();
      paintExtract();
      void loadConcepts();
    }

    // ------------------------------------------------------------------ gaps --

    function renderGaps(pane) {
      const g = state.gaps;
      pane.append(sectionHead('Gaps', 'Coverage of this collection, not a measure of what you know.'));
      const form = el('form', 'ki-form');
      const input = textInput('Subject or concept to examine', g.target, 'Gap target');
      form.append(field('Target', input), button('Detect gaps', { tone: 'primary', onClick: () => { g.target = input.value; load(); } }));
      form.addEventListener('submit', (event) => { event.preventDefault(); g.target = input.value; load(); });
      pane.append(form);
      const region = el('div', 'ki-region');
      pane.append(region);

      function group(title, value) {
        const box = el('div', 'ki-section');
        box.append(el('h3', 'ki-section__title', title));
        const entries = Array.isArray(value)
          ? value
          : value && typeof value === 'object' ? Object.keys(value).map((key) => ({ label: key, ...(value[key] || {}) })) : [];
        if (!entries.length) {
          box.append(notice('No concepts were reported in this state.'));
          return box;
        }
        const list = el('div', 'ki-cards');
        for (const entry of entries.slice(0, 40)) {
          const select = selectInput(MASTERY_STATES.map((item) => ({ value: item, label: item })), `Mastery for ${nameOf(entry)}`);
          select.value = String(entry.status || entry.state || title);
          select.addEventListener('change', async () => {
            const result = await call('gapsMastery', entry.id || entry.slug || nameOf(entry), select.value, entry.evidence || []);
            setStatus(result && result.ok !== false ? `Mastery set to ${select.value}.` : failureText(result));
          });
          list.append(claimCard(entry, {
            actions: [select],
            extra: whyBlock(entry.why || entry.explanation)
          }));
        }
        box.append(list);
        return box;
      }

      function paint() {
        region.replaceChildren();
        const data = g.detail;
        if (!data || data.ok === false) {
          region.append(failureBlock('Gap detection', data));
          return;
        }
        if (data.caveat) region.append(caveatBlock(data.caveat));
        for (const key of MASTERY_STATES) region.append(group(key, data[key] || data.groups && data.groups[key]));
        const books = data.books || data.recommendedBooks || data.recommendations || [];
        const bookBox = el('div', 'ki-section');
        bookBox.append(el('h3', 'ki-section__title', 'Recommended books'));
        if (!books.length) bookBox.append(notice('No books were recommended with this gap report.'));
        else {
          const list = el('div', 'ki-cards');
          for (const book of books.slice(0, 20)) list.append(claimCard(book));
          bookBox.append(list);
        }
        region.append(bookBox);
      }

      async function load() {
        const result = await call('gapsDetect', g.target || undefined);
        g.detail = result;
        setStatus(result && result.ok !== false ? 'Gap report loaded.' : failureText(result));
        paint();
      }

      paint();
      void load();
    }

    // ----------------------------------------------------------- discoveries --

    function renderDiscoveries(pane) {
      const d = state.discoveries;
      pane.append(sectionHead('Unexpected Discoveries', 'Exploration prompts ranked for novelty against your library.', [
        button('Discover', { tone: 'primary', onClick: load })
      ]));
      const region = el('div', 'ki-region');
      pane.append(region);

      function paint() {
        region.replaceChildren();
        if (!d.items.length) {
          region.append(empty('No discoveries yet.', 'Run discovery to see prompts with their novelty and evidence.'));
          return;
        }
        const list = el('div', 'ki-cards');
        d.items.slice(0, 24).forEach((item, index) => {
          const key = String(item && (item.id || item.slug || index));
          const actions = [];
          for (const [action, label] of FEEDBACK_ACTIONS) {
            actions.push(button(label, { tone: 'quiet', onClick: () => feedback(item, action) }));
          }
          const extra = el('div');
          if (item.novelty !== undefined || item.relevance !== undefined) {
            extra.append(kv([
              ['Novelty', confidence(item.novelty) || textOf(item.novelty)],
              ['Relevance', confidence(item.relevance) || textOf(item.relevance)]
            ]));
          }
          const recorded = d.feedback[key];
          if (recorded) extra.append(notice(`Feedback recorded: ${recorded.action}. ${recorded.message || ''}`.trim()));
          if (recorded && recorded.related && recorded.related.length) {
            const related = el('div', 'ki-card__body');
            related.append(el('h4', 'ki-kicker', 'Related books'));
            const rows = el('ul', 'ki-list');
            for (const book of recorded.related.slice(0, 12)) rows.append(el('li', 'ki-list__item', nameOf(book)));
            related.append(rows);
            extra.append(related);
          }
          extra.append(whyBlock(item.why || item.explanation));
          const card = claimCard(item, { extra, actions });
          if (item.caveat) card.append(caveatBlock(item.caveat));
          if (recorded && recorded.caveat) card.append(caveatBlock(recorded.caveat));
          list.append(card);
        });
        region.append(list);
        if (d.notice) region.append(notice(d.notice));
      }

      async function feedback(item, action) {
        const key = String(item && (item.id || item.slug || item.title || ''));
        const result = await call('serendipityFeedback', { id: key, action, item });
        d.feedback[key] = {
          action,
          message: result && result.ok !== false ? textOf(result.message || result.notice || '') : failureText(result),
          related: result && result.ok !== false ? (result.related || result.books || itemsOf(result)) : [],
          caveat: result && result.caveat ? result.caveat : ''
        };
        setStatus(`${action} feedback ${result && result.ok !== false ? 'recorded' : 'could not be recorded'}.`);
        paint();
      }

      async function load() {
        const result = await call('serendipityDiscover');
        d.items = result && result.ok !== false ? itemsOf(result) : [];
        d.notice = result && result.ok === false ? failureText(result) : '';
        d.discoverCaveat = result && result.caveat ? result.caveat : '';
        setStatus(`${d.items.length} discovery prompt(s).`);
        paint();
        if (d.discoverCaveat) region.append(caveatBlock(d.discoverCaveat));
      }

      paint();
      void load();
    }

    // -------------------------------------------------------------- timelines --

    function renderTimelines(pane) {
      const t = state.timelines;
      pane.append(sectionHead('Timelines', 'Personal activity and subject history use different clocks and are never merged.', [
        button('Refresh', { tone: 'quiet', onClick: () => loadAll() })
      ]));

      const personal = el('section', 'ki-section ki-timeline ki-timeline--personal');
      personal.append(el('h3', 'ki-section__title', 'Personal activity'));
      personal.append(el('p', 'ki-section__sub', 'Dates below are recorded on this machine.'));
      const personalList = el('div', 'ki-region');
      personal.append(personalList);

      const subject = el('section', 'ki-section ki-timeline ki-timeline--subject');
      subject.append(el('h3', 'ki-section__title', 'Subject history'));
      subject.append(el('p', 'ki-section__sub', 'Dates below come from curated subject records and are labelled with their source.'));
      const form = el('form', 'ki-form');
      const input = textInput('Subject', t.subjectName, 'Subject for historical timeline');
      form.append(field('Subject', input), button('Load history', { tone: 'primary', onClick: () => { t.subjectName = input.value; loadSubject(); } }));
      form.addEventListener('submit', (event) => { event.preventDefault(); t.subjectName = input.value; loadSubject(); });
      const subjectList = el('div', 'ki-region');
      subject.append(form, subjectList);

      pane.append(personal, subject);

      function eventRow(item, scope) {
        const row = el('article', 'ki-event');
        const source = item || {};
        const rawDate = source.date || source.at || source.timestamp || source.day || source.asOf || '';
        if (scope === 'personal') {
          row.append(el('span', 'ki-event__scope', 'Recorded on this machine'));
          if (rawDate) row.append(el('time', 'ki-event__date', String(rawDate)));
          else row.append(el('span', 'ki-event__date', 'Date not reported'));
        } else {
          row.append(el('span', 'ki-event__scope', 'Historical date from a curated subject record'));
          if (rawDate && (source.source || source.evidence)) {
            const time = el('time', 'ki-event__date', String(rawDate));
            time.setAttribute('datetime', String(rawDate));
            row.append(time);
            row.append(el('span', 'ki-card__meta', `Source: ${textOf(source.source || source.evidence)}`));
          } else {
            row.append(el('span', 'ki-event__date', 'Date omitted — no source was reported'));
          }
        }
        row.append(el('div', 'ki-event__body', nameOf(source)));
        row.append(whyBlock(source.why || source.explanation));
        row.append(evidenceBlock(source.evidence));
        row.append(claimRow(source));
        return row;
      }

      function paintPersonal() {
        personalList.replaceChildren();
        const data = t.personal;
        if (!data || data.ok === false) {
          personalList.append(failureBlock('Personal timeline', data));
          return;
        }
        const events = itemsOf(data);
        if (!events.length) personalList.append(empty('No personal activity recorded.', 'Reading activity appears here only when it was recorded on this machine.'));
        else for (const item of events.slice(0, 240)) personalList.append(eventRow(item, 'personal'));
        if (data.caveat) personalList.append(caveatBlock(data.caveat));
      }

      function paintSubject() {
        subjectList.replaceChildren();
        const data = t.subject;
        if (!data || data.ok === false) {
          subjectList.append(failureBlock('Subject history', data));
          return;
        }
        const events = itemsOf(data);
        if (!events.length) subjectList.append(empty('No sourced history for this subject.', 'No curated record with a known source was returned for this subject.'));
        else for (const item of events.slice(0, 240)) subjectList.append(eventRow(item, 'subject'));
        if (data.caveat) subjectList.append(caveatBlock(data.caveat));
      }

      async function loadPersonal() {
        const result = await call('timelinePersonal');
        t.personal = result;
        paintPersonal();
      }

      async function loadSubject() {
        const result = await call('timelineSubject', t.subjectName || undefined);
        t.subject = result;
        paintSubject();
      }

      function loadAll() {
        void loadPersonal();
        void loadSubject();
      }

      paintPersonal();
      paintSubject();
      loadAll();
    }

    // ----------------------------------------------------------- dependencies --

    function renderDependencies(pane) {
      const d = state.dependencies;
      pane.append(sectionHead('Dependencies', 'Alternate prerequisite chains and a validation of the recorded graph.'));
      const form = el('form', 'ki-form');
      const input = textInput('Target subject', d.topic, 'Target subject for prerequisite chains');
      form.append(field('Subject', input), button('Find alternate chains', { tone: 'primary', onClick: () => { d.topic = input.value; loadChains(); } }));
      form.addEventListener('submit', (event) => { event.preventDefault(); d.topic = input.value; loadChains(); });
      form.append(button('Validate dependencies', { tone: 'quiet', onClick: validate }));
      pane.append(form);

      const noticeRegion = el('div', 'ki-region');
      const chainsRegion = el('div', 'ki-region');
      const addRegion = el('div', 'ki-region');
      pane.append(noticeRegion, chainsRegion, addRegion);

      function paintNotice() {
        noticeRegion.replaceChildren();
        if (d.notice) noticeRegion.append(notice(d.notice));
        const validation = d.validation;
        if (!validation || validation.ok === false) return;
        const cycles = validation.cycles || validation.warnings || [];
        if (cycles.length) {
          const banner = el('div', 'ki-alert');
          banner.setAttribute('role', 'alert');
          banner.append(el('strong', null, 'Cycle warning'));
          for (const cycle of cycles.slice(0, 20)) banner.append(el('span', null, textOf(cycle)));
          noticeRegion.append(banner);
        } else if (validation.cycles) {
          noticeRegion.append(notice('No cycles were reported by validation.'));
        }
        if (validation.caveat) noticeRegion.append(caveatBlock(validation.caveat));
      }

      function paintChains() {
        chainsRegion.replaceChildren();
        chainsRegion.append(el('h3', 'ki-section__title', 'Alternate prerequisite chains'));
        if (!d.chains.length) {
          chainsRegion.append(empty('No alternate chains returned.', 'Provide a target subject to see the prerequisite routes recorded for it.'));
          return;
        }
        d.chains.slice(0, 12).forEach((chain, index) => {
          const box = el('div', 'ki-section');
          box.append(el('h4', 'ki-kicker', `Chain ${index + 1}`));
          const steps = Array.isArray(chain) ? chain : (chain.steps || itemsOf(chain));
          const list = el('ol', 'ki-steps');
          for (const step of steps.slice(0, 24)) {
            const row = el('li', 'ki-list__item', `${nameOf(step)}${step && step.status ? ` — ${String(step.status)}` : ''}`);
            row.append(whyBlock(step && (step.why || step.explanation)));
            list.append(row);
          }
          box.append(list);
          if (chain && chain.explanation) box.append(notice(String(chain.explanation)));
          if (chain && chain.caveat) box.append(caveatBlock(chain.caveat));
          chainsRegion.append(box);
        });
      }

      function paintAdd() {
        addRegion.replaceChildren();
        addRegion.append(el('h3', 'ki-section__title', 'Add a prerequisite'));
        const from = textInput('Prerequisite subject', '', 'Prerequisite subject');
        const to = textInput('Dependent subject', '', 'Dependent subject');
        addRegion.append(field('From', from), field('To', to));
        addRegion.append(button('Add', { tone: 'quiet', onClick: async () => {
          const result = await call('pathwayAdd', { from: from.value, to: to.value, kind: 'prerequisite' });
          d.notice = result && result.ok !== false ? 'Prerequisite recorded.' : failureText(result);
          setStatus(d.notice);
          paintNotice();
          await validate();
        } }));
      }

      async function loadChains() {
        const result = await call('pathwaysAlternatives', d.topic || undefined);
        d.chains = result && result.ok !== false ? (result.paths || result.chains || itemsOf(result)) : [];
        if (!d.chains.length && result && result.ok === false) d.notice = failureText(result);
        setStatus(`${d.chains.length} alternate chain(s).`);
        paintNotice();
        paintChains();
      }

      async function validate() {
        const result = await call('pathwaysValidate');
        d.validation = result;
        if (result && result.ok === false) d.notice = failureText(result);
        paintNotice();
        return result;
      }

      paintNotice();
      paintChains();
      paintAdd();
      void loadChains();
      void validate();
    }

    // -------------------------------------------------------- recommendations --

    function renderRecommendations(pane) {
      pane.append(sectionHead('Recommendations', 'Each recommendation names why it was suggested and where the claim came from.', [
        button('Refresh', { tone: 'quiet', onClick: () => load() })
      ]));
      const region = el('div', 'ki-region');
      pane.append(region);

      function paint() {
        region.replaceChildren();
        const items = state.recommendations.items;
        if (!items.length) {
          region.append(empty('No recommendations available.', 'Run recommendations to see entries with their reason, evidence and caveat.'));
          return;
        }
        const list = el('div', 'ki-cards');
        for (const item of items.slice(0, 40)) {
          const extra = el('div');
          const values = [
            ['Related', textOf(item.related || item.relatedBooks)],
            ['Concepts', (item.concepts || []).join ? item.concepts.join(', ') : textOf(item.concepts)],
            ['Difficulty', textOf(item.difficulty)],
            ['Prerequisites', (item.prerequisites || []).join ? item.prerequisites.join(', ') : textOf(item.prerequisites)],
            ['Project relevance', textOf(item.projectRelevance || item.project)]
          ];
          for (const [key, value] of values) if (!value) extra.append(kv([[key, 'Not reported']]));
          extra.append(kv(values.filter((entry) => entry[1])));
          const card = claimCard(item, { extra });
          if (item.caveat) card.append(caveatBlock(item.caveat));
          list.append(card);
        }
        region.append(list);
        if (state.recommendations.caveat) region.append(caveatBlock(state.recommendations.caveat));
      }

      async function load() {
        const result = await call('recommendationsFor');
        state.recommendations.items = result && result.ok !== false ? itemsOf(result) : [];
        state.recommendations.caveat = result && result.caveat ? result.caveat : '';
        if (!state.recommendations.items.length && result && result.ok === false) {
          region.append(failureBlock('Recommendations', result));
          return;
        }
        setStatus(`${state.recommendations.items.length} recommendation(s).`);
        paint();
      }

      paint();
      void load();
    }

    // ------------------------------------------------------------------ jobs --

    async function refreshJobs(announce) {
      const result = await call('jobsStatus');
      state.jobs.items = result && result.ok !== false ? itemsOf(result) : [];
      if (state.open && state.tab === 'ki-panel-jobs' && (announce || (result && result.ok === false))) {
        renderPanel('ki-panel-jobs');
      }
      return result;
    }

    function renderJobs(pane) {
      const j = state.jobs;
      pane.append(sectionHead('Jobs', 'Only reported progress is shown; a stage name is never turned into a percentage.', [
        button('Refresh', { tone: 'quiet', onClick: () => { void refreshJobs(true); } }),
        button('Run pending', { tone: 'quiet', onClick: async () => {
          const result = await call('jobsRun');
          setStatus(result && result.ok !== false ? 'Pending jobs started.' : failureText(result));
          await refreshJobs(true);
        } })
      ]));
      const region = el('div', 'ki-region');
      pane.append(region);

      function progressOf(job) {
        const wrapper = el('div', 'ki-progress');
        const value = Number(job.progress !== undefined ? job.progress : job.percent);
        const hasValue = Number.isFinite(value) && job.total !== undefined && Number(job.total) > 0;
        const stage = job.stage || job.status || '';
        if (hasValue) {
          const percent = Math.max(0, Math.min(100, (value / Number(job.total)) * 100));
          const track = el('div', 'ki-progress__track');
          track.setAttribute('role', 'progressbar');
          track.setAttribute('aria-valuemin', '0');
          track.setAttribute('aria-valuemax', '100');
          track.setAttribute('aria-valuenow', String(Math.round(percent)));
          track.setAttribute('aria-valuetext', `${Math.round(percent)} percent, ${stage}`.trim());
          const fill = el('span', 'ki-progress__fill');
          fill.style.width = `${Math.round(percent)}%`;
          track.append(fill);
          wrapper.append(track);
          wrapper.append(el('span', 'ki-progress__stage', `${Math.round(percent)}% · ${stage}`.trim()));
        } else {
          const track = el('div', 'ki-progress__track ki-progress--indeterminate');
          track.setAttribute('role', 'progressbar');
          track.setAttribute('aria-valuetext', stage ? `In progress: ${stage}` : 'In progress, no numeric progress reported');
          wrapper.append(track);
          wrapper.append(el('span', 'ki-progress__stage', stage ? String(stage) : 'Stage not reported'));
        }
        return wrapper;
      }

      function paint() {
        region.replaceChildren();
        if (!j.items.length) {
          region.append(empty('No jobs recorded.', 'Jobs appear here when the app queues one, and disappear only when the app says so.'));
          return;
        }
        const list = el('div', 'ki-cards');
        for (const job of j.items.slice(0, 40)) {
          const extra = el('div');
          extra.append(el('p', 'ki-card__meta', `Status: ${textOf(job.status || 'not reported')}`));
          extra.append(progressOf(job));
          extra.append(whyBlock(job.why || job.explanation));
          const terminal = ['completed', 'failed', 'cancelled', 'canceled'].includes(String(job.status || '').toLowerCase());
          const actions = [button('Cancel', {
            tone: 'quiet',
            disabled: terminal || !has('jobsCancel'),
            title: terminal ? 'This job has already finished.' : (!has('jobsCancel') ? 'Cancel is unavailable in this build.' : 'Cancel this job'),
            onClick: async () => {
              const result = await call('jobsCancel', job.key || job.id);
              setStatus(result && result.ok !== false ? `Cancel requested for ${nameOf(job)}.` : failureText(result));
              await refreshJobs(true);
            }
          })];
          const card = claimCard(job, { extra, actions });
          if (job.caveat) card.append(caveatBlock(job.caveat));
          list.append(card);
        }
        region.append(list);
      }

      const keyInput = textInput('Job key', '', 'Job key');
      const laneInput = textInput('Lane', '', 'Job lane');
      region.append(field('Enqueue a job', keyInput), field('Lane', laneInput));
      region.append(button('Enqueue', { tone: 'quiet', onClick: async () => {
        const result = await call('jobsEnqueue', { key: keyInput.value, lane: laneInput.value });
        setStatus(result && result.ok !== false ? 'Job enqueued.' : failureText(result));
        await refreshJobs(true);
      } }));

      paint();
      void refreshJobs(false);
    }

    // ------------------------------------------------------------------ panels --

    const PANELS = [
      { id: 'ki-panel-overview', label: 'Overview', hint: 'Engine availability and live events', render: renderOverview },
      { id: 'ki-panel-search', label: 'Search', hint: 'Query interpretation, history, saved searches and match reasons', render: renderSearch },
      { id: 'ki-panel-connections', label: 'Connected Knowledge', hint: 'Sources, chapters, concepts and page references', render: renderConnections },
      { id: 'ki-panel-concepts', label: 'Concepts', hint: 'Extraction status, evidence and review', render: renderConcepts },
      { id: 'ki-panel-gaps', label: 'Gaps', hint: 'Coverage states and recommended books', render: renderGaps },
      { id: 'ki-panel-discoveries', label: 'Unexpected Discoveries', hint: 'Novel prompts with feedback', render: renderDiscoveries },
      { id: 'ki-panel-timelines', label: 'Timelines', hint: 'Personal activity and subject history on separate scales', render: renderTimelines },
      { id: 'ki-panel-dependencies', label: 'Dependencies', hint: 'Alternate chains and cycle warnings', render: renderDependencies },
      { id: 'ki-panel-recommendations', label: 'Recommendations', hint: 'Why, related, concepts, difficulty and prerequisites', render: renderRecommendations },
      { id: 'ki-panel-jobs', label: 'Jobs', hint: 'Reported progress, status and cancellation', render: renderJobs }
    ];

    return {
      open,
      close,
      toggle,
      mount,
      destroy,
      setBridge(next) { bridge = next || null; return bridge; },
      get isOpen() { return state.open; },
      get activeTab() { return state.tab; },
      bridgeMethods: BRIDGE_METHODS.slice()
    };
  }

  /** Install the browser-facing handle. Lazy: no DOM access until first call. */
  function installGlobal(target) {
    if (!target || target.Kintel) return target && target.Kintel;
    let instance = null;
    function get() {
      if (!instance) {
        const bridge = (target.flipbook && target.flipbook.kintel) || null;
        instance = createKintelUI({ bridge });
      }
      return instance;
    }
    target.Kintel = {
      open(tab) { return get().open(tab); },
      close() { return get().close(); },
      toggle(tab) { return get().toggle(tab); },
      mount(host) { return get().mount(host); }
    };
    return target.Kintel;
  }

  return { createKintelUI, installGlobal, BRIDGE_METHODS, MASTERY_STATES, FEEDBACK_ACTIONS };
});
