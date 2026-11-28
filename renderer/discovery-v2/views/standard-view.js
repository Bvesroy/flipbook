/* ============================================================================
   Discovery v2 — standard (paper/list) view.

   Composes the search bar, source filter, result cards and context inspector.
   Above the threshold results are windowed: only a viewport-sized slice of
   cards exists in the DOM, with honest spacer geometry for the full scroll
   range. Below the threshold the plain list is rendered, so small result sets
   never pay for virtualization.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.views = root.FDE.views || {};
    root.FDE.views.createStandardView = api.createStandardView;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  function local(path, browserGetter) {
    if (typeof require === 'function') {
      try { return require(path); } catch (_) { /* browser path below */ }
    }
    return browserGetter ? browserGetter() : {};
  }
  const cardModule = local('../components/result-card.js', () => (root.FDE && root.FDE.components && root.FDE.components.createResultCard) && { createResultCard: root.FDE.components.createResultCard });
  const searchModule = local('../components/search-bar.js', () => (root.FDE && root.FDE.components && root.FDE.components.createSearchBar) && { createSearchBar: root.FDE.components.createSearchBar });
  const filterModule = local('../components/source-filter.js', () => (root.FDE && root.FDE.components && root.FDE.components.createSourceFilter) && { createSourceFilter: root.FDE.components.createSourceFilter });
  const panelModule = local('../components/graph-panel.js', () => (root.FDE && root.FDE.components && root.FDE.components.createGraphPanel) && { createGraphPanel: root.FDE.components.createGraphPanel });

  const VIRTUAL_THRESHOLD = 200;
  const FALLBACK_PITCH = 176;
  const FALLBACK_VIEWPORT = 600;
  const OVERSCAN = 4;

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function resultsOf(input) {
    if (Array.isArray(input)) return input;
    if (!input || typeof input !== 'object') return [];
    if (Array.isArray(input.results)) return input.results;
    if (Array.isArray(input.documents)) return input.documents;
    return [];
  }
  function statusText(status, error, count) {
    if (status === 'failed') return (error && error.message) || 'Search failed. Previously found results remain below.';
    if (status === 'searching') return 'Searching sources…';
    if (status === 'cancelled') return 'Search cancelled.';
    if (status === 'partial') return 'Partial results — some sources did not respond.';
    if (status === 'complete') return count + ' result' + (count === 1 ? '' : 's') + ' found.';
    return count ? count + ' result' + (count === 1 ? '' : 's') : 'Ready to search.';
  }

  function createStandardView(opts) {
    const options = opts || {};
    const state = options.state || null;
    const actions = options.actions || {};
    let view = (state && typeof state.get === 'function') ? state.get() : {};
    let destroyed = false;
    let frame = null;

    const el = make('section', 'fde-standard');
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Discovery results');
    const header = make('header', 'fde-standard__bar');
    const body = make('div', 'fde-standard__body');
    const scroller = make('div', 'fde-results');
    const list = make('div', 'fde-results__list');
    const topSpacer = make('div', 'fde-results__spacer');
    const bottomSpacer = make('div', 'fde-results__spacer');
    const notice = make('div', 'fde-standard__notice');
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');
    const count = make('span', 'fde-standard__count', '0 results');
    const inspector = panelModule.createGraphPanel ? panelModule.createGraphPanel({ state, actions }) : make('aside', 'fde-panel');

    const searchBar = searchModule.createSearchBar
      ? searchModule.createSearchBar({ state, actions, ipc: actions.ipc || null })
      : make('form', 'fde-search');
    const sourceFilter = filterModule.createSourceFilter
      ? filterModule.createSourceFilter({ state, actions, sources: view.sources || [], selected: (view.query || {}).sources || [] })
      : make('div', 'fde-sources');

    const toolbar = make('div', 'fde-standard__toolbar');
    toolbar.appendChild(notice);
    toolbar.appendChild(count);
    header.appendChild(searchBar.el);
    header.appendChild(sourceFilter.el);
    header.appendChild(toolbar);
    scroller.appendChild(topSpacer);
    scroller.appendChild(list);
    scroller.appendChild(bottomSpacer);
    body.appendChild(scroller);
    body.appendChild(inspector.el);
    el.appendChild(header);
    el.appendChild(body);

    const cards = new Map();
    let pitch = FALLBACK_PITCH;

    function emit(name, payload) {
      if (actions && typeof actions.emit === 'function') actions.emit(name, payload);
    }
    function makeCard(doc, index) {
      if (!cardModule.createResultCard) return make('div', 'fde-card__missing', 'Result card unavailable.');
      return cardModule.createResultCard({ doc, index, actions }).el;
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
    function syncWindow(results, start, end) {
      const iterator = Array.from(cards.entries());
      for (const [index, entry] of iterator) {
        if (index < start || index >= end) {
          disposeCard(entry);
          cards.delete(index);
          if (entry.el.parentNode === list) list.removeChild(entry.el);
        }
      }
      for (let index = start; index < end; index += 1) {
        let entry = cards.get(index);
        if (!entry) {
          const elCard = makeCard(results[index], index);
          entry = {
            el: elCard,
            destroy: (elCard && typeof elCard.destroy === 'function') ? () => elCard.destroy() : null
          };
          // createResultCard returns {el,destroy}; wrap only the element here.
          if (elCard && elCard.el && typeof elCard.el.appendChild === 'function') {
            const actual = elCard;
            entry.el = actual.el;
            entry.destroy = () => actual.destroy();
          }
          cards.set(index, entry);
        }
        if (entry.el.parentNode !== list) list.appendChild(entry.el);
      }
      measurePitch();
    }
    function renderList(results) {
      clearCards();
      topSpacer.style.height = '0px';
      bottomSpacer.style.height = '0px';
      if (!results.length) {
        list.appendChild(make('p', 'fde-results__empty', 'No results yet. Run a search across sources, or switch scope to your library.'));
        return;
      }
      const threshold = Number(view.preferences && view.preferences.virtualizeThreshold) || VIRTUAL_THRESHOLD;
      if (results.length <= threshold) {
        results.forEach((doc, index) => {
          const card = makeCard(doc, index);
          const actual = card && card.el && typeof card.el.appendChild === 'function' ? card : null;
          const entry = actual ? { el: actual.el, destroy: () => actual.destroy() } : { el: card, destroy: null };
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
      syncWindow(results, start, end);
    }

    function scheduleWindow() {
      if (destroyed) return;
      if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      const run = () => {
        frame = null;
        if (destroyed || el.getAttribute('data-fde-mode') !== 'virtual') return;
        renderList(resultsOf(view));
      };
      if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(run);
      else run();
    }
    function onScroll() { scheduleWindow(); }

    scroller.addEventListener('scroll', onScroll);
    el.addEventListener('click', (event) => {
      const target = event && event.target;
      if (!target || !target.getAttribute) return;
      const name = target.getAttribute('data-fde-view-action');
      if (!name) return;
      emit(name, view);
    });

    function update(input) {
      if (destroyed) return;
      view = Object.assign({}, view, input || {});
      const results = resultsOf(view);
      notice.textContent = statusText(view.status, view.error, results.length);
      count.textContent = results.length + ' result' + (results.length === 1 ? '' : 's');
      scroller.setAttribute('aria-busy', view.status === 'searching' ? 'true' : 'false');
      if (searchBar && typeof searchBar.update === 'function') searchBar.update(view);
      if (sourceFilter && typeof sourceFilter.update === 'function') sourceFilter.update(view.sources || [], (view.query || {}).sources || []);
      if (inspector && typeof inspector.update === 'function') {
        const selection = view.selection || {};
        const active = selection.resultId && results.find((doc) => (doc.id || doc.fingerprint || doc.title) === selection.resultId)
          || (selection.nodeId && view.graph && view.graph.nodes && view.graph.nodes.find((node) => node.id === selection.nodeId));
        inspector.update(active || null);
      }
      renderList(results);
    }

    update(view);

    return {
      el,
      update(results) { update(Array.isArray(results) ? { results } : results); },
      get searchBar() { return searchBar; },
      get inspector() { return inspector; },
      destroy() {
        destroyed = true;
        if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        scroller.removeEventListener('scroll', onScroll);
        clearCards();
        if (searchBar && typeof searchBar.destroy === 'function') searchBar.destroy();
        if (sourceFilter && typeof sourceFilter.destroy === 'function') sourceFilter.destroy();
        if (inspector && typeof inspector.destroy === 'function') inspector.destroy();
      }
    };
  }

  return { createStandardView, VIRTUAL_THRESHOLD };
});
