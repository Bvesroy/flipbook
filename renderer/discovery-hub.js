/* ============================================================================
   Discovery: the hub.

   One section, six panes, one query box. This replaces the old set of five
   read-only Discovery surfaces plus two separate sidebar sections for arXiv and
   Anna's Archive: those were three places to search two catalogues, and the
   thing missing from all of them was the ability to act on a result list.

   Layout is a rail and a pane, the same shape as the rest of the app. What is
   new:

     - Search fans one query out to both catalogues and shows each leg's own
       outcome, so a rate-limited mirror is not mistaken for an empty result;
     - every result has a checkbox, and the selection bar downloads the whole
       selection through the parallel queue (the queue's concurrency is the
       reader's setting, not a constant);
     - Browse is a real browser: an address bar, back/forward, and a hardened
       Chromium view that main owns and places under the slot this file reports;
     - Read pulls the words out of a page without rendering it, so a page can be
       quoted into the assistant or read with the window offline;
     - Ask is a conversation about the result list on screen, not about a book;
     - Downloads is the queue itself: per-item progress, a live byte rate, pause,
       retry and a concurrency control.

   The renderer never chooses a URL to fetch, a path to write or a job kind. It
   sends an address, a card identity or a query, and main resolves the rest.
   ========================================================================== */

(() => {
  const api = window.flipbook && window.flipbook.discoveryHub;
  if (!api) return;

  const PANES = [
    { id: 'search', label: 'Explore', icon: 'sparkles', hint: 'Personalized reading trail & live research' },
    { id: 'export', label: 'Export', icon: 'download', hint: 'Recent papers matched to your interests' },
    { id: 'libgen', label: 'LibGen', icon: 'book', hint: 'Direct book search & import' },
    { id: 'zlib', label: 'Z-Library', icon: 'books', hint: 'Search, preview and import books from Z-Library' },
    { id: 'browse', label: 'Browse', icon: 'compass', hint: 'The open web' },
    { id: 'engines', label: 'Free Search Engines', icon: 'flask', hint: 'Ten free sources, one query each' },
    { id: 'wiki', label: 'Wikipedia', icon: 'book', hint: 'Search any article and import it as a PDF' },
    { id: 'papers', label: 'Papers', icon: 'note', hint: 'arXiv' },
    { id: 'books', label: 'Books', icon: 'book', hint: 'Anna’s Archive' },
    { id: 'ai', label: 'Assistant', icon: 'sparkles', hint: 'Questions about this page of results' },
    { id: 'downloads', label: 'Downloads', icon: 'download', hint: 'The parallel queue' }
  ];

  /*
     Free search engines, grouped the way the sidebar and this pane present
     them. Ids are the LDR engine vocabulary (main/ldr/contracts.js ENGINES), so
     a chip here is a chip main will accept; at paint time the list is checked
     against the descriptors main reports and anything this build does not ship
     is dropped rather than offered and then refused. `needs` is the one thing
     an engine asks for; no `needs` means it works with nothing configured.
  */
  const ENGINE_GROUPS = [
    {
      id: 'academic',
      title: 'Academic',
      hint: 'Preprints, biomedical literature and citation graphs',
      engines: [
        { id: 'arxiv', label: 'arXiv', hint: 'Preprints in physics, maths, computer science and biology' },
        { id: 'pubmed', label: 'PubMed', hint: 'Biomedical and life-sciences abstracts' },
        { id: 'semantic-scholar', label: 'Semantic Scholar', hint: 'Papers with a one-sentence TLDR and a citation graph' }
      ]
    },
    {
      id: 'general',
      title: 'General',
      hint: 'An encyclopedia and a meta search',
      engines: [
        { id: 'wikipedia', label: 'Wikipedia', hint: 'Encyclopedia articles, summary first' },
        { id: 'searxng', label: 'SearXNG', hint: 'Meta search across an instance you trust', needs: 'an instance URL' }
      ]
    },
    {
      id: 'technical',
      title: 'Technical',
      hint: 'Code, issues and your own index',
      engines: [
        { id: 'github', label: 'GitHub', hint: 'Repositories, issues and code' },
        { id: 'elasticsearch', label: 'Elasticsearch', hint: 'An index you host yourself', needs: 'a host and an index' }
      ]
    },
    {
      id: 'archived',
      title: 'Archived pages',
      hint: 'What the live web no longer serves',
      urlFetch: true,
      engines: [
        { id: 'wayback', label: 'Wayback Machine', hint: 'Snapshots of a URL or host the live web no longer serves', takesUrl: true }
      ]
    },
    {
      id: 'news',
      title: 'News',
      hint: 'Reporting and Wikinews',
      engines: [
        { id: 'guardian', label: 'The Guardian', hint: 'Guardian articles', needs: 'an API key' },
        { id: 'wikinews', label: 'Wikinews', hint: 'Free news articles' }
      ]
    }
  ];

  const TRENDING_TOPICS = [];

  const POPULAR_CATEGORIES = [
    { id: 'cs', icon: '💻', title: 'Computer Science & AI', desc: 'Machine learning, systems, cryptography, vision, language models, robotics', subtopics: ['Machine Learning', 'Systems Architecture', 'Cryptography', 'Computer Vision', 'Natural Language', 'Algorithms'] },
    { id: 'phys', icon: '⚛️', title: 'Physics & Astronomy', desc: 'Quantum mechanics, condensed matter, astrophysics, high energy physics, relativity', subtopics: ['Quantum Info', 'Astrophysics', 'Condensed Matter', 'High Energy', 'General Relativity', 'Cosmology'] },
    { id: 'math', icon: '📐', title: 'Mathematics & Statistics', desc: 'Probability theory, optimization, combinatorics, algebraic topology, geometry', subtopics: ['Probability', 'Optimization', 'Combinatorics', 'Algebraic Geometry', 'Number Theory', 'Analysis'] },
    { id: 'bio', icon: '🧬', title: 'Quantitative Biology & Medicine', desc: 'Genomics, bioinformatics, computational neuroscience, molecular modeling', subtopics: ['Genomics', 'Neuroscience', 'Molecular Dynamics', 'Bioinformatics', 'Biophysics', 'Systems Biology'] },
    { id: 'eng', icon: '⚙️', title: 'Engineering & Applied Sciences', desc: 'Robotics, control systems, signal processing, materials science, nanotechnology', subtopics: ['Robotics', 'Signal Processing', 'Information Theory', 'Materials', 'Nanotechnology', 'Optics'] },
    { id: 'inter', icon: '🌐', title: 'Interdisciplinary Sciences', desc: 'Complex systems, computational social science, cognitive science, econometrics', subtopics: ['Complex Systems', 'Cognitive Science', 'Econometrics', 'Social Computing', 'Econophysics'] }
  ];

  const FEATURED_JOURNALS = [
    { id: 'j1', badge: 'Peer Reviewed', title: 'Journal of Artificial Intelligence Research (JAIR)', publisher: 'AI Access Foundation', query: 'journal:JAIR artificial intelligence', desc: 'High-impact open access journal covering all areas of AI since 1993.' },
    { id: 'j2', badge: 'High Impact', title: 'Physical Review Letters (PRL)', publisher: 'American Physical Society', query: 'Physical Review Letters quantum physics', desc: 'Premier international physics journal publishing seminal discoveries across physics.' },
    { id: 'j3', badge: 'Open Access', title: 'Nature Computational Science', publisher: 'Springer Nature', query: 'Nature Computational Science', desc: 'Multidisciplinary journal on computational methodologies in fundamental sciences.' },
    { id: 'j4', badge: 'Flagship', title: 'Communications of the ACM (CACM)', publisher: 'Association for Computing Machinery', query: 'Communications of the ACM', desc: 'Leading monthly print and online publication for the computing and IT community.' },
    { id: 'j5', badge: 'Applied Math', title: 'SIAM Review', publisher: 'Society for Industrial and Applied Mathematics', query: 'SIAM Review applied mathematics', desc: 'Survey and expository papers of significant interest in applied mathematics.' },
    { id: 'j6', badge: 'Biophysics', title: 'Annual Review of Biophysics', publisher: 'Annual Reviews', query: 'Annual Review of Biophysics', desc: 'Critical reviews of significant developments in structural and molecular biophysics.' }
  ];

  const FEATURED_COLLECTIONS = [
    { id: 'c1', count: 'Live search', title: 'Computer architecture', query: 'computer architecture RISC cache coherence superscalar', desc: 'Search current research on processors, memory systems and parallel computing.' },
    { id: 'c2', count: 'Live search', title: 'Deep learning and reasoning', query: 'deep learning attention transformer reasoning', desc: 'Search current work on neural networks, language models and reasoning.' },
    { id: 'c3', count: 'Live search', title: 'Quantum information', query: 'quantum information entanglement teleportation error correction', desc: 'Search current work on quantum states, communication and error correction.' },
    { id: 'c4', count: 'Live search', title: 'Molecular biology', query: 'CRISPR base editing genome editing molecular biology', desc: 'Search current work on genome editing and molecular biology.' }
  ];

  const RECOMMENDED_RESEARCH = [];
  const RECENT_PUBLISHED = [];

  const state = {
    ready: false,
    pane: 'search',
    subview: 'discover',
    sourceSelector: 'all',
    host: null,
    overview: null,
    query: { search: '', papers: '', books: '' },
    engines: {
      query: '',
      active: null,
      limit: 10,
      loading: false,
      results: null,
      error: null,
      tookMs: 0,
      descriptors: null,
      fetch: { url: '', loading: false, title: '', text: '', error: null, chars: 0 }
    },
    /*
       The Wikipedia pane. `preview` is the article main fetched for reading
       before import; `imported` remembers, per title, the book id the import
       returned so the row can offer "Read" instead of a second import.
    */
    wiki: {
      query: '',
      loading: false,
      results: null,
      error: null,
      tookMs: 0,
      preview: null,
      previewLoading: false,
      importing: null,
      imported: {}
    },
    sources: { search: null, papers: ['arxiv'], books: ['annas'] },
    sort: { search: 'relevance', papers: 'relevance', books: 'relevance' },
    results: { search: null, papers: null, books: null },
    legs: { search: [], papers: [], books: [] },
    loading: {},
    error: {},
    selection: new Set(),
    activeSearchId: null,
    page: { search: 1, papers: 1, books: 1 },
    hasMore: { search: false, papers: false, books: false },
    filtersOpen: false,
    historyOpen: false,
    intelligence: null,
    suggestions: [],
    searchHistory: [],
    savedSearches: [],
    savedItems: [],
    recentlyViewed: [],
    recentSearches: [],
    activityLog: [],
    explore: {
      loading: false,
      error: null,
      profile: null,
      profileKey: '',
      query: '',
      scope: 'all',
      reading: [],
      papers: [],
      articles: [],
      fetchedAt: 0,
      generation: 0
    },
    filters: {
      yearFrom: '',
      yearTo: '',
      author: '',
      domain: '',
      repository: '',
      openAccessOnly: false,
      hasPdf: false,
      publicationType: '',
      peerReviewed: false,
      language: '',
      journal: '',
      conference: '',
      license: ''
    },
    browse: { url: '', state: null, page: null, reading: false, error: null },
    ai: { conversation: [], streaming: false, text: '', error: null, mode: 'summarise', configured: null, question: '' },
    downloads: { items: [], stats: null, loading: false },
    zlib: {
      query: '',
      page: 1,
      filters: { extensions: '', languages: '', yearFrom: '', yearTo: '', order: 'popular' },
      targetFolderId: '',
      folders: [],
      foldersLoaded: false,
      results: [],
      total: 0,
      hasMore: false,
      loading: false,
      error: null,
      status: null,
      verifying: false,
      probing: false,
      probeResult: null,
      downloads: new Map(),
      detailItem: null
    },
    concurrency: 4,
    history: []
  };

  function loadStorageData() {
    try {
      const s = localStorage.getItem('flipbook.discovery.savedItems');
      if (s) state.savedItems = JSON.parse(s);
    } catch (_) {}
    try {
      const v = localStorage.getItem('flipbook.discovery.recentlyViewed');
      if (v) state.recentlyViewed = JSON.parse(v);
    } catch (_) {}
    try {
      const r = localStorage.getItem('flipbook.discovery.recentSearches');
      if (r) state.recentSearches = JSON.parse(r);
    } catch (_) {}
    try {
      const a = localStorage.getItem('flipbook.discovery.activity');
      if (a) state.activityLog = JSON.parse(a);
    } catch (_) {}
    try {
      const c = localStorage.getItem('flipbook.discovery.exploreCache');
      if (c) {
        const cached = JSON.parse(c);
        if (cached && typeof cached === 'object') Object.assign(state.explore, cached);
      }
    } catch (_) {}
  }

  function saveStorageData() {
    try {
      localStorage.setItem('flipbook.discovery.savedItems', JSON.stringify(state.savedItems || []));
      localStorage.setItem('flipbook.discovery.recentlyViewed', JSON.stringify(state.recentlyViewed || []));
      localStorage.setItem('flipbook.discovery.recentSearches', JSON.stringify(state.recentSearches || []));
      localStorage.setItem('flipbook.discovery.activity', JSON.stringify((state.activityLog || []).slice(0, 120)));
    } catch (_) {}
  }

  function saveExploreCache() {
    try {
      const { profile, profileKey, query, reading, papers, articles, fetchedAt } = state.explore;
      localStorage.setItem('flipbook.discovery.exploreCache', JSON.stringify({
        profile, profileKey, query, reading, papers, articles, fetchedAt
      }));
    } catch (_) {}
  }

  function recordActivity(kind, item = {}) {
    const value = item && typeof item === 'object' ? item : { query: item };
    const event = {
      kind,
      title: String(value.title || '').slice(0, 240),
      query: String(value.query || '').slice(0, 240),
      subject: value.subject || value.domain || null,
      category: value.category || value.primaryCategory || null,
      categories: value.categories || value.subjects || value.tags || [],
      timestamp: Date.now()
    };
    if (!event.title && !event.query && !event.subject && !event.category) return;
    state.activityLog = [event, ...(state.activityLog || [])].slice(0, 120);
    saveStorageData();
    if (kind === 'search' || kind === 'browse') scheduleExploreRefresh();
  }

  loadStorageData();

  let unsubs = [];
  let slotObserver = null;
  let resizeHandler = null;

  // ------------------------------------------------------------ primitives --

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function icon(name, className = '') {
    const span = el('span', `hub-icon ${className}`.trim());
    span.dataset.icon = name;
    if (window.Icons && typeof window.Icons.render === 'function') window.Icons.render(span, name);
    return span;
  }

  function button(label, { className = 'btn btn--ghost btn--sm', icon: iconName = null, title = null, onClick = null, disabled = false, ariaLabel = null } = {}) {
    const btn = el('button', className);
    btn.type = 'button';
    if (title) btn.title = title;
    if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
    btn.disabled = !!disabled;
    if (iconName) btn.appendChild(icon(iconName));
    if (label) btn.appendChild(el('span', null, label));
    if (onClick) btn.addEventListener('click', onClick);
    return btn;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = n / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
  }

  function formatRate(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '—';
    return `${formatBytes(n)}/s`;
  }

  function authorsLine(item) {
    const authors = Array.isArray(item.authors) ? item.authors : [];
    if (!authors.length) return '';
    const shown = authors.slice(0, 3).join(', ');
    return authors.length > 3 ? `${shown} et al.` : shown;
  }

  function sourceDisplayName(source) {
    const s = String(source || '').toLowerCase();
    const names = {
      arxiv: 'arXiv',
      annas: 'Anna’s Archive',
      libgen: 'LibGen',
      semanticscholar: 'Semantic Scholar',
      openalex: 'OpenAlex',
      crossref: 'Crossref',
      europepmc: 'Europe PMC',
      pubmed: 'PubMed',
      doaj: 'DOAJ',
      openaire: 'OpenAIRE',
      zenodo: 'Zenodo',
      hal: 'HAL',
      osf: 'OSF',
      googlebooks: 'Google Books',
      openlibrary: 'Open Library',
      archive: 'Internet Archive',
      gutenberg: 'Gutenberg',
      zlib: 'Z-Library',
      core: 'CORE',
      nasaads: 'NASA ADS',
      ieee: 'IEEE'
    };
    return names[s] || (s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Repository');
  }

  function sourceBadge(item) {
    if (Array.isArray(item.sources) && item.sources.length > 1) {
      const wrap = el('span', 'hub-badges-group');
      for (const src of item.sources.slice(0, 3)) {
        wrap.appendChild(el('span', `hub-badge hub-badge--${src}`, sourceDisplayName(src)));
      }
      if (item.sources.length > 3) {
        wrap.appendChild(el('span', 'hub-badge hub-badge--more', `+${item.sources.length - 3}`));
      }
      return wrap;
    }
    const src = item.source || (item.sources && item.sources[0]) || 'arxiv';
    return el('span', `hub-badge hub-badge--${src}`, sourceDisplayName(src));
  }

  function versionBadge(item) {
    const ver = item.primaryVersion || (item.versions && item.versions[0] && item.versions[0].version);
    if (!ver) return null;
    const cls = ver === 'published' ? 'hub-version--published' : (ver === 'preprint' ? 'hub-version--preprint' : 'hub-version--manuscript');
    const label = ver === 'published' ? 'Published' : (ver === 'preprint' ? 'Preprint' : 'Accepted');
    return el('span', `hub-version-tag ${cls}`, label);
  }

  function countActiveFilters() {
    let count = 0;
    const f = state.filters;
    if (f.yearFrom || f.yearTo) count += 1;
    if (f.author) count += 1;
    if (f.domain) count += 1;
    if (f.repository) count += 1;
    if (f.openAccessOnly) count += 1;
    if (f.hasPdf) count += 1;
    if (f.publicationType) count += 1;
    if (f.peerReviewed) count += 1;
    if (f.language) count += 1;
    if (f.journal) count += 1;
    if (f.conference) count += 1;
    if (f.license) count += 1;
    return count;
  }

  // ----------------------------------------------------------------- shell --

  function paneById(id) {
    return PANES.find((p) => p.id === id) || PANES[0];
  }

  /** Accept the suggestion payload in either shape the main service has used. */
  function suggestionList(value) {
    if (Array.isArray(value)) return value.filter((s) => typeof s === 'string' && s.trim());
    if (!value || typeof value !== 'object') return [];
    const list = value.suggestions || value.items || value.queries || value.relatedKeywords;
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim()) : [];
  }

  /** The typo hint is nested in main's intelligence payload, flat in older ones. */
  function didYouMeanOf(value) {
    if (!value || typeof value !== 'object') return null;
    return value.didYouMean || (value.typos && value.typos.didYouMean) || null;
  }

  /**
   * Give a search dropdown keyboard parity with its mouse handlers. Selection
   * stays in one place: the caller supplies the same action the mousedown uses.
   */
  function bindSuggestionKeys(input, box, select) {
    let active = -1;
    const rows = () => Array.from(box.querySelectorAll('.hub-suggestion-item'));
    function mark(index) {
      active = index;
      const all = rows();
      all.forEach((row, i) => row.classList.toggle('is-keyactive', i === active));
      if (all[active]) input.setAttribute('aria-activedescendant', all[active].id || '');
      else input.removeAttribute('aria-activedescendant');
    }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        box.style.display = 'none';
        mark(-1);
        return;
      }
      const all = rows();
      if (box.style.display === 'none' || !all.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = all.length;
        mark(e.key === 'ArrowDown' ? (active + 1) % n : (active <= 0 ? n - 1 : active - 1));
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        const value = all[active].textContent.trim();
        box.style.display = 'none';
        mark(-1);
        if (value) select(value);
      }
    });
  }

  /**
   * Several exploration cards and chips are divs/spans with a click handler.
   * Give them the keyboard contract their appearance promises without changing
   * their markup or the click logic that already works.
   */
  function enableKeyboardClicks(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const selector = '.hub-topic-card, .hub-category-card, .hub-subtopic-tag, .hub-recent-chip, .hub-history-row, .hub-history-query, .hub-engine-result__title';
    root.querySelectorAll(selector).forEach((node) => {
      if (!node || node.dataset.keyboardReady) return;
      node.dataset.keyboardReady = '1';
      if (!node.getAttribute('role')) node.setAttribute('role', 'button');
      if (!node.getAttribute('tabindex')) node.tabIndex = 0;
      node.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (typeof node.click === 'function') node.click();
        }
      });
    });
  }

  function paint(host, pane) {
    state.host = host || document.getElementById('content');
    if (pane) state.pane = normalizePane(pane);
    if (!state.host) return;
    // A repaint replaces the entire shell. Keep the reader in the control they
    // were using — otherwise searching, sorting or downloading drops focus to
    // the document body and keyboard use starts over from the top.
    const active = document.activeElement;
    const focusKey = active && active.dataset ? active.dataset.focusKey : null;
    state.host.replaceChildren(buildShell());
    if (focusKey) {
      const next = Array.from(state.host.querySelectorAll('[data-focus-key]'))
        .find((node) => node.dataset.focusKey === focusKey);
      if (next && typeof next.focus === 'function') next.focus({ preventScroll: true });
    }
    state.host.classList.add('hub');
    enableKeyboardClicks(state.host);
    if (state.pane === 'browse') {
      // Bounds are only meaningful once the slot is in the document.
      requestAnimationFrame(() => syncBrowseSlot());
    } else {
      void api.browse.hide();
    }
    if (state.pane === 'downloads') void refreshDownloads();
    if (state.pane === 'ai' && state.ai.configured === null) void refreshAssistantStatus();
  }

  function normalizePane(value) {
    const key = String(value || '').toLowerCase();
    const aliases = {
      discover: 'search',
      explore: 'search',
      journals: 'search',
      topics: 'search',
      collections: 'search',
      saved: 'search',
      history: 'search',
      queue: 'downloads',
      recent: 'search',
      research: 'papers',
      annas: 'books',
      'libgen-direct': 'libgen',
      'library-genesis': 'libgen',
      zlibrary: 'zlib',
      'z-library': 'zlib',
      web: 'browse',
      assistant: 'ai',
      free: 'engines',
      'search-engines': 'engines',
      'web-engines': 'engines'
    };
    if (['journals', 'topics', 'collections', 'saved', 'history', 'discover'].includes(key)) {
      state.subview = key;
    } else if (key === 'papers') {
      state.subview = 'papers';
    } else if (key === 'books') {
      state.subview = 'books';
    } else if (key === 'wiki') {
      state.subview = 'wiki';
    } else if (key === 'downloads') {
      state.subview = 'downloads';
    } else if (key === 'export') {
      state.subview = 'export';
    } else if (key === 'libgen') {
      state.subview = 'libgen';
    } else if (key === 'zlib' || key === 'zlibrary' || key === 'z-library') {
      state.subview = 'zlib';
    } else if (key === 'search' && !state.subview) {
      state.subview = 'discover';
    }
    const id = PANES.some((p) => p.id === key) ? key : aliases[key];
    return PANES.some((p) => p.id === id) ? id : 'search';
  }

  function openInUnifiedDiscovery(workspaceId = 'feed', query = '') {
    const ud = window.UnifiedDiscovery;
    if (ud && typeof ud.openWorkspace === 'function') {
      ud.openWorkspace(workspaceId, query || undefined);
      return true;
    }
    if (ud && typeof ud.activate === 'function') {
      const inst = ud.activate();
      if (window.Store && typeof window.Store.navigate === 'function') {
        window.Store.navigate('unified-discovery');
      }
      if (inst && inst.actions) {
        if (typeof inst.actions.setWorkspace === 'function') inst.actions.setWorkspace(workspaceId);
        if (query && typeof inst.actions.search === 'function') inst.actions.search({ text: query });
      }
      return true;
    }
    if (query) {
      state.query.search = query;
      void runSearch('search');
      return true;
    }
    return false;
  }

  function buildTopNav() {
    const nav = el('nav', 'hub-top-nav');
    nav.setAttribute('aria-label', 'Research views');
    nav.setAttribute('role', 'tablist');
    const items = [
      { id: 'discover', label: 'Explore', icon: 'sparkles' },
      { id: 'export', label: 'Research Export', icon: 'download' },
      { id: 'topics', label: 'Topic Map', icon: 'tag' },
      { id: 'journals', label: 'Journals', icon: 'books' },
      { id: 'collections', label: 'Collections', icon: 'folder' },
      { id: 'saved', label: 'Saved', icon: 'bookmark', count: state.savedItems ? state.savedItems.length : 0 },
      { id: 'history', label: 'History', icon: 'history', count: state.searchHistory ? state.searchHistory.length : 0 },
      { id: 'papers', label: 'Papers', icon: 'note' },
      { id: 'books', label: 'Books', icon: 'book' },
      { id: 'zlib', label: 'Z-Library', icon: 'books' },
      { id: 'downloads', label: 'Downloads', icon: 'download', count: state.downloads.stats ? state.downloads.stats.queued + state.downloads.stats.running : 0 }
    ];

    const buttons = [];
    for (const item of items) {
      const btn = el('button', 'hub-top-nav__item');
      btn.type = 'button';
      const isActive = item.id === 'export'
        ? state.pane === 'export'
        : item.id === 'zlib'
          ? state.pane === 'zlib'
          : state.subview === item.id;
      btn.classList.toggle('is-active', isActive);
      if (item.id === 'discover') btn.classList.add('hub-top-nav__item--explore');
      if (item.id === 'export') btn.classList.add('hub-top-nav__item--export');
      if (item.id === 'zlib') btn.classList.add('hub-top-nav__item--zlib');
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      btn.tabIndex = isActive ? 0 : -1;
      btn.dataset.focusKey = 'top-' + item.id;
      btn.appendChild(icon(item.icon));
      btn.appendChild(el('span', null, item.label));
      if (item.count > 0) {
        btn.appendChild(el('span', 'hub-top-nav__badge', String(item.count)));
      }
      btn.addEventListener('click', () => {
        state.subview = item.id;
        if (item.id === 'discover') {
          state.pane = 'search';
          state.query.search = '';
          state.results.search = null;
        } else if (item.id === 'export') {
          state.pane = 'export';
        } else if (item.id === 'papers') {
          state.pane = 'papers';
        } else if (item.id === 'books') {
          state.pane = 'books';
        } else if (item.id === 'zlib') {
          state.pane = 'zlib';
        } else if (item.id === 'downloads') {
          state.pane = 'downloads';
        } else {
          state.pane = 'search';
        }
        paint(state.host, state.pane);
        if (item.id === 'discover' || item.id === 'export') void loadExploreRecommendations();
        if (item.id === 'zlib') void loadZlibContext();
      });
      buttons.push(btn);
      nav.appendChild(btn);
    }

    nav.addEventListener('keydown', (event) => {
      const idx = buttons.indexOf(document.activeElement);
      if (idx < 0) return;
      let nextIdx = -1;
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length;
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = buttons.length - 1;
      if (nextIdx >= 0) {
        event.preventDefault();
        buttons.forEach((b, i) => { b.tabIndex = i === nextIdx ? 0 : -1; });
        buttons[nextIdx].focus({ preventScroll: true });
      }
    });
    return nav;
  }

  const EXPLORE_CACHE_MS = 20 * 60 * 1000;
  let exploreRequest = null;
  let exploreRefreshTimer = null;
  let lastExploreRefreshAt = 0;

  function responseItems(response, key = 'items') {
    if (!response || response.ok === false) {
      throw new Error((response && response.error) || 'The source did not return results.');
    }
    const value = response.value || response.data || response;
    if (Array.isArray(value)) return value;
    if (Array.isArray(value[key])) return value[key];
    if (Array.isArray(value.results)) return value.results;
    return [];
  }

  function readingBridge() {
    return window.flipbook && window.flipbook.reading ? window.flipbook.reading : null;
  }

  async function loadReadingDocuments() {
    const reading = readingBridge();
    if (!reading || typeof reading.documents !== 'function') return [];
    try {
      const documents = await reading.documents({ limit: 80, order: 'recent' });
      const rows = Array.isArray(documents)
        ? documents
        : documents && Array.isArray(documents.documents)
          ? documents.documents
          : documents && Array.isArray(documents.value) ? documents.value : [];
      return rows.filter((item) => item && (
        Number(item.sessionCount) > 0 || Number(item.totalActiveMs) > 0 || Number(item.progressPage) > 1 ||
        item.lastReadAt || (item.status && item.status !== 'unread')
      ));
    } catch (_) {
      return [];
    }
  }

  function librarySignals() {
    const books = window.Store && window.Store.state && Array.isArray(window.Store.state.books)
      ? window.Store.state.books
      : [];
    return books.filter((book) => book && (
      book.favorite || book.isFavorite || book.is_favorite || book.favourite || book.last_opened_at || book.lastOpenedAt
    )).slice(0, 100).map((book) => ({
      ...book,
      title: book.title || book.name,
      subjects: [book.subject, book.category, book.subcategory, book.genre, book.author].filter(Boolean),
      savedAt: book.favorite || book.isFavorite || book.is_favorite || book.favourite ? book.created_at || book.createdAt : null,
      lastReadAt: book.last_opened_at || book.lastOpenedAt || null
    }));
  }

  function activityForProfile(reading) {
    const library = librarySignals();
    const logSearches = (state.activityLog || []).filter((item) => item && item.kind === 'search');
    const browsing = (state.activityLog || []).filter((item) => item && item.kind === 'browse');
    const searches = [
      ...(state.searchHistory || []),
      ...(state.recentSearches || []),
      ...logSearches
    ];
    const savedBooks = library.filter((book) => book.favorite || book.isFavorite || book.is_favorite || book.favourite);
    return {
      searches,
      reading,
      saved: [...(state.savedItems || []), ...savedBooks],
      viewed: state.recentlyViewed || [],
      browsing,
      library
    };
  }

  function profileFingerprint(profile) {
    if (!profile || !Array.isArray(profile.topics)) return '';
    return `${profile.signalCount}|${profile.topics.slice(0, 8).map((topic) => `${topic.term}:${Number(topic.weight).toFixed(1)}`).join('|')}`;
  }

  function libraryFingerprint() {
    return librarySignals().map((book) => [
      book.id || book.title,
      book.favorite || book.isFavorite || book.is_favorite || book.favourite ? 'saved' : 'read',
      book.category || book.subcategory || '',
      book.last_opened_at || book.lastOpenedAt || ''
    ].join(':')).join('|');
  }

  function scheduleExploreRefresh() {
    const onExplore = state.pane === 'export' || (state.pane === 'search' && state.subview === 'discover');
    if (!onExplore || state.loading.search || state.results.search) return;
    if (exploreRefreshTimer) return;
    const wait = Math.max(1400, 60 * 1000 - (Date.now() - lastExploreRefreshAt));
    exploreRefreshTimer = setTimeout(() => {
      exploreRefreshTimer = null;
      const stillOnExplore = state.pane === 'export' || (state.pane === 'search' && state.subview === 'discover' && !state.results.search && !state.loading.search);
      if (!stillOnExplore) return;
      lastExploreRefreshAt = Date.now();
      void loadExploreRecommendations({ force: true });
    }, wait);
  }

  function articleRows(response) {
    return responseItems(response, 'results').map((row) => ({
      ...row,
      id: row.pageid || row.id || row.title,
      kind: 'article',
      source: 'wikipedia',
      abstract: row.extract || row.abstract || '',
      thumbnailUrl: row.thumbnail || row.thumbnailUrl || null,
      landingUrl: row.url || row.landingUrl || null
    }));
  }

  async function loadExploreRecommendations({ force = false } = {}) {
    if (exploreRequest && !force) return exploreRequest;
    if (state.explore.loading && exploreRequest) state.explore.generation += 1;
    const generation = state.explore.generation + 1;
    state.explore.generation = generation;
    lastExploreRefreshAt = Date.now();
    state.explore.loading = true;
    state.explore.error = null;
    if (state.host && (state.pane === 'search' || state.pane === 'export')) paint(state.host, state.pane);

    exploreRequest = (async () => {
      const reading = await loadReadingDocuments();
      if (generation !== state.explore.generation) return;
      const recommender = window.DiscoveryRecommendations;
      const profile = recommender
        ? recommender.buildProfile(activityForProfile(reading))
        : { topics: [], signalCount: 0 };
      const query = recommender ? recommender.queryFromProfile(profile, 4) : '';
      const profileKey = profileFingerprint(profile);
      const cachedProfileKey = state.explore.profileKey;
      state.explore.profile = profile;
      state.explore.profileKey = profileKey;
      state.explore.query = query;
      state.explore.reading = reading;

      const stillFresh = Date.now() - Number(state.explore.fetchedAt || 0) < EXPLORE_CACHE_MS;
      if (!force && stillFresh && profileKey === cachedProfileKey && (state.explore.papers.length || state.explore.articles.length)) {
        state.explore.loading = false;
        if (state.host && (state.pane === 'search' || state.pane === 'export')) paint(state.host, state.pane);
        return;
      }

      const paperQuery = query || 'computer science';
      const articleQuery = query || 'science and technology';
      const paperRequest = api.papers({ query: paperQuery, page: 1, limit: 18, sort: 'newest', sources: ['arxiv'] });
      const wiki = wikiBridge();
      const articleRequest = wiki
        ? wiki.search({ query: articleQuery, limit: 12 })
        : Promise.reject(new Error('Wikipedia is not available in this build.'));
      const [paperResult, articleResult] = await Promise.allSettled([paperRequest, articleRequest]);
      if (generation !== state.explore.generation) return;

      const errors = [];
      let receivedResults = false;
      if (paperResult.status === 'fulfilled') {
        try {
          const papers = responseItems(paperResult.value);
          state.explore.papers = recommender
            ? recommender.rankItems(papers, profile, { mode: 'interest' })
            : papers;
          receivedResults = true;
        } catch (error) {
          errors.push(error.message);
        }
      } else {
        errors.push(paperResult.reason && paperResult.reason.message || 'arXiv could not be reached.');
      }
      if (articleResult.status === 'fulfilled') {
        try {
          const articles = articleRows(articleResult.value);
          state.explore.articles = recommender && profile.signalCount
            ? recommender.rankItems(articles, profile, { mode: 'interest' })
            : articles;
          receivedResults = true;
        } catch (error) {
          errors.push(error.message);
        }
      } else {
        errors.push(articleResult.reason && articleResult.reason.message || 'Wikipedia could not be reached.');
      }
      if (receivedResults) state.explore.fetchedAt = Date.now();
      state.explore.error = errors.length ? errors.join(' ') : null;
      state.explore.loading = false;
      if (receivedResults) saveExploreCache();
      if (state.host && (state.pane === 'search' || state.pane === 'export')) paint(state.host, state.pane);
    })().catch((error) => {
      if (generation !== state.explore.generation) return;
      state.explore.error = error && error.message || 'Recommendations could not be refreshed.';
      state.explore.loading = false;
      if (state.host && (state.pane === 'search' || state.pane === 'export')) paint(state.host, state.pane);
    }).finally(() => {
      if (generation === state.explore.generation) exploreRequest = null;
    });
    return exploreRequest;
  }

  function safeThumbnail(item) {
    const raw = item && (item.thumbnailUrl || item.thumbnail || item.coverUrl);
    if (!raw) return null;
    try {
      const url = new URL(String(raw), window.location.href);
      const host = url.hostname.toLowerCase();
      const wikiImage = url.protocol === 'https:' && (host === 'upload.wikimedia.org' || host.endsWith('.wikimedia.org'));
      const arxivImage = url.protocol === 'https:' && (host === 'arxiv.org' || host.endsWith('.arxiv.org') || host === 'ar5iv.org' || host.endsWith('.ar5iv.org'));
      const localImage = url.protocol === 'flipbook-thumb:' || url.protocol === 'flipbook-paper:';
      return wikiImage || arxivImage || localImage ? url.href : null;
    } catch (_) {
      return null;
    }
  }

  function publishedLabel(item) {
    const value = item && (item.published || item.publicationDate || item.year);
    if (!value) return 'Publication date unavailable';
    if (typeof value === 'number' && value >= 1900 && value <= new Date().getFullYear() + 1) return `Published ${value}`;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : `Published ${date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
  }

  function paperCategories(item) {
    const values = [item.categories, item.subjects, item.domains, item.domain, item.category, item.subcategory, item.primaryCategory, item.keywords]
      .flatMap((value) => Array.isArray(value) ? value : value ? [value] : [])
      .map((value) => typeof value === 'string' ? value : value && (value.name || value.title || value.category))
      .filter(Boolean);
    return Array.from(new Set(values.map((value) => String(value).replace(/^Category:/i, '').trim()).filter(Boolean))).slice(0, 4);
  }

  function paperTimestamp(item) {
    const value = item && (item.published || item.publicationDate || item.year);
    if (typeof value === 'number' && value >= 1900 && value <= new Date().getFullYear() + 1) return Date.parse(`${value}-01-01`);
    const parsed = Date.parse(String(value || ''));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function paperIsNew(item) {
    const published = paperTimestamp(item);
    return published > 0 && published <= Date.now() && Date.now() - published <= 30 * 24 * 60 * 60 * 1000;
  }

  const DISCIPLINE_ICONS = {
    cs: 'cpu',
    phys: 'atom',
    math: 'math',
    bio: 'brain',
    eng: 'layers',
    inter: 'orbit'
  };

  function appendCategoryTags(parent, item) {
    const categories = paperCategories(item);
    if (!categories.length) return;
    const tags = el('span', 'hub-explore-card__categories');
    for (const category of categories) tags.appendChild(el('span', 'hub-explore-card__category', category));
    parent.appendChild(tags);
  }

  function itemYearLabel(item) {
    if (!item) return '';
    if (item.year) return String(item.year);
    if (item.published) {
      const y = new Date(item.published).getFullYear();
      if (Number.isFinite(y) && y > 1900) return String(y);
    }
    return '';
  }

  function readingProgressInfo(item) {
    const page = Number(item.progressPage || item.currentPage) || 0;
    const pages = Number(item.pageCount || item.page_count) || 0;
    const rawPercent = Number(item.progressPercent || item.progress_percent || item.progress) || 0;
    let pct = rawPercent > 0 ? Math.round(rawPercent <= 1 ? rawPercent * 100 : rawPercent) : 0;
    if (!pct && page > 0 && pages > 0) pct = Math.min(100, Math.round((page / pages) * 100));
    pct = Math.max(0, Math.min(100, pct));
    const label = page && pages
      ? `Page ${page} of ${pages}${pct ? ` (${pct}%)` : ''}`
      : (pct > 0 ? `${pct}% read` : 'Continue reading');
    return { pct, label };
  }

  function openExplorePreviewModal(item, kind = 'paper') {
    if (!item) return;
    const existing = document.getElementById('hubExplorePreviewModal');
    if (existing) existing.remove();
    const previousFocus = document.activeElement;

    const backdrop = el('div', 'hub-explore-modal-backdrop');
    backdrop.id = 'hubExplorePreviewModal';

    const dialog = el('div', 'hub-sheet hub-explore-modal');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', item.title || 'Discovery preview');

    const closeModal = () => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeModal();
      }
    };
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    const head = el('header', 'hub-sheet__head hub-explore-modal__head');
    const headMeta = el('div', 'hub-explore-modal__eyebrow');
    const sourceLabel = kind === 'article' ? 'Wikipedia Reference' : sourceDisplayName(item.source || 'arxiv');
    headMeta.appendChild(el('span', 'hub-explore-card__badge', sourceLabel));
    if (kind === 'paper' && paperIsNew(item)) {
      headMeta.appendChild(el('span', 'hub-explore-card__badge hub-explore-card__badge--new', 'New'));
    }
    const yr = itemYearLabel(item);
    if (yr) headMeta.appendChild(el('span', 'hub-explore-modal__year', yr));
    head.appendChild(headMeta);
    head.appendChild(button(null, {
      className: 'iconbtn iconbtn--sm',
      icon: 'xmark',
      ariaLabel: 'Close preview',
      onClick: closeModal
    }));
    dialog.appendChild(head);

    const body = el('div', 'hub-sheet__body hub-explore-modal__body');
    const imageURL = safeThumbnail(item);
    if (imageURL) {
      const fig = el('div', 'hub-explore-modal__figure');
      const img = el('img', 'hub-explore-modal__img');
      img.src = imageURL;
      img.alt = `Illustration for ${item.title || 'discovery item'}`;
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => fig.remove(), { once: true });
      fig.appendChild(img);
      body.appendChild(fig);
    }

    body.appendChild(el('h2', 'hub-explore-modal__title', item.title || 'Untitled work'));

    const metaBits = kind === 'article'
      ? [wikiWords(item), item.lang ? `${item.lang}.wikipedia.org` : 'en.wikipedia.org']
      : [authorsLine(item), item.venue || item.journalOrConference || item.publisher, publishedLabel(item)];
    const metaText = metaBits.filter(Boolean).join(' · ');
    if (metaText) body.appendChild(el('p', 'hub-explore-modal__meta', metaText));

    const idBits = [];
    if (item.arxivId) idBits.push(`arXiv:${item.arxivId}`);
    if (item.doi) idBits.push(`DOI:${item.doi}`);
    if (idBits.length) body.appendChild(el('p', 'hub-explore-modal__ids', idBits.join(' · ')));

    appendCategoryTags(body, item);

    if (item.recommendationReason) {
      const reason = el('p', 'hub-explore-modal__reason');
      reason.appendChild(icon('sparkles'));
      reason.appendChild(el('span', null, item.recommendationReason));
      body.appendChild(reason);
    }

    const contentEl = el('div', 'hub-explore-modal__content');
    if (kind === 'article') {
      const leadText = item.extract || item.abstract || '';
      if (leadText) contentEl.appendChild(el('p', 'hub-explore-modal__abstract', leadText));
      const fullPreview = el('div', 'hub-explore-modal__wiki-live');
      const statusNote = el('p', 'hub-explore-modal__loading', 'Fetching full Wikipedia summary…');
      fullPreview.appendChild(statusNote);
      contentEl.appendChild(fullPreview);
      body.appendChild(contentEl);

      const wiki = wikiBridge();
      if (wiki && typeof wiki.article === 'function') {
        void wiki.article({ title: item.title }).then((res) => {
          if (!backdrop.isConnected) return;
          fullPreview.replaceChildren();
          if (res && res.ok === true && res.article) {
            if (res.article.preview) {
              fullPreview.appendChild(el('p', 'hub-explore-modal__wiki-text', res.article.preview));
            }
            if (res.article.textLength) {
              fullPreview.appendChild(el('p', 'hub-explore-modal__wiki-note', `Full article length: ${res.article.textLength.toLocaleString('en-US')} characters. Importing renders the complete article as a PDF in your library.`));
            }
          } else {
            fullPreview.appendChild(el('p', 'hub-explore-modal__wiki-note', (res && res.error) || 'Showing encyclopedia excerpt.'));
          }
        }).catch(() => {
          if (!backdrop.isConnected) return;
          fullPreview.replaceChildren();
          fullPreview.appendChild(el('p', 'hub-explore-modal__wiki-note', 'Showing offline encyclopedia excerpt.'));
        });
      } else {
        fullPreview.replaceChildren();
      }
    } else {
      contentEl.appendChild(el('p', 'hub-explore-modal__abstract', item.abstract || 'No abstract was provided by the source repository.'));
      body.appendChild(contentEl);
    }
    dialog.appendChild(body);

    const foot = el('div', 'hub-sheet__foot hub-explore-modal__foot');
    if (kind === 'article') {
      const importedId = state.wiki.imported[item.title];
      foot.appendChild(importedId
        ? button('Read in Library', {
          className: 'btn btn--primary btn--sm',
          icon: 'book',
          onClick: () => {
            closeModal();
            openBookRow(importedId);
          }
        })
        : button('Import PDF', {
          className: 'btn btn--primary btn--sm',
          icon: 'download',
          disabled: !!state.wiki.importing,
          onClick: () => {
            state.wiki.query = item.title;
            state.wiki.results = [item];
            closeModal();
            void importWikiArticle(item);
          }
        }));
      if (item.url || item.landingUrl) {
        foot.appendChild(button('Open on Wikipedia', {
          className: 'btn btn--ghost btn--sm',
          icon: 'link',
          onClick: () => {
            closeModal();
            openUrlInHub(item.url || item.landingUrl);
          }
        }));
      }
      foot.appendChild(button('Open in Unified Discovery', {
        className: 'btn btn--ghost btn--sm',
        icon: 'compass',
        onClick: () => {
          closeModal();
          openInUnifiedDiscovery('wikipedia', item.title);
        }
      }));
    } else {
      const canDownload = Boolean(item.pdfUrl || (item.pdfLocations && item.pdfLocations.length) || item.arxivId || item.doi || item.md5);
      foot.appendChild(button('Add to Flipbook', {
        className: 'btn btn--primary btn--sm',
        icon: 'download',
        disabled: !canDownload,
        onClick: () => {
          closeModal();
          void enqueue([item]);
        }
      }));
      let saved = isItemSaved(item.id);
      const saveBtn = button(saved ? 'Saved' : 'Save', {
        className: `btn btn--ghost btn--sm ${saved ? 'is-saved' : ''}`,
        icon: 'bookmark',
        onClick: () => {
          toggleSaveItem(item);
          saved = isItemSaved(item.id);
          const lbl = saveBtn.querySelector('span:last-child');
          if (lbl) lbl.textContent = saved ? 'Saved' : 'Save';
          saveBtn.classList.toggle('is-saved', saved);
        }
      });
      foot.appendChild(saveBtn);
      foot.appendChild(button('Copy BibTeX', {
        className: 'btn btn--ghost btn--sm',
        icon: 'copy',
        onClick: () => copyCitation(item)
      }));
      const sourceUrl = item.landingUrl || item.externalUrl || item.url || item.pdfUrl;
      if (sourceUrl) {
        foot.appendChild(button('Open Source', {
          className: 'btn btn--ghost btn--sm',
          icon: 'link',
          onClick: () => {
            closeModal();
            openUrlInHub(sourceUrl);
          }
        }));
      }
      foot.appendChild(button('Open in Unified Discovery', {
        className: 'btn btn--ghost btn--sm',
        icon: 'compass',
        onClick: () => {
          closeModal();
          openInUnifiedDiscovery('feed', item.title);
        }
      }));
    }
    dialog.appendChild(foot);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey, true);
    const closeBtn = dialog.querySelector('.iconbtn');
    if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus({ preventScroll: true });
  }

  function buildExploreCover(item, kind) {
    const imageURL = safeThumbnail(item);
    if (imageURL) {
      const image = el('img', 'hub-explore-card__image');
      image.src = imageURL;
      image.alt = `Illustration for ${item.title}`;
      image.loading = 'lazy';
      image.decoding = 'async';
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('error', () => {
        const fallback = el('span', 'hub-explore-card__cover');
        fallback.setAttribute('aria-hidden', 'true');
        fallback.appendChild(icon(kind === 'article' ? 'bookopen' : kind === 'reading' ? 'book' : 'note'));
        image.replaceWith(fallback);
      }, { once: true });
      return image;
    }
    const cover = el('span', 'hub-explore-card__cover');
    cover.setAttribute('aria-hidden', 'true');
    cover.appendChild(icon(kind === 'article' ? 'bookopen' : kind === 'reading' ? 'book' : 'note'));
    const yearText = itemYearLabel(item);
    if (yearText) cover.appendChild(el('span', 'hub-explore-card__year', yearText));
    return cover;
  }

  function exploreCard(item, kind, options = {}) {
    const card = el('article', `hub-explore-card hub-explore-card--${kind}`);
    const open = el('button', 'hub-explore-card__open');
    open.type = 'button';
    open.appendChild(buildExploreCover(item, kind));

    const body = el('span', 'hub-explore-card__body');
    const eyebrow = kind === 'article' ? 'Wikipedia' : kind === 'reading' ? 'In your library' : sourceDisplayName(item.source || 'arxiv');
    const source = el('span', 'hub-explore-card__source');
    source.appendChild(el('span', null, eyebrow));
    if (kind === 'paper' && paperIsNew(item)) source.appendChild(el('span', 'hub-explore-card__badge hub-explore-card__badge--new', 'New'));
    if (kind === 'paper' && item.recommendationOverlap > 0.18) source.appendChild(el('span', 'hub-explore-card__badge', 'Recommended'));
    body.appendChild(source);
    body.appendChild(el('span', 'hub-explore-card__title', item.title || 'Untitled work'));

    if (kind === 'reading') {
      const progress = readingProgressInfo(item);
      body.appendChild(el('span', 'hub-explore-card__meta', [item.author, progress.label].filter(Boolean).join(' · ')));
      const bar = el('span', 'hub-explore-card__progress');
      bar.setAttribute('aria-hidden', 'true');
      const fill = el('span', 'hub-explore-card__progress-fill');
      fill.style.width = `${Math.max(progress.pct, 6)}%`;
      bar.appendChild(fill);
      body.appendChild(bar);
    } else if (kind === 'article') {
      body.appendChild(el('span', 'hub-explore-card__meta', [wikiWords(item), item.lang ? `${item.lang}.wikipedia.org` : null].filter(Boolean).join(' · ') || 'Encyclopedia article'));
      appendCategoryTags(body, item);
      if (item.extract || item.abstract) body.appendChild(el('span', 'hub-explore-card__abstract', item.extract || item.abstract));
    } else {
      const meta = [authorsLine(item), item.venue || item.journalOrConference || item.publisher, publishedLabel(item)]
        .filter(Boolean)
        .join(' · ');
      body.appendChild(el('span', 'hub-explore-card__meta', meta));
      appendCategoryTags(body, item);
      if (item.abstract) body.appendChild(el('span', 'hub-explore-card__abstract', item.abstract));
    }
    if (item.recommendationReason && options.showReason) {
      body.appendChild(el('span', 'hub-explore-card__reason', item.recommendationReason));
    }
    open.appendChild(body);
    open.setAttribute('aria-label', `Preview ${item.title || 'discovery result'}`);
    open.addEventListener('click', () => {
      if (kind === 'reading') {
        openBookRow(item.bookId || item.id);
      } else {
        recordActivity('browse', { title: item.title, categories: item.categories || [] });
        openExplorePreviewModal(item, kind);
      }
    });
    card.appendChild(open);

    const actions = el('div', 'hub-explore-card__actions');
    if (kind === 'article') {
      const importedId = state.wiki.imported[item.title];
      actions.appendChild(importedId
        ? button('Read', {
          className: 'btn btn--primary btn--xs',
          icon: 'book',
          onClick: () => openBookRow(importedId)
        })
        : button('Import', {
          className: 'btn btn--primary btn--xs',
          icon: 'download',
          title: 'Render this Wikipedia article as a PDF in your library',
          disabled: !!state.wiki.importing,
          onClick: () => {
            state.wiki.query = item.title;
            state.wiki.results = [item];
            void importWikiArticle(item);
          }
        }));
      actions.appendChild(button('Preview', {
        className: 'btn btn--ghost btn--xs',
        icon: 'expand',
        title: 'Quick preview inside Explore',
        onClick: () => openExplorePreviewModal(item, 'article')
      }));
      if (item.url) actions.appendChild(button('Open', {
        className: 'btn btn--ghost btn--xs',
        title: 'Open source in browser view',
        onClick: () => openUrlInHub(item.url)
      }));
    } else if (kind === 'reading') {
      actions.appendChild(button('Continue reading', {
        className: 'btn btn--primary btn--xs',
        icon: 'book',
        onClick: () => openBookRow(item.bookId || item.id)
      }));
    } else {
      const canDownload = Boolean(item.pdfUrl || (item.pdfLocations && item.pdfLocations.length) || item.arxivId || item.doi || item.md5);
      actions.appendChild(button(options.importLabel || 'Add to Flipbook', {
        className: 'btn btn--primary btn--xs',
        icon: 'download',
        title: canDownload ? 'Download the available paper into your library' : 'No downloadable file is available for this paper',
        disabled: !canDownload,
        onClick: () => void enqueue([item])
      }));
      actions.appendChild(button('Preview', {
        className: 'btn btn--ghost btn--xs',
        icon: 'expand',
        title: 'Read full abstract and details',
        onClick: () => openExplorePreviewModal(item, 'paper')
      }));
      actions.appendChild(button(isItemSaved(item.id) ? 'Saved' : 'Save', {
        className: `btn btn--ghost btn--xs hub-card__star ${isItemSaved(item.id) ? 'is-saved' : ''}`,
        icon: 'bookmark',
        title: isItemSaved(item.id) ? 'Remove from saved items' : 'Save this paper for later',
        onClick: () => toggleSaveItem(item)
      }));
    }
    if (actions.childElementCount) card.appendChild(actions);
    return card;
  }

  function buildSpotlightCard(item, kind, hasProfile) {
    if (!item) return null;
    const card = el('article', 'hub-explore-spotlight');

    const media = el('div', 'hub-explore-spotlight__media');
    const imageURL = safeThumbnail(item);
    if (imageURL) {
      const img = el('img', 'hub-explore-spotlight__img');
      img.src = imageURL;
      img.alt = `Illustration for ${item.title}`;
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => {
        img.replaceWith(buildSpotlightPlate(item, kind));
      }, { once: true });
      media.appendChild(img);
    } else {
      media.appendChild(buildSpotlightPlate(item, kind));
    }
    card.appendChild(media);

    const body = el('div', 'hub-explore-spotlight__body');
    const eyebrow = el('div', 'hub-explore-spotlight__eyebrow');
    eyebrow.appendChild(el('span', 'hub-explore-spotlight__tag', 'Spotlight Pick'));
    eyebrow.appendChild(el('span', 'hub-explore-card__badge', kind === 'article' ? 'Wikipedia' : sourceDisplayName(item.source || 'arxiv')));
    if (kind === 'paper' && paperIsNew(item)) {
      eyebrow.appendChild(el('span', 'hub-explore-card__badge hub-explore-card__badge--new', 'New'));
    }
    if (hasProfile && item.recommendationOverlap > 0.18) {
      eyebrow.appendChild(el('span', 'hub-explore-card__badge', 'Top Match'));
    }
    body.appendChild(eyebrow);

    const titleBtn = el('button', 'hub-explore-spotlight__title-btn');
    titleBtn.type = 'button';
    titleBtn.appendChild(el('h3', 'hub-explore-spotlight__title', item.title || 'Untitled work'));
    titleBtn.addEventListener('click', () => {
      recordActivity('browse', { title: item.title, categories: item.categories || [] });
      openExplorePreviewModal(item, kind);
    });
    body.appendChild(titleBtn);

    const meta = kind === 'article'
      ? [wikiWords(item), item.lang ? `${item.lang}.wikipedia.org` : null].filter(Boolean).join(' · ')
      : [authorsLine(item), item.venue || item.journalOrConference || item.publisher, publishedLabel(item)].filter(Boolean).join(' · ');
    if (meta) body.appendChild(el('p', 'hub-explore-spotlight__meta', meta));

    appendCategoryTags(body, item);

    const abstractText = item.abstract || item.extract || '';
    if (abstractText) body.appendChild(el('p', 'hub-explore-spotlight__abstract', abstractText));

    if (hasProfile && item.recommendationReason) {
      const reason = el('p', 'hub-explore-spotlight__reason');
      reason.appendChild(icon('sparkles'));
      reason.appendChild(el('span', null, item.recommendationReason));
      body.appendChild(reason);
    }

    const actions = el('div', 'hub-explore-spotlight__actions');
    actions.appendChild(button('Quick Preview', {
      className: 'btn btn--primary btn--sm',
      icon: 'expand',
      onClick: () => {
        recordActivity('browse', { title: item.title, categories: item.categories || [] });
        openExplorePreviewModal(item, kind);
      }
    }));
    if (kind === 'article') {
      const importedId = state.wiki.imported[item.title];
      actions.appendChild(importedId
        ? button('Read', {
          className: 'btn btn--ghost btn--sm',
          icon: 'book',
          onClick: () => openBookRow(importedId)
        })
        : button('Import PDF', {
          className: 'btn btn--ghost btn--sm',
          icon: 'download',
          disabled: !!state.wiki.importing,
          onClick: () => void importWikiArticle(item)
        }));
    } else {
      const canDownload = Boolean(item.pdfUrl || (item.pdfLocations && item.pdfLocations.length) || item.arxivId || item.doi || item.md5);
      actions.appendChild(button('Add to Flipbook', {
        className: 'btn btn--ghost btn--sm',
        icon: 'download',
        disabled: !canDownload,
        onClick: () => void enqueue([item])
      }));
      actions.appendChild(button(isItemSaved(item.id) ? 'Saved' : 'Save', {
        className: `btn btn--ghost btn--sm hub-card__star ${isItemSaved(item.id) ? 'is-saved' : ''}`,
        icon: 'bookmark',
        onClick: () => toggleSaveItem(item)
      }));
    }
    actions.appendChild(button('Open in Unified Discovery', {
      className: 'btn btn--ghost btn--sm',
      icon: 'compass',
      onClick: () => openInUnifiedDiscovery(kind === 'article' ? 'wikipedia' : 'feed', item.title)
    }));
    body.appendChild(actions);
    card.appendChild(body);
    return card;
  }

  function buildSpotlightPlate(item, kind) {
    const plate = el('div', 'hub-explore-spotlight__plate');
    plate.setAttribute('aria-hidden', 'true');
    const yr = itemYearLabel(item) || (kind === 'article' ? 'WIKI' : 'ARXIV');
    plate.appendChild(el('span', 'hub-explore-spotlight__plate-kicker', kind === 'article' ? 'ENCYCLOPEDIA' : 'PREPRINT'));
    plate.appendChild(el('span', 'hub-explore-spotlight__plate-glyph', String(item.title || 'R').trim().slice(0, 1).toUpperCase()));
    plate.appendChild(el('span', 'hub-explore-spotlight__plate-year', yr));
    return plate;
  }

  function exploreSection(title, symbol, items, kind, options = {}) {
    if (!items || !items.length) return null;
    const section = el('section', `hub-explore-section ${options.className || ''}`.trim());
    const head = el('div', 'hub-explore-section__head');
    const headLeft = el('div', 'hub-explore-section__head-left');
    const heading = el('h2', 'hub-explore-section__title');
    heading.appendChild(icon(symbol));
    heading.appendChild(el('span', null, title));
    headLeft.appendChild(heading);
    if (options.note) headLeft.appendChild(el('p', 'hub-explore-section__note', options.note));
    head.appendChild(headLeft);
    if (options.actionLabel && options.onAction) {
      head.appendChild(button(options.actionLabel, {
        className: 'btn btn--ghost btn--xs',
        onClick: options.onAction
      }));
    }
    section.appendChild(head);
    const grid = el('div', 'hub-explore-grid');
    for (const item of items) grid.appendChild(exploreCard(item, kind, options));
    section.appendChild(grid);
    return section;
  }

  function executeExploreQuery(query) {
    const q = String(query || '').trim();
    if (q.length < 2) return;
    const scope = state.explore.scope || 'all';
    if (scope === 'unified') {
      openInUnifiedDiscovery('feed', q);
      return;
    }
    if (scope === 'wiki') {
      state.wiki.query = q;
      state.pane = 'wiki';
      state.subview = 'wiki';
      void submitWikiSearch();
      return;
    }
    if (scope === 'arxiv') {
      state.query.papers = q;
      state.sources.papers = ['arxiv'];
      state.pane = 'papers';
      state.subview = 'papers';
      void runSearch('papers');
      return;
    }
    state.query.search = q;
    void runSearch('search');
  }

  function exploreSearch() {
    const wrap = el('div', 'hub-explore-search');

    const scopes = el('div', 'hub-explore-scopes');
    scopes.setAttribute('role', 'group');
    scopes.setAttribute('aria-label', 'Search scope');
    const scopeOptions = [
      { id: 'all', label: 'All Sources', icon: 'sparkles' },
      { id: 'arxiv', label: 'arXiv Papers', icon: 'note' },
      { id: 'wiki', label: 'Wikipedia', icon: 'bookopen' },
      { id: 'unified', label: 'Unified Studio', icon: 'compass' }
    ];
    for (const opt of scopeOptions) {
      const pill = el('button', `hub-explore-scope ${state.explore.scope === opt.id ? 'is-active' : ''}`);
      pill.type = 'button';
      pill.setAttribute('aria-pressed', state.explore.scope === opt.id ? 'true' : 'false');
      pill.appendChild(icon(opt.icon));
      pill.appendChild(el('span', null, opt.label));
      pill.addEventListener('click', () => {
        state.explore.scope = opt.id;
        paint(state.host, 'search');
      });
      scopes.appendChild(pill);
    }
    wrap.appendChild(scopes);

    const bar = el('form', 'hub-bar hub-search-toolbar');
    const inputWrap = el('div', 'hub-bar__input-wrap');
    const input = el('input', 'hub-input');
    input.type = 'search';
    const placeholders = {
      all: 'Search articles, papers, authors, DOIs, or subjects…',
      arxiv: 'Search arXiv preprints by title, author, arXiv ID, or topic…',
      wiki: 'Search Wikipedia reference articles…',
      unified: 'Search across Unified Discovery (Wikipedia, arXiv, PubMed, Books, Web)…'
    };
    input.placeholder = placeholders[state.explore.scope] || placeholders.all;
    input.setAttribute('aria-label', 'Search discovery sources');
    input.dataset.focusKey = 'search-hero';
    input.value = state.query.search || '';
    inputWrap.appendChild(input);

    const suggBox = el('div', 'hub-suggestions-dropdown');
    suggBox.style.display = 'none';
    inputWrap.appendChild(suggBox);

    let sTimer = null;
    let chooseSuggestion = () => {};
    input.addEventListener('input', () => {
      state.query.search = input.value;
      clearTimeout(sTimer);
      const q = input.value.trim();
      if (q.length >= 2) {
        sTimer = setTimeout(async () => {
          let list = [];
          if (api && typeof api.suggestions === 'function') {
            try {
              const res = await api.suggestions(q);
              if (res && res.ok) list = suggestionList(res.value);
            } catch (_) {}
          }
          if (!list.length) {
            const qLower = q.toLowerCase();
            const matchedTopics = ((state.explore.profile && state.explore.profile.topics) || [])
              .map((topic) => topic.term)
              .filter((term) => term.toLowerCase().includes(qLower));
            const matchedRecents = (state.recentSearches || []).filter((r) => r.toLowerCase().includes(qLower));
            list = [...new Set([...matchedRecents, ...matchedTopics])].slice(0, 6);
          }
          chooseSuggestion = (item) => {
            input.value = item;
            state.query.search = item;
            suggBox.style.display = 'none';
            executeExploreQuery(item);
          };
          if (list.length) {
            suggBox.replaceChildren();
            list.forEach((item, idx) => {
              const row = el('div', 'hub-suggestion-item');
              row.id = `hub-hero-sugg-${idx}`;
              row.appendChild(icon('search', 'hub-suggestion-item__icon'));
              row.appendChild(el('span', null, item));
              row.addEventListener('mousedown', (e) => {
                e.preventDefault();
                chooseSuggestion(item);
              });
              suggBox.appendChild(row);
            });
            suggBox.style.display = 'block';
          } else {
            suggBox.style.display = 'none';
          }
        }, 140);
      } else {
        suggBox.style.display = 'none';
      }
    });
    input.addEventListener('blur', () => {
      setTimeout(() => { suggBox.style.display = 'none'; }, 180);
    });
    bindSuggestionKeys(input, suggBox, (item) => chooseSuggestion(item));

    bar.appendChild(inputWrap);

    const submitLabel = state.explore.scope === 'unified' ? 'Open Unified' : 'Search';
    const submit = button(submitLabel, { className: 'btn btn--primary btn--sm', icon: state.explore.scope === 'unified' ? 'compass' : 'search' });
    submit.type = 'submit';
    bar.appendChild(submit);
    if (state.explore.scope !== 'unified') {
      bar.appendChild(button('Unified Search', {
        className: 'btn btn--ghost btn--sm',
        icon: 'compass',
        title: 'Launch this query in the Unified Discovery studio',
        onClick: () => openInUnifiedDiscovery('feed', input.value.trim() || state.explore.query || '')
      }));
    }

    bar.addEventListener('submit', (event) => {
      event.preventDefault();
      suggBox.style.display = 'none';
      executeExploreQuery(input.value);
    });
    wrap.appendChild(bar);

    if (state.recentSearches.length) {
      const recent = el('div', 'hub-explore__recent');
      recent.appendChild(el('span', 'hub-explore__recent-label', 'Recent'));
      for (const query of state.recentSearches.slice(0, 6)) {
        recent.appendChild(button(query, {
          className: 'hub-recent-chip',
          onClick: () => {
            state.query.search = query;
            executeExploreQuery(query);
          }
        }));
      }
      wrap.appendChild(recent);
    }
    return wrap;
  }

  function buildExploreDashboard() {
    const wrap = el('div', 'hub-explore');
    const profile = state.explore.profile;
    const topics = profile && Array.isArray(profile.topics) ? profile.topics.slice(0, 8) : [];
    const papers = state.explore.papers || [];
    const articles = state.explore.articles || [];
    const hasProfile = Boolean(profile && profile.signalCount);

    // 1. Editorial Masthead + Telemetry
    const head = el('header', 'hub-explore__masthead');
    const intro = el('div', 'hub-explore__intro');
    const eyebrowWrap = el('div', 'hub-explore__eyebrow-wrap');
    eyebrowWrap.appendChild(el('span', 'hub-explore__badge', 'Discovery Studio'));
    eyebrowWrap.appendChild(el('p', 'hub-explore__eyebrow', 'Archival Research Magazine · Local Signal Ranking'));
    intro.appendChild(eyebrowWrap);
    intro.appendChild(el('h2', 'hub-explore__title', 'Follow the questions that stay with you.'));
    intro.appendChild(el('p', 'hub-explore__description', 'Curated research preprints and encyclopedia entries shaped by what you read, save, and explore. Signals remain private on this device.'));

    const telemetry = el('div', 'hub-explore__telemetry');
    const stats = [
      { icon: 'route', text: `${profile ? profile.signalCount : 0} signals` },
      { icon: 'note', text: `${papers.length} papers` },
      { icon: 'bookopen', text: `${articles.length} articles` },
      { icon: 'bookmark', text: `${(state.savedItems || []).length} saved` }
    ];
    if (state.explore.fetchedAt) {
      stats.push({
        icon: 'clock',
        text: `Updated ${new Date(state.explore.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      });
    }
    for (const s of stats) {
      const pill = el('span', 'hub-explore__stat');
      pill.appendChild(icon(s.icon));
      pill.appendChild(el('span', null, s.text));
      telemetry.appendChild(pill);
    }
    intro.appendChild(telemetry);
    head.appendChild(intro);

    const headActions = el('div', 'hub-explore__masthead-actions');
    headActions.appendChild(button(state.explore.loading ? 'Refreshing…' : 'Refresh', {
      className: 'btn btn--ghost btn--sm',
      icon: 'refresh',
      disabled: state.explore.loading,
      title: 'Refresh personalized feeds from arXiv and Wikipedia',
      onClick: () => void loadExploreRecommendations({ force: true })
    }));
    headActions.appendChild(button('Research Export', {
      className: 'btn btn--ghost btn--sm hub-explore__export',
      icon: 'download',
      onClick: () => {
        state.pane = 'export';
        state.subview = 'export';
        paint(state.host, 'export');
        void loadExploreRecommendations();
      }
    }));
    headActions.appendChild(button('Search in Unified Discovery', {
      className: 'btn btn--primary btn--sm',
      icon: 'compass',
      onClick: () => openInUnifiedDiscovery('feed', state.query.search || state.explore.query || '')
    }));
    head.appendChild(headActions);
    wrap.appendChild(head);

    // 2. Elevated Command Search
    wrap.appendChild(exploreSearch());

    // 3. Reading Trail Visualizer
    if (topics.length) {
      const trail = el('div', 'hub-explore__trail');
      const trailHead = el('div', 'hub-explore__trail-head');
      trailHead.appendChild(el('span', 'hub-explore__trail-label', 'Your reading trail'));
      trailHead.appendChild(el('span', 'hub-explore__signal', `${profile.signalCount} activity signals · Ranked locally`));
      trailHead.appendChild(button('Topic Map →', {
        className: 'btn btn--ghost btn--xs',
        onClick: () => {
          state.subview = 'topics';
          paint(state.host, 'search');
        }
      }));
      trail.appendChild(trailHead);

      const maxWeight = Math.max(...topics.map((t) => Number(t.weight) || 1), 1);
      const topicList = el('div', 'hub-explore__topics');
      for (const topic of topics) {
        const pct = Math.max(18, Math.round(((Number(topic.weight) || 0) / maxWeight) * 100));
        const pill = el('button', 'hub-explore__topic hub-explore__topic-pill');
        pill.type = 'button';
        pill.title = `Search “${topic.term}” (affinity ${pct}%)`;
        const topRow = el('span', 'hub-explore__topic-row');
        topRow.appendChild(el('span', 'hub-explore__topic-term', topic.term));
        topRow.appendChild(el('span', 'hub-explore__topic-pct', `${pct}%`));
        pill.appendChild(topRow);
        const meter = el('span', 'hub-explore__topic-meter');
        meter.setAttribute('aria-hidden', 'true');
        const fill = el('span', 'hub-explore__topic-fill');
        fill.style.width = `${pct}%`;
        meter.appendChild(fill);
        pill.appendChild(meter);
        pill.addEventListener('click', () => {
          state.query.search = topic.term;
          void runSearch('search');
        });
        topicList.appendChild(pill);
      }
      trail.appendChild(topicList);
      wrap.appendChild(trail);
    } else {
      const trailHint = el('div', 'hub-explore__trail hub-explore__trail--empty');
      trailHint.appendChild(icon('route'));
      trailHint.appendChild(el('span', 'hub-explore__trail-empty-text', 'Your reading trail builds automatically as you read books, save papers, or search topics. Pick a discipline below or run a search to personalize your studio.'));
      wrap.appendChild(trailHint);
    }

    // Status / Loading notices
    if (state.explore.error) {
      const notice = el('p', 'hub-explore__notice');
      notice.setAttribute('role', 'status');
      notice.textContent = `${state.explore.error} ${state.explore.fetchedAt ? 'Showing the last results available.' : 'Try refreshing when you are back online.'}`;
      wrap.appendChild(notice);
    }
    if (state.explore.loading && !papers.length && !articles.length) {
      const loading = el('div', 'hub-explore__loading');
      loading.setAttribute('role', 'status');
      loading.setAttribute('aria-live', 'polite');
      loading.appendChild(el('span', 'hub-explore__loading-mark'));
      loading.appendChild(el('span', null, 'Tracing your reading interests and checking public sources…'));
      wrap.appendChild(loading);
      const skeletons = el('div', 'hub-explore-grid hub-explore-grid--skeleton');
      for (let index = 0; index < 3; index += 1) {
        const skeleton = el('div', 'hub-explore-skeleton');
        skeleton.setAttribute('aria-hidden', 'true');
        skeletons.appendChild(skeleton);
      }
      wrap.appendChild(skeletons);
    } else if (state.explore.loading) {
      const updating = el('p', 'hub-explore__loading', 'Updating recommendations from your latest activity…');
      updating.setAttribute('role', 'status');
      updating.setAttribute('aria-live', 'polite');
      wrap.appendChild(updating);
    }

    // 4. Featured Spotlight Pick
    const spotlightItem = papers[0] || articles[0] || null;
    const spotlightKind = papers[0] ? 'paper' : 'article';
    if (spotlightItem) {
      const spotlight = buildSpotlightCard(spotlightItem, spotlightKind, hasProfile);
      if (spotlight) wrap.appendChild(spotlight);
    }

    // 5. Continue Exploring Shelf
    const recentReading = state.explore.reading.slice(0, 3);
    if (recentReading.length) {
      const section = exploreSection('Continue exploring', 'history', recentReading, 'reading', {
        note: 'Pick up a book you have already been reading.'
      });
      if (section) wrap.appendChild(section);
    } else if (state.recentlyViewed.length) {
      const section = exploreSection('Continue exploring', 'history', state.recentlyViewed.slice(0, 3), 'paper');
      if (section) wrap.appendChild(section);
    }

    // 6. Recommended Papers Shelf (skipping spotlight if more than 1 paper)
    const spotlightKey = spotlightItem ? String(spotlightItem.id || spotlightItem.title) : null;
    const remainingPapers = papers.length > 1 && spotlightKind === 'paper'
      ? papers.filter((item) => String(item.id || item.title) !== spotlightKey)
      : papers;
    const recommendedPapers = remainingPapers.slice(0, 4);
    if (recommendedPapers.length) {
      const section = exploreSection(hasProfile ? 'Recommended for you' : 'New from arXiv', 'sparkles', recommendedPapers, 'paper', {
        showReason: hasProfile,
        note: hasProfile ? `Matched to ${topics.slice(0, 3).map((topic) => topic.term).join(', ')}.` : 'Live papers from arXiv. Your reading history will personalize this shelf.',
        actionLabel: 'Export all →',
        onAction: () => {
          state.pane = 'export';
          state.subview = 'export';
          paint(state.host, 'export');
          void loadExploreRecommendations();
        }
      });
      if (section) wrap.appendChild(section);
    }

    // 7. New in Your Interests Shelf
    const shownIds = new Set([
      ...(spotlightKey ? [spotlightKey] : []),
      ...recommendedPapers.map((item) => String(item.id || item.title))
    ]);
    const freshPapers = papers.slice().sort((a, b) => paperTimestamp(b) - paperTimestamp(a))
      .filter((item) => !shownIds.has(String(item.id || item.title))).slice(0, 4);
    const freshSection = exploreSection(hasProfile ? 'New in your interests' : 'More from arXiv', 'clock', freshPapers, 'paper', {
      note: hasProfile ? 'Recent results from the same arXiv search, sorted by publication date.' : 'Recent public-source results while Flipbook learns your interests.'
    });
    if (freshSection) wrap.appendChild(freshSection);

    // 8. Explore Beyond Your Usual Topics (Serendipity)
    if (hasProfile && articles.length) {
      const recommender = window.DiscoveryRecommendations;
      const beyond = recommender
        ? recommender.rankItems(articles, profile, { mode: 'novelty' }).filter((item) => item.recommendationOverlap < 0.35).slice(0, 3)
        : [];
      const beyondSection = exploreSection('Explore beyond your usual topics', 'compass', beyond, 'article', {
        showReason: true,
        note: 'A lower-overlap path from the same public encyclopedia search.'
      });
      if (beyondSection) wrap.appendChild(beyondSection);
    }

    // 9. Encyclopedia & Reference Shelf
    const articleList = spotlightKind === 'article' && articles.length > 1
      ? articles.filter((item) => String(item.id || item.title) !== spotlightKey).slice(0, 4)
      : articles.slice(0, 4);
    const articleSection = exploreSection('Encyclopedia & reference', 'bookopen', articleList, 'article', {
      showReason: hasProfile,
      note: hasProfile ? 'Wikipedia articles related to your reading trail.' : 'Start with live encyclopedia results, then preview or import an article.',
      actionLabel: 'Open Wikipedia →',
      onAction: () => openInUnifiedDiscovery('wikipedia', state.explore.query || '')
    });
    if (articleSection) wrap.appendChild(articleSection);

    // 10. Interactive Discipline Explorer
    const catSec = el('section', 'hub-explore-section hub-explore-section--disciplines');
    const catHead = el('div', 'hub-explore-section__head');
    const catLeft = el('div', 'hub-explore-section__head-left');
    const catTitle = el('h2', 'hub-explore-section__title');
    catTitle.appendChild(icon('grid'));
    catTitle.appendChild(el('span', null, 'Explore by Academic Discipline'));
    catLeft.appendChild(catTitle);
    catLeft.appendChild(el('p', 'hub-explore-section__note', 'Jump into any field or subtopic with one click.'));
    catHead.appendChild(catLeft);
    catSec.appendChild(catHead);

    const catGrid = el('div', 'hub-categories-grid');
    for (const cat of POPULAR_CATEGORIES) {
      const card = el('div', 'hub-category-card');
      const cHead = el('div', 'hub-category-card__head');
      const iconBox = el('span', 'hub-category-card__icon');
      iconBox.setAttribute('aria-hidden', 'true');
      iconBox.appendChild(icon(DISCIPLINE_ICONS[cat.id] || 'grid'));
      cHead.appendChild(iconBox);
      cHead.appendChild(el('h3', 'hub-category-card__title', cat.title));
      card.appendChild(cHead);
      card.appendChild(el('p', 'hub-category-card__desc', cat.desc));
      const subWrap = el('div', 'hub-category-card__subtopics');
      for (const sub of cat.subtopics) {
        const tag = el('span', 'hub-subtopic-tag', sub);
        tag.addEventListener('click', (e) => {
          e.stopPropagation();
          state.query.search = `${cat.title}: ${sub}`;
          void runSearch('search');
        });
        subWrap.appendChild(tag);
      }
      card.appendChild(subWrap);
      card.addEventListener('click', () => {
        state.query.search = cat.title;
        void runSearch('search');
      });
      catGrid.appendChild(card);
    }
    catSec.appendChild(catGrid);
    wrap.appendChild(catSec);

    return wrap;
  }

  function buildExportPane() {
    const wrap = el('div', 'hub-export');
    wrap.appendChild(buildTopNav());
    const head = el('header', 'hub-export__head');
    const intro = el('div', 'hub-export__intro');
    intro.appendChild(el('p', 'hub-explore__eyebrow', 'Discovery / Research Export'));
    intro.appendChild(el('h2', 'hub-export__title', 'Papers worth keeping.'));
    intro.appendChild(el('p', 'hub-head__sub', 'Recent arXiv papers are matched to your reading trail. Add an individual PDF to the Flipbook queue, export citations, or save papers for later.'));
    head.appendChild(intro);
    const actions = el('div', 'hub-export__actions');
    if (state.explore.papers.length) {
      actions.appendChild(button('Add first 8 to Flipbook', {
        className: 'btn btn--primary btn--sm',
        icon: 'download',
        onClick: () => void enqueue(state.explore.papers.slice(0, 8))
      }));
      actions.appendChild(button('Copy All BibTeX', {
        className: 'btn btn--ghost btn--sm',
        icon: 'copy',
        onClick: () => {
          const allBib = state.explore.papers.slice(0, 18).map(copyCitationString).join('\n\n');
          try {
            navigator.clipboard.writeText(allBib);
            toast('Copied BibTeX for displayed papers');
          } catch (_) {
            toast('Could not copy citations');
          }
        }
      }));
    }
    actions.appendChild(button(state.explore.loading ? 'Refreshing…' : 'Refresh papers', {
      className: 'btn btn--ghost btn--sm',
      icon: 'refresh',
      disabled: state.explore.loading,
      onClick: () => void loadExploreRecommendations({ force: true })
    }));
    actions.appendChild(button('Open in Unified Discovery', {
      className: 'btn btn--ghost btn--sm',
      icon: 'compass',
      onClick: () => openInUnifiedDiscovery('academic', state.explore.query || '')
    }));
    head.appendChild(actions);
    wrap.appendChild(head);

    const topic = state.explore.query || 'computer science';
    const status = el('div', 'hub-export__status');
    status.appendChild(icon('note'));
    status.appendChild(el('span', null, `${state.explore.papers.length} papers · arXiv · ${state.explore.profile && state.explore.profile.signalCount ? `matched to ${topic}` : 'live public-source results'}`));
    if (state.explore.fetchedAt) status.appendChild(el('span', 'hub-export__updated', `Updated ${new Date(state.explore.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`));
    wrap.appendChild(status);

    if (state.explore.error) {
      const notice = el('p', 'hub-explore__notice');
      notice.setAttribute('role', 'status');
      notice.textContent = `${state.explore.error} ${state.explore.fetchedAt ? 'Cached results remain available.' : 'Try refreshing when you are back online.'}`;
      wrap.appendChild(notice);
    }
    if (state.explore.loading && !state.explore.papers.length) {
      const loading = el('p', 'hub-explore__loading', 'Searching arXiv for recent papers…');
      loading.setAttribute('role', 'status');
      loading.setAttribute('aria-live', 'polite');
      wrap.appendChild(loading);
    }
    if (state.explore.papers.length) {
      const grid = el('div', 'hub-explore-grid hub-export__grid');
      for (const item of state.explore.papers.slice(0, 18)) {
        grid.appendChild(exploreCard(item, 'paper', { importLabel: 'Import PDF', showReason: true }));
      }
      wrap.appendChild(grid);
    } else if (!state.explore.loading) {
      wrap.appendChild(emptyState('No papers found yet', 'Refresh to check arXiv again, or search for a subject that interests you.'));
      wrap.appendChild(button('Search a topic', {
        className: 'btn btn--primary btn--sm',
        icon: 'search',
        onClick: () => {
          state.pane = 'search';
          state.subview = 'discover';
          state.query.search = '';
          state.results.search = null;
          paint(state.host, 'search');
          void loadExploreRecommendations();
        }
      }));
    }
    const articles = exploreSection('Related reference articles', 'book', state.explore.articles.slice(0, 4), 'article', {
      showReason: Boolean(state.explore.profile && state.explore.profile.signalCount),
      note: 'Import a Wikipedia article into your library or open its preview.'
    });
    if (articles) wrap.appendChild(articles);
    return wrap;
  }

  function buildSubviewHeader(eyebrowText, titleText, subText, rightAction = null) {
    const head = el('header', 'hub-subview-head');
    const left = el('div', 'hub-subview-head__text');
    left.appendChild(el('p', 'hub-explore__eyebrow', eyebrowText));
    left.appendChild(el('h1', 'hub-subview-head__title', titleText));
    left.appendChild(el('p', 'hub-subview-head__sub', subText));
    head.appendChild(left);
    if (rightAction) {
      const right = el('div', 'hub-subview-head__actions');
      right.appendChild(rightAction);
      head.appendChild(right);
    }
    return head;
  }

  function buildJournalsPane() {
    const wrap = el('div', 'hub-dashboard hub-subview');
    wrap.appendChild(buildSubviewHeader(
      'Discovery / Journals',
      'Academic Journals & Publications',
      'Browse indexed peer-reviewed journal archives, conference proceedings, and open access repositories.',
      button('Search in Unified Discovery', {
        className: 'btn btn--primary btn--sm',
        icon: 'compass',
        onClick: () => openInUnifiedDiscovery('academic', '')
      })
    ));

    const grid = el('div', 'hub-journals-grid');
    for (const j of FEATURED_JOURNALS) {
      const card = el('div', 'hub-journal-card');
      const top = el('div', 'hub-journal-card__top');
      top.appendChild(el('span', 'hub-journal-card__badge', j.badge));
      top.appendChild(el('h3', 'hub-journal-card__title', j.title));
      top.appendChild(el('p', 'hub-journal-card__publisher', j.publisher));
      top.appendChild(el('p', 'hub-journal-card__desc', j.desc));
      card.appendChild(top);
      const btns = el('div', 'hub-journal-card__actions');
      btns.appendChild(button('Search Articles', {
        className: 'btn btn--primary btn--xs',
        icon: 'search',
        onClick: () => {
          state.subview = 'discover';
          state.query.search = j.query;
          void runSearch('search');
        }
      }));
      btns.appendChild(button('Unified Studio', {
        className: 'btn btn--ghost btn--xs',
        icon: 'compass',
        onClick: () => openInUnifiedDiscovery('academic', j.query)
      }));
      card.appendChild(btns);
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  function buildTopicsPane() {
    const wrap = el('div', 'hub-dashboard hub-subview');
    wrap.appendChild(buildSubviewHeader(
      'Discovery / Topic Map',
      'Your Research Topics',
      'Topics are inferred locally on this device from your reading, saved work, and recent searches.',
      button('Refresh Trail', {
        className: 'btn btn--ghost btn--sm',
        icon: 'refresh',
        onClick: () => void loadExploreRecommendations({ force: true })
      })
    ));

    const topics = (state.explore.profile && state.explore.profile.topics) || [];
    if (!topics.length) {
      wrap.appendChild(emptyState('Your topic map is just beginning', 'Read, save or search for a subject in Discovery. Flipbook will use those signals to shape this page.'));
    } else {
      const maxWeight = Math.max(...topics.map((t) => Number(t.weight) || 1), 1);
      const grid = el('div', 'hub-topics-grid');
      for (const topic of topics.slice(0, 18)) {
        const pct = Math.max(12, Math.round(((Number(topic.weight) || 0) / maxWeight) * 100));
        const card = el('div', 'hub-topic-card');
        const topRow = el('div', 'hub-topic-card__header');
        topRow.appendChild(el('span', 'hub-topic-card__title', topic.term));
        topRow.appendChild(el('span', 'hub-topic-card__count', `${pct}%`));
        card.appendChild(topRow);
        const meter = el('div', 'hub-explore__topic-meter');
        meter.setAttribute('aria-hidden', 'true');
        const fill = el('div', 'hub-explore__topic-fill');
        fill.style.width = `${pct}%`;
        meter.appendChild(fill);
        card.appendChild(meter);
        card.appendChild(el('span', 'hub-topic-card__domain', 'Click to search · From your reading trail'));
        card.addEventListener('click', () => {
          state.subview = 'discover';
          state.query.search = topic.term;
          void runSearch('search');
        });
        grid.appendChild(card);
      }
      wrap.appendChild(grid);
    }
    return wrap;
  }

  function buildCollectionsPane() {
    const wrap = el('div', 'hub-dashboard hub-subview');
    wrap.appendChild(buildSubviewHeader(
      'Discovery / Collections',
      'Curated Research Collections',
      'Curated reading lists, seminal literature packages, and foundational topic queries.',
      button('Open Unified Discovery', {
        className: 'btn btn--primary btn--sm',
        icon: 'compass',
        onClick: () => openInUnifiedDiscovery('feed', '')
      })
    ));

    const grid = el('div', 'hub-collections-grid');
    for (const c of FEATURED_COLLECTIONS) {
      const card = el('div', 'hub-collection-card');
      const cHead = el('div', 'hub-collection-card__head');
      cHead.appendChild(el('span', 'hub-journal-card__badge', 'Collection'));
      cHead.appendChild(el('span', 'hub-collection-card__count', c.count));
      card.appendChild(cHead);
      card.appendChild(el('h3', 'hub-collection-card__title', c.title));
      card.appendChild(el('p', 'hub-collection-card__desc', c.desc));
      const btns = el('div', 'hub-journal-card__actions');
      btns.appendChild(button('Open Collection', {
        className: 'btn btn--primary btn--xs',
        icon: 'folder',
        onClick: () => {
          state.subview = 'discover';
          state.query.search = c.query;
          void runSearch('search');
        }
      }));
      btns.appendChild(button('Unified Studio', {
        className: 'btn btn--ghost btn--xs',
        icon: 'compass',
        onClick: () => openInUnifiedDiscovery('feed', c.query)
      }));
      card.appendChild(btns);
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  function buildSavedPane() {
    const wrap = el('div', 'hub-dashboard hub-subview');
    const items = state.savedItems || [];
    wrap.appendChild(buildSubviewHeader(
      'Discovery / Saved Library',
      'Saved Items & Personal Library',
      `${items.length} paper${items.length === 1 ? '' : 's'} and book${items.length === 1 ? '' : 's'} saved for offline research and citation.`,
      items.length ? button('Export All (BibTeX)', {
        className: 'btn btn--primary btn--sm',
        icon: 'copy',
        onClick: () => {
          const allBib = items.map(copyCitationString).join('\n\n');
          try {
            navigator.clipboard.writeText(allBib);
            toast('Exported all citations to clipboard');
          } catch (_) {
            toast('Could not copy citations');
          }
        }
      }) : null
    ));

    if (!items.length) {
      wrap.appendChild(emptyState('No saved items yet', 'Click the bookmark icon on any paper or book card to save it here for future reading.'));
    } else {
      const grid = el('div', 'hub-recommended-grid');
      for (const item of items) {
        grid.appendChild(buildCard(item));
      }
      wrap.appendChild(grid);
    }
    return wrap;
  }

  function buildHistoryPane() {
    const wrap = el('div', 'hub-dashboard hub-subview');
    const list = state.searchHistory || [];
    wrap.appendChild(buildSubviewHeader(
      'Discovery / History',
      'Search History',
      'Review and re-execute previous search queries across research repositories.',
      list.length ? button('Clear history', {
        className: 'btn btn--ghost btn--sm',
        icon: 'trash',
        onClick: async () => {
          await api.clearHistory();
          state.searchHistory = [];
          paint(state.host, state.pane);
        }
      }) : null
    ));

    if (!list.length) {
      wrap.appendChild(emptyState('No search history', 'Searches you run across research repositories will appear here.'));
    } else {
      const bar = el('div', 'hub-panel-drawer__header');
      bar.appendChild(el('span', 'hub-head__meta', `${list.length} recorded searches`));
      wrap.appendChild(bar);

      const historyList = el('div', 'hub-history-list hub-history-list--full');
      for (const h of list) {
        const row = el('div', 'hub-history-row');
        const qSpan = el('span', 'hub-history-query', h.query);
        row.addEventListener('click', () => {
          state.subview = 'discover';
          state.query.search = h.query;
          if (h.filters) state.filters = { ...state.filters, ...h.filters };
          void runSearch('search');
        });
        row.appendChild(qSpan);
        const meta = el('span', 'hub-history-meta', h.date ? new Date(h.date).toLocaleDateString() : 'Recent');
        row.appendChild(meta);
        historyList.appendChild(row);
      }
      wrap.appendChild(historyList);
    }
    return wrap;
  }

  function buildDiscoveryDashboard() {
    return buildExploreDashboard();
  }

  function buildLegacyDiscoveryDashboard() {
    const dash = el('div', 'hub-dashboard');

    // 1. Hero Section
    const hero = el('div', 'hub-dashboard__hero');
    hero.appendChild(el('h1', 'hub-dashboard__title', 'Academic Research & Universal Discovery'));
    hero.appendChild(el('p', 'hub-dashboard__sub', 'Intelligent search across arXiv preprints, peer-reviewed journals, seminal books, and datasets spanning 200M+ academic works.'));

    // Universal Search Box
    const searchWrap = el('div', 'hub-hero-search');

    // Source Selector
    const sourceSelector = el('div', 'hub-source-selector');
    const sources = [
      { id: 'all', label: 'All Sources' },
      { id: 'arxiv', label: 'arXiv Preprints' },
      { id: 'annas', label: 'Anna’s Archive' }
    ];
    for (const s of sources) {
      const btn = el('button', `hub-source-pill ${state.sourceSelector === s.id ? 'is-active' : ''}`, s.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.sourceSelector = s.id;
        state.sources.search = s.id === 'all' ? null : [s.id];
        paint(state.host, 'search');
      });
      sourceSelector.appendChild(btn);
    }
    searchWrap.appendChild(sourceSelector);

    // Large Universal Input
    const bar = el('form', 'hub-bar hub-search-toolbar');
    const inputWrap = el('div', 'hub-bar__input-wrap');
    const input = el('input', 'hub-input');
    input.type = 'search';
    input.placeholder = 'Search paper titles, authors, DOIs (10.xxxx), ISBNs, arXiv IDs, abstracts, topics...';
    input.value = state.query.search || '';
    input.setAttribute('aria-label', 'Universal search query');
    input.dataset.focusKey = 'search-hero';
    inputWrap.appendChild(input);

    // Autocomplete dropdown
    const suggBox = el('div', 'hub-suggestions-dropdown');
    suggBox.style.display = 'none';
    inputWrap.appendChild(suggBox);

    let sTimer = null;
    let chooseSuggestion = () => {};
    input.addEventListener('input', () => {
      state.query.search = input.value;
      clearTimeout(sTimer);
      const q = input.value.trim();
      if (q.length >= 2) {
        sTimer = setTimeout(async () => {
          let list = [];
          if (api && typeof api.suggestions === 'function') {
            try {
              const res = await api.suggestions(q);
              if (res && res.ok) list = suggestionList(res.value);
            } catch (_) {}
          }
          if (!list.length) {
            const qLower = q.toLowerCase();
            const matchedTopics = ((state.explore.profile && state.explore.profile.topics) || [])
              .map((topic) => topic.term)
              .filter((term) => term.toLowerCase().includes(qLower));
            const matchedRecents = (state.recentSearches || []).filter(r => r.toLowerCase().includes(qLower));
            list = [...new Set([...matchedRecents, ...matchedTopics])].slice(0, 6);
          }
          chooseSuggestion = (item) => {
            input.value = item;
            state.query.search = item;
            suggBox.style.display = 'none';
            void runSearch('search');
          };
          if (list.length) {
            suggBox.replaceChildren();
            for (const item of list) {
              const row = el('div', 'hub-suggestion-item');
              row.appendChild(icon('search', 'hub-suggestion-item__icon'));
              row.appendChild(el('span', null, item));
              row.addEventListener('mousedown', (e) => {
                e.preventDefault();
                chooseSuggestion(item);
              });
              suggBox.appendChild(row);
            }
            suggBox.style.display = 'block';
          } else {
            suggBox.style.display = 'none';
          }
        }, 150);
      } else {
        suggBox.style.display = 'none';
      }
    });

    input.addEventListener('blur', () => {
      setTimeout(() => { suggBox.style.display = 'none'; }, 200);
    });
    bindSuggestionKeys(input, suggBox, (item) => chooseSuggestion(item));

    bar.appendChild(inputWrap);

    // Filter button
    const filterBtn = button(null, {
      className: `iconbtn iconbtn--sm ${state.filtersOpen ? 'is-active' : ''}`,
      icon: 'sort',
      title: 'Filter options',
      ariaLabel: 'Toggle advanced search filters',
      onClick: () => {
        state.filtersOpen = !state.filtersOpen;
        paint(state.host, 'search');
      }
    });
    const filterCount = countActiveFilters();
    if (filterCount > 0) {
      filterBtn.appendChild(el('span', 'hub-filter-badge', String(filterCount)));
    }
    bar.appendChild(filterBtn);

    const submitBtn = button('Search', { className: 'btn btn--primary btn--sm', icon: 'search' });
    submitBtn.type = 'submit';
    bar.appendChild(submitBtn);

    bar.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (q) {
        state.query.search = q;
        if (!state.recentSearches.includes(q)) {
          state.recentSearches.unshift(q);
          if (state.recentSearches.length > 15) state.recentSearches.pop();
          saveStorageData();
        }
        void runSearch('search');
      }
    });

    searchWrap.appendChild(bar);

    if (state.filtersOpen) {
      searchWrap.appendChild(buildFilterDrawer('search'));
    }

    // Recent searches row
    if (state.recentSearches && state.recentSearches.length) {
      const recRow = el('div', 'hub-recent-row');
      recRow.appendChild(el('span', null, 'Recent:'));
      for (const query of state.recentSearches.slice(0, 5)) {
        const chip = el('span', 'hub-recent-chip');
        const chipText = el('span', null, query);
        chipText.addEventListener('click', () => {
          state.query.search = query;
          void runSearch('search');
        });
        chip.appendChild(chipText);
        const remove = el('button', 'hub-recent-chip__remove', '×');
        remove.addEventListener('click', (e) => {
          e.stopPropagation();
          state.recentSearches = state.recentSearches.filter(q => q !== query);
          saveStorageData();
          paint(state.host, 'search');
        });
        chip.appendChild(remove);
        recRow.appendChild(chip);
      }
      searchWrap.appendChild(recRow);
    }

    hero.appendChild(searchWrap);
    dash.appendChild(hero);

    // 2. Trending Topics
    const trendSec = el('section', 'hub-section');
    const trendHead = el('div', 'hub-section__head');
    const trendTitle = el('h2', 'hub-section__title');
    trendTitle.appendChild(icon('sparkles'));
    trendTitle.appendChild(el('span', null, 'Trending Research Topics'));
    trendHead.appendChild(trendTitle);
    const viewAllTopics = el('button', 'hub-section__action', 'View All Topics →');
    viewAllTopics.addEventListener('click', () => {
      state.subview = 'topics';
      paint(state.host, 'search');
    });
    trendHead.appendChild(viewAllTopics);
    trendSec.appendChild(trendHead);

    const trendGrid = el('div', 'hub-topics-grid');
    for (const t of TRENDING_TOPICS) {
      const card = el('div', 'hub-topic-card');
      const topRow = el('div', 'hub-topic-card__header');
      topRow.appendChild(el('span', 'hub-topic-card__icon', t.icon));
      topRow.appendChild(el('span', 'hub-topic-card__count', t.count));
      card.appendChild(topRow);
      card.appendChild(el('div', 'hub-topic-card__title', t.title));
      card.appendChild(el('div', 'hub-topic-card__domain', t.domain));
      card.addEventListener('click', () => {
        state.query.search = t.query;
        state.subview = 'discover';
        void runSearch('search');
      });
      trendGrid.appendChild(card);
    }
    trendSec.appendChild(trendGrid);
    dash.appendChild(trendSec);

    // 3. Recommended Research
    const recSec = el('section', 'hub-section');
    const recHead = el('div', 'hub-section__head');
    const recTitle = el('h2', 'hub-section__title');
    recTitle.appendChild(icon('doc'));
    recTitle.appendChild(el('span', null, 'Recommended Research'));
    recHead.appendChild(recTitle);
    recSec.appendChild(recHead);

    const recGrid = el('div', 'hub-recommended-grid');
    for (const item of RECOMMENDED_RESEARCH) {
      recGrid.appendChild(buildCard(item));
    }
    recSec.appendChild(recGrid);
    dash.appendChild(recSec);

    // 4. Recently Published (2025–2026)
    const pubSec = el('section', 'hub-section');
    const pubHead = el('div', 'hub-section__head');
    const pubTitle = el('h2', 'hub-section__title');
    pubTitle.appendChild(icon('clock'));
    pubTitle.appendChild(el('span', null, 'Recently Published Research (2025–2026)'));
    pubHead.appendChild(pubTitle);
    pubSec.appendChild(pubHead);

    const pubGrid = el('div', 'hub-recommended-grid');
    for (const item of RECENT_PUBLISHED) {
      pubGrid.appendChild(buildCard(item));
    }
    pubSec.appendChild(pubGrid);
    dash.appendChild(pubSec);

    // 5. Popular Categories
    const catSec = el('section', 'hub-section');
    const catHead = el('div', 'hub-section__head');
    const catTitle = el('h2', 'hub-section__title');
    catTitle.appendChild(icon('grid'));
    catTitle.appendChild(el('span', null, 'Explore by Academic Discipline'));
    catHead.appendChild(catTitle);
    catSec.appendChild(catHead);

    const catGrid = el('div', 'hub-categories-grid');
    for (const cat of POPULAR_CATEGORIES) {
      const card = el('div', 'hub-category-card');
      const cHead = el('div', 'hub-category-card__head');
      cHead.appendChild(el('span', 'hub-category-card__icon', cat.icon));
      cHead.appendChild(el('h3', 'hub-category-card__title', cat.title));
      card.appendChild(cHead);
      card.appendChild(el('p', 'hub-category-card__desc', cat.desc));
      const subWrap = el('div', 'hub-category-card__subtopics');
      for (const sub of cat.subtopics) {
        const tag = el('span', 'hub-subtopic-tag', sub);
        tag.addEventListener('click', (e) => {
          e.stopPropagation();
          state.query.search = `${cat.title}: ${sub}`;
          void runSearch('search');
        });
        subWrap.appendChild(tag);
      }
      card.appendChild(subWrap);
      catGrid.appendChild(card);
    }
    catSec.appendChild(catGrid);
    dash.appendChild(catSec);

    // 6. Recently Viewed Papers
    if (state.recentlyViewed && state.recentlyViewed.length) {
      const viewSec = el('section', 'hub-section');
      const viewHead = el('div', 'hub-section__head');
      const viewTitle = el('h2', 'hub-section__title');
      viewTitle.appendChild(icon('history'));
      viewTitle.appendChild(el('span', null, 'Recently Viewed Papers'));
      viewHead.appendChild(viewTitle);
      viewSec.appendChild(viewHead);

      const viewGrid = el('div', 'hub-recommended-grid');
      for (const item of state.recentlyViewed.slice(0, 4)) {
        viewGrid.appendChild(buildCard(item));
      }
      viewSec.appendChild(viewGrid);
      dash.appendChild(viewSec);
    }

    // 7. Featured Journals & Collections
    const jSec = el('section', 'hub-section');
    const jHead = el('div', 'hub-section__head');
    const jTitle = el('h2', 'hub-section__title');
    jTitle.appendChild(icon('books'));
    jTitle.appendChild(el('span', null, 'Featured Journals & Research Collections'));
    jHead.appendChild(jTitle);
    const viewAllJ = el('button', 'hub-section__action', 'View All Journals →');
    viewAllJ.addEventListener('click', () => {
      state.subview = 'journals';
      paint(state.host, 'search');
    });
    jHead.appendChild(viewAllJ);
    jSec.appendChild(jHead);

    const jGrid = el('div', 'hub-journals-grid');
    for (const j of FEATURED_JOURNALS.slice(0, 4)) {
      const card = el('div', 'hub-journal-card');
      const top = el('div', 'hub-journal-card__top');
      top.appendChild(el('span', 'hub-journal-card__badge', j.badge));
      top.appendChild(el('h3', 'hub-journal-card__title', j.title));
      top.appendChild(el('p', 'hub-journal-card__publisher', j.publisher));
      top.appendChild(el('p', 'hub-journal-card__desc', j.desc));
      card.appendChild(top);
      card.appendChild(button('Browse Journal', {
        className: 'btn btn--ghost btn--xs',
        icon: 'book',
        onClick: () => {
          state.query.search = j.query;
          void runSearch('search');
        }
      }));
      jGrid.appendChild(card);
    }
    jSec.appendChild(jGrid);
    dash.appendChild(jSec);

    return dash;
  }

  // ----------------------------------------------------------------- zlib --

  const zlibCoverCache = new Map(); // coverUrl -> dataUrl | 'error'
  const zlibCoverPending = new Map(); // coverUrl -> Promise<string | null>

  function zlibBridge() {
    return window.flipbook && window.flipbook.zlib ? window.flipbook.zlib : null;
  }

  function zlibItemKey(item) {
    if (!item) return '';
    const id = item.id != null ? String(item.id) : '';
    const hash = item.hash ? String(item.hash) : '';
    return hash ? `${id}:${hash}` : id;
  }

  function findZlibDownloadState(item) {
    const key = zlibItemKey(item);
    if (!key) return null;
    if (state.zlib.downloads.has(key)) return state.zlib.downloads.get(key);
    const id = item && item.id != null ? String(item.id) : '';
    if (id && state.zlib.downloads.has(id)) return state.zlib.downloads.get(id);
    return null;
  }

  async function loadZlibContext() {
    const zlib = zlibBridge();
    const tasks = [];
    if (zlib && typeof zlib.status === 'function') {
      tasks.push(
        zlib.status()
          .then((res) => {
            if (res && res.ok !== false) state.zlib.status = res;
          })
          .catch(() => {})
      );
    }
    if (window.flipbook && typeof window.flipbook.listFolders === 'function') {
      tasks.push(
        window.flipbook.listFolders()
          .then((res) => {
            const list = Array.isArray(res)
              ? res
              : (res && Array.isArray(res.folders) ? res.folders : (res && Array.isArray(res.value) ? res.value : []));
            state.zlib.folders = list;
            state.zlib.foldersLoaded = true;
          })
          .catch(() => {})
      );
    }
    if (!tasks.length) return;
    await Promise.all(tasks);
    if (state.pane === 'zlib') paint(state.host, 'zlib');
  }

  async function runZlibSearch({ page = 1, append = false } = {}) {
    const zlib = zlibBridge();
    if (!zlib || typeof zlib.search !== 'function') {
      state.zlib.error = 'Z-Library bridge is unavailable.';
      paint(state.host, 'zlib');
      return;
    }
    const query = (state.zlib.query || '').trim();
    if (query.length < 2) {
      state.zlib.error = 'Type at least two characters to search Z-Library.';
      paint(state.host, 'zlib');
      return;
    }
    state.zlib.page = page;
    state.zlib.loading = true;
    state.zlib.error = null;
    if (!append) state.zlib.results = [];
    paint(state.host, 'zlib');

    const f = state.zlib.filters;
    const params = {
      query,
      page,
      limit: 24,
      order: f.order || 'popular',
      extensions: f.extensions ? [f.extensions] : undefined,
      languages: f.languages ? [f.languages] : undefined,
      yearFrom: f.yearFrom ? Number(f.yearFrom) : undefined,
      yearTo: f.yearTo ? Number(f.yearTo) : undefined
    };

    try {
      const res = await zlib.search(params);
      state.zlib.loading = false;
      if (!res || res.ok === false) {
        state.zlib.error = (res && res.error) || 'Z-Library search failed.';
        paint(state.host, 'zlib');
        return;
      }
      const books = Array.isArray(res.books)
        ? res.books
        : (Array.isArray(res.items)
          ? res.items
          : (res.value && Array.isArray(res.value.books)
            ? res.value.books
            : (res.value && Array.isArray(res.value.items) ? res.value.items : [])));
      state.zlib.results = append ? [...state.zlib.results, ...books] : books;
      state.zlib.total = Number(res.totalItems ?? res.total ?? (res.value && (res.value.totalItems ?? res.value.total)) ?? state.zlib.results.length);
      state.zlib.hasMore = Boolean(
        res.hasMore
        || (res.value && res.value.hasMore)
        || (res.totalPages && (res.page || 1) < res.totalPages)
        || (res.value && res.value.totalPages && (res.value.page || 1) < res.value.totalPages)
      );
    } catch (err) {
      state.zlib.loading = false;
      state.zlib.error = (err && err.message) || 'Z-Library search failed.';
    }
    paint(state.host, 'zlib');
  }

  function formatZlibPhase(phase) {
    const p = String(phase || '').toLowerCase();
    if (p === 'start') return 'Starting…';
    if (p === 'resolving') return 'Resolving…';
    if (p === 'downloading') return 'Downloading…';
    if (p === 'verifying') return 'Verifying…';
    if (p === 'importing') return 'Importing…';
    if (p === 'done') return 'Imported';
    if (p === 'failed') return 'Failed';
    if (p === 'cancelled') return 'Cancelled';
    return 'Working…';
  }

  async function downloadZlibItem(item) {
    const zlib = zlibBridge();
    if (!zlib || typeof zlib.download !== 'function' || !item) return;
    const key = zlibItemKey(item);
    if (!key) return;

    const status = state.zlib.status || (typeof zlib.status === 'function' ? await zlib.status().catch(() => null) : null);
    if (status && status.ok !== false) state.zlib.status = status;
    if (status && status.configured === false) {
      toast('Sign in to Z-Library in Settings → Z-Library first.');
      if (window.Settings && typeof window.Settings.open === 'function') window.Settings.open('zlib');
      return;
    }

    state.zlib.downloads.set(key, {
      id: item.id,
      hash: item.hash,
      phase: 'resolving',
      received: 0,
      total: Number(item.sizeBytes) || 0,
      percent: 0,
      error: null
    });
    if (state.pane === 'zlib') paint(state.host, 'zlib');

    try {
      const res = await zlib.download({
        id: item.id,
        hash: item.hash,
        title: item.title || null,
        folderId: state.zlib.targetFolderId || undefined,
        record: {
          title: item.title || null,
          authors: item.authors || [],
          year: item.year || null,
          publisher: item.publisher || null,
          description: item.description || null,
          pages: item.pages || null,
          sizeBytes: item.sizeBytes || null,
          extension: item.extension || null,
          isbn: item.isbn || null,
          language: item.language || null,
          coverUrl: item.coverUrl || null
        }
      });

      if (!res || res.ok === false) {
        const msg = (res && res.error) || 'Could not download book.';
        state.zlib.downloads.set(key, {
          ...(state.zlib.downloads.get(key) || {}),
          phase: 'failed',
          error: msg,
          code: res && res.code
        });
        if (res && res.code === 'auth' && window.Settings && typeof window.Settings.open === 'function') {
          window.Settings.open('zlib');
        }
        toast(msg);
      } else {
        const ext = String(res.format || item.extension || '').toLowerCase();
        state.zlib.downloads.set(key, {
          ...(state.zlib.downloads.get(key) || {}),
          phase: 'done',
          percent: 100,
          received: res.bytes || Number(item.sizeBytes) || 0,
          total: res.bytes || Number(item.sizeBytes) || 0,
          bookId: res.bookId || null,
          format: ext || null,
          filePath: res.path || res.filePath || null,
          error: null
        });
        toast(res.reused ? 'Already in your library' : `Imported “${String(item.title || 'Book').slice(0, 48)}”`);
        if (window.Library && typeof window.Library.refresh === 'function') {
          void window.Library.refresh();
        }
      }
    } catch (err) {
      const msg = (err && err.message) || 'Download failed.';
      state.zlib.downloads.set(key, {
        ...(state.zlib.downloads.get(key) || {}),
        phase: 'failed',
        error: msg
      });
      toast(msg);
    }
    if (state.pane === 'zlib') paint(state.host, 'zlib');
  }

  async function cancelZlibDownload(item) {
    const zlib = zlibBridge();
    if (!zlib || !item) return;
    const key = zlibItemKey(item);
    const fn = zlib.cancelDownload || zlib.cancel;
    if (typeof fn === 'function') {
      try { await fn(item.id != null ? item.id : key); } catch (_) {}
    }
    state.zlib.downloads.set(key, {
      ...(state.zlib.downloads.get(key) || {}),
      phase: 'cancelled',
      error: null
    });
    if (state.pane === 'zlib') paint(state.host, 'zlib');
  }

  function loadZlibCoverInto(url, container, title, extension) {
    const renderFallback = () => {
      container.replaceChildren();
      const ph = el('div', 'hub-zlib-card__cover-placeholder');
      ph.appendChild(el('span', 'hub-zlib-card__cover-ext', String(extension || 'BOOK').toUpperCase()));
      ph.appendChild(el('span', 'hub-zlib-card__cover-mono', String(title || 'Z').trim().slice(0, 1).toUpperCase()));
      container.appendChild(ph);
    };

    if (!url) {
      renderFallback();
      return;
    }
    const cached = zlibCoverCache.get(url);
    if (cached && cached !== 'error') {
      const img = el('img', 'hub-zlib-card__cover-img');
      img.src = cached;
      img.alt = '';
      img.addEventListener('error', renderFallback);
      container.replaceChildren(img);
      return;
    }
    renderFallback();
    if (cached === 'error') return;

    const attachResolved = (promise) => {
      void promise.then((dataUrl) => {
        if (dataUrl && container.isConnected) {
          const img = el('img', 'hub-zlib-card__cover-img');
          img.src = dataUrl;
          img.alt = '';
          img.addEventListener('error', renderFallback);
          container.replaceChildren(img);
        }
      });
    };

    const existingPromise = zlibCoverPending.get(url);
    if (existingPromise) {
      attachResolved(existingPromise);
      return;
    }

    const zlib = zlibBridge();
    if (!zlib || typeof zlib.cover !== 'function') return;
    const promise = zlib.cover(url).then((res) => {
      const dataUrl = res && res.ok !== false ? (res.dataUrl || res.value || (typeof res === 'string' ? res : null)) : null;
      zlibCoverPending.delete(url);
      if (dataUrl) {
        zlibCoverCache.set(url, dataUrl);
        return dataUrl;
      }
      zlibCoverCache.set(url, 'error');
      return null;
    }).catch(() => {
      zlibCoverPending.delete(url);
      zlibCoverCache.set(url, 'error');
      return null;
    });
    zlibCoverPending.set(url, promise);
    attachResolved(promise);
  }

  function openZlibDetailSheet(item) {
    const existing = document.getElementById('hubZlibDetailSheet');
    if (existing) existing.remove();
    const sheet = el('div', 'hub-sheet hub-zlib-detail');
    sheet.id = 'hubZlibDetailSheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', item.title || 'Book details');

    const closeSheet = () => {
      sheet.remove();
      document.removeEventListener('keydown', onKey, true);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeSheet();
      }
    };

    const head = el('header', 'hub-sheet__head');
    head.appendChild(el('h3', 'hub-sheet__title', item.title || 'Book details'));
    head.appendChild(button(null, { className: 'iconbtn iconbtn--sm', icon: 'close', ariaLabel: 'Close', onClick: closeSheet }));
    sheet.appendChild(head);

    const body = el('div', 'hub-sheet__body hub-zlib-detail__body');
    const hero = el('div', 'hub-zlib-detail__hero');
    const coverBox = el('div', 'hub-zlib-detail__cover');
    loadZlibCoverInto(item.coverUrl, coverBox, item.title, item.extension);
    hero.appendChild(coverBox);

    const metaCol = el('div', 'hub-zlib-detail__meta');
    const authors = authorsLine(item);
    if (authors) metaCol.appendChild(el('p', 'hub-zlib-detail__authors', authors));
    const specs = [
      item.year ? `Year: ${item.year}` : null,
      item.language ? `Language: ${item.language}` : null,
      item.extension ? `Format: ${String(item.extension).toUpperCase()}` : null,
      item.filesize || (item.sizeBytes ? formatBytes(item.sizeBytes) : null) ? `Size: ${item.filesize || formatBytes(item.sizeBytes)}` : null,
      item.publisher ? `Publisher: ${item.publisher}` : null,
      item.isbn ? `ISBN: ${item.isbn}` : null
    ].filter(Boolean);
    if (specs.length) {
      const list = el('div', 'hub-zlib-detail__specs');
      for (const s of specs) list.appendChild(el('span', 'hub-zlib-detail__spec', s));
      metaCol.appendChild(list);
    }
    const catsWrap = el('div', 'hub-zlib-detail__cats');
    if (Array.isArray(item.categories) && item.categories.length) {
      for (const c of item.categories.slice(0, 6)) catsWrap.appendChild(el('span', 'hub-zlib-tag', c));
    }
    metaCol.appendChild(catsWrap);
    hero.appendChild(metaCol);
    body.appendChild(hero);

    const descEl = el('p', 'hub-zlib-detail__desc', item.description || 'Loading full description…');
    body.appendChild(descEl);
    sheet.appendChild(body);

    const foot = el('div', 'hub-sheet__foot');
    foot.appendChild(button('Download & Import', {
      className: 'btn btn--primary btn--sm',
      icon: 'download',
      onClick: () => {
        closeSheet();
        void downloadZlibItem(item);
      }
    }));
    if (item.readOnlineUrl) {
      foot.appendChild(button('Read online', {
        className: 'btn btn--ghost btn--sm',
        icon: 'compass',
        onClick: () => {
          const zlib = zlibBridge();
          if (zlib && typeof zlib.openExternal === 'function') void zlib.openExternal(item.readOnlineUrl);
        }
      }));
    }
    sheet.appendChild(foot);
    document.body.appendChild(sheet);
    document.addEventListener('keydown', onKey, true);
    const closeBtn = sheet.querySelector('.iconbtn');
    if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus({ preventScroll: true });

    const zlib = zlibBridge();
    if (zlib && typeof zlib.detail === 'function' && item.id && item.hash) {
      void zlib.detail({ id: item.id, hash: item.hash }).then((res) => {
        const full = res && res.ok !== false ? (res.book || res.value || res) : null;
        if (!full || !sheet.isConnected) return;
        if (full.description) descEl.textContent = full.description;
        else if (!item.description) descEl.textContent = 'No description available.';
        if (Array.isArray(full.categories) && full.categories.length && !catsWrap.childElementCount) {
          for (const c of full.categories.slice(0, 6)) catsWrap.appendChild(el('span', 'hub-zlib-tag', c));
        }
      }).catch(() => {
        if (sheet.isConnected && !item.description) descEl.textContent = 'No description available.';
      });
    } else if (!item.description) {
      descEl.textContent = 'No description available.';
    }
  }

  function renderZlibCard(item) {
    const key = zlibItemKey(item);
    const dl = findZlibDownloadState(item);
    const isActive = dl && ['start', 'resolving', 'downloading', 'verifying', 'importing'].includes(dl.phase);
    const card = el('article', 'hub-zlib-card');
    card.dataset.zlibKey = key;

    const coverBox = el('div', 'hub-zlib-card__cover');
    loadZlibCoverInto(item.coverUrl, coverBox, item.title, item.extension);
    card.appendChild(coverBox);

    const body = el('div', 'hub-zlib-card__body');
    const titleRow = el('div', 'hub-zlib-card__title-row');
    const ext = String(item.extension || '').toUpperCase();
    if (ext) {
      const extCls = ext === 'PDF' ? 'hub-zlib-badge--pdf' : ext === 'EPUB' ? 'hub-zlib-badge--epub' : '';
      titleRow.appendChild(el('span', `hub-badge hub-zlib-badge ${extCls}`.trim(), ext));
    }
    titleRow.appendChild(el('h3', 'hub-card__title', item.title || 'Untitled'));
    body.appendChild(titleRow);

    const metaBits = [
      authorsLine(item),
      item.year,
      item.language,
      item.filesize || (item.sizeBytes ? formatBytes(item.sizeBytes) : null),
      item.publisher
    ].filter(Boolean);
    if (metaBits.length) body.appendChild(el('p', 'hub-card__meta', metaBits.join(' · ')));

    if (item.description) {
      body.appendChild(el('p', 'hub-card__abstract', item.description));
    }

    if (dl && dl.phase && dl.phase !== 'failed' && dl.phase !== 'cancelled') {
      const prog = el('div', 'hub-zlib-progress');
      const pct = Number.isFinite(dl.percent) ? Math.max(0, Math.min(100, Math.round(dl.percent))) : 0;
      const bar = el('div', 'hub-zlib-progress__track');
      const fill = el('div', 'hub-zlib-progress__fill');
      fill.style.width = `${pct}%`;
      bar.appendChild(fill);
      prog.appendChild(bar);
      const stats = [formatZlibPhase(dl.phase), `${pct}%`];
      if (dl.received > 0) {
        stats.push(dl.total > 0 ? `${formatBytes(dl.received)} / ${formatBytes(dl.total)}` : formatBytes(dl.received));
      }
      const metaRow = el('div', 'hub-zlib-progress__meta');
      metaRow.appendChild(el('span', null, stats.join(' · ')));
      if (isActive) {
        metaRow.appendChild(button('Cancel', {
          className: 'btn btn--ghost btn--xs',
          onClick: () => void cancelZlibDownload(item)
        }));
      }
      prog.appendChild(metaRow);
      body.appendChild(prog);
    }

    if (dl && dl.phase === 'failed' && dl.error) {
      const errBox = el('div', 'hub-zlib-card__error');
      errBox.appendChild(el('span', null, dl.error));
      errBox.appendChild(button('Retry', {
        className: 'btn btn--ghost btn--xs',
        onClick: () => void downloadZlibItem(item)
      }));
      body.appendChild(errBox);
    }

    const actions = el('div', 'hub-card__actions');
    if (dl && dl.bookId) {
      const fmt = String(dl.format || item.extension || '').toLowerCase();
      if (fmt === 'pdf') {
        actions.appendChild(button('Open in Reader', {
          className: 'btn btn--primary btn--xs',
          icon: 'book',
          onClick: () => {
            if (window.Library && typeof window.Library.openBook === 'function') {
              void window.Library.openBook({ id: dl.bookId });
            } else if (window.flipbook && typeof window.flipbook.openBook === 'function') {
              void window.flipbook.openBook(dl.bookId);
            }
          }
        }));
      }
      actions.appendChild(button('Add to Folder', {
        className: 'btn btn--ghost btn--xs',
        icon: 'folder',
        onClick: () => {
          if (window.Library && typeof window.Library.assignCollection === 'function') {
            window.Library.assignCollection({ id: dl.bookId, title: item.title });
          } else {
            toast('Book imported to library');
          }
        }
      }));
    } else {
      actions.appendChild(button(isActive ? 'Downloading…' : 'Download & Import', {
        className: 'btn btn--primary btn--xs',
        icon: 'download',
        disabled: isActive,
        onClick: () => void downloadZlibItem(item)
      }));
    }

    actions.appendChild(button('Details', {
      className: 'btn btn--ghost btn--xs',
      icon: 'note',
      onClick: () => openZlibDetailSheet(item)
    }));

    if (item.readOnlineUrl) {
      actions.appendChild(button('Read online', {
        className: 'btn btn--ghost btn--xs',
        icon: 'compass',
        onClick: () => {
          const zlib = zlibBridge();
          if (zlib && typeof zlib.openExternal === 'function') void zlib.openExternal(item.readOnlineUrl);
        }
      }));
    }

    body.appendChild(actions);
    card.appendChild(body);
    return card;
  }

  function buildZlibPane() {
    const wrap = el('div', 'hub-search hub-zlib-wrap');
    wrap.appendChild(buildTopNav());

    const main = el('div', 'hub-zlib');
    const banner = el('header', 'hub-zlib__banner');
    const intro = el('div', 'hub-zlib__intro');
    const titleRow = el('div', 'hub-zlib__title-row');
    titleRow.appendChild(el('h2', 'hub-head__title', 'Z-Library'));
    titleRow.appendChild(el('span', 'hub-zlib__eyebrow', 'Direct Catalogue'));
    intro.appendChild(titleRow);
    intro.appendChild(el('p', 'hub-head__sub', 'Search books, inspect metadata, and import directly into your Flipbook library and folders.'));
    banner.appendChild(intro);

    const statusBar = el('div', 'hub-zlib__status-row');
    const st = state.zlib.status;
    const configured = Boolean(st && st.configured);
    const pill = el('span', `hub-zlib__status-pill ${configured ? 'is-ok' : 'is-warn'}`, configured ? 'Configured' : 'Not signed in');
    statusBar.appendChild(pill);
    if (st && (st.domain || st.mirror)) {
      statusBar.appendChild(el('span', 'hub-zlib__meta-pill', st.domain || st.mirror));
    }
    if (st && st.quota && st.quota.downloadLimit != null) {
      const limit = Number(st.quota.downloadLimit) || 0;
      const used = Number(st.quota.downloadsToday) || 0;
      const remaining = limit > 0 ? Math.max(0, limit - used) : '—';
      statusBar.appendChild(el('span', 'hub-zlib__meta-pill', `Quota: ${remaining} / ${limit}`));
    } else if (st && st.downloadsLimit != null) {
      const left = st.downloadsLeft != null ? st.downloadsLeft : '—';
      statusBar.appendChild(el('span', 'hub-zlib__meta-pill', `Quota: ${left} / ${st.downloadsLimit}`));
    }
    if (state.zlib.probeResult) {
      statusBar.appendChild(el('span', 'hub-zlib__meta-pill', state.zlib.probeResult));
    }
    const zlib = zlibBridge();
    statusBar.appendChild(button(state.zlib.verifying ? 'Verifying…' : 'Verify', {
      className: 'btn btn--ghost btn--xs',
      disabled: state.zlib.verifying || !zlib || typeof zlib.verify !== 'function',
      onClick: async () => {
        if (!zlib || typeof zlib.verify !== 'function') return;
        state.zlib.verifying = true;
        paint(state.host, 'zlib');
        try {
          const res = await zlib.verify();
          if (res && res.ok !== false) {
            state.zlib.status = { ...(state.zlib.status || {}), ...res, configured: true };
            toast('Z-Library account verified');
          } else {
            toast((res && res.error) || 'Verification failed');
          }
        } catch (err) {
          toast((err && err.message) || 'Verification failed');
        }
        state.zlib.verifying = false;
        paint(state.host, 'zlib');
      }
    }));
    statusBar.appendChild(button(state.zlib.probing ? 'Probing…' : 'Probe Mirrors', {
      className: 'btn btn--ghost btn--xs',
      disabled: state.zlib.probing || !zlib || typeof zlib.probeMirrors !== 'function',
      onClick: async () => {
        if (!zlib || typeof zlib.probeMirrors !== 'function') return;
        state.zlib.probing = true;
        paint(state.host, 'zlib');
        try {
          const res = await zlib.probeMirrors();
          const mirrors = (res && Array.isArray(res.mirrors) ? res.mirrors : (res && Array.isArray(res.results) ? res.results : []));
          const okCount = mirrors.filter((m) => m && (m.status === 'healthy' || m.ok === true)).length;
          state.zlib.probeResult = mirrors.length ? `${okCount}/${mirrors.length} mirrors up` : (res && res.domain ? `Active: ${res.domain}` : 'Probe complete');
        } catch (_) {
          state.zlib.probeResult = 'Mirror probe failed';
        }
        state.zlib.probing = false;
        paint(state.host, 'zlib');
      }
    }));
    statusBar.appendChild(button('Settings', {
      className: 'btn btn--ghost btn--xs',
      icon: 'tune',
      onClick: () => {
        if (window.Settings && typeof window.Settings.open === 'function') window.Settings.open('zlib');
      }
    }));
    banner.appendChild(statusBar);
    main.appendChild(banner);

    const toolbar = el('div', 'hub-zlib__toolbar');
    const form = el('form', 'hub-bar');
    const input = el('input', 'hub-input');
    input.type = 'search';
    input.placeholder = 'Search Z-Library by title, author, ISBN, or topic…';
    input.value = state.zlib.query || '';
    input.setAttribute('aria-label', 'Search Z-Library');
    input.dataset.focusKey = 'zlib-search';
    input.addEventListener('input', () => { state.zlib.query = input.value; });
    form.appendChild(input);
    const submit = button('Search', { className: 'btn btn--primary btn--sm', icon: 'search' });
    submit.type = 'submit';
    form.appendChild(submit);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      state.zlib.query = input.value.trim();
      void runZlibSearch();
    });
    toolbar.appendChild(form);

    const filters = el('div', 'hub-zlib__filters');
    const extSel = el('select', 'hub-select');
    extSel.setAttribute('aria-label', 'Format filter');
    for (const [val, lbl] of [['', 'All formats'], ['pdf', 'PDF'], ['epub', 'EPUB']]) {
      const opt = el('option', null, lbl);
      opt.value = val;
      if (state.zlib.filters.extensions === val) opt.selected = true;
      extSel.appendChild(opt);
    }
    extSel.addEventListener('change', () => {
      state.zlib.filters.extensions = extSel.value;
      if (state.zlib.query.trim().length >= 2) void runZlibSearch();
    });
    filters.appendChild(extSel);

    const langSel = el('select', 'hub-select');
    langSel.setAttribute('aria-label', 'Language filter');
    for (const [val, lbl] of [['', 'Any language'], ['english', 'English'], ['german', 'German'], ['french', 'French'], ['spanish', 'Spanish'], ['russian', 'Russian'], ['chinese', 'Chinese'], ['japanese', 'Japanese']]) {
      const opt = el('option', null, lbl);
      opt.value = val;
      if (state.zlib.filters.languages === val) opt.selected = true;
      langSel.appendChild(opt);
    }
    langSel.addEventListener('change', () => {
      state.zlib.filters.languages = langSel.value;
      if (state.zlib.query.trim().length >= 2) void runZlibSearch();
    });
    filters.appendChild(langSel);

    const orderSel = el('select', 'hub-select');
    orderSel.setAttribute('aria-label', 'Sort order');
    for (const [val, lbl] of [['popular', 'Popular'], ['bestmatch', 'Best match'], ['newest', 'Newest'], ['year', 'Year']]) {
      const opt = el('option', null, lbl);
      opt.value = val;
      if (state.zlib.filters.order === val) opt.selected = true;
      orderSel.appendChild(opt);
    }
    orderSel.addEventListener('change', () => {
      state.zlib.filters.order = orderSel.value;
      if (state.zlib.query.trim().length >= 2) void runZlibSearch();
    });
    filters.appendChild(orderSel);

    const folderWrap = el('label', 'hub-zlib__folder-pick');
    folderWrap.appendChild(el('span', null, 'Import to:'));
    const folderSel = el('select', 'hub-select');
    folderSel.setAttribute('aria-label', 'Target folder');
    const rootOpt = el('option', null, 'Library (no folder)');
    rootOpt.value = '';
    folderSel.appendChild(rootOpt);
    for (const folder of state.zlib.folders || []) {
      const opt = el('option', null, folder.name || folder.title || `Folder ${folder.id}`);
      opt.value = String(folder.id);
      if (String(state.zlib.targetFolderId) === String(folder.id)) opt.selected = true;
      folderSel.appendChild(opt);
    }
    folderSel.addEventListener('change', () => {
      state.zlib.targetFolderId = folderSel.value;
    });
    folderWrap.appendChild(folderSel);
    filters.appendChild(folderWrap);
    toolbar.appendChild(filters);
    main.appendChild(toolbar);

    const results = el('div', 'hub-results hub-zlib__results');
    results.setAttribute('aria-live', 'polite');
    results.setAttribute('aria-busy', state.zlib.loading ? 'true' : 'false');
    if (state.zlib.loading && !state.zlib.results.length) {
      results.appendChild(skeletonCards(4));
    } else if (state.zlib.error) {
      results.appendChild(emptyState('Z-Library search failed', state.zlib.error, 'Retry', () => void runZlibSearch()));
    } else if (!state.zlib.results.length) {
      results.appendChild(emptyState(
        'Search Z-Library',
        'Enter a title, author, or ISBN above. Downloaded PDFs open directly in Flipbook and can be routed straight into a folder.'
      ));
    } else {
      for (const item of state.zlib.results) {
        results.appendChild(renderZlibCard(item));
      }
      if (state.zlib.hasMore) {
        const pag = el('div', 'hub-pagination');
        pag.appendChild(button('Load more results', {
          className: 'btn btn--ghost btn--sm',
          onClick: () => void runZlibSearch({ page: state.zlib.page + 1, append: true })
        }));
        results.appendChild(pag);
      }
    }
    main.appendChild(results);
    wrap.appendChild(main);
    return wrap;
  }

  function buildLibgenPane() {
    const wrap = el('div', 'hub-search hub-libgen-wrap');
    wrap.appendChild(buildTopNav());
    if (window.LibgenPane && typeof window.LibgenPane.build === 'function') {
      if (typeof window.LibgenPane.subscribe === 'function') window.LibgenPane.subscribe();
      wrap.appendChild(window.LibgenPane.build({
        el,
        icon,
        button,
        toast,
        paint: () => paint(state.host, 'libgen')
      }));
    } else {
      wrap.appendChild(emptyState('LibGen unavailable', 'The LibGen pane module did not load.'));
    }
    return wrap;
  }

  function buildShell() {
    const isExploreSurface = state.pane === 'search' || state.pane === 'export';
    const shell = el('div', `hub-shell${isExploreSurface ? ' hub-shell--explore' : ''}`);
    shell.appendChild(buildRail());
    const pane = el('section', `hub-pane hub-pane--${state.pane}`);
    pane.setAttribute('aria-label', paneById(state.pane).label);
    if (state.pane === 'search') pane.appendChild(buildSearchPane('search'));
    if (state.pane === 'export') pane.appendChild(buildExportPane());
    if (state.pane === 'libgen') pane.appendChild(buildLibgenPane());
    if (state.pane === 'papers') pane.appendChild(buildSearchPane('papers'));
    if (state.pane === 'books') pane.appendChild(buildSearchPane('books'));
    if (state.pane === 'zlib') pane.appendChild(buildZlibPane());
    if (state.pane === 'browse') pane.appendChild(buildBrowsePane());
    if (state.pane === 'engines') pane.appendChild(buildEnginesPane());
    if (state.pane === 'wiki') pane.appendChild(buildWikiPane());
    if (state.pane === 'ai') pane.appendChild(buildAiPane());
    if (state.pane === 'downloads') pane.appendChild(buildDownloadsPane());
    shell.appendChild(pane);
    return shell;
  }

  function buildRail() {
    const rail = el('nav', 'hub-rail');
    rail.setAttribute('aria-label', 'Discovery sections');
    rail.setAttribute('role', 'tablist');
    const head = el('div', 'hub-rail__head');
    head.appendChild(el('h1', 'hub-rail__title', 'Discovery'));
    head.appendChild(el('p', 'hub-rail__sub', 'Search, read and acquire'));
    head.appendChild(button('Unified Studio', {
      className: 'btn btn--ghost btn--xs hub-rail__unified',
      icon: 'compass',
      title: 'Open the Unified Discovery workspace',
      onClick: () => openInUnifiedDiscovery('feed', state.query.search || state.explore.query || '')
    }));
    rail.appendChild(head);

    const paneMap = new Map(PANES.map((p) => [p.id, p]));
    const RAIL_GROUPS = [
      { id: 'curated', label: 'Curated', panes: ['search', 'export'] },
      { id: 'catalogs', label: 'Direct Catalogs', panes: ['libgen', 'zlib', 'books'] },
      { id: 'research', label: 'Research', panes: ['papers', 'engines', 'wiki', 'browse'] },
      { id: 'workspace', label: 'Workspace', panes: ['ai', 'downloads'] }
    ];

    for (let gIdx = 0; gIdx < RAIL_GROUPS.length; gIdx++) {
      const grp = RAIL_GROUPS[gIdx];
      if (gIdx > 0) {
        const divider = el('div', 'hub-rail__divider');
        divider.setAttribute('role', 'separator');
        rail.appendChild(divider);
      }
      const grpLabel = el('div', 'hub-rail__group-label', grp.label);
      grpLabel.setAttribute('role', 'presentation');
      grpLabel.setAttribute('aria-hidden', 'true');
      rail.appendChild(grpLabel);

      for (const paneId of grp.panes) {
        const pane = paneMap.get(paneId);
        if (!pane) continue;
        const extraCls = pane.id === 'search'
          ? 'hub-tab--explore'
          : pane.id === 'export'
            ? 'hub-tab--export'
            : pane.id === 'zlib'
              ? 'hub-tab--zlib'
              : pane.id === 'libgen'
                ? 'hub-tab--libgen'
                : '';
        const btn = el('button', `hub-tab ${extraCls}`.trim());
        btn.type = 'button';
        const selected = pane.id === state.pane;
        btn.classList.toggle('is-active', selected);
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', selected ? 'true' : 'false');
        btn.tabIndex = selected ? 0 : -1;
        btn.dataset.focusKey = 'rail-' + pane.id;
        btn.title = pane.hint;
        btn.appendChild(icon(pane.icon));
        btn.appendChild(el('span', 'hub-tab__label', pane.label));
        if (pane.id === 'search') {
          btn.appendChild(el('span', 'hub-tab__badge hub-tab__badge--explore', 'Feed'));
        }
        if (pane.id === 'downloads') {
          const active = state.downloads.stats ? state.downloads.stats.queued + state.downloads.stats.running : 0;
          if (active > 0) btn.appendChild(el('span', 'hub-tab__count', String(active)));
        }
        if (pane.id === 'zlib') {
          let activeZlib = 0;
          for (const dl of state.zlib.downloads.values()) {
            if (dl && ['start', 'resolving', 'downloading', 'verifying', 'importing'].includes(dl.phase)) activeZlib += 1;
          }
          if (activeZlib > 0) btn.appendChild(el('span', 'hub-tab__count', String(activeZlib)));
        }
        if (pane.id === 'search' && state.selection.size > 0) btn.appendChild(el('span', 'hub-tab__count', String(state.selection.size)));
        btn.addEventListener('click', () => {
          if (pane.id === state.pane) return;
          state.pane = pane.id;
          if (pane.id === 'search') {
            state.subview = 'discover';
            state.query.search = '';
            state.results.search = null;
          }
          else if (pane.id === 'export') state.subview = 'export';
          else if (pane.id === 'papers') state.subview = 'papers';
          else if (pane.id === 'books') state.subview = 'books';
          else if (pane.id === 'zlib') state.subview = 'zlib';
          else if (pane.id === 'downloads') state.subview = 'downloads';
          else if (pane.id === 'engines') state.subview = 'engines';
          else if (pane.id === 'wiki') state.subview = 'wiki';
          if (window.Store && typeof window.Store.openDiscovery === 'function') window.Store.openDiscovery(pane.id);
          paint(state.host, pane.id);
          if (pane.id === 'search' || pane.id === 'export') void loadExploreRecommendations();
          if (pane.id === 'zlib') void loadZlibContext();
        });
        rail.appendChild(btn);
      }
    }

    const foot = el('div', 'hub-rail__foot');
    const concurrency = el('label', 'hub-rail__setting');
    concurrency.appendChild(el('span', null, 'Parallel downloads'));
    const select = el('select', 'hub-select');
    for (let n = 1; n <= 8; n += 1) {
      const opt = el('option', null, `${n} at a time`);
      opt.value = String(n);
      if (n === state.concurrency) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', async () => {
      const value = Number(select.value) || 4;
      state.concurrency = value;
      const res = await api.setConcurrency(value);
      if (res && res.ok === false) toast(res.error || 'Could not change that.');
    });
    concurrency.appendChild(select);
    foot.appendChild(concurrency);

    const stats = state.downloads.stats;
    if (stats && (stats.running > 0 || stats.queued > 0)) {
      foot.appendChild(el('p', 'hub-rail__rate', `${stats.running} running · ${formatRate(stats.bytesPerSecond)}`));
    }
    rail.appendChild(foot);
    return rail;
  }

  // ---------------------------------------------------------------- search --

  function buildSearchPane(kind) {
    const wrap = el('div', 'hub-search');
    wrap.appendChild(buildTopNav());

    if (kind === 'search') {
      if (state.subview === 'journals') {
        wrap.appendChild(buildJournalsPane());
        return wrap;
      }
      if (state.subview === 'topics') {
        wrap.appendChild(buildTopicsPane());
        return wrap;
      }
      if (state.subview === 'collections') {
        wrap.appendChild(buildCollectionsPane());
        return wrap;
      }
      if (state.subview === 'saved') {
        wrap.appendChild(buildSavedPane());
        return wrap;
      }
      if (state.subview === 'history') {
        wrap.appendChild(buildHistoryPane());
        return wrap;
      }
      if ((state.subview === 'discover' || !state.subview) && !state.results.search && !state.loading.search) {
        wrap.appendChild(buildDiscoveryDashboard());
        return wrap;
      }
    }

    const header = el('header', 'hub-head');
    const titles = {
      search: ['Search everything', 'Search 20 research repositories, preprints and catalogues simultaneously'],
      papers: ['Papers', 'arXiv, OpenAlex, Semantic Scholar, Crossref and open access preprints'],
      books: ['Books', 'Anna’s Archive, Google Books, Open Library, Internet Archive']
    };
    const [title, sub] = titles[kind] || ['Search', ''];
    const textWrap = el('div', 'hub-head__text');
    textWrap.appendChild(el('h2', 'hub-head__title', title));
    textWrap.appendChild(el('p', 'hub-head__sub', sub));
    header.appendChild(textWrap);

    const actions = el('div', 'hub-head__actions');
    if (state.results[kind]) {
      actions.appendChild(el('span', 'hub-head__meta', `${state.results[kind].items.length} shown · ${state.results[kind].tookMs || 0} ms`));
    }
    if (kind === 'search') {
      actions.appendChild(button('Discover Home', {
        className: 'btn btn--ghost btn--xs',
        icon: 'sparkles',
        title: 'Back to Discovery Dashboard',
        onClick: () => {
          state.subview = 'discover';
          state.results.search = null;
          state.query.search = '';
          paint(state.host, 'search');
          void loadExploreRecommendations();
        }
      }));
    }
    header.appendChild(actions);
    wrap.appendChild(header);

    const bar = el('form', 'hub-bar hub-search-toolbar');
    const inputWrap = el('div', 'hub-bar__input-wrap');
    const input = el('input', 'hub-input');
    input.type = 'search';
    input.placeholder = kind === 'books'
      ? 'Title, author, ISBN or MD5'
      : 'Natural query, title, author, DOI, ISBN, arXiv ID, or subject...';
    input.value = state.query[kind] || '';
    input.setAttribute('aria-label', 'Search query');
    input.dataset.focusKey = 'search-results-' + kind;
    inputWrap.appendChild(input);

    // Suggestions container
    const suggBox = el('div', 'hub-suggestions-dropdown');
    suggBox.style.display = 'none';
    inputWrap.appendChild(suggBox);

    let suggestTimer = null;
    let chooseSuggestion = () => {};
    function renderSuggestions(list) {
      chooseSuggestion = (s) => {
        input.value = s;
        state.query[kind] = s;
        suggBox.style.display = 'none';
        void runSearch(kind);
      };
      if (!list || !list.length) {
        suggBox.style.display = 'none';
        suggBox.replaceChildren();
        return;
      }
      suggBox.replaceChildren();
      for (const s of list) {
        const item = el('div', 'hub-suggestion-item');
        item.appendChild(icon('search', 'hub-suggestion-item__icon'));
        item.appendChild(el('span', null, s));
        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          chooseSuggestion(s);
        });
        suggBox.appendChild(item);
      }
      suggBox.style.display = 'block';
    }

    input.addEventListener('input', () => {
      state.query[kind] = input.value;
      clearTimeout(suggestTimer);
      const q = input.value.trim();
      if (q.length >= 2) {
        suggestTimer = setTimeout(async () => {
          try {
            const res = await api.suggestions(q);
            if (res && res.ok) {
              renderSuggestions(suggestionList(res.value));
            }
          } catch {
            renderSuggestions([]);
          }
        }, 150);
      } else {
        renderSuggestions([]);
      }
    });

    input.addEventListener('blur', () => {
      setTimeout(() => { suggBox.style.display = 'none'; }, 200);
    });
    bindSuggestionKeys(input, suggBox, (item) => chooseSuggestion(item));

    bar.appendChild(inputWrap);

    // Sort selector
    const sort = el('select', 'hub-select hub-select--sort');
    const sortOpts = [
      ['relevance', 'Most relevant'],
      ['newest', 'Newest'],
      ['oldest', 'Oldest'],
      ['cited', 'Most cited'],
      ['updated', 'Recently updated'],
      ['title', 'Title (A–Z)'],
      ['source', 'Source']
    ];
    for (const [value, label] of sortOpts) {
      const opt = el('option', null, label);
      opt.value = value;
      if (state.sort[kind] === value) opt.selected = true;
      sort.appendChild(opt);
    }
    sort.addEventListener('change', () => {
      state.sort[kind] = sort.value;
      if (state.query[kind]) void runSearch(kind);
    });
    bar.appendChild(sort);

    // Filters toggle button
    const activeFilters = countActiveFilters();
    const filterBtn = button(activeFilters > 0 ? `Filters (${activeFilters})` : 'Filters', {
      className: `btn btn--sm ${state.filtersOpen ? 'btn--primary' : 'btn--ghost'}`,
      icon: 'tune',
      title: 'Advanced search filters',
      onClick: () => {
        state.filtersOpen = !state.filtersOpen;
        if (state.filtersOpen) state.historyOpen = false;
        paint(state.host, state.pane);
      }
    });
    bar.appendChild(filterBtn);

    // History button
    const historyBtn = button('History', {
      className: `btn btn--sm ${state.historyOpen ? 'btn--primary' : 'btn--ghost'}`,
      icon: 'clock',
      title: 'Search history and saved searches',
      onClick: async () => {
        state.historyOpen = !state.historyOpen;
        if (state.historyOpen) {
          state.filtersOpen = false;
          const [hRes, sRes] = await Promise.all([api.history(), api.savedSearches()]);
          if (hRes && hRes.ok) state.searchHistory = hRes.value || [];
          if (sRes && sRes.ok) state.savedSearches = sRes.value || [];
        }
        paint(state.host, state.pane);
      }
    });
    bar.appendChild(historyBtn);

    // Search submit button
    const submit = button('Search', { className: 'btn btn--primary btn--sm', icon: 'search' });
    submit.type = 'submit';
    bar.appendChild(submit);

    // Cancel button if searching
    if (state.loading[kind]) {
      const cancel = button('Cancel', {
        className: 'btn btn--ghost btn--sm btn--danger',
        icon: 'close',
        title: 'Cancel this search',
        onClick: () => cancelSearch(kind)
      });
      bar.appendChild(cancel);
    }

    bar.addEventListener('submit', (event) => {
      event.preventDefault();
      suggBox.style.display = 'none';
      state.query[kind] = input.value.trim();
      void runSearch(kind);
    });
    wrap.appendChild(bar);

    // Filter Drawer
    if (state.filtersOpen) {
      wrap.appendChild(buildFilterDrawer(kind));
    }

    // History Drawer
    if (state.historyOpen) {
      wrap.appendChild(buildHistoryDrawer(kind));
    }

    // Typo Bar ("Did you mean?")
    const didYouMean = didYouMeanOf(state.intelligence);
    if (didYouMean) {
      const typoBar = el('div', 'hub-typo-bar');
      typoBar.appendChild(icon('sparkles', 'hub-typo-icon'));
      typoBar.appendChild(el('span', null, 'Did you mean: '));
      const typoLink = el('span', 'hub-typo-link', didYouMean);
      typoLink.setAttribute('role', 'button');
      typoLink.tabIndex = 0;
      const applyTypo = () => {
        state.query[kind] = didYouMean;
        void runSearch(kind);
      };
      typoLink.addEventListener('click', applyTypo);
      typoLink.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          applyTypo();
        }
      });
      typoBar.appendChild(typoLink);
      typoBar.appendChild(el('span', null, '?'));
      wrap.appendChild(typoBar);
    }

    // Related Keywords
    if (state.intelligence && Array.isArray(state.intelligence.relatedKeywords) && state.intelligence.relatedKeywords.length) {
      const relRow = el('div', 'hub-related-row');
      relRow.appendChild(el('span', null, 'Related:'));
      for (const kw of state.intelligence.relatedKeywords.slice(0, 6)) {
        const chip = el('button', 'hub-related-chip', kw);
        chip.type = 'button';
        chip.addEventListener('click', () => {
          state.query[kind] = kw;
          void runSearch(kind);
        });
        relRow.appendChild(chip);
      }
      wrap.appendChild(relRow);
    }

    // Every pane states which sources answered, including the ones that failed.
    // Without this a dead catalogue and a genuine miss both read "No results
    // found", which is the difference between "the book is not there" and "the
    // search never ran".
    if (kind === 'search' || kind === 'books' || kind === 'papers') wrap.appendChild(buildLegs(kind));
    if (kind === 'books') wrap.appendChild(buildBookFilters(kind));

    const body = el('div', 'hub-results');
    body.setAttribute('aria-live', 'polite');
    body.setAttribute('aria-busy', state.loading[kind] ? 'true' : 'false');
    const payload = state.results[kind];
    if (state.loading[kind] && (!payload || !payload.items.length)) {
      body.appendChild(skeletonCards(4));
    } else if (state.error[kind]) {
      body.appendChild(emptyState('That search did not run', state.error[kind], 'Retry', () => runSearch(kind, { force: true })));
    } else if (!payload) {
      body.appendChild(emptyState('Nothing searched yet', kind === 'books'
        ? 'Anna’s Archive is a catalogue of books and papers. Start with a title or an author.'
        : 'Type a natural query, title, author, DOI, or arXiv ID to search 20 research repositories simultaneously.'));
    } else if (!payload.items.length && everyLegFailed(kind)) {
      body.appendChild(emptyState(
        'The catalogue did not answer',
        failedLegs(kind).map((leg) => `${sourceDisplayName(leg.source)}: ${leg.error || 'failed'}`).join(' · '),
        'Try again',
        () => runSearch(kind, { force: true })
      ));
    } else if (!payload.items.length) {
      body.appendChild(emptyState('No results found', `Nothing matched “${payload.query}”. Try fewer keywords or adjusting your filters.`));
    } else {
      for (const item of payload.items) body.appendChild(buildCard(item));
      if (state.hasMore[kind]) {
        const pagWrap = el('div', 'hub-pagination');
        pagWrap.appendChild(button('Load more results', {
          className: 'btn btn--ghost btn--sm',
          onClick: () => runSearch(kind, { page: (state.page[kind] || 1) + 1, append: true })
        }));
        body.appendChild(pagWrap);
      }
    }
    wrap.appendChild(body);

    wrap.appendChild(buildSelectionBar(kind));
    return wrap;
  }

  function buildFilterDrawer(kind) {
    const drawer = el('div', 'hub-filter-drawer');
    const grid = el('div', 'hub-filter-grid');

    // Year range
    const yearGroup = el('div', 'hub-filter-group');
    yearGroup.appendChild(el('label', 'hub-filter-label', 'Publication Year'));
    const yearRow = el('div', 'hub-filter-row');
    const yearFrom = el('input', 'hub-input hub-input--xs');
    yearFrom.type = 'number';
    yearFrom.placeholder = 'From';
    yearFrom.value = state.filters.yearFrom || '';
    yearFrom.addEventListener('change', () => { state.filters.yearFrom = yearFrom.value; });
    const yearTo = el('input', 'hub-input hub-input--xs');
    yearTo.type = 'number';
    yearTo.placeholder = 'To';
    yearTo.value = state.filters.yearTo || '';
    yearTo.addEventListener('change', () => { state.filters.yearTo = yearTo.value; });
    yearRow.appendChild(yearFrom);
    yearRow.appendChild(yearTo);
    yearGroup.appendChild(yearRow);
    grid.appendChild(yearGroup);

    // Author
    const authorGroup = el('div', 'hub-filter-group');
    authorGroup.appendChild(el('label', 'hub-filter-label', 'Author'));
    const authorInput = el('input', 'hub-input hub-input--xs');
    authorInput.placeholder = 'e.g. Bengio, Hinton';
    authorInput.value = state.filters.author || '';
    authorInput.addEventListener('change', () => { state.filters.author = authorInput.value.trim(); });
    authorGroup.appendChild(authorInput);
    grid.appendChild(authorGroup);

    // Research domain
    const domainGroup = el('div', 'hub-filter-group');
    domainGroup.appendChild(el('label', 'hub-filter-label', 'Research Domain'));
    const domainInput = el('input', 'hub-input hub-input--xs');
    domainInput.placeholder = 'e.g. Computer Science';
    domainInput.value = state.filters.domain || '';
    domainInput.addEventListener('change', () => { state.filters.domain = domainInput.value.trim(); });
    domainGroup.appendChild(domainInput);
    grid.appendChild(domainGroup);

    // Repository
    const repoGroup = el('div', 'hub-filter-group');
    repoGroup.appendChild(el('label', 'hub-filter-label', 'Repository'));
    const repoSelect = el('select', 'hub-select hub-select--xs');
    const repos = [
      ['', 'All repositories'],
      ['arxiv', 'arXiv'],
      ['semanticscholar', 'Semantic Scholar'],
      ['openalex', 'OpenAlex'],
      ['crossref', 'Crossref'],
      ['europepmc', 'Europe PMC'],
      ['pubmed', 'PubMed'],
      ['doaj', 'DOAJ'],
      ['openaire', 'OpenAIRE'],
      ['zenodo', 'Zenodo'],
      ['hal', 'HAL'],
      ['osf', 'OSF'],
      ['core', 'CORE'],
      ['googlebooks', 'Google Books'],
      ['openlibrary', 'Open Library'],
      ['archive', 'Internet Archive'],
      ['annas', 'Anna’s Archive']
    ];
    for (const [val, lab] of repos) {
      const opt = el('option', null, lab);
      opt.value = val;
      if (state.filters.repository === val) opt.selected = true;
      repoSelect.appendChild(opt);
    }
    repoSelect.addEventListener('change', () => { state.filters.repository = repoSelect.value; });
    repoGroup.appendChild(repoSelect);
    grid.appendChild(repoGroup);

    // Publication Type
    const typeGroup = el('div', 'hub-filter-group');
    typeGroup.appendChild(el('label', 'hub-filter-label', 'Publication Type'));
    const typeSelect = el('select', 'hub-select hub-select--xs');
    const types = [
      ['', 'All types'],
      ['journal', 'Journal Article'],
      ['conference', 'Conference Paper'],
      ['preprint', 'Preprint'],
      ['book', 'Book / Monograph'],
      ['dissertation', 'Thesis / Dissertation']
    ];
    for (const [val, lab] of types) {
      const opt = el('option', null, lab);
      opt.value = val;
      if (state.filters.publicationType === val) opt.selected = true;
      typeSelect.appendChild(opt);
    }
    typeSelect.addEventListener('change', () => { state.filters.publicationType = typeSelect.value; });
    typeGroup.appendChild(typeSelect);
    grid.appendChild(typeGroup);

    // Language
    const langGroup = el('div', 'hub-filter-group');
    langGroup.appendChild(el('label', 'hub-filter-label', 'Language'));
    const langSelect = el('select', 'hub-select hub-select--xs');
    const langs = [
      ['', 'All languages'],
      ['en', 'English'],
      ['fr', 'French'],
      ['de', 'German'],
      ['es', 'Spanish'],
      ['zh', 'Chinese'],
      ['ru', 'Russian'],
      ['ja', 'Japanese']
    ];
    for (const [val, lab] of langs) {
      const opt = el('option', null, lab);
      opt.value = val;
      if (state.filters.language === val) opt.selected = true;
      langSelect.appendChild(opt);
    }
    langSelect.addEventListener('change', () => { state.filters.language = langSelect.value; });
    langGroup.appendChild(langSelect);
    grid.appendChild(langGroup);

    // Journal
    const journalGroup = el('div', 'hub-filter-group');
    journalGroup.appendChild(el('label', 'hub-filter-label', 'Journal'));
    const journalInput = el('input', 'hub-input hub-input--xs');
    journalInput.placeholder = 'e.g. Nature, Science';
    journalInput.value = state.filters.journal || '';
    journalInput.addEventListener('change', () => { state.filters.journal = journalInput.value.trim(); });
    journalGroup.appendChild(journalInput);
    grid.appendChild(journalGroup);

    // Conference
    const confGroup = el('div', 'hub-filter-group');
    confGroup.appendChild(el('label', 'hub-filter-label', 'Conference'));
    const confInput = el('input', 'hub-input hub-input--xs');
    confInput.placeholder = 'e.g. NeurIPS, ICML, CVPR';
    confInput.value = state.filters.conference || '';
    confInput.addEventListener('change', () => { state.filters.conference = confInput.value.trim(); });
    confGroup.appendChild(confInput);
    grid.appendChild(confGroup);

    // License
    const licGroup = el('div', 'hub-filter-group');
    licGroup.appendChild(el('label', 'hub-filter-label', 'License'));
    const licSelect = el('select', 'hub-select hub-select--xs');
    const lics = [
      ['', 'All licenses'],
      ['open-access', 'Open Access / Creative Commons'],
      ['cc-by', 'CC BY (Attribution)'],
      ['cc-by-sa', 'CC BY-SA (ShareAlike)'],
      ['cc-by-nc', 'CC BY-NC (NonCommercial)'],
      ['public-domain', 'Public Domain']
    ];
    for (const [val, lab] of lics) {
      const opt = el('option', null, lab);
      opt.value = val;
      if (state.filters.license === val) opt.selected = true;
      licSelect.appendChild(opt);
    }
    licSelect.addEventListener('change', () => { state.filters.license = licSelect.value; });
    licGroup.appendChild(licSelect);
    grid.appendChild(licGroup);

    drawer.appendChild(grid);

    // Toggles row (Open Access, PDF available, Peer-reviewed)
    const togglesRow = el('div', 'hub-filter-toggles');

    const oaCheck = el('label', 'hub-filter-checkbox');
    const oaInput = el('input');
    oaInput.type = 'checkbox';
    oaInput.checked = Boolean(state.filters.openAccessOnly);
    oaInput.addEventListener('change', () => { state.filters.openAccessOnly = oaInput.checked; });
    oaCheck.appendChild(oaInput);
    oaCheck.appendChild(el('span', null, 'Open Access Only'));
    togglesRow.appendChild(oaCheck);

    const pdfCheck = el('label', 'hub-filter-checkbox');
    const pdfInput = el('input');
    pdfInput.type = 'checkbox';
    pdfInput.checked = Boolean(state.filters.hasPdf);
    pdfInput.addEventListener('change', () => { state.filters.hasPdf = pdfInput.checked; });
    pdfCheck.appendChild(pdfInput);
    pdfCheck.appendChild(el('span', null, 'PDF Available'));
    togglesRow.appendChild(pdfCheck);

    const peerCheck = el('label', 'hub-filter-checkbox');
    const peerInput = el('input');
    peerInput.type = 'checkbox';
    peerInput.checked = Boolean(state.filters.peerReviewed);
    peerInput.addEventListener('change', () => { state.filters.peerReviewed = peerInput.checked; });
    peerCheck.appendChild(peerInput);
    peerCheck.appendChild(el('span', null, 'Peer-Reviewed Only'));
    togglesRow.appendChild(peerCheck);

    drawer.appendChild(togglesRow);

    // Actions row
    const actionsRow = el('div', 'hub-filter-actions');
    actionsRow.appendChild(button('Apply Filters', {
      className: 'btn btn--primary btn--xs',
      onClick: () => {
        state.filtersOpen = false;
        void runSearch(kind);
      }
    }));
    actionsRow.appendChild(button('Reset', {
      className: 'btn btn--ghost btn--xs',
      onClick: () => {
        state.filters = {
          yearFrom: '', yearTo: '', author: '', domain: '', repository: '',
          openAccessOnly: false, hasPdf: false, publicationType: '',
          peerReviewed: false, language: '', journal: '', conference: '', license: ''
        };
        state.filtersOpen = false;
        void runSearch(kind);
      }
    }));
    actionsRow.appendChild(button('Close', {
      className: 'btn btn--ghost btn--xs',
      onClick: () => {
        state.filtersOpen = false;
        paint(state.host, state.pane);
      }
    }));
    drawer.appendChild(actionsRow);

    return drawer;
  }

  function buildHistoryDrawer(kind) {
    const drawer = el('div', 'hub-history-drawer');

    const head = el('div', 'hub-history-drawer__head');
    head.appendChild(el('h3', 'hub-history-drawer__title', 'Search History & Saved Searches'));
    head.appendChild(button('Close', {
      className: 'btn btn--ghost btn--xs',
      onClick: () => {
        state.historyOpen = false;
        paint(state.host, state.pane);
      }
    }));
    drawer.appendChild(head);

    const savedSec = el('div', 'hub-history-section');
    const savedHead = el('div', 'hub-history-section__head');
    savedHead.appendChild(el('h4', 'hub-history-section__title', 'Saved Searches'));
    if (state.query[kind]) {
      savedHead.appendChild(button('Save current search', {
        className: 'btn btn--ghost btn--xs',
        icon: 'sparkles',
        onClick: async () => {
          await api.saveSearch({
            query: state.query[kind],
            filters: state.filters,
            sort: state.sort[kind]
          });
          const res = await api.savedSearches();
          if (res && res.ok) state.savedSearches = res.value || [];
          paint(state.host, state.pane);
        }
      }));
    }
    savedSec.appendChild(savedHead);

    const savedList = el('div', 'hub-history-list');
    const saved = state.savedSearches || [];
    if (!saved.length) {
      savedList.appendChild(el('p', 'hub-history-empty', 'No saved searches yet.'));
    } else {
      for (const item of saved) {
        const row = el('div', 'hub-history-item');
        const label = el('span', 'hub-history-item__query', item.name || item.query);
        label.addEventListener('click', () => {
          state.query[kind] = item.query;
          if (item.filters) state.filters = { ...state.filters, ...item.filters };
          if (item.sort) state.sort[kind] = item.sort;
          state.historyOpen = false;
          void runSearch(kind);
        });
        row.appendChild(label);
        const del = button(null, {
          className: 'iconbtn iconbtn--xs',
          icon: 'trash',
          title: 'Delete saved search',
          onClick: async () => {
            await api.deleteSavedSearch(item.id);
            const res = await api.savedSearches();
            if (res && res.ok) state.savedSearches = res.value || [];
            paint(state.host, state.pane);
          }
        });
        row.appendChild(del);
        savedList.appendChild(row);
      }
    }
    savedSec.appendChild(savedList);
    drawer.appendChild(savedSec);

    const recentSec = el('div', 'hub-history-section');
    const recentHead = el('div', 'hub-history-section__head');
    recentHead.appendChild(el('h4', 'hub-history-section__title', 'Recent Queries'));
    if (state.searchHistory && state.searchHistory.length) {
      recentHead.appendChild(button('Clear all', {
        className: 'btn btn--ghost btn--xs',
        onClick: async () => {
          await api.clearHistory();
          state.searchHistory = [];
          paint(state.host, state.pane);
        }
      }));
    }
    recentSec.appendChild(recentHead);

    const recentList = el('div', 'hub-history-list');
    const recents = state.searchHistory || [];
    if (!recents.length) {
      recentList.appendChild(el('p', 'hub-history-empty', 'No recent queries.'));
    } else {
      for (const item of recents.slice(0, 10)) {
        const row = el('div', 'hub-history-item');
        const label = el('span', 'hub-history-item__query', item.query);
        label.addEventListener('click', () => {
          state.query[kind] = item.query;
          if (item.filters) state.filters = { ...state.filters, ...item.filters };
          if (item.sort) state.sort[kind] = item.sort;
          state.historyOpen = false;
          void runSearch(kind);
        });
        row.appendChild(label);
        recentList.appendChild(row);
      }
    }
    recentSec.appendChild(recentList);
    drawer.appendChild(recentSec);

    return drawer;
  }

  function failedLegs(kind) {
    return (state.legs[kind] || []).filter((leg) => leg.ok === false);
  }

  /** True when the pane has legs and not one of them answered. */
  function everyLegFailed(kind) {
    const legs = state.legs[kind] || [];
    return legs.length > 0 && legs.every((leg) => leg.ok === false);
  }

  function buildLegs(kind) {
    const legs = state.legs[kind] || [];
    if (!legs.length) return el('div');
    const row = el('div', 'hub-legs');
    for (const leg of legs) {
      const isBad = leg.ok === false;
      const isLoading = leg.loading;
      const chip = el('span', `hub-leg ${isLoading ? 'is-loading' : isBad ? 'is-bad' : 'is-ok'}`);
      chip.appendChild(el('strong', null, sourceDisplayName(leg.source)));
      chip.appendChild(el('span', null, isLoading
        ? 'searching…'
        : leg.ok
          ? `${leg.count} result${leg.count === 1 ? '' : 's'} · ${leg.ms} ms`
          : (leg.slow ? 'slow' : (leg.error || 'failed'))));
      row.appendChild(chip);
    }
    return row;
  }

  function buildBookFilters(kind) {
    const row = el('div', 'hub-filters');
    const format = el('select', 'hub-select');
    for (const [value, label] of [['', 'Any format'], ['pdf', 'PDF'], ['epub', 'EPUB'], ['mobi', 'MOBI'], ['djvu', 'DJVU']]) {
      const opt = el('option', null, label);
      opt.value = value;
      format.appendChild(opt);
    }
    const language = el('select', 'hub-select');
    for (const [value, label] of [['', 'Any language'], ['en', 'English'], ['fr', 'French'], ['de', 'German'], ['es', 'Spanish'], ['it', 'Italian'], ['ru', 'Russian'], ['zh', 'Chinese']]) {
      const opt = el('option', null, label);
      opt.value = value;
      language.appendChild(opt);
    }
    const change = () => {
      state.bookFilters = { format: format.value || null, language: language.value || null };
      if (state.query.books) void runSearch('books');
    };
    format.addEventListener('change', change);
    language.addEventListener('change', change);
    row.appendChild(format);
    row.appendChild(language);
    row.appendChild(el('span', 'hub-filters__note', 'Filters are applied by the mirror, not after the fact.'));
    return row;
  }

  function isItemSaved(id) {
    return Array.isArray(state.savedItems) && state.savedItems.some((s) => s.id === id);
  }

  function toggleSaveItem(item) {
    if (!Array.isArray(state.savedItems)) state.savedItems = [];
    const idx = state.savedItems.findIndex((s) => s.id === item.id);
    if (idx >= 0) {
      state.savedItems.splice(idx, 1);
      toast('Removed from saved items');
    } else {
      state.savedItems.unshift({
        id: item.id,
        kind: item.kind || 'paper',
        title: item.title,
        authors: item.authors,
        year: item.year,
        source: item.source,
        abstract: item.abstract,
        categories: item.categories || item.subjects || [],
        subject: item.primaryCategory || item.subject || null,
        pdfUrl: item.pdfUrl,
        landingUrl: item.landingUrl,
        savedAt: Date.now()
      });
      toast('Saved to research items');
    }
    saveStorageData();
    scheduleExploreRefresh();
    paint(state.host, state.pane);
  }

  function recordRecentlyViewed(item) {
    if (!Array.isArray(state.recentlyViewed)) state.recentlyViewed = [];
    state.recentlyViewed = state.recentlyViewed.filter((v) => v.id !== item.id);
    state.recentlyViewed.unshift({
      id: item.id,
      kind: item.kind || 'paper',
      title: item.title,
      authors: item.authors,
      year: item.year,
      source: item.source,
      categories: item.categories || item.subjects || [],
      subject: item.primaryCategory || item.subject || null,
      pdfUrl: item.pdfUrl,
      landingUrl: item.landingUrl,
      viewedAt: Date.now()
    });
    if (state.recentlyViewed.length > 20) state.recentlyViewed.pop();
    saveStorageData();
    scheduleExploreRefresh();
  }

  async function readItemInFlipbook(item) {
    recordRecentlyViewed(item);
    if (item.bookId) {
      if (window.Library && typeof window.Library.openBook === 'function') {
        window.Library.openBook({ id: item.bookId });
        return;
      }
      if (window.Tabs && typeof window.Tabs.openBook === 'function') {
        window.Tabs.openBook(item.bookId);
        return;
      }
    }
    if (item.pdfUrl) {
      toast('Queueing PDF for reading in Flipbook…');
      await enqueue([item]);
      return;
    }
    if (item.landingUrl) {
      const link = document.createElement('a');
      link.href = item.landingUrl;
      link.target = '_blank';
      link.rel = 'noreferrer noopener';
      link.click();
    }
  }

  function openInSplitReader(item) {
    recordRecentlyViewed(item);
    if (window.Tabs && typeof window.Tabs.split === 'function') {
      window.Tabs.split(item.bookId || item.id);
      toast('Opened in split reader');
    } else {
      readItemInFlipbook(item);
    }
  }

  function copyCitationString(item) {
    const authors = Array.isArray(item.authors) ? item.authors.join(' and ') : 'Unknown Author';
    const year = item.year || new Date().getFullYear();
    const citeKey = (item.id || 'paper').replace(/[^a-zA-Z0-9]/g, '_');
    return `@article{${citeKey},\n  title = {${item.title || 'Untitled'}},\n  author = {${authors}},\n  year = {${year}},\n  journal = {${item.journal || item.publisher || 'arXiv preprint'}},\n  doi = {${item.doi || ''}}\n}`;
  }

  function copyCitation(item) {
    const bibtex = copyCitationString(item);
    try {
      navigator.clipboard.writeText(bibtex);
      toast('Citation copied (BibTeX)');
    } catch {
      toast('Could not copy citation');
    }
  }

  function buildCard(item) {
    const card = el('article', 'hub-card');
    if (state.selection.has(item.id)) card.classList.add('is-selected');

    const check = el('input', 'hub-card__check');
    check.type = 'checkbox';
    check.checked = state.selection.has(item.id);
    check.setAttribute('aria-label', `Select ${item.title}`);
    check.addEventListener('change', () => {
      if (check.checked) state.selection.add(item.id);
      else state.selection.delete(item.id);
      card.classList.toggle('is-selected', check.checked);
      updateSelectionBar();
    });
    card.appendChild(check);

    if (item.coverUrl) {
      const cover = el('img', 'hub-card__cover');
      cover.src = item.coverUrl;
      cover.alt = '';
      cover.loading = 'lazy';
      cover.addEventListener('error', () => cover.remove());
      card.appendChild(cover);
    }

    const body = el('div', 'hub-card__body');
    const titleRow = el('div', 'hub-card__title-row');
    titleRow.appendChild(sourceBadge(item));
    const vBadge = versionBadge(item);
    if (vBadge) titleRow.appendChild(vBadge);
    titleRow.appendChild(el('h3', 'hub-card__title', item.title));
    body.appendChild(titleRow);

    const meta = el('p', 'hub-card__meta');
    const bits = [
      authorsLine(item),
      item.year,
      item.journal || item.conference || item.venue || item.publisher,
      item.extension ? String(item.extension).toUpperCase() : null,
      item.size ? formatBytes(item.size.bytes || item.size) : null
    ].filter(Boolean);
    meta.textContent = bits.join(' · ');
    if (meta.textContent) body.appendChild(meta);

    // Badges line: citation counts, peer review, open access
    const badgesLine = el('div', 'hub-card__sources-row');
    let hasBadges = false;
    if (item.citationCount != null && item.citationCount >= 0) {
      const citText = item.citationSource
        ? `${item.citationCount.toLocaleString()} citations (${sourceDisplayName(item.citationSource)})`
        : `${item.citationCount.toLocaleString()} citation${item.citationCount === 1 ? '' : 's'}`;
      badgesLine.appendChild(el('span', 'hub-citation-badge', citText));
      hasBadges = true;
    }
    if (item.peerReviewed) {
      badgesLine.appendChild(el('span', 'hub-version-tag hub-version--published', 'Peer Reviewed'));
      hasBadges = true;
    }
    if (item.openAccess) {
      badgesLine.appendChild(el('span', 'hub-version-tag hub-version--preprint', 'Open Access'));
      hasBadges = true;
    }
    if (hasBadges) body.appendChild(badgesLine);

    if (item.abstract) body.appendChild(el('p', 'hub-card__abstract', item.abstract));

    // Merged sources links row
    if (Array.isArray(item.sourceLinks) && item.sourceLinks.length > 0) {
      const srcRow = el('div', 'hub-card__sources-row');
      srcRow.appendChild(el('span', 'hub-card__sources-label', 'Available at:'));
      for (const link of item.sourceLinks) {
        const a = el('a', 'hub-source-link', sourceDisplayName(link.source));
        a.href = link.url;
        a.target = '_blank';
        a.rel = 'noreferrer noopener';
        srcRow.appendChild(a);
      }
      body.appendChild(srcRow);
    }

    const actions = el('div', 'hub-card__actions');
    actions.appendChild(button('Read', {
      className: 'btn btn--ghost btn--xs',
      icon: 'book',
      title: 'Open in Flipbook reader',
      onClick: () => readItemInFlipbook(item)
    }));
    const canDownload = Boolean(item.pdfUrl || (item.pdfLocations && item.pdfLocations.length) || item.arxivId || item.doi || item.md5);
    actions.appendChild(button('Download', {
      className: 'btn btn--ghost btn--xs',
      icon: 'download',
      disabled: !canDownload,
      title: canDownload ? 'Add this one to the parallel queue' : 'This record has no file to fetch',
      onClick: () => enqueue([item])
    }));
    const saved = isItemSaved(item.id);
    actions.appendChild(button(saved ? 'Saved' : 'Save', {
      className: `btn btn--ghost btn--xs hub-card__star ${saved ? 'is-saved' : ''}`,
      icon: 'bookmark',
      title: saved ? 'Remove from saved items' : 'Save to personal research library',
      onClick: () => toggleSaveItem(item)
    }));
    actions.appendChild(button('Split', {
      className: 'btn btn--ghost btn--xs',
      icon: 'split',
      title: 'Open in split-screen reader',
      onClick: () => openInSplitReader(item)
    }));
    actions.appendChild(button('Cite', {
      className: 'btn btn--ghost btn--xs',
      icon: 'copy',
      title: 'Copy BibTeX citation',
      onClick: () => copyCitation(item)
    }));
    if (item.landingUrl) {
      const link = el('a', 'btn btn--ghost btn--xs', 'Open');
      link.href = item.landingUrl;
      link.target = '_blank';
      link.rel = 'noreferrer noopener';
      actions.appendChild(link);
    }
    actions.appendChild(button('Ask', {
      className: 'btn btn--ghost btn--xs',
      icon: 'sparkles',
      title: 'Ask the assistant about this result',
      onClick: () => askAbout(item)
    }));
    body.appendChild(actions);
    card.appendChild(body);
    return card;
  }

  function buildSelectionBar(kind) {
    const bar = el('div', 'hub-selection');
    bar.dataset.kind = kind;
    const count = el('span', 'hub-selection__count');
    const fill = () => {
      const items = (state.results[kind] && state.results[kind].items) || [];
      const selected = items.filter((i) => state.selection.has(i.id));
      count.textContent = selected.length ? `${selected.length} of ${items.length} selected` : 'Nothing selected';
      bar.classList.toggle('is-armed', selected.length > 0);
    };
    fill();
    bar.appendChild(count);

    const all = button('Select all', {
      className: 'btn btn--ghost btn--xs',
      onClick: () => {
        const items = (state.results[kind] && state.results[kind].items) || [];
        const every = items.every((i) => state.selection.has(i.id));
        for (const item of items) {
          if (every) state.selection.delete(item.id);
          else state.selection.add(item.id);
        }
        paint(state.host, state.pane);
      }
    });
    bar.appendChild(all);

    const go = button('Download selected', {
      className: 'btn btn--primary btn--sm',
      icon: 'download',
      onClick: () => {
        const items = (state.results[kind] && state.results[kind].items) || [];
        enqueue(items.filter((i) => state.selection.has(i.id)));
      }
    });
    bar.appendChild(go);

    const saveSel = button('Save selected', {
      className: 'btn btn--ghost btn--xs',
      icon: 'bookmark',
      onClick: () => {
        const items = (state.results[kind] && state.results[kind].items) || [];
        const selected = items.filter((i) => state.selection.has(i.id));
        for (const it of selected) {
          if (!isItemSaved(it.id)) toggleSaveItem(it);
        }
        toast(`Saved ${selected.length} item${selected.length === 1 ? '' : 's'}`);
        paint(state.host, state.pane);
      }
    });
    bar.appendChild(saveSel);

    const citeSel = button('Copy citations', {
      className: 'btn btn--ghost btn--xs',
      icon: 'copy',
      onClick: () => {
        const items = (state.results[kind] && state.results[kind].items) || [];
        const selected = items.filter((i) => state.selection.has(i.id));
        if (selected.length) {
          const bib = selected.map(copyCitationString).join('\n\n');
          try {
            navigator.clipboard.writeText(bib);
            toast(`Copied ${selected.length} citation${selected.length === 1 ? '' : 's'}`);
          } catch {
            toast('Could not copy citations');
          }
        }
      }
    });
    bar.appendChild(citeSel);

    return bar;
  }

  function updateSelectionBar() {
    const bar = state.host && state.host.querySelector('.hub-selection');
    if (!bar) return;
    const kind = bar.dataset.kind || 'search';
    const items = (state.results[kind] && state.results[kind].items) || [];
    const selected = items.filter((i) => state.selection.has(i.id)).length;
    const count = bar.querySelector('.hub-selection__count');
    if (count) count.textContent = selected ? `${selected} of ${items.length} selected` : 'Nothing selected';
    bar.classList.toggle('is-armed', selected > 0);
  }

  // --------------------------------------------------------------- browse --

  function buildBrowsePane() {
    const wrap = el('div', 'hub-browse');
    const head = el('header', 'hub-head');
    const text = el('div', 'hub-head__text');
    text.appendChild(el('h2', 'hub-head__title', 'Browse'));
    text.appendChild(el('p', 'hub-head__sub', 'A real browser in its own sandbox, with no bridge to the library.'));
    head.appendChild(text);
    wrap.appendChild(head);

    const bar = el('form', 'hub-bar hub-bar--address');
    bar.appendChild(button(null, { className: 'iconbtn iconbtn--sm', icon: 'chevron-left', ariaLabel: 'Back', title: 'Back', onClick: () => api.browse.back() }));
    bar.appendChild(button(null, { className: 'iconbtn iconbtn--sm', icon: 'chevron-right', ariaLabel: 'Forward', title: 'Forward', onClick: () => api.browse.forward() }));
    bar.appendChild(button(null, { className: 'iconbtn iconbtn--sm', icon: 'refresh', ariaLabel: 'Reload', title: 'Reload', onClick: () => api.browse.reload() }));

    const input = el('input', 'hub-input hub-input--address');
    input.type = 'text';
    input.placeholder = 'Address or search';
    input.value = state.browse.url || '';
    input.setAttribute('aria-label', 'Address');
    input.dataset.focusKey = 'browse-address';
    bar.appendChild(input);

    const go = button(null, { className: 'iconbtn iconbtn--sm', icon: 'arrow-right', ariaLabel: 'Go', title: 'Go', onClick: () => submit() });
    go.type = 'submit';
    bar.appendChild(go);
    bar.addEventListener('submit', (event) => {
      event.preventDefault();
      submit();
    });

    function submit() {
      const value = input.value.trim();
      if (!value) return;
      state.browse.url = value;
      void api.browse.navigate(value).then((res) => {
        if (res && res.ok === false) state.browse.error = res.error;
        syncBrowseSlot();
      });
    }
    wrap.appendChild(bar);

    const status = el('div', 'hub-browse__status');
    const title = (state.browse.state && state.browse.state.title) || '';
    const url = (state.browse.state && state.browse.state.url) || '';
    status.textContent = state.browse.error
      ? state.browse.error
      : state.browse.state && state.browse.state.loading
        ? 'Loading…'
        : title ? `${title} — ${url}` : 'Nothing open yet.';
    if (state.browse.error) status.classList.add('is-error');
    wrap.appendChild(status);

    const slot = el('div', 'hub-browse__slot');
    slot.id = 'hubBrowseSlot';
    wrap.appendChild(slot);

    const tools = el('div', 'hub-browse__tools');
    tools.appendChild(button('Read this page', {
      className: 'btn btn--ghost btn--sm',
      icon: 'note',
      onClick: async () => {
        const captured = await api.browse.capture();
        if (!captured || captured.ok === false) {
          toast(captured && captured.error ? captured.error : 'That page could not be read.');
          return;
        }
        state.browse.page = { url: captured.value.url, title: captured.value.title, text: captured.value.text };
        openReaderSheet(captured.value);
      }
    }));
    tools.appendChild(button('Ask about this page', {
      className: 'btn btn--ghost btn--sm',
      icon: 'sparkles',
      onClick: async () => {
        const captured = await api.browse.capture();
        if (captured && captured.ok !== false) {
          state.browse.page = { url: captured.value.url, title: captured.value.title, text: captured.value.text };
        }
        state.ai.mode = 'summarise';
        openPane('ai');
      }
    }));
    tools.appendChild(button('Open in the system browser', {
      className: 'btn btn--ghost btn--sm',
      icon: 'external',
      disabled: !(state.browse.state && state.browse.state.url),
      onClick: () => {
        const target = state.browse.state && state.browse.state.url;
        if (!target) return;
        const link = document.createElement('a');
        link.href = target;
        link.target = '_blank';
        link.rel = 'noreferrer noopener';
        link.click();
      }
    }));
    wrap.appendChild(tools);

    if (state.browse.page) {
      const read = el('p', 'hub-browse__hint', `Read: ${state.browse.page.title || state.browse.page.url} · ${state.browse.page.text.length.toLocaleString()} characters captured`);
      wrap.appendChild(read);
    }

    return wrap;
  }

  function syncBrowseSlot() {
    const slot = document.getElementById('hubBrowseSlot');
    if (!slot || state.pane !== 'browse') return;
    if (slotObserver) slotObserver.disconnect();
    const report = () => {
      const rect = slot.getBoundingClientRect();
      void api.browse.bounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height }).then(() => api.browse.show());
    };
    report();
    slotObserver = new ResizeObserver(report);
    slotObserver.observe(slot);
    if (!resizeHandler) {
      resizeHandler = report;
      window.addEventListener('resize', resizeHandler);
    }
  }

  function openReaderSheet(page) {
    const existing = document.getElementById('hubReaderSheet');
    if (existing) existing.remove();
    const sheet = el('div', 'hub-sheet');
    sheet.id = 'hubReaderSheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'Reader preview');
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeSheet();
      }
    };
    const closeSheet = () => {
      sheet.remove();
      document.removeEventListener('keydown', onKey, true);
    };
    const head = el('header', 'hub-sheet__head');
    head.appendChild(el('h3', 'hub-sheet__title', page.title || page.url));
    head.appendChild(button(null, { className: 'iconbtn iconbtn--sm', icon: 'close', ariaLabel: 'Close', onClick: closeSheet }));
    sheet.appendChild(head);
    const body = el('div', 'hub-sheet__body');
    const pre = el('pre', 'hub-sheet__text', page.text || 'No text was found on that page.');
    body.appendChild(pre);
    sheet.appendChild(body);
    const foot = el('div', 'hub-sheet__foot');
    foot.appendChild(button('Copy text', {
      className: 'btn btn--ghost btn--sm',
      icon: 'copy',
      onClick: async () => {
        try {
          await navigator.clipboard.writeText(page.text || '');
          toast('Page text copied');
        } catch (err) {
          toast('Could not copy');
        }
      }
    }));
    foot.appendChild(button('Add to the assistant', {
      className: 'btn btn--ghost btn--sm',
      icon: 'sparkles',
      onClick: () => {
        closeSheet();
        openPane('ai');
      }
    }));
    sheet.appendChild(foot);
    document.body.appendChild(sheet);
    document.addEventListener('keydown', onKey, true);
    if (typeof sheet.querySelector === 'function') {
      const closeBtn = sheet.querySelector('.iconbtn');
      if (closeBtn && typeof closeBtn.focus === 'function') closeBtn.focus({ preventScroll: true });
    }
  }

  // ------------------------------------------------------------------- ai --

  function buildAiPane() {
    const wrap = el('div', 'hub-ai');
    const head = el('header', 'hub-head');
    const text = el('div', 'hub-head__text');
    text.appendChild(el('h2', 'hub-head__title', 'Assistant'));
    text.appendChild(el('p', 'hub-head__sub', 'Questions about the results on screen and the page you have open.'));
    head.appendChild(text);
    const actions = el('div', 'hub-head__actions');
    const status = state.ai.configured;
    if (status) {
      if (status.configured) actions.appendChild(el('span', 'hub-head__meta', `${status.label || status.provider}${status.model ? ` · ${status.model}` : ''}`));
      else actions.appendChild(el('span', 'hub-head__meta', 'No provider configured'));
    }
    head.appendChild(actions);
    wrap.appendChild(head);

    const context = el('div', 'hub-context');
    const items = (state.results.search && state.results.search.items) || [];
    const selected = items.filter((i) => state.selection.has(i.id));
    const shown = selected.length ? selected : items.slice(0, 8);
    if (state.results.search && state.results.search.query) context.appendChild(el('span', 'hub-chip', `Query: ${state.results.search.query}`));
    if (shown.length) context.appendChild(el('span', 'hub-chip', `${shown.length} result${shown.length === 1 ? '' : 's'} in context`));
    if (state.browse.page) context.appendChild(el('span', 'hub-chip', `Page: ${state.browse.page.title || state.browse.page.url}`));
    if (!context.childElementCount) context.appendChild(el('span', 'hub-chip', 'Nothing in context yet — search something first'));
    wrap.appendChild(context);

    const log = el('div', 'hub-ai__log');
    for (const turn of state.ai.conversation) {
      const bubble = el('div', `hub-ai__turn hub-ai__turn--${turn.role}`);
      bubble.appendChild(el('div', 'hub-ai__role', turn.role === 'assistant' ? 'Assistant' : 'You'));
      bubble.appendChild(el('div', 'hub-ai__text', turn.content));
      log.appendChild(bubble);
    }
    if (state.ai.streaming && state.ai.text) {
      const bubble = el('div', 'hub-ai__turn hub-ai__turn--assistant');
      bubble.appendChild(el('div', 'hub-ai__role', 'Assistant'));
      bubble.appendChild(el('div', 'hub-ai__text', state.ai.text));
      log.appendChild(bubble);
    }
    if (state.ai.error) {
      const err = el('p', 'hub-ai__error', state.ai.error);
      log.appendChild(err);
    }
    if (!state.ai.conversation.length && !state.ai.streaming && !state.ai.error) {
      const hints = el('div', 'hub-ai__hints');
      const modes = (state.ai.configured && state.ai.configured.modes) || [];
      for (const mode of modes) {
        hints.appendChild(button(mode.label, {
          className: 'btn btn--ghost btn--sm',
          onClick: () => ask(mode.id, '')
        }));
      }
      hints.appendChild(el('p', 'hub-ai__hint', status && status.configured === false ? (status.hint || 'Add an AI provider in Settings.') : 'Pick a task, or ask your own question below.'));
      log.appendChild(hints);
    }
    wrap.appendChild(log);

    const bar = el('form', 'hub-bar hub-bar--ask');
    const input = el('input', 'hub-input');
    input.type = 'text';
    input.placeholder = 'Ask about these results, or ask what to search next';
    input.value = state.ai.question || '';
    input.setAttribute('aria-label', 'Question');
    input.addEventListener('input', () => { state.ai.question = input.value; });
    bar.appendChild(input);
    const send = button('Ask', { className: 'btn btn--primary btn--sm', icon: 'arrow-up' });
    send.type = 'submit';
    bar.appendChild(send);
    bar.addEventListener('submit', (event) => {
      event.preventDefault();
      void ask(state.ai.mode, input.value.trim());
    });
    wrap.appendChild(bar);

    requestAnimationFrame(() => {
      const last = log.lastElementChild;
      if (last) last.scrollIntoView({ block: 'end' });
    });
    return wrap;
  }

  async function ask(mode, question) {
    if (state.ai.streaming) return;
    state.ai.streaming = true;
    state.ai.text = '';
    state.ai.error = null;
    state.ai.mode = mode;
    const items = (state.results.search && state.results.search.items) || [];
    const selected = items.filter((i) => state.selection.has(i.id));
    const contextItems = (selected.length ? selected : items.slice(0, 10)).map((item) => ({
      title: item.title,
      authors: item.authors,
      year: item.year,
      source: item.source,
      abstract: item.abstract,
      extension: item.extension,
      categories: item.categories
    }));
    const payload = {
      question,
      mode,
      context: {
        query: (state.results.search && state.results.search.query) || '',
        pane: state.pane,
        items: contextItems,
        page: state.browse.page || null
      },
      conversation: state.ai.conversation.slice(-4)
    };
    if (question) state.ai.conversation.push({ role: 'user', content: question });
    paint(state.host, 'ai');
    const res = await api.ask(payload);
    state.ai.streaming = false;
    if (res && res.ok === false) {
      state.ai.error = res.error || 'The assistant could not answer.';
      paint(state.host, 'ai');
      return;
    }
    const answer = (res && res.value && res.value.answer) || state.ai.text;
    state.ai.text = '';
    state.ai.conversation.push({ role: 'assistant', content: answer || 'No answer came back.' });
    state.ai.question = '';
    paint(state.host, 'ai');
  }

  async function askAbout(item) {
    state.selection.clear();
    state.selection.add(item.id);
    state.ai.mode = 'explain';
    openPane('ai');
    await ask('explain', `Explain "${item.title}" and why it matters.`);
  }

  async function refreshAssistantStatus() {
    const res = await api.assistantStatus();
    state.ai.configured = res && res.ok !== false ? res.value : { configured: false, hint: (res && res.error) || 'The assistant is unavailable.' };
    if (state.pane === 'ai') paint(state.host, 'ai');
  }

  // ------------------------------------------------------------ downloads --

  // --------------------------------------------------------------- engines --

  /** The LDR bridge is the door these engines live behind; an older build may lack it. */
  function enginesBridge() {
    return (window.flipbook && window.flipbook.ldr) || null;
  }

  /**
   * Ask main which engines this build actually ships. The list is advisory: when
   * it cannot be read, every chip is shown and main still validates the id, so
   * the failure surfaces as a sentence rather than as a missing pane.
   */
  async function ensureEngineList() {
    if (state.engines.descriptors) return state.engines.descriptors;
    const bridge = enginesBridge();
    if (!bridge || typeof bridge.engines !== 'function') {
      state.engines.descriptors = new Set();
      return state.engines.descriptors;
    }
    let res = null;
    try { res = await bridge.engines(); } catch (_) { res = null; }
    const list = res && res.ok !== false && Array.isArray(res.value) ? res.value : [];
    state.engines.descriptors = new Set(list.map((row) => row && row.id).filter(Boolean));
    return state.engines.descriptors;
  }

  function engineShown(engine) {
    const known = state.engines.descriptors;
    // An empty set means main did not answer: show everything and let main judge.
    if (!known || known.size === 0) return true;
    return known.has(engine.id);
  }

  function engineGroupOf(id) {
    return ENGINE_GROUPS.find((group) => group.engines.some((engine) => engine.id === id)) || null;
  }

  function engineNameOf(id) {
    for (const group of ENGINE_GROUPS) {
      const found = group.engines.find((engine) => engine.id === id);
      if (found) return found.label;
    }
    return String(id || 'An engine');
  }

  function buildEnginesPane() {
    const wrap = el('div', 'hub-engines');
    wrap.appendChild(buildTopNav());

    const head = el('header', 'hub-head');
    const text = el('div', 'hub-head__text');
    text.appendChild(el('h2', 'hub-head__title', 'Free Search Engines'));
    text.appendChild(el('p', 'hub-head__sub', 'Sources that need no account. Pick one, ask a question, and read what it returns — main fetches, paces and validates every result.'));
    head.appendChild(text);
    const active = state.engines.active;
    const count = ENGINE_GROUPS.reduce((n, group) => n + group.engines.filter(engineShown).length, 0);
    head.appendChild(el('p', 'hub-head__sub', `${count} engines · ${active ? `now on ${engineNameOf(active)}` : 'nothing selected'}`));
    wrap.appendChild(head);

    // One question, applied to whichever engine is active.
    const bar = el('form', 'hub-engines__bar');
    const input = el('input', 'hub-input');
    input.type = 'search';
    input.placeholder = 'The question to put to the selected engine';
    input.value = state.engines.query || '';
    input.setAttribute('aria-label', 'Engine query');
    input.addEventListener('input', () => { state.engines.query = input.value; });
    bar.appendChild(input);
    const submit = button('Search', {
      className: 'btn btn--primary btn--sm',
      icon: 'search',
      onClick: () => void submitEngineQuery()
    });
    submit.type = 'submit';
    bar.appendChild(submit);
    bar.addEventListener('submit', (event) => {
      event.preventDefault();
      void submitEngineQuery();
    });
    wrap.appendChild(bar);

    for (const group of ENGINE_GROUPS) {
      const shown = group.engines.filter(engineShown);
      if (!shown.length) continue;
      const section = el('section', 'hub-engine-group');
      const groupHead = el('div', 'hub-engine-group__head');
      groupHead.appendChild(el('h3', 'hub-engine-group__title', group.title));
      groupHead.appendChild(el('p', 'hub-engine-group__hint', group.hint));
      groupHead.appendChild(el('span', 'hub-engine-group__count', `${shown.length}`));
      section.appendChild(groupHead);

      const chips = el('div', 'hub-engine-chips');
      for (const engine of shown) {
        const chip = el('button', `hub-chip${engine.id === active ? ' is-active' : ''}`);
        chip.type = 'button';
        chip.title = engine.needs ? `${engine.hint} — needs ${engine.needs}` : engine.hint;
        chip.setAttribute('aria-pressed', engine.id === active ? 'true' : 'false');
        chip.appendChild(icon('search', 'hub-chip__icon'));
        chip.appendChild(el('span', 'hub-chip__label', engine.label));
        if (engine.needs) chip.appendChild(el('span', 'hub-chip__needs', /key/i.test(engine.needs) ? 'key' : 'setup'));
        chip.addEventListener('click', () => void runEngineQuery(engine.id));
        chips.appendChild(chip);
      }
      section.appendChild(chips);

      // The archived group also takes an address the live web may not serve.
      if (group.urlFetch) section.appendChild(buildUrlFetchBox());
      wrap.appendChild(section);
    }

    const results = el('div', 'hub-engine-results');
    results.appendChild(el('h3', 'hub-engine-results__title', active ? `${engineNameOf(active)} results` : 'Results'));

    if (state.engines.error) {
      const err = el('p', 'hub-engine-error', state.engines.error);
      results.appendChild(err);
    }
    if (state.engines.loading) {
      results.appendChild(el('p', 'hub-engine-note', `Asking ${engineNameOf(active)}…`));
    } else if (!state.engines.error && state.engines.results && state.engines.results.length) {
      const meta = `${state.engines.results.length} results${state.engines.tookMs ? ` · ${state.engines.tookMs} ms` : ''}`;
      results.appendChild(el('p', 'hub-engine-note', meta));
      const list = el('div', 'hub-engine-list');
      for (const item of state.engines.results.slice(0, 30)) list.appendChild(engineResultRow(item));
      results.appendChild(list);
    } else if (!state.engines.error && !state.engines.loading && state.engines.results) {
      const engine = (engineGroupOf(active) || { engines: [] }).engines.find((entry) => entry.id === active);
      const needs = engine && engine.needs;
      // An engine with an unmet prerequisite returns no rows, not an error: say
      // which prerequisite rather than calling the query empty.
      results.appendChild(el('p', 'hub-engine-note', needs
        ? `${engineNameOf(active)} needs ${needs} before it can answer. Set it in the Local Deep Research panel, under Settings, then search again.`
        : engine && engine.takesUrl
          ? `${engineNameOf(active)} indexes addresses, not phrases: give it a URL or a host.`
          : `${engineNameOf(active)} answered with nothing for that query.`));
    } else if (!active) {
      results.appendChild(el('p', 'hub-engine-note', 'Pick an engine above. Nothing is searched until you do.'));
    }
    wrap.appendChild(results);
    return wrap;
  }

  function engineResultRow(item) {
    const row = el('article', 'hub-engine-result');
    const title = String(item.title || item.url || 'Untitled result');
    const link = el('button', 'hub-engine-result__title', title);
    link.type = 'button';
    link.title = item.url || '';
    link.addEventListener('click', () => openUrlInHub(link.title));
    row.appendChild(link);

    if (item.snippet) row.appendChild(el('p', 'hub-engine-result__snippet', String(item.snippet)));
    const facts = [];
    if (item.source) facts.push(String(item.source));
    if (item.publishedAt) facts.push(String(item.publishedAt).slice(0, 10));
    if (item.url) {
      try { facts.push(new URL(item.url).host); } catch (_) { /* the url is already validated upstream */ }
    }
    if (facts.length) row.appendChild(el('p', 'hub-engine-result__meta', facts.join(' · ')));
    return row;
  }

  function buildUrlFetchBox() {
    const box = el('div', 'hub-urlfetch');
    box.appendChild(el('h4', 'hub-urlfetch__title', 'URL fetching'));
    box.appendChild(el('p', 'hub-urlfetch__hint', 'Read one page as text, without opening a browser view.'));

    const form = el('form', 'hub-urlfetch__bar');
    const input = el('input', 'hub-input');
    input.type = 'text';
    input.placeholder = 'https://';
    input.value = state.engines.fetch.url || '';
    input.setAttribute('aria-label', 'URL to fetch');
    input.addEventListener('input', () => { state.engines.fetch.url = input.value; });
    form.appendChild(input);
    const go = button('Fetch page', {
      className: 'btn btn--ghost btn--sm',
      icon: 'download',
      onClick: () => void fetchEngineUrl()
    });
    go.type = 'submit';
    form.appendChild(go);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void fetchEngineUrl();
    });
    box.appendChild(form);

    const fetch = state.engines.fetch;
    if (fetch.loading) box.appendChild(el('p', 'hub-engine-note', 'Fetching that page…'));
    if (fetch.error) box.appendChild(el('p', 'hub-engine-error', fetch.error));
    if (fetch.text) {
      const card = el('article', 'hub-urlfetch__card');
      if (fetch.title) card.appendChild(el('h5', 'hub-urlfetch__page', fetch.title));
      card.appendChild(el('p', 'hub-urlfetch__meta', `${fetch.url} · ${fetch.chars || fetch.text.length} characters`));
      card.appendChild(el('p', 'hub-urlfetch__text', fetch.text.slice(0, 2000)));
      if (fetch.text.length > 2000) card.appendChild(el('p', 'hub-engine-note', 'The text is clipped here; the reader holds the full page.'));
      card.appendChild(button('Open in the browser view', {
        className: 'btn btn--ghost btn--xs',
        icon: 'compass',
        onClick: () => openUrlInHub(fetch.url)
      }));
      box.appendChild(card);
    }
    return box;
  }

  async function submitEngineQuery() {
    const id = state.engines.active || (ENGINE_GROUPS[0].engines[0] && ENGINE_GROUPS[0].engines[0].id);
    if (!id) return;
    await runEngineQuery(id);
  }

  async function runEngineQuery(engineId) {
    state.engines.active = engineId;
    const query = String(state.engines.query || '').trim();
    if (query.length < 2) {
      state.engines.error = 'Type at least two characters, then pick an engine.';
      state.engines.results = null;
      paint(state.host, 'engines');
      return;
    }
    const bridge = enginesBridge();
    if (!bridge || typeof bridge.search !== 'function') {
      state.engines.error = 'The engine bridge is not available in this build.';
      paint(state.host, 'engines');
      return;
    }

    state.engines.loading = true;
    state.engines.error = null;
    state.engines.results = null;
    paint(state.host, 'engines');

    const startedAt = Date.now();
    let res = null;
    try {
      res = await bridge.search({ engine: engineId, query, limit: state.engines.limit });
    } catch (err) {
      res = { ok: false, error: (err && err.message) || 'That engine did not answer.' };
    }
    // A second chip clicked while the first was in flight wins: this reply is stale.
    if (state.engines.active !== engineId) return;

    state.engines.loading = false;
    state.engines.tookMs = Date.now() - startedAt;
    if (!res || res.ok === false) {
      state.engines.error = (res && res.error) || 'That engine did not answer.';
      paint(state.host, 'engines');
      return;
    }
    const value = res.value || {};
    state.engines.results = Array.isArray(value.results) ? value.results : [];
    if (Number.isFinite(value.tookMs)) state.engines.tookMs = value.tookMs;
    paint(state.host, 'engines');
  }

  async function fetchEngineUrl() {
    const url = String(state.engines.fetch.url || '').trim();
    const fetch = state.engines.fetch;
    fetch.error = null;
    if (!/^https?:\/\//i.test(url)) {
      fetch.error = 'That is not an address a page can be read from.';
      paint(state.host, 'engines');
      return;
    }
    fetch.loading = true;
    fetch.text = '';
    fetch.title = '';
    paint(state.host, 'engines');

    let res = null;
    try { res = await api.read(url); } catch (err) { res = { ok: false, error: (err && err.message) || 'That page could not be read.' }; }
    fetch.loading = false;
    if (!res || res.ok === false) {
      fetch.error = (res && res.error) || 'That page could not be read.';
      paint(state.host, 'engines');
      return;
    }
    const value = res.value || res;
    fetch.url = value.url || url;
    fetch.title = value.title || '';
    fetch.text = value.text || '';
    fetch.chars = value.chars || fetch.text.length;
    paint(state.host, 'engines');
  }

  /** Open a result in the hub's own browser view rather than an external app. */
  function openUrlInHub(url) {
    if (!url) return;
    state.browse.url = url;
    state.pane = 'browse';
    if (window.Store && typeof window.Store.openDiscovery === 'function') window.Store.openDiscovery('browse');
    paint(state.host, 'browse');
    void api.browse.navigate(url).then((res) => {
      if (res && res.ok === false) state.browse.error = res.error;
      syncBrowseSlot();
    });
  }

  // ------------------------------------------------------------- Wikipedia --
  /*
     Search Wikipedia and import an article.

     The renderer sends a query or a title and nothing else: main fetches the
     text, renders the PDF on this machine and files it through the ordinary
     import path. So this pane never names a path or a fetch target, a failed
     import is a sentence from main rather than a spinner that never resolves,
     and "already in the library" is answered by main from the row that exists.
  */
  function wikiBridge() {
    return window.flipbook && window.flipbook.wikipedia ? window.flipbook.wikipedia : null;
  }

  function wikiWords(result) {
    const count = Number(result && result.wordcount);
    return Number.isFinite(count) && count > 0 ? `${count.toLocaleString('en-US')} words` : null;
  }

  function openBookRow(bookId) {
    if (!bookId) return;
    if (window.Library && typeof window.Library.openBook === 'function') {
      window.Library.openBook({ id: bookId });
      return;
    }
    if (window.Tabs && typeof window.Tabs.openBook === 'function') window.Tabs.openBook(bookId);
  }

  async function submitWikiSearch() {
    const term = String(state.wiki.query || '').trim();
    if (term.length < 2) {
      state.wiki.error = 'Type at least two characters to search Wikipedia.';
      state.wiki.results = null;
      state.wiki.preview = null;
      paint(state.host, 'wiki');
      return;
    }
    const bridge = wikiBridge();
    if (!bridge) {
      state.wiki.error = 'Wikipedia search is not available in this build.';
      paint(state.host, 'wiki');
      return;
    }
    state.wiki.loading = true;
    state.wiki.error = null;
    state.wiki.preview = null;
    paint(state.host, 'wiki');
    const started = Date.now();
    let res = null;
    try {
      res = await bridge.search({ query: term, limit: 15 });
    } catch (err) {
      res = { ok: false, error: 'Wikipedia could not be reached. Check the connection and try again.' };
    }
    // A newer query was asked for while this one was in flight: drop the answer.
    if (String(state.wiki.query || '').trim() !== term) return;
    state.wiki.loading = false;
    state.wiki.tookMs = Date.now() - started;
    if (res && res.ok === false) {
      state.wiki.error = res.error || 'Wikipedia could not answer that.';
      state.wiki.results = null;
    } else {
      state.wiki.results = res && Array.isArray(res.results) ? res.results : [];
    }
    paint(state.host, 'wiki');
  }

  async function openWikiPreview(row) {
    const bridge = wikiBridge();
    if (!bridge || !row) return;
    if (state.wiki.preview && state.wiki.preview.title === row.title && !state.wiki.preview.error) {
      state.wiki.preview = null;
      paint(state.host, 'wiki');
      return;
    }
    state.wiki.preview = { title: row.title, loading: true };
    paint(state.host, 'wiki');
    let res = null;
    try {
      res = await bridge.article({ title: row.title });
    } catch (err) {
      res = { ok: false, error: 'Wikipedia could not be reached. Check the connection and try again.' };
    }
    state.wiki.preview = res && res.ok === true
      ? { ...res.article, loading: false }
      : { title: row.title, loading: false, error: (res && res.error) || 'That article could not be read.' };
    paint(state.host, 'wiki');
  }

  async function importWikiArticle(row) {
    const bridge = wikiBridge();
    if (!bridge || !row || state.wiki.importing) return;
    const targetPane = state.pane || 'wiki';
    state.wiki.importing = row.title;
    paint(state.host, targetPane);
    let res = null;
    try {
      res = await bridge.importArticle({ title: row.title });
    } catch (err) {
      res = { ok: false, error: 'The import did not finish. Try again.' };
    }
    state.wiki.importing = null;
    if (res && res.ok === true && res.book) {
      state.wiki.imported[row.title] = res.book.id;
      const pages = Number(res.book.pageCount || res.book.page_count) || null;
      toast(res.created === false
        ? `“${res.book.title}” is already in the library.`
        : `Imported “${res.book.title}”${pages ? ` · ${pages} pages` : ''}`);
    } else {
      toast((res && res.error) || 'That article could not be imported.');
    }
    paint(state.host, state.pane || targetPane);
  }

  function wikiPreviewBlock(preview) {
    const box = el('div', 'hub-wiki__preview');
    if (preview.loading) {
      box.appendChild(el('p', 'hub-wiki__note', `Reading “${preview.title}”…`));
      return box;
    }
    if (preview.error) {
      box.appendChild(el('p', 'hub-wiki__error', preview.error));
      return box;
    }
    const head = el('div', 'hub-wiki__preview-head');
    head.appendChild(el('h4', null, preview.title));
    const meta = [preview.url, preview.textLength ? `${preview.textLength.toLocaleString('en-US')} characters` : null]
      .filter(Boolean)
      .join(' · ');
    head.appendChild(el('p', 'hub-wiki__meta', meta));
    box.appendChild(head);
    box.appendChild(el('p', 'hub-wiki__preview-text', preview.preview || ''));
    if (preview.textLength && preview.preview && preview.preview.length < preview.textLength) {
      box.appendChild(el('p', 'hub-wiki__note', `The import takes the whole article (${preview.textLength.toLocaleString('en-US')} characters), not this preview.`));
    }
    const actions = el('div', 'hub-wiki__actions');
    const importedId = state.wiki.imported[preview.title];
    if (importedId) {
      actions.appendChild(button('Read', {
        className: 'btn btn--primary btn--sm',
        icon: 'book',
        onClick: () => openBookRow(importedId)
      }));
    } else {
      actions.appendChild(button(state.wiki.importing === preview.title ? 'Importing…' : 'Import to library', {
        className: 'btn btn--primary btn--sm',
        icon: 'download',
        disabled: !!state.wiki.importing,
        onClick: () => void importWikiArticle({ title: preview.title })
      }));
    }
    if (preview.url) {
      actions.appendChild(button('Open on Wikipedia', {
        className: 'btn btn--ghost btn--sm',
        onClick: () => openUrlInHub(preview.url)
      }));
    }
    actions.appendChild(button('Close', {
      className: 'btn btn--ghost btn--sm',
      onClick: () => { state.wiki.preview = null; paint(state.host, 'wiki'); }
    }));
    box.appendChild(actions);
    return box;
  }

  function wikiResultRow(row) {
    const wrap = el('article', 'hub-wiki__row');
    const main = el('div', 'hub-wiki__main');
    const title = el('button', 'hub-wiki__title', row.title);
    title.type = 'button';
    title.title = 'Read a preview of this article';
    title.addEventListener('click', () => void openWikiPreview(row));
    main.appendChild(title);
    if (row.extract) main.appendChild(el('p', 'hub-wiki__extract', row.extract));
    const meta = [wikiWords(row), row.lang ? `${row.lang}.wikipedia.org` : null].filter(Boolean).join(' · ');
    if (meta) main.appendChild(el('p', 'hub-wiki__meta', meta));
    wrap.appendChild(main);

    const actions = el('div', 'hub-wiki__actions');
    const importedId = state.wiki.imported[row.title];
    if (importedId) {
      actions.appendChild(button('Read', {
        className: 'btn btn--primary btn--sm',
        icon: 'book',
        onClick: () => openBookRow(importedId)
      }));
    } else {
      actions.appendChild(button(state.wiki.importing === row.title ? 'Importing…' : 'Import', {
        className: 'btn btn--primary btn--sm',
        icon: 'download',
        title: 'Render this article to a PDF and add it to the library',
        disabled: !!state.wiki.importing,
        onClick: () => void importWikiArticle(row)
      }));
    }
    actions.appendChild(button('Preview', {
      className: 'btn btn--ghost btn--sm',
      onClick: () => void openWikiPreview(row)
    }));
    if (row.url) {
      actions.appendChild(button('Open', {
        className: 'btn btn--ghost btn--sm',
        title: 'Open this article in the browser view',
        onClick: () => openUrlInHub(row.url)
      }));
    }
    wrap.appendChild(actions);

    if (state.wiki.preview && state.wiki.preview.title === row.title) {
      wrap.appendChild(wikiPreviewBlock(state.wiki.preview));
    }
    return wrap;
  }

  function buildWikiPane() {
    const wrap = el('div', 'hub-wiki');
    wrap.appendChild(buildTopNav());

    const head = el('header', 'hub-head');
    const text = el('div', 'hub-head__text');
    text.appendChild(el('h2', 'hub-head__title', 'Wikipedia'));
    text.appendChild(el('p', 'hub-head__sub', 'Search the encyclopedia and import the article you want. The text comes from the MediaWiki API and is rendered into a PDF on this machine, then filed like any imported book — page count, cover and reader included.'));
    head.appendChild(text);
    if (state.wiki.results) {
      const meta = `${state.wiki.results.length} result${state.wiki.results.length === 1 ? '' : 's'}${state.wiki.tookMs ? ` · ${state.wiki.tookMs} ms` : ''}`;
      head.appendChild(el('p', 'hub-head__sub', meta));
    }
    wrap.appendChild(head);

    const bar = el('form', 'hub-wiki__bar');
    const input = el('input', 'hub-input');
    input.type = 'search';
    input.placeholder = 'Search any Wikipedia article';
    input.value = state.wiki.query || '';
    input.setAttribute('aria-label', 'Search Wikipedia');
    input.addEventListener('input', () => { state.wiki.query = input.value; });
    bar.appendChild(input);
    const submit = button('Search', {
      className: 'btn btn--primary btn--sm',
      icon: 'search',
      onClick: () => void submitWikiSearch()
    });
    submit.type = 'submit';
    bar.appendChild(submit);
    bar.addEventListener('submit', (event) => {
      event.preventDefault();
      void submitWikiSearch();
    });
    wrap.appendChild(bar);

    const body = el('div', 'hub-wiki__body');
    if (state.wiki.error) body.appendChild(el('p', 'hub-wiki__error', state.wiki.error));
    if (state.wiki.loading) {
      body.appendChild(el('p', 'hub-wiki__note', 'Asking Wikipedia…'));
    } else if (!state.wiki.error && state.wiki.results && state.wiki.results.length) {
      const list = el('div', 'hub-wiki__list');
      for (const row of state.wiki.results) list.appendChild(wikiResultRow(row));
      body.appendChild(list);
    } else if (!state.wiki.error && state.wiki.results) {
      body.appendChild(el('p', 'hub-wiki__note', `Wikipedia has no article for “${state.wiki.query}”. Try a different spelling, or a broader term.`));
    } else if (!state.wiki.error) {
      body.appendChild(el('p', 'hub-wiki__note', 'Every Wikipedia article is reachable from here: search for a topic, preview the one you want, then import it. Importing keeps the article text, its source address and its licence.'));
    }
    wrap.appendChild(body);
    return wrap;
  }

  function buildDownloadsPane() {
    const wrap = el('div', 'hub-downloads');
    wrap.appendChild(buildTopNav());
    const stats = state.downloads.stats || { running: 0, queued: 0, done: 0, failed: 0, bytes: 0, bytesPerSecond: 0, concurrency: state.concurrency, paused: false };
    const head = el('header', 'hub-head');
    const text = el('div', 'hub-head__text');
    text.appendChild(el('h2', 'hub-head__title', 'Downloads'));
    text.appendChild(el('p', 'hub-head__sub', `${stats.running || 0} running · ${stats.queued || 0} queued · ${formatRate(stats.bytesPerSecond)} · ${formatBytes(stats.bytes)} written`));
    head.appendChild(text);
    const actions = el('div', 'hub-head__actions');
    actions.appendChild(button(stats.paused ? 'Resume' : 'Pause', {
      className: 'btn btn--ghost btn--sm',
      icon: stats.paused ? 'play' : 'pause',
      onClick: async () => {
        const res = stats.paused ? await api.resumeDownloads() : await api.pauseDownloads();
        if (res && res.ok !== false) void refreshDownloads();
      }
    }));
    actions.appendChild(button('Cancel all', {
      className: 'btn btn--ghost btn--sm',
      icon: 'close',
      onClick: async () => {
        const res = await api.cancelAllDownloads();
        if (res && res.ok !== false) void refreshDownloads();
      }
    }));
    actions.appendChild(button('Retry failed', {
      className: 'btn btn--ghost btn--sm',
      icon: 'refresh',
      onClick: async () => {
        const res = await api.retryDownloads();
        if (res && res.ok !== false) void refreshDownloads();
      }
    }));
    actions.appendChild(button('Clear finished', {
      className: 'btn btn--ghost btn--sm',
      icon: 'trash',
      onClick: async () => {
        const res = await api.clearDownloads();
        if (res && res.ok !== false) void refreshDownloads();
      }
    }));
    head.appendChild(actions);
    wrap.appendChild(head);

    const list = el('div', 'hub-queue');
    const items = state.downloads.items || [];
    if (!items.length) {
      list.appendChild(emptyState('The queue is empty', 'Select results in Search, Papers or Books and choose Download.'));
    }
    for (const item of items) list.appendChild(buildQueueRow(item));
    wrap.appendChild(list);

    if (state.history && state.history.length) {
      const history = el('section', 'hub-history');
      history.appendChild(el('h3', 'hub-history__title', 'Recently finished'));
      for (const entry of state.history.slice(-8).reverse()) {
        const row = el('p', 'hub-history__row');
        row.textContent = `${entry.state === 'done' ? 'Saved' : entry.state === 'failed' ? 'Failed' : 'Cancelled'} · ${entry.label}${entry.error ? ` — ${entry.error}` : ''}`;
        history.appendChild(row);
      }
      wrap.appendChild(history);
    }
    return wrap;
  }

  function buildQueueRow(item) {
    const row = el('article', `hub-queue__item is-${item.state}`);
    const top = el('div', 'hub-queue__top');
    const label = el('div', 'hub-queue__label');
    label.appendChild(el('strong', null, item.label));
    const detail = [item.detail, item.state === 'running' ? `${formatBytes(item.bytes)}${item.total ? ` / ${formatBytes(item.total)}` : ''}` : null, item.error].filter(Boolean).join(' · ');
    if (detail) label.appendChild(el('span', 'hub-queue__detail', detail));
    top.appendChild(label);

    const actions = el('div', 'hub-queue__actions');
    if (item.state === 'queued' || item.state === 'running') {
      actions.appendChild(button('Cancel', {
        className: 'btn btn--ghost btn--xs',
        onClick: async () => {
          await api.cancelDownload(item.id);
          void refreshDownloads();
        }
      }));
    }
    if (item.state === 'failed') {
      actions.appendChild(button('Retry', {
        className: 'btn btn--ghost btn--xs',
        onClick: async () => {
          await api.retryDownloads();
          void refreshDownloads();
        }
      }));
    }
    top.appendChild(actions);
    row.appendChild(top);

    const bar = el('div', 'hub-queue__bar');
    const fill = el('div', 'hub-queue__fill');
    const pct = item.percent != null ? item.percent : item.state === 'done' ? 100 : 0;
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    if (item.state === 'running' && item.percent == null) bar.classList.add('is-indeterminate');
    row.appendChild(bar);
    return row;
  }

  async function refreshDownloads() {
    const res = await api.downloads();
    if (!res || res.ok === false) return;
    const value = res.value || {};
    state.downloads.items = value.items || [];
    state.downloads.stats = value.stats || state.downloads.stats;
    paintDownloadBadge();
    if (state.pane === 'downloads') {
      const host = state.host;
      if (!host) return;
      const scroll = host.querySelector('.hub-queue');
      const top = scroll ? scroll.scrollTop : 0;
      host.replaceChildren(buildShell());
      const next = host.querySelector('.hub-queue');
      if (next) next.scrollTop = top;
    }
  }

  function paintDownloadBadge() {
    const badge = document.getElementById('countHubDownloads');
    if (!badge) return;
    const stats = state.downloads.stats;
    const active = stats ? stats.queued + stats.running : 0;
    badge.textContent = active > 0 ? String(active) : '';
  }

  // -------------------------------------------------------------- actions --

  async function runSearch(kind, { page = 1, append = false, force = false } = {}) {
    const query = (state.query[kind] || '').trim();
    if (query.length < 2) {
      state.error[kind] = 'Type at least two characters.';
      paint(state.host, state.pane);
      return;
    }
    if (kind === 'search' && !append) {
      recordActivity('search', { query });
      state.recentSearches = [query, ...(state.recentSearches || []).filter((item) => item !== query)].slice(0, 15);
      saveStorageData();
    }
    state.page[kind] = page;
    state.loading[kind] = true;
    state.error[kind] = null;
    const searchId = `search-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    state.activeSearchId = searchId;

    if (!append) {
      state.results[kind] = null;
      state.legs[kind] = [];
    }
    paint(state.host, state.pane);

    const params = {
      searchId,
      query,
      page,
      limit: 24,
      sort: state.sort[kind] || 'relevance',
      sources: state.sources[kind] || null,
      filters: { ...state.filters },
      force
    };
    if (kind === 'books') {
      params.filters = { ...state.filters, ...(state.bookFilters || {}) };
    }

    const call = kind === 'papers' ? api.papers : kind === 'books' ? api.books : api.search;
    let res = null;
    try {
      res = await call(params);
    } catch (err) {
      res = { ok: false, error: err.message || 'Search failed' };
    }

    if (state.activeSearchId !== searchId) {
      return;
    }

    state.loading[kind] = false;
    // The main search service can report a failure in `error` without setting
    // `ok:false`. Treat that as a failure too, or the reader is told "no
    // results" when the catalogue never answered.
    if (res && res.error && res.ok !== false) {
      state.error[kind] = String(res.error);
      paint(state.host, state.pane);
      return;
    }
    if (!res || res.ok === false) {
      state.error[kind] = (res && res.error) || 'That search failed.';
      paint(state.host, state.pane);
      return;
    }

    const value = res.value || {};
    const newItems = value.items || [];
    const prevItems = (append && state.results[kind] && state.results[kind].items) || [];
    const mergedItems = append ? [...prevItems, ...newItems] : newItems;

    state.results[kind] = {
      query: value.query || query,
      items: mergedItems,
      tookMs: value.tookMs || 0,
      total: value.total || mergedItems.length
    };
    state.hasMore[kind] = Boolean(value.hasMore || newItems.length >= 24);
    state.legs[kind] = value.legs || [];
    state.intelligence = value.intelligence || null;

    if (!append) {
      state.selection.clear();
    }
    if (kind === 'search' && !append) {
      state.results.papers = null;
      state.results.books = null;
    }

    void api.history().then((hRes) => {
      if (hRes && hRes.ok) state.searchHistory = hRes.value || [];
    });

    paint(state.host, state.pane);
  }

  async function cancelSearch(kind) {
    if (state.activeSearchId) {
      await api.cancelSearch(state.activeSearchId);
      state.activeSearchId = null;
    }
    state.loading[kind] = false;
    paint(state.host, state.pane);
  }

  async function enqueue(items) {
    if (!items || !items.length) {
      toast('Select something first.');
      return;
    }
    const res = await api.download(items);
    if (!res || res.ok === false) {
      toast((res && res.error) || 'Those results could not be queued.');
      return;
    }
    const value = res.value || {};
    const skipped = value.skipped || [];
    const parts = [];
    if (value.queued) parts.push(`${value.queued} queued`);
    if (skipped.length) parts.push(`${skipped.length} skipped`);
    toast(parts.join(' · ') || 'Nothing to queue');
    state.selection.clear();
    state.pane = 'downloads';
    if (window.Store && typeof window.Store.openDiscovery === 'function') window.Store.openDiscovery('downloads');
    paint(state.host, 'downloads');
    void refreshDownloads();
  }

  function openPane(id) {
    const pane = normalizePane(id);
    state.pane = pane;
    if (pane === 'search') {
      state.subview = 'discover';
      state.query.search = '';
      state.results.search = null;
    } else if (pane === 'zlib') {
      state.subview = 'zlib';
    }
    if (window.Store && typeof window.Store.openDiscovery === 'function') window.Store.openDiscovery(pane);
    paint(state.host, pane);
    if (pane === 'search' || pane === 'export') void loadExploreRecommendations();
    if (pane === 'zlib') void loadZlibContext();
  }

  function skeletonCards(count) {
    const box = el('div', 'hub-skeleton');
    for (let i = 0; i < count; i += 1) {
      const row = el('div', 'hub-skeleton__row');
      row.appendChild(el('div', 'hub-skeleton__bar hub-skeleton__bar--title'));
      row.appendChild(el('div', 'hub-skeleton__bar'));
      row.appendChild(el('div', 'hub-skeleton__bar hub-skeleton__bar--short'));
      box.appendChild(row);
    }
    return box;
  }

  function emptyState(title, body, actionLabel, onAction) {
    const box = el('div', 'hub-empty');
    box.appendChild(icon('compass', 'hub-empty__icon'));
    const text = el('div', 'hub-empty__text');
    text.appendChild(el('h3', 'hub-empty__title', title));
    if (body) text.appendChild(el('p', 'hub-empty__body', body));
    if (actionLabel && onAction) text.appendChild(button(actionLabel, { className: 'btn btn--ghost btn--sm', onClick: onAction }));
    box.appendChild(text);
    return box;
  }

  function toast(message) {
    if (window.FB && typeof window.FB.toast === 'function') window.FB.toast(message);
    else if (window.toast) window.toast(message);
  }

  // --------------------------------------------------------------- wiring --

  function subscribe() {
    const reading = readingBridge();
    if (reading && typeof reading.onChanged === 'function') {
      unsubs.push(reading.onChanged(() => scheduleExploreRefresh()));
    }
    unsubs.push(api.onDownloads((payload) => {
      if (!payload) return;
      state.downloads.items = payload.items || [];
      state.downloads.stats = payload.stats || state.downloads.stats;
      paintDownloadBadge();
      if (state.pane === 'downloads') void refreshDownloads();
      else if (state.pane === 'search' || state.pane === 'papers' || state.pane === 'books') {
        const rail = state.host && state.host.querySelector('.hub-rail__foot');
        const stats = payload.stats;
        if (rail && stats && (stats.running > 0 || stats.queued > 0)) {
          let rate = rail.querySelector('.hub-rail__rate');
          if (!rate) {
            rate = el('p', 'hub-rail__rate');
            rail.appendChild(rate);
          }
          rate.textContent = `${stats.running} running · ${formatRate(stats.bytesPerSecond)}`;
        }
      }
    }));
    unsubs.push(api.onBrowse((payload) => {
      state.browse.state = payload || null;
      if (payload && !payload.loading && payload.title && payload.url && state.browse.lastRecordedUrl !== payload.url) {
        state.browse.lastRecordedUrl = payload.url;
        recordActivity('browse', { title: payload.title });
      }
      if (state.pane === 'browse') {
        const status = state.host && state.host.querySelector('.hub-browse__status');
        if (status) {
          const value = payload || {};
          status.textContent = value.error ? value.error : value.loading ? 'Loading…' : `${value.title || ''}${value.title && value.url ? ' — ' : ''}${value.url || ''}` || 'Nothing open yet.';
          status.classList.toggle('is-error', Boolean(value.error));
        }
        const input = state.host && state.host.querySelector('.hub-input--address');
        if (input && payload && payload.url && document.activeElement !== input) input.value = payload.url;
      }
    }));
    unsubs.push(api.onAssistant((payload) => {
      if (!payload) return;
      if (payload.phase === 'delta') {
        state.ai.text += payload.piece || '';
        const bubble = state.host && state.host.querySelector('.hub-ai__turn--assistant .hub-ai__text');
        if (bubble) bubble.textContent = state.ai.text;
      }
    }));
    if (typeof api.onSearchProgress === 'function') {
      unsubs.push(api.onSearchProgress((payload) => {
        if (!payload) return;
        if (payload.searchId && state.activeSearchId && payload.searchId !== state.activeSearchId) return;
        const kind = state.pane;
        if (kind !== 'search' && kind !== 'papers' && kind !== 'books') return;

        if (payload.leg) {
          const idx = state.legs[kind].findIndex((l) => l.source === payload.leg.source);
          if (idx >= 0) state.legs[kind][idx] = payload.leg;
          else state.legs[kind].push(payload.leg);
        }
        if (Array.isArray(payload.legs)) {
          state.legs[kind] = payload.legs;
        }

        const legsEl = state.host && state.host.querySelector('.hub-legs');
        if (legsEl) {
          legsEl.replaceWith(buildLegs(kind));
        }
      }));
    }
    // The embedded browser is a native view above the DOM: leaving Discovery has
    // to take it down, or it would float over the library.
    if (window.Store && typeof window.Store.subscribe === 'function') {
      let priorLibrary = libraryFingerprint();
      const unsub = window.Store.subscribe((next) => {
        const currentLibrary = libraryFingerprint();
        if (currentLibrary !== priorLibrary) {
          priorLibrary = currentLibrary;
          scheduleExploreRefresh();
        }
        if (next && next.view !== 'discovery') {
          if (slotObserver) slotObserver.disconnect();
          slotObserver = null;
          void api.browse.hide();
        }
      });
      unsubs.push(unsub);
    }
    const zlib = zlibBridge();
    if (zlib && typeof zlib.onProgress === 'function') {
      unsubs.push(zlib.onProgress((payload) => {
        if (!payload) return;
        const id = payload.id != null ? String(payload.id) : '';
        const hash = payload.hash ? String(payload.hash) : '';
        let key = hash ? `${id}:${hash}` : id;
        if (!state.zlib.downloads.has(key) && id) {
          for (const k of state.zlib.downloads.keys()) {
            if (k === id || k.startsWith(`${id}:`)) {
              key = k;
              break;
            }
          }
        }
        const prev = state.zlib.downloads.get(key) || {};
        state.zlib.downloads.set(key, { ...prev, ...payload });
        if (state.pane === 'zlib') paint(state.host, 'zlib');
      }));
    }
    if (zlib && typeof zlib.onChanged === 'function') {
      unsubs.push(zlib.onChanged((payload) => {
        if (payload && payload.status) state.zlib.status = payload.status;
        else if (typeof zlib.status === 'function') {
          void zlib.status().then((st) => {
            if (st && st.ok !== false) state.zlib.status = st;
            if (state.pane === 'zlib') paint(state.host, 'zlib');
          }).catch(() => {});
        }
        if (payload && payload.bookId && window.Library && typeof window.Library.refresh === 'function') {
          void window.Library.refresh();
        }
      }));
    }
  }

  async function loadOverview() {
    const res = await api.overview();
    if (!res || res.ok === false) return null;
    state.overview = res.value || null;
    if (state.overview) {
      state.concurrency = state.overview.settings.concurrency || state.concurrency;
      state.history = state.overview.history || [];
      state.searchHistory = Array.isArray(state.overview.searchHistory) ? state.overview.searchHistory : state.searchHistory;
      state.downloads.stats = (state.overview.downloads && state.overview.downloads.stats) || state.downloads.stats;
      state.ai.configured = state.overview.assistant || state.ai.configured;
      state.browse.state = state.overview.browse || null;
      state.browse.url = (state.overview.browse && state.overview.browse.url) || state.browse.url;
      state.ready = true;
      paintDownloadBadge();
    }
    return state.overview;
  }

  // ----------------------------------------------------------- public API --

  window.DiscoveryHub = {
    panes: () => PANES.map((p) => p.id),

    /** Sidebar entry point. */
    async activate(pane) {
      const target = normalizePane(pane);
      state.pane = target;
      const host = document.getElementById('content');
      if (!state.ready) await loadOverview();
      // The engines pane offers only what this build actually ships, so ask main
      // before the first paint rather than showing a chip main would refuse.
      if (target === 'engines') await ensureEngineList();
      if (target === 'search') {
        state.subview = 'discover';
        state.query.search = '';
        state.results.search = null;
      } else if (target === 'zlib') {
        state.subview = 'zlib';
      }
      paint(host, target);
      if (!unsubs.length) subscribe();
      if (target === 'search' || target === 'export') await loadExploreRecommendations();
      if (target === 'zlib') void loadZlibContext();
      return target;
    },

    /** Repaint from the library router without resetting local state. */
    paint(host, pane) {
      paint(host || document.getElementById('content'), pane || state.pane);
    },

    state,
    refresh: () => loadOverview().then(() => paint(state.host, state.pane)),
    openPane
  };

  if (window.Store && window.Store.state && window.Store.state.view === 'discovery') {
    void window.DiscoveryHub.activate(window.Store.state.discoveryView || 'search');
  }
})();
