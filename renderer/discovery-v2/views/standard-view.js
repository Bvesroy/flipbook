/* ============================================================================
   Discovery v2 — standard (unified workstation) view.

   Composes the Unified Workspace Bar, search bar, source filter, live
   telemetry strip, result cards (cards / compact / grouped-by-source),
   context inspector, and the 7 integrated workspaces (Wikipedia, Academic,
   Free Engines & SearXNG, OpenlibExtended & Anna's Archive, Web Browser,
   Assistant, Downloads).
   ========================================================================== */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.views = root.FDE.views || {};
    root.FDE.views.createStandardView = api.createStandardView;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function (root) {
  'use strict';

  function local(path, browserGetter) {
    if (typeof require === 'function') {
      try { return require(path); } catch (_) { /* browser or optional path below */ }
    }
    return (browserGetter ? browserGetter() : null) || {};
  }

  const cardModule = local('../components/result-card.js', () => (root && root.FDE && root.FDE.components && root.FDE.components.createResultCard) && { createResultCard: root.FDE.components.createResultCard });
  const searchModule = local('../components/search-bar.js', () => (root && root.FDE && root.FDE.components && root.FDE.components.createSearchBar) && { createSearchBar: root.FDE.components.createSearchBar });
  const filterModule = local('../components/source-filter.js', () => (root && root.FDE && root.FDE.components && root.FDE.components.createSourceFilter) && { createSourceFilter: root.FDE.components.createSourceFilter });
  const panelModule = local('../components/graph-panel.js', () => (root && root.FDE && root.FDE.components && root.FDE.components.createGraphPanel) && { createGraphPanel: root.FDE.components.createGraphPanel });
  const telemetryModule = local('../components/telemetry-strip.js', () => (root && root.FDE && root.FDE.components && root.FDE.components.createTelemetryStrip) && { createTelemetryStrip: root.FDE.components.createTelemetryStrip });

  const VIRTUAL_THRESHOLD = 200;
  const FALLBACK_PITCH = 176;
  const FALLBACK_VIEWPORT = 600;
  const OVERSCAN = 4;

  const WORKSPACES = [
    { id: 'feed', label: 'All Results' },
    { id: 'wikipedia', label: 'Wikipedia' },
    { id: 'academic', label: 'Academic' },
    { id: 'engines', label: 'Free Engines & SearXNG' },
    { id: 'openlib', label: "OpenlibExtended & Anna's" },
    { id: 'browser', label: 'Web Browser' },
    { id: 'assistant', label: 'Assistant' },
    { id: 'downloads', label: 'Downloads' }
  ];

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function clear(el) {
    while (el && el.firstChild) el.removeChild(el.firstChild);
  }

  function resultsOf(input) {
    if (Array.isArray(input)) return input;
    if (!input || typeof input !== 'object') return [];
    if (Array.isArray(input.results)) return input.results;
    if (Array.isArray(input.documents)) return input.documents;
    return [];
  }

  function sourceGroupOf(doc) {
    const src = String((doc && doc.source) || '').toLowerCase();
    const cat = String((doc && doc.sourceCategory) || '').toLowerCase();
    if (src === 'library' || src === 'local' || src === 'flipbook' || cat === 'library' || cat === 'local') return 'library';
    if (src === 'wikipedia' || cat === 'wiki' || cat === 'encyclopedia') return 'wikipedia';
    if (src.includes('annas') || src.includes('openlib') || src === 'gutenberg' || src === 'openlibrary' || src === 'libgen' || src === 'zlib' || cat === 'books') return 'books';
    if (src === 'arxiv' || src === 'arxiv-papers' || src === 'pubmed' || src === 'semanticscholar' || src === 'semantic-scholar' || src === 'openalex' || src === 'crossref' || src === 'europepmc' || src === 'doaj' || cat === 'academic' || cat === 'scientific') return 'academic';
    return 'web';
  }

  function filterVisibleResults(results, view) {
    let list = results;
    const selectedSources = (view && view.query && Array.isArray(view.query.sources)) ? view.query.sources : [];
    if (selectedSources.length > 0) {
      const set = new Set(selectedSources.map((s) => String(s).toLowerCase()));
      list = list.filter((doc) => doc && (set.has(String(doc.source || '').toLowerCase()) || set.has(String(doc.sourceName || '').toLowerCase())));
    }
    const group = view && view.sourceGroup;
    if (group && group !== 'all') {
      list = list.filter((doc) => {
        const g = sourceGroupOf(doc);
        if (group === 'wikipedia') return g === 'wikipedia' || String((doc && doc.source) || '').toLowerCase().startsWith('wiki');
        return g === group;
      });
    }
    return list;
  }

  function statusText(status, error, count) {
    if (status === 'failed') return (error && error.message) || 'Search failed. Previously found results remain below.';
    if (status === 'searching') return 'Searching sources…';
    if (status === 'cancelled') return 'Search cancelled.';
    if (status === 'partial') return 'Partial results — some sources did not respond.';
    if (status === 'complete') return count + ' result' + (count === 1 ? '' : 's') + ' found.';
    return count ? count + ' result' + (count === 1 ? '' : 's') : 'Ready to search.';
  }

  function resolveWorkspaceFactory(id) {
    const ws = () => root && root.FDE && root.FDE.workspaces;
    if (id === 'wikipedia') return local('../components/workspaces/wikipedia-pane.js', ws).createWikipediaPane;
    if (id === 'academic') return local('../components/workspaces/academic-pane.js', ws).createAcademicPane;
    if (id === 'engines') return local('../components/workspaces/engines-pane.js', ws).createEnginesPane;
    if (id === 'openlib') return local('../components/workspaces/openlib-pane.js', ws).createOpenlibPane;
    if (id === 'browser') return local('../components/workspaces/browser-pane.js', ws).createBrowserPane;
    if (id === 'assistant') return local('../components/workspaces/assistant-pane.js', ws).createAssistantPane;
    if (id === 'downloads') return local('../components/workspaces/downloads-pane.js', ws).createDownloadsPane;
    return null;
  }

  function createStandardView(opts) {
    const options = opts || {};
    const state = options.state || null;
    const actions = options.actions || {};
    const bridges = options.bridges || (actions && actions.bridges) || {};
    let view = (state && typeof state.get === 'function') ? state.get() : {};
    let destroyed = false;
    let frame = null;
    let activeWorkspace = view.workspace || 'feed';
    let lastLayout = (view.preferences && view.preferences.layout) || 'cards';

    const el = make('section', 'fde-standard');
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Discovery results');

    const workspaceBar = make('nav', 'fde-workspaces');
    workspaceBar.setAttribute('role', 'tablist');
    workspaceBar.setAttribute('aria-label', 'Unified Discovery workspaces');
    const workspaceTabs = new Map();
    WORKSPACES.forEach((ws) => {
      const tab = make('button', 'fde-workspace-tab' + (ws.id === activeWorkspace ? ' is-active' : ''), ws.label);
      tab.setAttribute('type', 'button');
      tab.setAttribute('role', 'tab');
      tab.setAttribute('data-fde-workspace', ws.id);
      tab.setAttribute('aria-selected', String(ws.id === activeWorkspace));
      workspaceTabs.set(ws.id, tab);
      workspaceBar.appendChild(tab);
    });

    const header = make('header', 'fde-standard__bar');
    const feedControls = make('div', 'fde-standard__feed-controls');
    const body = make('div', 'fde-standard__body');
    const scroller = make('div', 'fde-results');
    const list = make('div', 'fde-results__list');
    const topSpacer = make('div', 'fde-results__spacer');
    const bottomSpacer = make('div', 'fde-results__spacer');
    const notice = make('div', 'fde-standard__notice');
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');
    const count = make('span', 'fde-standard__count', '0 results');

    const inspector = panelModule.createGraphPanel
      ? panelModule.createGraphPanel({ state, actions })
      : { el: make('aside', 'fde-panel') };

    const searchBar = searchModule.createSearchBar
      ? searchModule.createSearchBar({ state, actions, ipc: actions.ipc || null })
      : { el: make('form', 'fde-search') };

    const sourceFilter = filterModule.createSourceFilter
      ? filterModule.createSourceFilter({ state, actions, sources: view.sources || [], selected: (view.query || {}).sources || [] })
      : { el: make('div', 'fde-sources') };

    const telemetryStrip = telemetryModule.createTelemetryStrip
      ? telemetryModule.createTelemetryStrip({ state, actions })
      : null;

    const toolbar = make('div', 'fde-standard__toolbar');
    toolbar.appendChild(notice);
    toolbar.appendChild(count);

    feedControls.appendChild(searchBar.el);
    feedControls.appendChild(sourceFilter.el);
    if (telemetryStrip && telemetryStrip.el) feedControls.appendChild(telemetryStrip.el);
    feedControls.appendChild(toolbar);

    header.appendChild(workspaceBar);
    header.appendChild(feedControls);

    scroller.appendChild(topSpacer);
    scroller.appendChild(list);
    scroller.appendChild(bottomSpacer);
    body.appendChild(scroller);
    body.appendChild(inspector.el);

    const wsHost = make('div', 'fde-ws-host');
    wsHost.hidden = true;

    el.appendChild(header);
    el.appendChild(body);
    el.appendChild(wsHost);

    const cards = new Map();
    const mountedWorkspaces = new Map();
    let pitch = FALLBACK_PITCH;

    function emit(name, payload) {
      if (actions && typeof actions.emit === 'function') actions.emit(name, payload);
    }

    function makeCard(doc, index, variant) {
      if (!cardModule.createResultCard) return make('div', 'fde-card__missing', 'Result card unavailable.');
      return cardModule.createResultCard({ doc, index, actions, variant: variant || 'card' });
    }

    function unwrapCardEntry(card) {
      if (card && card.el && typeof card.el.appendChild === 'function') {
        return { el: card.el, destroy: typeof card.destroy === 'function' ? () => card.destroy() : null };
      }
      return { el: card, destroy: (card && typeof card.destroy === 'function') ? () => card.destroy() : null };
    }

    function disposeCard(entry) {
      if (entry && typeof entry.destroy === 'function') entry.destroy();
    }

    function clearCards() {
      cards.forEach((entry) => disposeCard(entry));
      cards.clear();
      clear(list);
    }

    function measurePitch() {
      const first = cards.values().next().value;
      const height = first && first.el && Number(first.el.offsetHeight);
      if (Number.isFinite(height) && height > 8) pitch = height;
      return pitch;
    }

    function syncWindow(results, start, end, variant) {
      const iterator = Array.from(cards.entries());
      for (const [index, entry] of iterator) {
        if (index < start || index >= end) {
          disposeCard(entry);
          cards.delete(index);
          if (entry.el && entry.el.parentNode === list) list.removeChild(entry.el);
        }
      }
      for (let index = start; index < end; index += 1) {
        let entry = cards.get(index);
        if (!entry) {
          entry = unwrapCardEntry(makeCard(results[index], index, variant));
          cards.set(index, entry);
        }
        if (entry.el && entry.el.parentNode !== list) list.appendChild(entry.el);
      }
      measurePitch();
    }

    function renderGrouped(results) {
      el.setAttribute('data-fde-mode', 'grouped');
      if (scroller.classList) {
        scroller.classList.remove('fde-results--compact');
        scroller.classList.add('fde-results--grouped');
      }
      const buckets = new Map();
      results.forEach((doc, index) => {
        const label = (doc && (doc.sourceName || doc.source)) || 'Other';
        if (!buckets.has(label)) buckets.set(label, []);
        buckets.get(label).push({ doc, index });
      });
      buckets.forEach((items, sourceLabel) => {
        const details = make(docTagForGroup(), 'fde-group');
        if (details.tagName === 'DETAILS' || details.setAttribute) details.setAttribute('open', '');
        const summary = make('summary', 'fde-group__head');
        summary.appendChild(make('span', 'fde-group__title', sourceLabel));
        summary.appendChild(make('span', 'fde-group__count', String(items.length)));
        details.appendChild(summary);
        const groupList = make('div', 'fde-group__list');
        items.forEach(({ doc, index }) => {
          const entry = unwrapCardEntry(makeCard(doc, index, 'card'));
          cards.set(index, entry);
          groupList.appendChild(entry.el);
        });
        details.appendChild(groupList);
        list.appendChild(details);
      });
    }

    function docTagForGroup() {
      return 'details';
    }

    function renderList(results) {
      const layout = (view.preferences && view.preferences.layout) || 'cards';
      if (layout !== lastLayout) {
        lastLayout = layout;
        pitch = FALLBACK_PITCH;
      }

      if (scroller.classList) {
        scroller.classList.toggle('fde-results--compact', layout === 'compact');
        if (layout !== 'grouped') scroller.classList.remove('fde-results--grouped');
      }

      clearCards();
      topSpacer.style.height = '0px';
      bottomSpacer.style.height = '0px';

      if (!results.length) {
        list.appendChild(make('p', 'fde-results__empty', 'No results yet. Run a search across sources, or switch scope to your library.'));
        return;
      }

      if (layout === 'grouped') {
        renderGrouped(results);
        return;
      }

      const variant = layout === 'compact' ? 'compact' : 'card';
      const threshold = Number(view.preferences && view.preferences.virtualizeThreshold) || VIRTUAL_THRESHOLD;
      if (results.length <= threshold) {
        results.forEach((doc, index) => {
          const entry = unwrapCardEntry(makeCard(doc, index, variant));
          cards.set(index, entry);
          list.appendChild(entry.el);
        });
        measurePitch();
        el.setAttribute('data-fde-mode', 'plain');
        return;
      }

      el.setAttribute('data-fde-mode', 'virtual');
      const viewport = Number(scroller.clientHeight) || FALLBACK_VIEWPORT;
      const scrollTop = Number(scroller.scrollTop) || 0;
      const start = Math.max(0, Math.floor(scrollTop / pitch) - OVERSCAN);
      const visible = Math.ceil(viewport / pitch) + OVERSCAN * 2;
      const end = Math.min(results.length, start + visible);
      topSpacer.style.height = (start * pitch) + 'px';
      bottomSpacer.style.height = ((results.length - end) * pitch) + 'px';
      syncWindow(results, start, end, variant);
    }

    function notifyBrowserVisibility(visible) {
      const entry = mountedWorkspaces.get('browser');
      if (entry && entry.instance) {
        if (typeof entry.instance.setVisible === 'function') entry.instance.setVisible(visible);
        else if (visible && typeof entry.instance.show === 'function') entry.instance.show();
        else if (!visible && typeof entry.instance.hide === 'function') entry.instance.hide();
      }
      if (!visible && bridges.discoveryHub && bridges.discoveryHub.browse && typeof bridges.discoveryHub.browse.hide === 'function') {
        try { void bridges.discoveryHub.browse.hide(); } catch (_) { /* ignore */ }
      }
    }

    function mountWorkspace(id) {
      if (mountedWorkspaces.has(id)) return mountedWorkspaces.get(id);
      const wrap = make('div', 'fde-ws-panel');
      wrap.setAttribute('data-fde-ws-panel', id);
      const factoryFn = resolveWorkspaceFactory(id);
      let instance = null;
      if (typeof factoryFn === 'function') {
        try {
          instance = factoryFn({ state, actions, bridges });
        } catch (err) {
          wrap.appendChild(make('p', 'fde-ws__error', 'Could not load workspace: ' + (err && err.message ? err.message : id)));
        }
      } else {
        wrap.appendChild(make('p', 'fde-ws__empty', 'Workspace "' + id + '" is unavailable.'));
      }
      if (instance && instance.el) wrap.appendChild(instance.el);
      wsHost.appendChild(wrap);
      const entry = { id, wrap, instance };
      mountedWorkspaces.set(id, entry);
      return entry;
    }

    function applyWorkspaceVisibility(nextId) {
      const valid = WORKSPACES.some((w) => w.id === nextId) ? nextId : 'feed';
      const prev = activeWorkspace;
      activeWorkspace = valid;

      workspaceTabs.forEach((tab, id) => {
        const on = id === valid;
        tab.setAttribute('aria-selected', String(on));
        if (tab.classList) tab.classList.toggle('is-active', on);
      });

      const isFeed = valid === 'feed';
      feedControls.hidden = !isFeed;
      if (feedControls.style) feedControls.style.display = isFeed ? '' : 'none';
      body.hidden = !isFeed;
      if (body.style) body.style.display = isFeed ? '' : 'none';
      wsHost.hidden = isFeed;
      if (wsHost.style) wsHost.style.display = isFeed ? 'none' : '';

      if (prev === 'browser' && valid !== 'browser') notifyBrowserVisibility(false);

      if (!isFeed) {
        const activeEntry = mountWorkspace(valid);
        mountedWorkspaces.forEach((entry, id) => {
          const show = id === valid;
          entry.wrap.hidden = !show;
          if (entry.wrap.style) entry.wrap.style.display = show ? '' : 'none';
        });
        if (activeEntry && activeEntry.instance && typeof activeEntry.instance.update === 'function') {
          try { activeEntry.instance.update(view); } catch (_) { /* keep view alive */ }
        }
        if (valid === 'browser') notifyBrowserVisibility(true);
      } else {
        mountedWorkspaces.forEach((entry) => {
          entry.wrap.hidden = true;
          if (entry.wrap.style) entry.wrap.style.display = 'none';
        });
      }
    }

    function switchWorkspace(id) {
      if (!WORKSPACES.some((w) => w.id === id)) return;
      if (actions && typeof actions.setWorkspace === 'function') {
        actions.setWorkspace(id);
      } else if (state && typeof state.set === 'function') {
        state.set({ workspace: id });
      }
      if (activeWorkspace !== id) applyWorkspaceVisibility(id);
      emit('workspaceChanged', id);
    }

    function scheduleWindow() {
      if (destroyed) return;
      if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      const run = () => {
        frame = null;
        if (destroyed || el.getAttribute('data-fde-mode') !== 'virtual') return;
        renderList(filterVisibleResults(resultsOf(view), view));
      };
      if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(run);
      else run();
    }

    function onScroll() { scheduleWindow(); }

    function onRootClick(event) {
      let node = event && event.target;
      while (node && node !== el) {
        if (node.getAttribute) {
          const wsId = node.getAttribute('data-fde-workspace');
          if (wsId) { switchWorkspace(wsId); return; }
          const actionName = node.getAttribute('data-fde-view-action');
          if (actionName) { emit(actionName, view); return; }
        }
        node = node.parentNode;
      }
    }

    scroller.addEventListener('scroll', onScroll);
    el.addEventListener('click', onRootClick);

    function update(input) {
      if (destroyed) return;
      view = Object.assign({}, view, input || {});
      if (view.workspace && view.workspace !== activeWorkspace) {
        applyWorkspaceVisibility(view.workspace);
      }

      const rawResults = resultsOf(view);
      const visibleResults = filterVisibleResults(rawResults, view);

      notice.textContent = statusText(view.status, view.error, visibleResults.length);
      count.textContent = visibleResults.length + ' result' + (visibleResults.length === 1 ? '' : 's');
      scroller.setAttribute('aria-busy', view.status === 'searching' ? 'true' : 'false');

      if (searchBar && typeof searchBar.update === 'function') searchBar.update(view);
      if (sourceFilter && typeof sourceFilter.update === 'function') {
        sourceFilter.update(view.sources || [], (view.query || {}).sources || []);
      }
      if (telemetryStrip && typeof telemetryStrip.update === 'function') {
        telemetryStrip.update(view);
      }
      if (inspector && typeof inspector.update === 'function') {
        const selection = view.selection || {};
        const active = selection.resultId && rawResults.find((doc) => (doc.id || doc.fingerprint || doc.title) === selection.resultId)
          || (selection.nodeId && view.graph && view.graph.nodes && view.graph.nodes.find((node) => node.id === selection.nodeId));
        inspector.update(active || null);
      }

      if (activeWorkspace === 'feed') {
        renderList(visibleResults);
      } else {
        const activeEntry = mountedWorkspaces.get(activeWorkspace);
        if (activeEntry && activeEntry.instance && typeof activeEntry.instance.update === 'function') {
          try { activeEntry.instance.update(view); } catch (_) { /* keep view alive */ }
        }
      }
    }

    applyWorkspaceVisibility(activeWorkspace);
    update(view);

    return {
      el,
      update(results) { update(Array.isArray(results) ? { results } : results); },
      switchWorkspace,
      get workspace() { return activeWorkspace; },
      get searchBar() { return searchBar; },
      get inspector() { return inspector; },
      get telemetryStrip() { return telemetryStrip; },
      destroy() {
        destroyed = true;
        if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        scroller.removeEventListener('scroll', onScroll);
        el.removeEventListener('click', onRootClick);
        notifyBrowserVisibility(false);
        clearCards();
        mountedWorkspaces.forEach((entry) => {
          if (entry.instance && typeof entry.instance.destroy === 'function') {
            try { entry.instance.destroy(); } catch (_) { /* ignore */ }
          }
        });
        mountedWorkspaces.clear();
        if (telemetryStrip && typeof telemetryStrip.destroy === 'function') telemetryStrip.destroy();
        if (searchBar && typeof searchBar.destroy === 'function') searchBar.destroy();
        if (sourceFilter && typeof sourceFilter.destroy === 'function') sourceFilter.destroy();
        if (inspector && typeof inspector.destroy === 'function') inspector.destroy();
      }
    };
  }

  return { createStandardView, VIRTUAL_THRESHOLD, WORKSPACES };
});
