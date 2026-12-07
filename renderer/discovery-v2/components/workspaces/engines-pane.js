/* ============================================================================
   Discovery v2 — Free Search Engines + SearXNG + URL Fetcher workspace pane.

   Hosts all 10 LDR public engines grouped by category, inline SearXNG instance
   URL configuration (ldr.configGet / ldr.configSet + settings), engine search
   results with Browser/Read modal actions, and the URL Fetcher card.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.workspaces = root.FDE.workspaces || {};
    root.FDE.workspaces.createEnginesPane = api.createEnginesPane;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const ENGINE_GROUPS = [
    {
      id: 'academic',
      title: 'Academic',
      hint: 'Preprints, biomedical literature and citation graphs',
      engines: [
        { id: 'arxiv', label: 'arXiv', hint: 'Preprints in physics, maths, computer science and biology' },
        { id: 'pubmed', label: 'PubMed', hint: 'Biomedical and life-sciences abstracts' },
        { id: 'semantic-scholar', label: 'Semantic Scholar', hint: 'Papers with TLDR summaries and citation graphs' }
      ]
    },
    {
      id: 'general',
      title: 'General & Meta',
      hint: 'Encyclopedia and federated SearXNG instance',
      searxngConfig: true,
      engines: [
        { id: 'wikipedia', label: 'Wikipedia', hint: 'Encyclopedia articles, summary first' },
        { id: 'searxng', label: 'SearXNG', hint: 'Meta search across an instance you choose', needs: 'an instance URL' }
      ]
    },
    {
      id: 'technical',
      title: 'Technical',
      hint: 'Code repositories, issues and your own index',
      engines: [
        { id: 'github', label: 'GitHub', hint: 'Repositories, issues and code' },
        { id: 'elasticsearch', label: 'Elasticsearch', hint: 'An index you host yourself', needs: 'a host and an index' }
      ]
    },
    {
      id: 'archived',
      title: 'Archived Pages',
      hint: 'Snapshots of pages the live web no longer serves',
      engines: [
        { id: 'wayback', label: 'Wayback Machine', hint: 'Historical snapshots by URL, host, or keyword', takesUrl: true }
      ]
    },
    {
      id: 'news',
      title: 'News',
      hint: 'Journalism and free news archives',
      engines: [
        { id: 'guardian', label: 'The Guardian', hint: 'Guardian articles', needs: 'an API key' },
        { id: 'wikinews', label: 'Wikinews', hint: 'Free news articles' }
      ]
    }
  ];

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function safeHttpUrl(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : '';
  }

  function engineMetaOf(id) {
    for (const group of ENGINE_GROUPS) {
      const found = group.engines.find((e) => e.id === id);
      if (found) return found;
    }
    return null;
  }

  function extractSearxngUrl(cfg) {
    if (!cfg || typeof cfg !== 'object') return '';
    if (typeof cfg['engines.searxng.instanceUrl'] === 'string' && cfg['engines.searxng.instanceUrl'].trim()) {
      return cfg['engines.searxng.instanceUrl'].trim();
    }
    if (cfg.engines && cfg.engines.searxng && typeof cfg.engines.searxng.instanceUrl === 'string') {
      return cfg.engines.searxng.instanceUrl.trim();
    }
    if (typeof cfg.searxngUrl === 'string' && cfg.searxngUrl.trim()) {
      return cfg.searxngUrl.trim();
    }
    return '';
  }

  /**
   * Create the Free Search Engines + SearXNG + URL Fetcher workspace pane.
   * @param {object} opts
   */
  function createEnginesPane(opts) {
    const options = opts || {};
    const stateStore = options.state || null;
    const actions = options.actions || {};
    const bridges = options.bridges || actions.bridges || {};

    let destroyed = false;
    let searchSeq = 0;
    let lastGlobalQuery = '';
    let activeDialog = null;
    let activeDialogKeyHandler = null;

    const local = {
      query: '',
      activeEngine: 'arxiv',
      availableIds: null,
      loading: false,
      error: null,
      tookMs: 0,
      results: null,
      searxngUrl: '',
      searxngNotice: '',
      searxngSaving: false,
      fetch: {
        url: '',
        loading: false,
        title: '',
        text: '',
        chars: 0,
        error: null
      }
    };

    const el = make('section', 'fde-ws fde-engines');
    el.setAttribute('aria-label', 'Free Search Engines workspace');

    const head = make('header', 'fde-ws__head');
    const headText = make('div', 'fde-ws__head-text');
    headText.appendChild(make('h2', 'fde-ws__title', 'Free Search Engines & URL Fetcher'));
    headText.appendChild(make('p', 'fde-ws__sub', 'Ten public engines with no account required, inline SearXNG setup, and direct URL text extraction.'));
    head.appendChild(headText);
    const metaLabel = make('span', 'fde-ws__meta', '');
    head.appendChild(metaLabel);
    el.appendChild(head);

    // Query bar
    const form = make('form', 'fde-ws__bar fde-engines__bar');
    form.setAttribute('role', 'search');
    form.setAttribute('aria-label', 'Search free engines');
    const input = make('input', 'fde-search__input');
    input.type = 'search';
    input.placeholder = 'Ask the selected engine…';
    input.setAttribute('aria-label', 'Engine search query');
    const searchBtn = make('button', 'fde-search__submit', 'Search');
    searchBtn.type = 'submit';
    form.appendChild(input);
    form.appendChild(searchBtn);
    el.appendChild(form);

    // Engine groups container
    const groupsWrap = make('div', 'fde-engines__groups');
    el.appendChild(groupsWrap);

    // Results & URL Fetcher two-column or stacked body
    const workspaceGrid = make('div', 'fde-engines__body');
    const resultsSection = make('div', 'fde-engines__results');
    const fetchSection = make('aside', 'fde-engines__fetcher');
    fetchSection.setAttribute('aria-label', 'URL Fetcher');
    workspaceGrid.appendChild(resultsSection);
    workspaceGrid.appendChild(fetchSection);
    el.appendChild(workspaceGrid);

    function ldrBridge() {
      return bridges.ldr || (typeof window !== 'undefined' && window.flipbook && window.flipbook.ldr) || null;
    }

    function hubBridge() {
      return bridges.discoveryHub || (typeof window !== 'undefined' && window.flipbook && window.flipbook.discoveryHub) || null;
    }

    function openInBrowser(url) {
      const safe = safeHttpUrl(url);
      if (!safe) return;
      if (typeof actions.openInBrowser === 'function') actions.openInBrowser(safe);
      else if (typeof actions.openExternal === 'function') actions.openExternal(safe);
    }

    function closeReadDialog() {
      if (activeDialogKeyHandler && typeof document !== 'undefined') {
        document.removeEventListener('keydown', activeDialogKeyHandler, true);
        activeDialogKeyHandler = null;
      }
      if (activeDialog && activeDialog.parentNode) {
        activeDialog.parentNode.removeChild(activeDialog);
      }
      activeDialog = null;
    }

    function openReadDialog(page) {
      if (typeof document === 'undefined' || !document.body) return;
      closeReadDialog();
      const overlay = make('div', 'fde-modal-backdrop');
      const dialog = make('div', 'fde-modal');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-label', page.title || page.url || 'Page reader');

      const dHead = make('header', 'fde-modal__head');
      dHead.appendChild(make('h3', 'fde-modal__title', page.title || page.url || 'Extracted page'));
      const closeBtn = make('button', 'fde-card__action', 'Close');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', 'Close reader dialog');
      closeBtn.addEventListener('click', closeReadDialog);
      dHead.appendChild(closeBtn);
      dialog.appendChild(dHead);

      if (page.url) {
        dialog.appendChild(make('p', 'fde-modal__meta', page.url));
      }

      const dBody = make('div', 'fde-modal__body');
      dBody.appendChild(make('pre', 'fde-modal__text', page.text || 'No readable text was returned for this page.'));
      dialog.appendChild(dBody);

      const dFoot = make('footer', 'fde-modal__foot');
      if (page.url) {
        const webBtn = make('button', 'fde-card__action', 'Open in Web Browser');
        webBtn.type = 'button';
        webBtn.addEventListener('click', () => {
          closeReadDialog();
          openInBrowser(page.url);
        });
        dFoot.appendChild(webBtn);
      }
      if (typeof actions.askAssistant === 'function') {
        const askBtn = make('button', 'fde-card__action', 'Ask Assistant');
        askBtn.type = 'button';
        askBtn.addEventListener('click', () => {
          closeReadDialog();
          actions.askAssistant(page);
        });
        dFoot.appendChild(askBtn);
      }
      dialog.appendChild(dFoot);

      overlay.appendChild(dialog);
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeReadDialog();
      });

      activeDialogKeyHandler = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          closeReadDialog();
        }
      };
      document.addEventListener('keydown', activeDialogKeyHandler, true);
      document.body.appendChild(overlay);
      activeDialog = overlay;
      if (typeof closeBtn.focus === 'function') closeBtn.focus({ preventScroll: true });
    }

    async function readUrlInModal(url) {
      const safe = safeHttpUrl(url);
      if (!safe) return;
      const hub = hubBridge();
      if (!hub || typeof hub.read !== 'function') {
        openInBrowser(safe);
        return;
      }
      local.fetch.url = safe;
      await runUrlFetch(safe, true);
    }

    async function hydrateEnginesAndConfig() {
      const ldr = ldrBridge();
      if (!ldr) return;
      if (typeof ldr.engines === 'function') {
        try {
          const res = await ldr.engines();
          const list = res && res.ok !== false ? (res.value || res.data || res) : [];
          if (Array.isArray(list) && list.length && !destroyed) {
            local.availableIds = new Set(list.map((e) => e && e.id).filter(Boolean));
          }
        } catch (_) { /* keep default catalog */ }
      }
      if (typeof ldr.configGet === 'function') {
        try {
          const cfgRes = await ldr.configGet();
          const cfg = cfgRes && cfgRes.ok !== false ? (cfgRes.value || cfgRes.data || cfgRes) : {};
          const found = extractSearxngUrl(cfg);
          if (found && !local.searxngUrl && !destroyed) {
            local.searxngUrl = found;
          }
        } catch (_) { /* ignore */ }
      }
      if (!local.searxngUrl && bridges.settings && typeof bridges.settings.get === 'function') {
        try {
          const sUrl = await bridges.settings.get('ldr.searxng.url');
          if (typeof sUrl === 'string' && sUrl.trim() && !destroyed) {
            local.searxngUrl = sUrl.trim();
          }
        } catch (_) { /* ignore */ }
      }
      if (!destroyed) render();
    }

    async function saveSearxngUrl(rawUrl) {
      if (destroyed || local.searxngSaving) return;
      const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
      if (trimmed && !/^https:\/\//i.test(trimmed)) {
        local.searxngNotice = 'SearXNG instance URL must start with https://';
        render();
        return;
      }

      local.searxngSaving = true;
      local.searxngNotice = 'Saving instance URL…';
      render();

      const ldr = ldrBridge();
      let ok = true;
      let errMsg = '';
      if (ldr && typeof ldr.configSet === 'function') {
        try {
          const patch = {
            'engines.searxng.instanceUrl': trimmed,
            engines: { searxng: { instanceUrl: trimmed } }
          };
          const res = await ldr.configSet(patch);
          if (res && res.ok === false) {
            ok = false;
            errMsg = res.error || 'Could not save LDR config.';
          }
        } catch (err) {
          ok = false;
          errMsg = (err && err.message) || 'Could not save LDR config.';
        }
      }
      if (bridges.settings && typeof bridges.settings.set === 'function') {
        try {
          await bridges.settings.set('ldr.searxng.url', trimmed);
        } catch (_) { /* best-effort mirror to settings */ }
      }

      if (destroyed) return;
      local.searxngSaving = false;
      local.searxngUrl = trimmed;
      local.searxngNotice = ok
        ? (trimmed ? 'SearXNG instance saved (' + trimmed + ').' : 'SearXNG instance cleared (using default).')
        : errMsg;
      render();
    }

    async function runEngineSearch(engineId, overrideQuery) {
      if (destroyed) return;
      if (engineId) local.activeEngine = engineId;
      const targetEngine = local.activeEngine || 'arxiv';
      const query = String(overrideQuery !== undefined ? overrideQuery : input.value).trim();
      local.query = query;
      input.value = query;

      if (query.length < 2) {
        local.error = 'Type at least two characters, then run a search or pick an engine.';
        local.results = null;
        render();
        return;
      }

      if (typeof actions.setQueryText === 'function' && query !== lastGlobalQuery) {
        lastGlobalQuery = query;
        actions.setQueryText(query);
      }

      const ldr = ldrBridge();
      if (!ldr || typeof ldr.search !== 'function') {
        local.error = 'The LDR engine search bridge is unavailable in this build.';
        render();
        return;
      }

      const token = ++searchSeq;
      local.loading = true;
      local.error = null;
      local.results = null;
      render();

      const started = Date.now();
      let res = null;
      try {
        res = await ldr.search({ engine: targetEngine, query, limit: 15 });
      } catch (err) {
        res = { ok: false, error: (err && err.message) || 'Engine request failed.' };
      }

      if (destroyed || token !== searchSeq) return;
      local.loading = false;
      local.tookMs = Date.now() - started;

      if (!res || res.ok === false) {
        local.error = (res && res.error) || 'That engine did not answer.';
        local.results = null;
      } else {
        const val = res.value || res.data || res;
        local.results = Array.isArray(val.results) ? val.results : [];
        if (val.degraded && val.reason && !local.results.length) {
          local.error = String(val.reason);
        }
      }
      render();
    }

    async function runUrlFetch(overrideUrl, openModalAfter) {
      if (destroyed) return;
      const url = String(overrideUrl !== undefined ? overrideUrl : local.fetch.url).trim();
      local.fetch.url = url;
      local.fetch.error = null;
      if (!safeHttpUrl(url)) {
        local.fetch.error = 'Enter a valid http:// or https:// URL.';
        render();
        return;
      }
      const hub = hubBridge();
      if (!hub || typeof hub.read !== 'function') {
        local.fetch.error = 'URL Fetcher bridge (discoveryHub.read) is unavailable.';
        render();
        return;
      }

      local.fetch.loading = true;
      local.fetch.text = '';
      local.fetch.title = '';
      render();

      let res = null;
      try {
        res = await hub.read(url);
      } catch (err) {
        res = { ok: false, error: (err && err.message) || 'Could not fetch that URL.' };
      }

      if (destroyed) return;
      local.fetch.loading = false;
      if (!res || res.ok === false) {
        local.fetch.error = (res && res.error) || 'That page could not be read.';
        render();
        return;
      }

      const val = res.value || res.data || res;
      local.fetch.url = val.url || url;
      local.fetch.title = val.title || '';
      local.fetch.text = val.text || '';
      local.fetch.chars = val.chars || local.fetch.text.length;
      render();
      if (openModalAfter) {
        openReadDialog({
          url: local.fetch.url,
          title: local.fetch.title,
          text: local.fetch.text
        });
      }
    }

    function renderGroups() {
      clear(groupsWrap);
      for (const group of ENGINE_GROUPS) {
        const shown = group.engines.filter((eng) => {
          if (!local.availableIds || !local.availableIds.size) return true;
          return local.availableIds.has(eng.id);
        });
        if (!shown.length) continue;

        const sec = make('section', 'fde-engines__group');
        const gHead = make('div', 'fde-engines__group-head');
        gHead.appendChild(make('h3', 'fde-engines__group-title', group.title));
        gHead.appendChild(make('span', 'fde-engines__group-hint', group.hint));
        sec.appendChild(gHead);

        const chips = make('div', 'fde-engines__chips');
        for (const eng of shown) {
          const isActive = local.activeEngine === eng.id;
          const chip = make('button', 'fde-engines__chip' + (isActive ? ' is-active' : ''));
          chip.type = 'button';
          chip.setAttribute('aria-pressed', isActive ? 'true' : 'false');
          chip.title = eng.needs ? (eng.hint + ' — needs ' + eng.needs) : eng.hint;
          chip.appendChild(make('span', 'fde-engines__chip-label', eng.label));
          if (eng.needs) {
            const needText = eng.id === 'searxng' && local.searxngUrl ? 'configured' : (/key/i.test(eng.needs) ? 'key' : 'setup');
            chip.appendChild(make('span', 'fde-engines__chip-badge', needText));
          }
          chip.addEventListener('click', () => {
            local.activeEngine = eng.id;
            if (local.query.trim().length >= 2) void runEngineSearch(eng.id, local.query);
            else render();
          });
          chips.appendChild(chip);
        }
        sec.appendChild(chips);

        if (group.searxngConfig) {
          const cfgForm = make('form', 'fde-engines__searxng');
          cfgForm.setAttribute('aria-label', 'SearXNG instance configuration');
          const cfgLabel = make('label', 'fde-engines__searxng-label', 'SearXNG Instance URL');
          const cfgInput = make('input', 'fde-search__field fde-engines__searxng-input');
          cfgInput.type = 'url';
          cfgInput.placeholder = 'https://searx.be (or your self-hosted instance)';
          cfgInput.value = local.searxngUrl;
          cfgInput.setAttribute('aria-label', 'SearXNG instance URL');
          const cfgSave = make('button', 'fde-card__action', local.searxngSaving ? 'Saving…' : 'Save URL');
          cfgSave.type = 'submit';
          cfgSave.disabled = local.searxngSaving;
          cfgForm.appendChild(cfgLabel);
          cfgForm.appendChild(cfgInput);
          cfgForm.appendChild(cfgSave);
          cfgForm.addEventListener('submit', (e) => {
            e.preventDefault();
            void saveSearxngUrl(cfgInput.value);
          });
          sec.appendChild(cfgForm);
          if (local.searxngNotice) {
            sec.appendChild(make('p', 'fde-ws__note fde-engines__searxng-note', local.searxngNotice));
          }
        }

        groupsWrap.appendChild(sec);
      }
    }

    function renderResults() {
      clear(resultsSection);
      const activeMeta = engineMetaOf(local.activeEngine);
      const activeLabel = activeMeta ? activeMeta.label : local.activeEngine;
      resultsSection.appendChild(make('h3', 'fde-engines__section-title', activeLabel + ' results'));

      if (activeMeta && activeMeta.needs && !(activeMeta.id === 'searxng' && local.searxngUrl)) {
        resultsSection.appendChild(make('p', 'fde-ws__note', activeLabel + ' uses ' + activeMeta.needs + '.'));
      }

      if (local.error) {
        resultsSection.appendChild(make('p', 'fde-ws__error', local.error));
      }

      if (local.loading) {
        resultsSection.appendChild(make('p', 'fde-ws__note', 'Querying ' + activeLabel + '…'));
        return;
      }

      if (Array.isArray(local.results)) {
        if (!local.results.length && !local.error) {
          const hint = activeMeta && activeMeta.takesUrl
            ? activeLabel + ' indexes URLs, hosts, or keywords — try a domain like example.com or broader keywords.'
            : activeLabel + ' returned no results for “' + local.query + '”.';
          resultsSection.appendChild(make('p', 'fde-ws__note', hint));
          return;
        }
        if (local.results.length) {
          resultsSection.appendChild(make('p', 'fde-ws__note', local.results.length + ' results' + (local.tookMs ? ' · ' + local.tookMs + ' ms' : '')));
          const list = make('div', 'fde-engines__list');
          for (const item of local.results.slice(0, 30)) {
            const row = make('article', 'fde-card fde-engines__result');
            const body = make('div', 'fde-card__body');
            const url = safeHttpUrl(item.url);

            const h4 = make('h4', 'fde-card__title');
            const titleBtn = make('button', 'fde-card__title-btn', item.title || url || 'Untitled result');
            titleBtn.type = 'button';
            titleBtn.title = url;
            titleBtn.addEventListener('click', () => {
              if (url) openInBrowser(url);
            });
            h4.appendChild(titleBtn);
            body.appendChild(h4);

            if (item.snippet) {
              body.appendChild(make('p', 'fde-card__abstract', item.snippet));
            }

            const metaBits = [];
            if (item.source) metaBits.push(String(item.source));
            if (item.publishedAt) metaBits.push(String(item.publishedAt).slice(0, 10));
            if (url) {
              try { metaBits.push(new URL(url).host); } catch (_) { /* ignore */ }
            }
            if (metaBits.length) {
              body.appendChild(make('p', 'fde-card__meta', metaBits.join(' · ')));
            }

            if (url) {
              const bar = make('div', 'fde-card__actions');
              const openBtn = make('button', 'fde-card__action fde-card__action--primary', 'Open in Browser');
              openBtn.type = 'button';
              openBtn.addEventListener('click', () => openInBrowser(url));
              bar.appendChild(openBtn);

              const readBtn = make('button', 'fde-card__action', 'Read Page');
              readBtn.type = 'button';
              readBtn.addEventListener('click', () => void readUrlInModal(url));
              bar.appendChild(readBtn);
              body.appendChild(bar);
            }
            row.appendChild(body);
            list.appendChild(row);
          }
          resultsSection.appendChild(list);
        }
      } else if (!local.error) {
        resultsSection.appendChild(make('p', 'fde-ws__note', 'Pick any engine above and submit a query to inspect results here.'));
      }
    }

    function renderFetcher() {
      clear(fetchSection);
      fetchSection.appendChild(make('h3', 'fde-engines__section-title', 'URL Fetcher'));
      fetchSection.appendChild(make('p', 'fde-ws__note', 'Extract clean plain text from any public webpage without opening a browser view.'));

      const fForm = make('form', 'fde-engines__fetch-form');
      const fInput = make('input', 'fde-search__input');
      fInput.type = 'url';
      fInput.placeholder = 'https://example.org/article';
      fInput.value = local.fetch.url;
      fInput.setAttribute('aria-label', 'URL to fetch');
      fInput.addEventListener('input', () => { local.fetch.url = fInput.value; });

      const fBtn = make('button', 'fde-search__submit', local.fetch.loading ? 'Fetching…' : 'Fetch');
      fBtn.type = 'submit';
      fBtn.disabled = local.fetch.loading;
      fForm.appendChild(fInput);
      fForm.appendChild(fBtn);
      fForm.addEventListener('submit', (e) => {
        e.preventDefault();
        void runUrlFetch(fInput.value, false);
      });
      fetchSection.appendChild(fForm);

      if (local.fetch.error) {
        fetchSection.appendChild(make('p', 'fde-ws__error', local.fetch.error));
      }
      if (local.fetch.loading) {
        fetchSection.appendChild(make('p', 'fde-ws__note', 'Fetching page text…'));
      }
      if (local.fetch.text) {
        const card = make('article', 'fde-card fde-engines__fetch-card');
        const body = make('div', 'fde-card__body');
        if (local.fetch.title) body.appendChild(make('h4', 'fde-card__title', local.fetch.title));
        body.appendChild(make('p', 'fde-card__meta', local.fetch.url + ' · ' + Number(local.fetch.chars || local.fetch.text.length).toLocaleString('en-US') + ' chars'));
        body.appendChild(make('p', 'fde-engines__fetch-preview', local.fetch.text.slice(0, 1600)));

        const fActions = make('div', 'fde-card__actions');
        const fullBtn = make('button', 'fde-card__action fde-card__action--primary', 'Read Full Text');
        fullBtn.type = 'button';
        fullBtn.addEventListener('click', () => openReadDialog({
          url: local.fetch.url,
          title: local.fetch.title,
          text: local.fetch.text
        }));
        fActions.appendChild(fullBtn);

        const openBtn = make('button', 'fde-card__action', 'Open in Browser');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => openInBrowser(local.fetch.url));
        fActions.appendChild(openBtn);

        if (typeof actions.askAssistant === 'function') {
          const askBtn = make('button', 'fde-card__action', 'Ask Assistant');
          askBtn.type = 'button';
          askBtn.addEventListener('click', () => actions.askAssistant({
            url: local.fetch.url,
            title: local.fetch.title,
            text: local.fetch.text
          }));
          fActions.appendChild(askBtn);
        }
        body.appendChild(fActions);
        card.appendChild(body);
        fetchSection.appendChild(card);
      }
    }

    function render() {
      if (destroyed) return;
      if (document.activeElement !== input && input.value !== local.query) {
        input.value = local.query;
      }
      const activeMeta = engineMetaOf(local.activeEngine);
      metaLabel.textContent = '10 engines · active: ' + (activeMeta ? activeMeta.label : local.activeEngine);
      renderGroups();
      renderResults();
      renderFetcher();
    }

    input.addEventListener('input', () => { local.query = input.value; });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void runEngineSearch(local.activeEngine, input.value);
    });

    function update(view) {
      if (destroyed) return;
      const snapshot = view || (stateStore && typeof stateStore.get === 'function' ? stateStore.get() : {}) || {};
      const globalText = snapshot.query && typeof snapshot.query.text === 'string' ? snapshot.query.text : '';
      if (globalText !== lastGlobalQuery) {
        lastGlobalQuery = globalText;
        local.query = globalText;
        if (document.activeElement !== input) input.value = globalText;
      }
      render();
    }

    void hydrateEnginesAndConfig();
    update(stateStore && typeof stateStore.get === 'function' ? stateStore.get() : {});

    return {
      el,
      update,
      search: (engineId, query) => runEngineSearch(engineId, query),
      destroy() {
        destroyed = true;
        searchSeq += 1;
        closeReadDialog();
      }
    };
  }

  return { createEnginesPane, ENGINE_GROUPS };
});
