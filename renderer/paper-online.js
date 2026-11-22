/* ============================================================================
   Paper library: the online sources.

   Five sources, one search. What this file must not do is pretend they are the
   same thing:

     Openverse and Wikimedia Commons  photographs of paper, CC0 or attribution
     ambientCG                        scanned PBR paper textures, CC0
     Poly Haven                       CC0 photographic textures
     Unsplash                         the Unsplash licence, which is not a
                                      Creative Commons licence and needs its own
                                      download counter to be pinged

   So each result carries the licence it arrived with, the licence is shown on the
   card and again in the preview, and a result whose licence does not permit
   commercial use and derivatives never gets an "Add" button at all. That refusal
   is made in the main process; the button is merely absent here, honestly.

   Searching is paged, cached for a short while in the client, and never fires a
   request until the reader types or picks a source.
   ========================================================================== */
(() => {
  'use strict';

  const UI = window.PaperUI;
  const state = {
    source: 'all',
    query: '',
    license: 'any',
    category: null,
    page: 1,
    results: [],
    total: null,
    loading: false,
    notice: null,
    error: null,
    hiddenByLicense: 0,
    sources: [],
    licenseFilters: [],
    keyStatus: null,
    searched: false,
    preview: null
  };

  /** A tiny per-query cache so flipping tabs does not re-ask the network. */
  const cache = new Map();
  const CACHE_MS = 90 * 1000;

  function cacheKey(request) {
    return [request.source, request.query, request.category, request.license, request.page].join('|');
  }

  function fresh(entry) {
    return entry && Date.now() - entry.at < CACHE_MS;
  }

  // ------------------------------------------------------------------ search

  async function search({ page = 1 } = {}) {
    state.page = page;
    state.error = null;
    state.notice = null;
    const request = {
      source: state.source,
      query: state.query,
      category: state.category,
      license: state.license,
      page
    };
    const key = cacheKey(request);
    const hit = cache.get(key);
    if (fresh(hit)) {
      applyEnvelope(hit.value);
      UI.renderTab();
      return;
    }
    state.loading = true;
    UI.renderTab();
    try {
      const envelope = await UI.call('search', request);
      cache.set(key, { at: Date.now(), value: envelope });
      applyEnvelope(envelope);
    } catch (err) {
      state.error = err.message;
      state.results = [];
      state.searched = true;
    } finally {
      state.loading = false;
      UI.renderTab();
    }
  }

  function applyEnvelope(envelope) {
    state.searched = true;
    if (!envelope) {
      state.results = [];
      return;
    }
    state.results = Array.isArray(envelope.results) ? envelope.results : [];
    state.total = envelope.total == null ? null : envelope.total;
    state.hiddenByLicense = Number(envelope.hiddenByLicense) || 0;
    state.notice = envelope.notice || null;
    state.error = envelope.error || null;
    // A source that needs an access key answers with a notice, not a failure.
    if (envelope.needsKey) {
      state.notice = envelope.notice || 'This source needs an access key before it can be searched.';
      state.needsKey = true;
    } else {
      state.needsKey = false;
    }
  }

  async function loadAvailability() {
    try {
      const payload = await UI.call('sources');
      state.sources = (payload && payload.sources) || [];
      state.licenseFilters = (payload && payload.licenseFilters) || [];
    } catch (_) {
      state.sources = [];
    }
    try {
      state.keyStatus = await UI.call('keyStatus');
    } catch (_) {
      state.keyStatus = null;
    }
  }

  // -------------------------------------------------------------------- view

  function render(container) {
    if (!state.sources.length && !state.loading) {
      // First paint only; a second call would be a second network round trip for
      // information that has not changed.
      void loadAvailability().then(() => {
        if (UI.state.tab === 'online') UI.renderTab();
      });
    }

    const tools = UI.el('div', 'paper-tools paper-tools--stack');
    const row = UI.el('div', 'paper-chips');
    const sources = [{ id: 'all', label: 'All sources' }].concat(state.sources.map((source) => ({ id: source.id, label: source.label })));
    for (const source of sources) {
      const chip = UI.el('button', 'paper-chip', source.label);
      chip.type = 'button';
      chip.classList.toggle('is-active', state.source === source.id);
      chip.addEventListener('click', () => {
        state.source = source.id;
        void search({ page: 1 });
      });
      row.appendChild(chip);
    }
    tools.appendChild(row);

    const searchRow = UI.el('div', 'paper-tools__right paper-search-row');
    const field = UI.searchField('Search paper textures: "linen", "paper grain", "notebook"', state.query, (value) => {
      state.query = value;
      if (value.length === 0 || value.length >= 2) void search({ page: 1 });
    });
    searchRow.appendChild(field);
    const go = UI.button('Search', {
      className: 'btn btn--primary btn--sm',
      iconName: 'search',
      onClick: () => search({ page: 1 })
    });
    searchRow.appendChild(go);
    tools.appendChild(searchRow);

    const filters = UI.el('div', 'paper-filters');
    filters.appendChild(filterSelect('Licence', [
      { id: 'any', label: 'Any licence we can use' },
      { id: 'cc0', label: 'CC0 / public domain' },
      { id: 'attribution', label: 'Attribution required' }
    ], state.license, (value) => {
      state.license = value;
      void search({ page: 1 });
    }));
    filters.appendChild(filterSelect('Kind of paper', [
      { id: '', label: 'Any' },
      { id: 'vintage', label: 'Vintage' },
      { id: 'academic', label: 'Academic' },
      { id: 'everyday', label: 'Everyday' },
      { id: 'creative', label: 'Creative' }
    ], state.category || '', (value) => {
      state.category = value || null;
      void search({ page: 1 });
    }));
    tools.appendChild(filters);
    container.appendChild(tools);

    if (state.notice) {
      const notice = UI.el('div', 'paper-notice');
      notice.appendChild(UI.icon('info', 13));
      notice.appendChild(UI.el('span', null, state.notice));
      if (state.needsKey) {
        notice.appendChild(UI.button('Add key', {
          className: 'btn btn--ghost btn--xs',
          onClick: () => UI.switchTab('sync')
        }));
      }
      container.appendChild(notice);
    }

    if (state.loading) {
      const loading = UI.el('div', 'paper-loading');
      loading.appendChild(UI.el('span', 'paper-spinner'));
      loading.appendChild(UI.el('span', null, 'Searching the sources…'));
      container.appendChild(loading);
      return;
    }

    if (state.error) {
      const errorBox = UI.el('div', 'paper-notice paper-notice--error');
      errorBox.appendChild(UI.icon('alert', 13));
      errorBox.appendChild(UI.el('span', null, state.error));
      errorBox.appendChild(UI.button('Try again', { className: 'btn btn--ghost btn--xs', onClick: () => search({ page: state.page }) }));
      container.appendChild(errorBox);
    }

    if (!state.searched) {
      container.appendChild(UI.emptyState(
        'Search five collections at once',
        'Openverse and Wikimedia Commons for photographs of paper, ambientCG and Poly Haven for scanned surfaces, Unsplash for anything else. Only results you can legally use are shown.'
      ));
      return;
    }

    if (!state.results.length && !state.error) {
      container.appendChild(UI.emptyState(
        'Nothing usable came back',
        state.hiddenByLicense
          ? `${state.hiddenByLicense} result${state.hiddenByLicense === 1 ? '' : 's'} were hidden because the licence does not allow commercial use and changes.`
          : 'Try a broader word: "paper", "texture", "cardstock", "parchment".'
      ));
      return;
    }

    const meta = UI.el('div', 'paper-results-meta');
    meta.appendChild(UI.el('span', null, `${state.results.length} result${state.results.length === 1 ? '' : 's'}${state.total ? ` of about ${state.total}` : ''}`));
    if (state.hiddenByLicense) meta.appendChild(UI.el('span', 'paper-results-meta__hint', `${state.hiddenByLicense} hidden by licence`));
    container.appendChild(meta);

    const grid = UI.el('div', 'paper-grid paper-grid--source');
    for (const item of state.results) grid.appendChild(resultCard(item));
    container.appendChild(grid);

    const pager = UI.el('div', 'paper-pager');
    pager.appendChild(UI.button('Previous', {
      className: 'btn btn--ghost btn--sm',
      onClick: () => {
        if (state.page > 1) void search({ page: state.page - 1 });
      }
    }));
    pager.appendChild(UI.el('span', 'paper-pager__label', `Page ${state.page}`));
    pager.appendChild(UI.button('More results', {
      className: 'btn btn--ghost btn--sm',
      onClick: () => search({ page: state.page + 1 })
    }));
    container.appendChild(pager);
  }

  function filterSelect(label, options, value, onChange) {
    const wrap = UI.el('label', 'paper-filter');
    wrap.appendChild(UI.el('span', 'paper-filter__label', label));
    const select = UI.el('select', 'paper-filter__select');
    for (const option of options) {
      const node = UI.el('option', null, option.label);
      node.value = option.id;
      select.appendChild(node);
    }
    select.value = value;
    select.addEventListener('change', () => onChange(select.value));
    wrap.appendChild(select);
    return wrap;
  }

  // ------------------------------------------------------------------- cards

  function resultCard(item) {
    const card = UI.el('div', 'paper-card paper-card--result');
    card.dataset.ref = item.ref || `${item.sourceId}:${item.id}`;

    const swatch = UI.el('button', 'paper-swatch paper-swatch--texture paper-card__swatch');
    swatch.type = 'button';
    const img = UI.el('img', 'paper-card__img');
    img.alt = item.title || '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.width = 160;
    img.height = 120;
    UI.lazy(img, () => {
      img.src = item.previewUrl;
      img.addEventListener('load', () => swatch.classList.add('is-loaded'), { once: true });
      img.addEventListener('error', () => swatch.classList.add('is-missing'), { once: true });
    });
    swatch.appendChild(img);
    swatch.appendChild(UI.el('span', 'paper-card__license', item.license && item.license.label ? item.license.label : 'unknown'));
    swatch.addEventListener('click', () => openPreview(item));

    card.appendChild(swatch);

    const meta = UI.el('span', 'paper-card__meta');
    meta.appendChild(UI.el('span', 'paper-card__name', item.title || 'Untitled'));
    meta.appendChild(UI.el('span', 'paper-card__kind', [item.creator, item.sourceLabel || item.source].filter(Boolean).join(' · ')));
    card.appendChild(meta);

    const actions = UI.el('div', 'paper-card__actions');
    actions.appendChild(UI.button('Preview', { className: 'btn btn--quiet btn--xs', onClick: () => openPreview(item) }));
    if (item.licenseOk === false) {
      const refused = UI.el('span', 'paper-card__refused', 'licence not usable');
      refused.title = item.refusal || 'This licence does not allow the use Flipbook needs.';
      actions.appendChild(refused);
    } else {
      actions.appendChild(UI.button('Add', {
        className: 'btn btn--primary btn--xs',
        iconName: 'plus',
        onClick: () => addToLibrary(item, actions)
      }));
    }
    card.appendChild(actions);
    return card;
  }

  // ----------------------------------------------------------------- preview

  function openPreview(item) {
    state.preview = item;
    const scrim = UI.el('div', 'paper-preview');
    scrim.setAttribute('role', 'dialog');
    scrim.setAttribute('aria-modal', 'true');
    scrim.setAttribute('aria-label', item.title || 'Preview');

    const figure = UI.el('div', 'paper-preview__figure');
    const img = UI.el('img', 'paper-preview__img');
    img.alt = item.title || '';
    img.decoding = 'async';
    img.src = item.previewUrl;
    figure.appendChild(img);
    if (item.previewUrl) {
      figure.appendChild(UI.el('span', 'paper-preview__zoom', 'Full size on the source page'));
    }
    scrim.appendChild(figure);

    const panel = UI.el('aside', 'paper-preview__panel');
    panel.appendChild(UI.el('h3', 'paper-preview__title', item.title || 'Untitled'));

    const facts = UI.el('dl', 'paper-preview__facts');
    const fact = (term, value, node) => {
      const dt = UI.el('dt', null, term);
      const dd = UI.el('dd');
      if (node) dd.appendChild(node);
      else dd.textContent = value || '—';
      facts.appendChild(dt);
      facts.appendChild(dd);
    };
    fact('Source', item.sourceLabel || item.source);
    fact('Creator', item.creator || 'Unknown');
    fact('Licence', item.license && item.license.label ? item.license.label : 'unknown',
      item.license && item.license.url
        ? UI.button(item.license.label || 'Licence', {
            className: 'btn btn--quiet btn--xs',
            onClick: () => UI.openExternal(item.license.url)
          })
        : null);
    if (item.width && item.height) fact('Pixels', `${item.width} × ${item.height}`);
    if (item.attribution) {
      const credit = UI.el('span', 'paper-preview__credit', item.attribution);
      fact('Credit line', null, credit);
    }
    panel.appendChild(facts);

    if (item.refusal || item.licenseOk === false) {
      const refused = UI.el('div', 'paper-notice paper-notice--error');
      refused.appendChild(UI.icon('alert', 13));
      refused.appendChild(UI.el('span', null, item.refusal || 'This licence does not allow commercial use and changes, so it cannot be added.'));
      panel.appendChild(refused);
    }

    const actions = UI.el('div', 'paper-preview__actions');
    if (item.pageUrl) {
      actions.appendChild(UI.button('Open source page', {
        className: 'btn btn--ghost btn--sm',
        iconName: 'external-link',
        onClick: () => UI.openExternal(item.pageUrl)
      }));
    }
    if (item.licenseOk !== false) {
      actions.appendChild(UI.button('Add to library', {
        className: 'btn btn--primary btn--sm',
        iconName: 'download',
        onClick: () => addToLibrary(item, actions)
      }));
    }
    const closeBtn = UI.button('Close', { className: 'btn btn--ghost btn--sm', onClick: () => dismiss() });
    actions.appendChild(closeBtn);
    panel.appendChild(actions);
    scrim.appendChild(panel);

    scrim.addEventListener('mousedown', (event) => {
      if (event.target === scrim) dismiss();
    });
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
      }
    };
    document.addEventListener('keydown', onKey);

    function dismiss() {
      document.removeEventListener('keydown', onKey);
      scrim.remove();
      state.preview = null;
    }

    document.body.appendChild(scrim);
  }

  // -------------------------------------------------------------------- add

  async function addToLibrary(item, host) {
    const before = host ? host.querySelectorAll('button') : [];
    for (const btn of before) btn.disabled = true;
    const label = UI.el('span', 'paper-busy', 'Downloading…');
    if (host) host.appendChild(label);
    try {
      const result = await UI.call('download', item);
      const texture = result && result.texture ? result.texture : null;
      if (result && result.deduped) {
        UI.notify(`Already in your library as "${texture ? texture.name : item.title}".`);
      } else {
        UI.notify(`Added "${texture ? texture.name : item.title}".`);
      }
      await UI.refreshOverview();
      if (texture) {
        UI.select({
          ref: texture.ref,
          name: texture.name,
          kind: 'texture',
          category: texture.category,
          attribution: texture.attribution,
          license: texture.license,
          textureUrl: texture.textureUrl,
          thumbUrl: texture.thumbUrl,
          paper: { textureUrl: texture.textureUrl }
        });
      }
      UI.setStatus(result && result.deduped ? 'That texture was already in your library.' : 'Texture added to your library.');
    } catch (err) {
      UI.notify(err.message, 'error');
      UI.setStatus(err.message, 'error');
    } finally {
      if (host) {
        for (const btn of host.querySelectorAll('button')) btn.disabled = false;
        label.remove();
      }
    }
  }

  UI.registerTab('online', render);

  window.PaperOnline = { render, search, state };
})();
