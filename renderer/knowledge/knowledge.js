/* ============================================================================
   Knowledge Evolution: the layer, the router and the shared pieces.

   Feature 07 is one destination with seven surfaces, not seven screens. This
   file owns the shell: the full-window layer, the section rail, the inspector,
   the request wrapper, and the status line that carries the module's caveats.

   It deliberately does not register a `data-view` route. The library’s router
   belongs to the library, and adding a branch there would make this feature
   collide with every other section being built at the same time. Instead the
   layer is self-contained, opened from one sidebar button and closed with
   Escape, so it can be developed, tested and reasoned about on its own.

   The rules the surfaces follow, taken from the rest of the app:

     - a number never travels alone. Every count is rendered next to the thing it
       counts and the reason it is being shown;
     - a fact and an inference are drawn differently (solid vs dashed edges, the
       origin word in the inspector), because "this paper cites that one" and
       "these two share a phrase" are not the same claim;
     - every caveat string comes from the payload, never from a literal here, so
       it cannot drift from the engine that produced it;
     - an empty state says why it is empty. "Nothing here" without a reason is
       how a broken source gets mistaken for a quiet library.
   ========================================================================== */

(() => {
  'use strict';

  const api = () => (window.flipbook && window.flipbook.knowledge) || null;

  const state = {
    surface: 'map',
    open: false,
    status: null,
    map: null,
    clusters: null,
    timeline: null,
    gaps: null,
    pathway: null,
    identity: null,
    discover: null,
    selection: null,
    asOf: null,
    loading: {},
    error: null,
    notices: []
  };

  const surfaces = {};
  let layer = null;
  let mainEl = null;
  let inspectorEl = null;
  let statusEl = null;
  let lastFocus = null;

  // ------------------------------------------------------------------ dom --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function icon(name, className = '') {
    const span = el('span', `kb-icon ${className}`.trim());
    span.dataset.icon = name;
    // `Icons` exposes `icon()`, which returns an <svg>. The knowledge surfaces
    // draw before the global hydration pass runs, so they mount the glyph
    // themselves rather than leaving an empty placeholder until something else
    // asks Icons to hydrate the document.
    if (window.Icons && typeof window.Icons.icon === 'function') {
      span.append(window.Icons.icon(name, { size: 14 }));
    }
    return span;
  }

  function button(label, { icon: iconName = null, tone = 'quiet', onClick = null, title = null, disabled = false } = {}) {
    const node = el('button', `kb-btn kb-btn--${tone}`);
    node.type = 'button';
    if (iconName) node.append(icon(iconName));
    if (label) node.append(el('span', null, label));
    if (title) node.title = title;
    if (disabled) node.disabled = true;
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }

  function chip(label, { tone = '', title = null, onClick = null } = {}) {
    const node = document.createElement(onClick ? 'button' : 'span');
    node.className = `kb-chip ${tone ? `kb-chip--${tone}` : ''}`.trim();
    if (onClick) node.type = 'button';
    node.textContent = String(label);
    if (title) node.title = title;
    if (onClick) node.addEventListener('click', onClick);
    return node;
  }

  function emptyState(title, detail) {
    const wrap = el('div', 'kb-empty');
    wrap.append(el('div', 'kb-empty__title', title));
    if (detail) wrap.append(el('p', 'kb-empty__detail', detail));
    return wrap;
  }

  function sectionHead(title, subtitle, actions = []) {
    const head = el('div', 'kb-section-head');
    const titles = el('div', 'kb-section-head__titles');
    titles.append(el('h2', 'kb-section-title', title));
    if (subtitle) titles.append(el('p', 'kb-section-sub', subtitle));
    head.append(titles);
    if (actions.length) {
      const right = el('div', 'kb-section-head__actions');
      for (const action of actions) right.append(action);
      head.append(right);
    }
    return head;
  }

  /** Turn any thrown/failed bridge response into one sentence, never a stack. */
  function failureOf(result, fallback = 'The request failed.') {
    if (!result) return fallback;
    return result.message || result.error || fallback;
  }

  /**
   * Call one bridge method with loading bookkeeping and a single error banner.
   *
   * `key` groups concurrent requests so a fast surface switch does not clear the
   * spinner belonging to the new one.
   */
  async function call(key, fn) {
    if (state.loading[key]) return null;
    state.loading[key] = true;
    state.error = null;
    renderStatus();
    try {
      const result = await fn();
      if (result && result.ok === false) {
        state.error = failureOf(result);
        return result;
      }
      return result;
    } catch (err) {
      state.error = err && err.message ? err.message : 'The knowledge request failed.';
      return null;
    } finally {
      delete state.loading[key];
      renderStatus();
    }
  }

  // ---------------------------------------------------------------- format --

  function fmtNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '0';
    if (number >= 10000) return `${Math.round(number / 100) / 10}k`;
    return String(Math.round(number));
  }

  function fmtCount(value, one, many) {
    const number = Number(value) || 0;
    return `${fmtNumber(number)} ${number === 1 ? one : many || one}`;
  }

  function fmtMinutes(minutes) {
    const value = Math.max(0, Number(minutes) || 0);
    if (value < 1) return 'under a minute';
    if (value < 60) return `${Math.round(value)} min`;
    const hours = Math.floor(value / 60);
    const rest = Math.round(value % 60);
    return rest ? `${hours} h ${rest} min` : `${hours} h`;
  }

  function fmtMonth(month) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
    if (!match) return String(month || '');
    const date = new Date(Number(match[1]), Number(match[2]) - 1, 1);
    return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  }

  function fmtDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function fmtOrigin(origin) {
    const labels = {
      library: 'from the library',
      catalogue: 'from the catalogue',
      metadata: 'from metadata',
      extracted: 'extracted from text',
      user: 'set by you',
      citation: 'citation record',
      ai: 'AI-suggested, accepted',
      reading: 'from reading activity',
      taxonomy: 'curated subject map',
      derived: 'computed co-occurrence'
    };
    return labels[origin] || String(origin || '');
  }

  function kindLabel(kind) {
    const labels = {
      book: 'Document',
      paper: 'Catalogue paper',
      subject: 'Subject',
      concept: 'Concept',
      author: 'Author',
      collection: 'Collection',
      institution: 'Institution',
      note: 'Note',
      highlight: 'Highlight'
    };
    return labels[kind] || String(kind || '');
  }

  // -------------------------------------------------------------- lifecycle --

  function build() {
    layer = el('div', 'kb-layer');
    layer.id = 'knowledgeLayer';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-labelledby', 'kbTitle');
    layer.hidden = true;

    const head = el('header', 'kb-head');
    const lead = el('div', 'kb-head__lead');
    lead.append(el('div', 'kb-eyebrow', 'Knowledge Evolution'));
    const title = el('h1', 'kb-title', 'Your knowledge, over time');
    title.id = 'kbTitle';
    lead.append(title);
    lead.append(el('p', 'kb-sub', 'One map of the documents you keep, the subjects they mention, and how that changed.'));
    const actions = el('div', 'kb-head__actions');
    actions.append(button('Refresh', {
      icon: 'refresh',
      title: 'Rebuild the map from the library',
      onClick: () => refreshAll()
    }));
    // `closeBtn`, not `close`: a local named `close` would shadow the module's
    // close() inside every closure in this function, including the Escape
    // handler below, so both the button and Escape would call a DOM node.
    const closeBtn = button('Close', {
      icon: 'xmark',
      tone: 'primary',
      title: 'Close (Esc)',
      onClick: () => close()
    });
    actions.append(closeBtn);
    head.append(lead, actions);

    const body = el('div', 'kb-body');
    const rail = el('nav', 'kb-rail');
    rail.setAttribute('aria-label', 'Knowledge sections');
    const railItems = [
      ['map', 'Map', 'graph', 'The documents, subjects and connections you have now'],
      ['timeline', 'Timeline', 'clock', 'Move through time and see what changed'],
      ['clusters', 'Clusters', 'layers', 'Groups of research found in this library'],
      ['gaps', 'Foundations', 'alert', 'Prerequisites your collection is thin on'],
      ['pathway', 'Pathways', 'route', 'An ordered route to a target subject'],
      ['identity', 'Profile', 'user', 'What your activity shows, and how to correct it'],
      ['discover', 'Discover', 'compass', 'Papers to read next, with the reason and the source']
    ];
    for (const [id, label, iconName, hint] of railItems) {
      const item = el('button', 'kb-rail__item');
      item.type = 'button';
      item.dataset.surface = id;
      item.title = hint;
      item.append(icon(iconName), el('span', null, label));
      item.addEventListener('click', () => route(id));
      rail.append(item);
    }

    mainEl = el('main', 'kb-main');
    mainEl.id = 'knowledgeMain';
    mainEl.setAttribute('tabindex', '-1');

    inspectorEl = el('aside', 'kb-inspector');
    inspectorEl.setAttribute('aria-label', 'Inspector');

    body.append(rail, mainEl, inspectorEl);

    statusEl = el('footer', 'kb-status');
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');

    layer.append(head, body, statusEl);
    document.body.append(layer);

    layer.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    });
  }

  function open(initial = 'map') {
    if (!layer) build();
    const bridge = api();
    if (!bridge) {
      // A bridge that did not register is a build problem, not a reader problem.
      console.warn('knowledge bridge unavailable');
      return false;
    }
    lastFocus = document.activeElement;
    layer.hidden = false;
    document.body.classList.add('kb-open');
    state.open = true;
    route(initial);
    setTimeout(() => {
      const target = mainEl && mainEl.querySelector('h2, button, input');
      if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
      else if (mainEl) mainEl.focus({ preventScroll: true });
    }, 0);
    return true;
  }

  function close() {
    if (!layer) return;
    layer.hidden = true;
    document.body.classList.remove('kb-open');
    state.open = false;
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus({ preventScroll: true });
  }

  function route(surfaceId) {
    const target = surfaces[surfaceId] ? surfaceId : 'map';
    state.surface = target;
    state.selection = null;
    if (layer) {
      for (const item of layer.querySelectorAll('.kb-rail__item')) {
        const active = item.dataset.surface === target;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-current', active ? 'page' : 'false');
      }
    }
    paint();
  }

  function paint() {
    if (!layer || layer.hidden) return;
    const surface = surfaces[state.surface];
    mainEl.replaceChildren();
    if (state.error) {
      const banner = el('div', 'kb-banner');
      banner.setAttribute('role', 'alert');
      banner.append(icon('alert'), el('span', null, state.error));
      banner.append(button('Dismiss', { tone: 'quiet', onClick: () => { state.error = null; paint(); } }));
      mainEl.append(banner);
    }
    if (!surface) {
      mainEl.append(emptyState('This section did not load.', 'The knowledge module is present but this surface is missing from the build.'));
    } else {
      surface.paint(mainEl, ctx());
    }
    renderInspector();
    renderStatus();
  }

  function renderStatus() {
    if (!statusEl) return;
    statusEl.replaceChildren();
    const loading = Object.keys(state.loading);
    if (loading.length) {
      statusEl.append(el('span', 'kb-status__dot is-busy'));
      statusEl.append(el('span', null, 'Reading the library…'));
    } else if (state.notices.length) {
      statusEl.append(icon('check'));
      statusEl.append(el('span', null, state.notices[state.notices.length - 1]));
    } else if (state.status) {
      const counts = state.status.counts || {};
      statusEl.append(el('span', 'kb-status__dot'));
      statusEl.append(el('span', null, [
        fmtCount(counts.documents, 'document'),
        fmtCount(counts.subjects, 'subject'),
        fmtCount(counts.edges, 'connection')
      ].join(' · ')));
      if (state.status.snapshot) {
        statusEl.append(el('span', 'kb-status__sep', '·'));
        statusEl.append(el('span', null, `last checkpoint ${fmtDate(state.status.snapshot.asOf)}`));
      }
      if (state.status.stale) {
        statusEl.append(el('span', 'kb-status__warn', 'library changed since this map was built'));
      }
    } else {
      statusEl.append(el('span', 'kb-status__dot'));
      statusEl.append(el('span', null, 'Not loaded'));
    }
  }

  function notify(message) {
    state.notices.push(message);
    if (state.notices.length > 4) state.notices.shift();
    renderStatus();
    setTimeout(() => {
      const at = state.notices.indexOf(message);
      if (at >= 0) state.notices.splice(at, 1);
      renderStatus();
    }, 4200);
  }

  // -------------------------------------------------------------- inspector --

  function select(node) {
    state.selection = node || null;
    renderInspector();
  }

  function renderInspector() {
    if (!inspectorEl) return;
    inspectorEl.replaceChildren();
    const node = state.selection;
    if (!node) {
      inspectorEl.append(el('div', 'kb-inspector__empty'));
      inspectorEl.firstChild.append(el('div', 'kb-inspector__hint', 'Select a node to see what it is and why it is connected.'));
      return;
    }
    const head = el('div', 'kb-inspector__head');
    head.append(el('div', 'kb-kicker', kindLabel(node.kind)));
    head.append(el('h3', 'kb-inspector__title', node.label));
    if (node.sublabel) head.append(el('div', 'kb-muted', node.sublabel));
    inspectorEl.append(head);

    const closeRow = button('Clear selection', { tone: 'quiet', onClick: () => select(null) });
    closeRow.classList.add('kb-inspector__clear');
    inspectorEl.append(closeRow);

    if (node.payload) {
      const rows = [];
      const payload = node.payload;
      if (payload.authors && payload.authors.length) rows.push(['Authors', payload.authors.slice(0, 8).join(', ')]);
      if (payload.year) rows.push(['Year', String(payload.year)]);
      if (payload.venue) rows.push(['Published in', payload.venue]);
      if (payload.origin) rows.push(['Held', payload.origin === 'cloud' ? 'in the cloud' : payload.origin === 'catalogue' ? 'in the catalogue only' : 'locally']);
      if (payload.pageCount) rows.push(['Pages', String(payload.pageCount)]);
      if (payload.discipline) rows.push(['Discipline', payload.discipline]);
      if (payload.curated) rows.push(['Source of the label', 'curated subject map']);
      if (payload.taxonomy === 'extracted') rows.push(['Source of the label', 'extracted from the document text']);
      if (payload.excerpt) rows.push(['Excerpt', payload.excerpt]);
      if (rows.length) {
        const list = el('dl', 'kb-inspector__facts');
        for (const [key, value] of rows) {
          list.append(el('dt', null, key));
          list.append(el('dd', null, value));
        }
        inspectorEl.append(list);
      }
    }

    if (node.metrics) {
      const metrics = el('div', 'kb-inspector__metrics');
      const entries = [
        ['Pages read', node.metrics.distinctPages],
        ['Visits', node.metrics.pageVisits],
        ['Minutes', node.metrics.minutes ? Math.round(node.metrics.minutes) : 0],
        ['Notes', node.metrics.notes],
        ['Mentions', node.metrics.mentions],
        ['Documents', node.metrics.documents]
      ].filter(([, value]) => Number(value) > 0);
      for (const [label, value] of entries) {
        const cell = el('div', 'kb-metric');
        cell.append(el('div', 'kb-metric__value', fmtNumber(value)));
        cell.append(el('div', 'kb-metric__label', label));
        metrics.append(cell);
      }
      if (metrics.childNodes.length) inspectorEl.append(metrics);
    }

    if (node.cluster) {
      const row = el('div', 'kb-inspector__cluster');
      row.append(el('span', 'kb-swatch'));
      row.querySelector('.kb-swatch').style.background = node.cluster.color || 'var(--accent)';
      row.append(el('span', null, node.cluster.label));
      inspectorEl.append(row);
    }

    if (node.degree != null) {
      inspectorEl.append(el('p', 'kb-muted kb-inspector__degree', `${fmtCount(node.degree, 'connection')} in the current map.`));
    }
  }

  // ------------------------------------------------------------------ data --

  async function loadStatus() {
    const result = await call('status', () => api().status());
    if (result && result.ok) state.status = result;
    return result;
  }

  async function ensureStatus() {
    if (state.status) return state.status;
    return loadStatus();
  }

  async function refreshAll() {
    const result = await call('refresh', () => api().refresh({ reason: 'manual', explicit: true }));
    if (result && result.ok) {
      state.status = null;
      state.map = null;
      state.clusters = null;
      state.timeline = null;
      state.gaps = null;
      state.identity = null;
      notify(`Rebuilt: ${fmtCount(result.stats && result.stats.documents, 'document')}, ${fmtCount(result.stats && result.stats.edges, 'connection')}.`);
      await loadStatus();
    }
    paint();
    return result;
  }

  /**
   * Surface context handed to each paint function.
   *
   * It carries the shared state plus the two things every surface needs: a way
   * to call the bridge with loading bookkeeping, and a way to repaint.
   */
  function ctx() {
    return {
      state,
      api,
      call,
      paint,
      select,
      open: route,
      refresh: refreshAll,
      ensureStatus,
      notify,
      el,
      icon,
      button,
      chip,
      emptyState,
      sectionHead,
      fmt: { number: fmtNumber, count: fmtCount, minutes: fmtMinutes, month: fmtMonth, date: fmtDate, origin: fmtOrigin, kind: kindLabel }
    };
  }

  function registerSurface(id, definition) {
    if (!id || !definition || typeof definition.paint !== 'function') {
      throw new Error('A knowledge surface needs an id and a paint(main, ctx) function');
    }
    surfaces[id] = definition;
  }

  // ------------------------------------------------------------ nav button --

  function wireNav() {
    const trigger = document.getElementById('knowledgeBtn');
    if (!trigger) return;
    trigger.addEventListener('click', () => open('map'));
    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open('map');
      }
    });
  }

  window.Knowledge = {
    open,
    close,
    route,
    paint,
    registerSurface,
    ctx,
    state,
    // Exposed for tests and for the integration thread, which needs to open a
    // specific surface without simulating a click.
    surfaces,
    fmt: { number: fmtNumber, count: fmtCount, minutes: fmtMinutes, month: fmtMonth, date: fmtDate, origin: fmtOrigin }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireNav, { once: true });
  } else {
    wireNav();
  }
})();
