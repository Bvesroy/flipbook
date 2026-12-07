/* ============================================================================
   Discovery v2 — Academic workspace pane.

   Unifies arXiv (LDR), arXiv Papers (discoveryHub.papers), PubMed (LDR), and
   Semantic Scholar (LDR) into one cohesive scholarly workspace with sub-tabs,
   TLDR/abstracts, citation counts, DOI/arXiv/PMID badges, PDF queue actions,
   and in-app browser opening.
   ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.FDE = root.FDE || {};
    root.FDE.workspaces = root.FDE.workspaces || {};
    root.FDE.workspaces.createAcademicPane = api.createAcademicPane;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';

  const TABS = [
    { id: 'all', label: 'All Academic', desc: 'Combined stream from arXiv, arXiv Papers, PubMed & Semantic Scholar' },
    { id: 'arxiv', label: 'arXiv', desc: 'Preprints via arXiv Atom API' },
    { id: 'arxiv-papers', label: 'arXiv Papers', desc: 'Rich paper metadata, PDFs & categories via Discovery Hub' },
    { id: 'pubmed', label: 'PubMed', desc: 'Biomedical & life-sciences abstracts (NCBI E-utilities)' },
    { id: 'semantic-scholar', label: 'Semantic Scholar', desc: 'Papers with TLDR summaries & citation counts' }
  ];

  const SORTS = [
    { id: 'relevance', label: 'Relevance' },
    { id: 'newest', label: 'Newest' },
    { id: 'citations', label: 'Most cited' },
    { id: 'title', label: 'Title A–Z' }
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

  function extractArxivId(str) {
    const m = /(?:arxiv\.org\/(?:abs|pdf)\/|arXiv:)([a-z-]+\.[A-Z]{2}\/\d{7}|\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(String(str || ''));
    return m ? m[1] : null;
  }

  function extractDoi(str) {
    const m = /(?:doi\.org\/|doi:\s*)(10\.\d{4,9}\/[^\s—,;]+)/i.exec(String(str || ''));
    return m ? m[1].replace(/[.)]+$/, '') : null;
  }

  function extractPmid(url) {
    const m = /pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)/i.exec(String(url || ''));
    return m ? m[1] : null;
  }

  function extractCitationCount(str) {
    const m = /cited by (\d+)/i.exec(String(str || ''));
    return m ? Number(m[1]) : null;
  }

  function extractYear(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.trunc(raw);
    const m = /\b(19\d{2}|20\d{2})\b/.exec(String(raw || ''));
    return m ? Number(m[1]) : null;
  }

  function formatAuthors(authors) {
    if (!Array.isArray(authors) || !authors.length) return '';
    const list = authors.map((a) => (typeof a === 'string' ? a : (a && a.name) || '')).filter(Boolean);
    if (!list.length) return '';
    return list.length > 4 ? list.slice(0, 4).join(', ') + ' et al.' : list.join(', ');
  }

  function normalizeLdrItem(row, engineId) {
    if (!row || typeof row !== 'object') return null;
    const url = safeHttpUrl(row.url);
    const snippet = String(row.snippet || '').trim();
    const arxivId = engineId === 'arxiv' ? extractArxivId(url || snippet) : extractArxivId(snippet);
    const doi = extractDoi(url) || extractDoi(snippet);
    const pmid = engineId === 'pubmed' ? extractPmid(url) : null;
    const citationCount = extractCitationCount(snippet);
    const pdfUrl = arxivId ? ('https://arxiv.org/pdf/' + arxivId + '.pdf') : null;
    const labelMap = { arxiv: 'arXiv', pubmed: 'PubMed', 'semantic-scholar': 'Semantic Scholar' };

    return {
      id: (engineId || 'ldr') + ':' + (arxivId || doi || pmid || url || row.title || Math.random().toString(36).slice(2)),
      kind: 'paper',
      source: engineId,
      sourceLabel: labelMap[engineId] || engineId,
      title: String(row.title || url || 'Untitled paper').trim(),
      authors: [],
      year: extractYear(row.publishedAt),
      publishedAt: row.publishedAt || null,
      abstract: snippet,
      tldr: engineId === 'semantic-scholar' && snippet ? snippet.split(' — ')[0] : null,
      citationCount,
      doi,
      arxivId,
      pmid,
      pdfUrl,
      url: url || (arxivId ? 'https://arxiv.org/abs/' + arxivId : (doi ? 'https://doi.org/' + doi : '')),
      categories: [],
      raw: { arxivId, pdfUrl, landingUrl: url, doi }
    };
  }

  function normalizeHubPaper(item) {
    if (!item || typeof item !== 'object') return null;
    const arxivId = item.arxivId || extractArxivId(item.landingUrl || item.pdfUrl || item.id);
    const pdfUrl = safeHttpUrl(item.pdfUrl) || (arxivId ? ('https://arxiv.org/pdf/' + arxivId + '.pdf') : null);
    const url = safeHttpUrl(item.landingUrl || item.url) || (arxivId ? 'https://arxiv.org/abs/' + arxivId : '');
    return {
      id: item.id || ('arxiv-papers:' + (arxivId || item.title)),
      kind: 'paper',
      source: 'arxiv-papers',
      sourceLabel: 'arXiv Papers',
      title: String(item.title || 'Untitled paper').trim(),
      authors: Array.isArray(item.authors) ? item.authors : [],
      year: item.year || extractYear(item.published),
      publishedAt: item.published || null,
      abstract: String(item.abstract || item.description || '').trim(),
      tldr: item.tldr && item.tldr.text ? String(item.tldr.text) : (typeof item.tldr === 'string' ? item.tldr : null),
      citationCount: Number.isFinite(Number(item.citationCount)) ? Number(item.citationCount) : null,
      doi: item.doi || null,
      arxivId: arxivId || null,
      pmid: null,
      venue: item.venue || item.journal || null,
      pdfUrl,
      url,
      categories: Array.isArray(item.categories) ? item.categories : [],
      openAccess: Boolean(item.openAccess || pdfUrl),
      raw: item.raw || item
    };
  }

  function dedupeItems(items) {
    const seen = new Set();
    const out = [];
    for (const item of items) {
      if (!item) continue;
      const key = item.arxivId
        ? ('arxiv:' + item.arxivId.replace(/v\d+$/i, '').toLowerCase())
        : (item.doi
          ? ('doi:' + item.doi.toLowerCase())
          : (item.pmid
            ? ('pmid:' + item.pmid)
            : ('title:' + item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())));
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  }

  function sortItems(items, sortId) {
    const list = items.slice();
    if (sortId === 'newest') {
      list.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
    } else if (sortId === 'citations') {
      list.sort((a, b) => (Number(b.citationCount) || -1) - (Number(a.citationCount) || -1));
    } else if (sortId === 'title') {
      list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    }
    return list;
  }

  /**
   * Create the Academic workspace pane.
   * @param {object} opts
   */
  function createAcademicPane(opts) {
    const options = opts || {};
    const stateStore = options.state || null;
    const actions = options.actions || {};
    const bridges = options.bridges || actions.bridges || {};

    let destroyed = false;
    let searchSeq = 0;
    let lastGlobalQuery = '';
    let lastAutoSearched = '';

    const local = {
      query: '',
      tab: 'all',
      sort: 'relevance',
      loading: false,
      error: null,
      sourceErrors: [],
      tookMs: 0,
      results: null,
      expandedIds: new Set(),
      queuedIds: new Set(),
      statusNotice: ''
    };

    const el = make('section', 'fde-ws fde-academic');
    el.setAttribute('aria-label', 'Academic search workspace');

    const head = make('header', 'fde-ws__head');
    const headText = make('div', 'fde-ws__head-text');
    headText.appendChild(make('h2', 'fde-ws__title', 'Academic Research'));
    headText.appendChild(make('p', 'fde-ws__sub', 'Unified search across arXiv, arXiv Papers, PubMed, and Semantic Scholar — with TLDRs, citations, and PDF queueing.'));
    head.appendChild(headText);
    const metaLabel = make('span', 'fde-ws__meta', '');
    head.appendChild(metaLabel);
    el.appendChild(head);

    // Sub-tabs / engine chips
    const tabsBar = make('div', 'fde-academic__tabs');
    tabsBar.setAttribute('role', 'tablist');
    tabsBar.setAttribute('aria-label', 'Academic sources');
    const tabButtons = Object.create(null);
    for (const tab of TABS) {
      const btn = make('button', 'fde-academic__tab', tab.label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', tab.id === local.tab ? 'true' : 'false');
      btn.title = tab.desc;
      btn.addEventListener('click', () => {
        if (local.tab === tab.id) return;
        local.tab = tab.id;
        if (local.query.trim().length >= 2) void runSearch(local.query);
        else render();
      });
      tabButtons[tab.id] = btn;
      tabsBar.appendChild(btn);
    }
    el.appendChild(tabsBar);

    // Search form
    const form = make('form', 'fde-ws__bar fde-academic__bar');
    form.setAttribute('role', 'search');
    form.setAttribute('aria-label', 'Search academic papers');
    const input = make('input', 'fde-search__input');
    input.type = 'search';
    input.placeholder = 'Search papers, arXiv IDs, DOIs, authors, biomedical terms…';
    input.setAttribute('aria-label', 'Academic search query');

    const sortSelect = make('select', 'fde-search__sort');
    sortSelect.setAttribute('aria-label', 'Sort academic results');
    for (const s of SORTS) {
      const opt = make('option', null, s.label);
      opt.value = s.id;
      sortSelect.appendChild(opt);
    }

    const searchBtn = make('button', 'fde-search__submit', 'Search');
    searchBtn.type = 'submit';
    form.appendChild(input);
    form.appendChild(sortSelect);
    form.appendChild(searchBtn);
    el.appendChild(form);

    const statusLine = make('div', 'fde-ws__status');
    statusLine.setAttribute('role', 'status');
    statusLine.setAttribute('aria-live', 'polite');
    el.appendChild(statusLine);

    const resultsWrap = make('div', 'fde-academic__results');
    el.appendChild(resultsWrap);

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

    async function queuePdf(item) {
      if (!item || local.queuedIds.has(item.id)) return;
      const payload = {
        id: item.arxivId || item.id,
        kind: 'paper',
        title: item.title,
        arxivId: item.arxivId || null,
        pdfUrl: item.pdfUrl || null,
        landingUrl: item.url || null,
        raw: item.raw || { arxivId: item.arxivId, pdfUrl: item.pdfUrl, landingUrl: item.url }
      };

      local.statusNotice = 'Adding “' + item.title + '” to download queue…';
      render();

      let res = null;
      try {
        if (typeof actions.enqueueDownload === 'function') {
          res = await actions.enqueueDownload(payload);
        } else {
          const hub = hubBridge();
          if (hub && typeof hub.download === 'function') {
            res = await hub.download([payload]);
          } else {
            res = { ok: false, error: 'Download queue bridge is unavailable.' };
          }
        }
      } catch (err) {
        res = { ok: false, error: (err && err.message) || 'Could not queue PDF.' };
      }

      if (destroyed) return;
      if (res && res.ok === false) {
        local.statusNotice = (res.error && res.error.message) || res.error || 'Could not queue PDF.';
      } else {
        local.queuedIds.add(item.id);
        local.statusNotice = 'Added “' + item.title + '” to the Downloads queue.';
      }
      render();
    }

    async function queryLdrEngine(engine, query) {
      const ldr = ldrBridge();
      if (!ldr || typeof ldr.search !== 'function') {
        return { items: [], error: engine + ': LDR bridge unavailable' };
      }
      try {
        const res = await ldr.search({ engine, query, limit: 15 });
        if (!res || res.ok === false) {
          return { items: [], error: engine + ': ' + ((res && res.error) || 'request failed') };
        }
        const val = res.value || res.data || res;
        const rows = Array.isArray(val.results) ? val.results : [];
        if (val.degraded && !rows.length) {
          return { items: [], error: engine + ': ' + (val.reason || 'degraded') };
        }
        return { items: rows.map((r) => normalizeLdrItem(r, engine)).filter(Boolean), error: null };
      } catch (err) {
        return { items: [], error: engine + ': ' + ((err && err.message) || 'failed') };
      }
    }

    async function queryHubPapers(query) {
      const hub = hubBridge();
      if (!hub || typeof hub.papers !== 'function') {
        return { items: [], error: 'arXiv Papers: Discovery Hub bridge unavailable' };
      }
      const sortMap = { relevance: 'relevance', newest: 'newest', citations: 'citations', title: 'title' };
      try {
        const res = await hub.papers({ query, sources: ['arxiv'], sort: sortMap[local.sort] || 'relevance', limit: 20 });
        if (!res || res.ok === false) {
          return { items: [], error: 'arXiv Papers: ' + ((res && res.error) || 'request failed') };
        }
        const val = res.value || res.data || res;
        const rows = Array.isArray(val.items) ? val.items : [];
        return { items: rows.map(normalizeHubPaper).filter(Boolean), error: null };
      } catch (err) {
        return { items: [], error: 'arXiv Papers: ' + ((err && err.message) || 'failed') };
      }
    }

    async function runSearch(overrideQuery) {
      if (destroyed) return;
      const query = String(overrideQuery !== undefined ? overrideQuery : input.value).trim();
      local.query = query;
      input.value = query;

      if (query.length < 2) {
        local.error = 'Type at least two characters to search academic literature.';
        local.results = null;
        render();
        return;
      }

      if (typeof actions.setQueryText === 'function' && query !== lastGlobalQuery) {
        lastGlobalQuery = query;
        actions.setQueryText(query);
      }

      const token = ++searchSeq;
      local.loading = true;
      local.error = null;
      local.sourceErrors = [];
      local.statusNotice = '';
      render();

      const started = Date.now();
      let tasks = [];
      if (local.tab === 'all') {
        tasks = [
          queryHubPapers(query),
          queryLdrEngine('semantic-scholar', query),
          queryLdrEngine('pubmed', query),
          queryLdrEngine('arxiv', query)
        ];
      } else if (local.tab === 'arxiv-papers') {
        tasks = [queryHubPapers(query)];
      } else {
        tasks = [queryLdrEngine(local.tab, query)];
      }

      const settled = await Promise.all(tasks);
      if (destroyed || token !== searchSeq) return;

      local.loading = false;
      local.tookMs = Date.now() - started;
      lastAutoSearched = query;

      const combined = [];
      const errors = [];
      for (const leg of settled) {
        if (leg.error) errors.push(leg.error);
        if (Array.isArray(leg.items)) combined.push(...leg.items);
      }
      local.sourceErrors = errors;
      const deduped = local.tab === 'all' ? dedupeItems(combined) : combined;
      local.results = sortItems(deduped, local.sort);
      if (!local.results.length && errors.length === tasks.length) {
        local.error = errors.join(' · ');
      }
      render();
    }

    function renderPaperCard(item) {
      const card = make('article', 'fde-card fde-academic__card');
      const body = make('div', 'fde-card__body fde-academic__card-body');

      // Eyebrow: source badge + year + identifiers
      const eyebrow = make('div', 'fde-card__eyebrow');
      eyebrow.appendChild(make('span', 'fde-card__source fde-academic__source--' + item.source, item.sourceLabel));
      if (item.year) {
        eyebrow.appendChild(make('span', 'fde-card__sep', '·'));
        eyebrow.appendChild(make('span', null, String(item.year)));
      }
      if (item.venue) {
        eyebrow.appendChild(make('span', 'fde-card__sep', '·'));
        eyebrow.appendChild(make('span', null, item.venue));
      }
      body.appendChild(eyebrow);

      // Title
      const h3 = make('h3', 'fde-card__title');
      const titleBtn = make('button', 'fde-card__title-btn', item.title);
      titleBtn.type = 'button';
      if (item.url) titleBtn.addEventListener('click', () => openInBrowser(item.url));
      h3.appendChild(titleBtn);
      body.appendChild(h3);

      // Authors
      const authorStr = formatAuthors(item.authors);
      if (authorStr) body.appendChild(make('p', 'fde-card__authors', authorStr));

      // TLDR callout (when distinct from abstract)
      if (item.tldr && item.tldr !== item.abstract) {
        const tldrBox = make('p', 'fde-academic__tldr');
        tldrBox.appendChild(make('strong', null, 'TLDR: '));
        tldrBox.appendChild(document.createTextNode(item.tldr));
        body.appendChild(tldrBox);
      }

      // Abstract
      if (item.abstract) {
        const isExpanded = local.expandedIds.has(item.id);
        const abs = make('p', 'fde-card__abstract' + (isExpanded ? ' is-expanded' : ''), item.abstract);
        body.appendChild(abs);
        if (item.abstract.length > 260) {
          const toggle = make('button', 'fde-card__more', isExpanded ? 'Collapse abstract' : 'Show full abstract');
          toggle.type = 'button';
          toggle.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
          toggle.addEventListener('click', () => {
            if (local.expandedIds.has(item.id)) local.expandedIds.delete(item.id);
            else local.expandedIds.add(item.id);
            render();
          });
          body.appendChild(toggle);
        }
      }

      // Badges: citations, DOI, arXiv, PMID, categories
      const badges = make('div', 'fde-academic__badges');
      if (Number.isFinite(item.citationCount)) {
        badges.appendChild(make('span', 'fde-card__chip fde-academic__badge--cite', item.citationCount.toLocaleString('en-US') + ' citations'));
      }
      if (item.arxivId) {
        badges.appendChild(make('span', 'fde-card__chip fde-academic__badge--id', 'arXiv:' + item.arxivId));
      }
      if (item.doi) {
        badges.appendChild(make('span', 'fde-card__chip fde-academic__badge--id', 'DOI:' + item.doi));
      }
      if (item.pmid) {
        badges.appendChild(make('span', 'fde-card__chip fde-academic__badge--id', 'PMID:' + item.pmid));
      }
      for (const cat of (item.categories || []).slice(0, 4)) {
        badges.appendChild(make('span', 'fde-card__chip', cat));
      }
      if (badges.childNodes.length) body.appendChild(badges);

      // Actions
      const actionsBar = make('div', 'fde-card__actions');
      if (item.pdfUrl || item.arxivId) {
        const queued = local.queuedIds.has(item.id);
        const queueBtn = make('button', 'fde-card__action fde-card__action--primary', queued ? 'Queued for PDF' : 'Add PDF to Queue');
        queueBtn.type = 'button';
        queueBtn.disabled = queued;
        queueBtn.addEventListener('click', () => void queuePdf(item));
        actionsBar.appendChild(queueBtn);
      }
      if (item.url) {
        const openBtn = make('button', 'fde-card__action', 'Open in Browser');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => openInBrowser(item.url));
        actionsBar.appendChild(openBtn);
      }
      if (typeof actions.askAssistant === 'function') {
        const askBtn = make('button', 'fde-card__action', 'Ask Assistant');
        askBtn.type = 'button';
        askBtn.addEventListener('click', () => actions.askAssistant(item));
        actionsBar.appendChild(askBtn);
      }
      body.appendChild(actionsBar);
      card.appendChild(body);
      return card;
    }

    function render() {
      if (destroyed) return;
      if (document.activeElement !== input && input.value !== local.query) {
        input.value = local.query;
      }
      sortSelect.value = local.sort;

      for (const tab of TABS) {
        const btn = tabButtons[tab.id];
        const active = tab.id === local.tab;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      }

      if (local.results) {
        metaLabel.textContent = local.results.length + ' paper' + (local.results.length === 1 ? '' : 's')
          + (local.tookMs ? ' · ' + local.tookMs + ' ms' : '');
      } else {
        const activeTab = TABS.find((t) => t.id === local.tab);
        metaLabel.textContent = activeTab ? activeTab.label : '';
      }

      statusLine.textContent = local.loading
        ? 'Querying academic sources…'
        : (local.statusNotice || (local.sourceErrors.length && local.results && local.results.length
          ? 'Partial notes: ' + local.sourceErrors.join(' · ')
          : ''));
      statusLine.className = local.error ? 'fde-ws__status is-error' : 'fde-ws__status';

      clear(resultsWrap);
      if (local.error) {
        resultsWrap.appendChild(make('p', 'fde-ws__error', local.error));
      } else if (local.loading) {
        resultsWrap.appendChild(make('p', 'fde-ws__note', 'Searching academic repositories…'));
      } else if (Array.isArray(local.results)) {
        if (!local.results.length) {
          resultsWrap.appendChild(make('p', 'fde-ws__note', 'No academic papers matched “' + local.query + '”.'));
        } else {
          const list = make('div', 'fde-academic__list');
          for (const item of local.results) list.appendChild(renderPaperCard(item));
          resultsWrap.appendChild(list);
        }
      } else {
        resultsWrap.appendChild(make('p', 'fde-ws__note', 'Search across arXiv preprints, arXiv Papers, PubMed biomedical literature, and Semantic Scholar citation summaries from one workspace.'));
      }
    }

    input.addEventListener('input', () => { local.query = input.value; });
    sortSelect.addEventListener('change', () => {
      local.sort = sortSelect.value || 'relevance';
      if (local.tab === 'arxiv-papers' && local.query.trim().length >= 2) {
        void runSearch(local.query);
      } else if (Array.isArray(local.results)) {
        local.results = sortItems(local.results, local.sort);
        render();
      }
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void runSearch();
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
      if (snapshot.workspace === 'academic') {
        const trimmed = local.query.trim();
        if (trimmed.length >= 2 && trimmed !== lastAutoSearched && !local.loading) {
          void runSearch(trimmed);
          return;
        }
      }
      render();
    }

    update(stateStore && typeof stateStore.get === 'function' ? stateStore.get() : {});

    return {
      el,
      update,
      search: (q) => runSearch(q),
      destroy() {
        destroyed = true;
        searchSeq += 1;
      }
    };
  }

  return { createAcademicPane, TABS };
});
