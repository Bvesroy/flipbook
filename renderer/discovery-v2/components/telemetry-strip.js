/* ============================================================================
   Discovery v2 — live source telemetry strip.

   Renders a compact horizontal pill bar showing active/reported `progress`
   sources (`Searching…`, `12 · 140ms`, `Needs setup`, `Failed`). Clicking a
   pill toggles filtering by that source.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.components = root.FDE.components || {};
    root.FDE.components.createTelemetryStrip = api.createTelemetryStrip;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const FRIENDLY_NAMES = {
    library: 'My Library',
    wikipedia: 'Wikipedia',
    wikinews: 'Wikinews',
    wikisource: 'Wikisource',
    arxiv: 'arXiv',
    'arxiv-papers': 'arXiv Papers',
    pubmed: 'PubMed',
    semanticscholar: 'Semantic Scholar',
    'semantic-scholar': 'Semantic Scholar',
    searxng: 'SearXNG',
    wayback: 'Wayback Machine',
    'annas-openlib': "Anna's Archive / OpenlibExtended",
    openalex: 'OpenAlex',
    crossref: 'CrossRef',
    europepmc: 'Europe PMC',
    doaj: 'DOAJ',
    gutenberg: 'Project Gutenberg',
    openlibrary: 'Open Library'
  };

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function closestSource(target, rootEl) {
    let node = target;
    while (node && node !== rootEl) {
      if (node.getAttribute) {
        const id = node.getAttribute('data-fde-telemetry-source');
        if (id) return id;
      }
      node = node.parentNode;
    }
    return null;
  }

  function isSetupIssue(entry) {
    if (!entry) return false;
    const status = String(entry.status || '').toLowerCase();
    if (status === 'unavailable' || status === 'unconfigured' || status === 'needs_setup') return true;
    const msg = String(entry.error || '').toLowerCase();
    return msg.includes('not configured') || msg.includes('needs setup') || msg.includes('api key') || msg.includes('unauthorized') || msg.includes('url');
  }

  function formatMeta(entry) {
    const status = String((entry && entry.status) || '').toLowerCase();
    if (status === 'searching' || status === 'pending' || status === 'running') {
      return { text: 'Searching…', kind: 'searching' };
    }
    if (isSetupIssue(entry)) {
      return { text: 'Needs setup', kind: 'unavailable' };
    }
    if (status === 'failed' || status === 'error') {
      return { text: 'Failed', kind: 'failed' };
    }
    const parts = [];
    if (Number.isFinite(entry && entry.count)) parts.push(String(entry.count));
    if (Number.isFinite(entry && entry.ms)) parts.push(Math.round(entry.ms) + 'ms');
    if (!parts.length) parts.push(status === 'cancelled' ? 'Cancelled' : 'Done');
    return { text: parts.join(' · '), kind: 'complete' };
  }

  function resolveName(sourceId, entry, sourceList) {
    if (entry && entry.sourceName) return String(entry.sourceName);
    if (Array.isArray(sourceList)) {
      const match = sourceList.find((s) => s && (s.id === sourceId || s.name === sourceId));
      if (match && match.name) return String(match.name);
    }
    return FRIENDLY_NAMES[sourceId] || sourceId;
  }

  function createTelemetryStrip(opts) {
    const options = opts || {};
    const state = options.state || null;
    const actions = options.actions || {};
    let view = (state && typeof state.get === 'function') ? state.get() : (options.initial || {});
    let destroyed = false;

    const el = make('div', 'fde-telemetry');
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Live source telemetry');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('hidden', 'hidden');

    const label = make('span', 'fde-telemetry__label', 'Sources');
    const pills = make('div', 'fde-telemetry__pills');
    const summaryEl = make('span', 'fde-telemetry__summary');
    el.appendChild(label);
    el.appendChild(pills);
    el.appendChild(summaryEl);

    function emit(name, payload) {
      if (actions && typeof actions.emit === 'function') actions.emit(name, payload);
    }

    function toggleSource(sourceId) {
      if (!sourceId) return;
      const query = (state && typeof state.select === 'function' ? state.select((s) => s.query) : view.query) || {};
      const current = Array.isArray(query.sources) ? query.sources.slice() : [];
      const next = current.indexOf(sourceId) === -1
        ? current.concat([sourceId])
        : current.filter((id) => id !== sourceId);
      if (state && typeof state.set === 'function') {
        state.set({ query: Object.assign({}, query, { sources: next }) });
      } else {
        view = Object.assign({}, view, { query: Object.assign({}, query, { sources: next }) });
      }
      if (actions && typeof actions.setSources === 'function') actions.setSources(next);
      emit('sourcesChanged', next);
      render();
    }

    function render() {
      clear(pills);
      const progress = (view && view.progress) || {};
      const query = (view && view.query) || {};
      const selected = Array.isArray(query.sources) ? query.sources : [];
      const keys = Object.keys(progress).filter((key) => key !== 'summary' && progress[key] && typeof progress[key] === 'object');

      if (!keys.length) {
        summaryEl.textContent = '';
        el.setAttribute('hidden', 'hidden');
        return;
      }

      if (typeof el.removeAttribute === 'function') el.removeAttribute('hidden');
      else el.hidden = false;

      const order = { searching: 0, complete: 1, unavailable: 2, failed: 3 };
      keys.sort((a, b) => {
        const ka = formatMeta(progress[a]).kind;
        const kb = formatMeta(progress[b]).kind;
        if ((order[ka] ?? 9) !== (order[kb] ?? 9)) return (order[ka] ?? 9) - (order[kb] ?? 9);
        return a.localeCompare(b);
      });

      keys.forEach((sourceId) => {
        const entry = progress[sourceId];
        const meta = formatMeta(entry);
        const name = resolveName(sourceId, entry, view.sources);
        const active = selected.indexOf(sourceId) !== -1;

        const pill = make('button', 'fde-telemetry__pill fde-telemetry__pill--' + meta.kind + (active ? ' is-active' : ''));
        pill.setAttribute('type', 'button');
        pill.setAttribute('data-fde-telemetry-source', sourceId);
        pill.setAttribute('aria-pressed', String(active));
        pill.setAttribute('aria-label', name + ': ' + meta.text + (active ? ' (filtered)' : '. Click to filter by source'));
        if (entry.error) pill.setAttribute('title', String(entry.error));
        else pill.setAttribute('title', name + ' — ' + meta.text);

        pill.appendChild(make('span', 'fde-telemetry__dot'));
        pill.appendChild(make('span', 'fde-telemetry__source', name));
        pill.appendChild(make('span', 'fde-telemetry__meta', meta.text));
        pills.appendChild(pill);
      });

      const sum = progress.summary;
      if (sum && Number.isFinite(sum.total)) {
        const elapsed = Number.isFinite(sum.elapsedMs) ? ' · ' + Math.round(sum.elapsedMs) + 'ms' : '';
        summaryEl.textContent = sum.total + ' total' + elapsed;
      } else if (view.status === 'searching') {
        summaryEl.textContent = 'Streaming…';
      } else {
        summaryEl.textContent = '';
      }
    }

    function onClick(event) {
      const id = closestSource(event && event.target, el);
      if (id) toggleSource(id);
    }

    el.addEventListener('click', onClick);
    render();

    return {
      el,
      update(next) {
        if (destroyed) return;
        view = Object.assign({}, view, next || {});
        render();
      },
      destroy() {
        destroyed = true;
        el.removeEventListener('click', onClick);
        clear(pills);
      }
    };
  }

  return { createTelemetryStrip, formatMeta };
});
