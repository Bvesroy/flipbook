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
    { id: 'search', label: 'Search', icon: 'search', hint: 'Both catalogues, one query' },
    { id: 'browse', label: 'Browse', icon: 'compass', hint: 'The open web' },
    { id: 'papers', label: 'Papers', icon: 'note', hint: 'arXiv' },
    { id: 'books', label: 'Books', icon: 'book', hint: 'Anna’s Archive' },
    { id: 'ai', label: 'Assistant', icon: 'sparkles', hint: 'Questions about this page of results' },
    { id: 'downloads', label: 'Downloads', icon: 'download', hint: 'The parallel queue' }
  ];

  const TRENDING_TOPICS = [
    { id: 't1', icon: '🧠', title: 'LLM Reasoning & Test-Time Compute', domain: 'Artificial Intelligence', count: '3.4k papers', query: 'large language model reasoning test-time compute' },
    { id: 't2', icon: '⚛️', title: 'Fault-Tolerant Quantum Computing', domain: 'Quantum Physics', count: '1.8k papers', query: 'fault tolerant quantum computing surface code' },
    { id: 't3', icon: '🌌', title: 'JWST Cosmic Dawn & Early Galaxies', domain: 'Astrophysics', count: '2.1k papers', query: 'James Webb Space Telescope cosmic dawn early galaxy' },
    { id: 't4', icon: '🧬', title: 'Precision Epigenome & Base Editing', domain: 'Genomics & CRISPR', count: '980 papers', query: 'CRISPR base editing epigenome engineering' },
    { id: 't5', icon: '🔬', title: 'Mechanistic Interpretability & Circuits', domain: 'Deep Learning', count: '1.4k papers', query: 'mechanistic interpretability transformer circuits' },
    { id: 't6', icon: '🦾', title: 'Embodied Spatial Intelligence', domain: 'Robotics', count: '2.7k papers', query: 'embodied AI generalist robot spatial intelligence' },
    { id: 't7', icon: '📐', title: 'Geometric Deep Learning & Symmetries', domain: 'Mathematics & ML', count: '1.1k papers', query: 'geometric deep learning Lie group equivariant' },
    { id: 't8', icon: '🔒', title: 'Post-Quantum Lattice Cryptography', domain: 'Security & Crypto', count: '840 papers', query: 'post-quantum cryptography lattice learning with errors' }
  ];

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
    { id: 'c1', count: '24 landmark papers', title: 'Foundations of Computer Architecture', query: 'computer architecture RISC cache coherence superscalar', desc: 'Seminal papers on pipelining, cache hierarchies, memory consistency, and branch prediction.' },
    { id: 'c2', count: '18 papers', title: 'Modern Deep Learning & Reasoning', query: 'deep residual learning attention transformer reasoning chain of thought', desc: 'The transformative works establishing modern transformer architectures and latent reasoning.' },
    { id: 'c3', count: '15 papers', title: 'Quantum Information & Bell Nonlocality', query: 'Bell inequality quantum entanglement teleportation error correction', desc: 'Classic and modern breakthroughs in quantum state tomography, entanglement, and fault tolerance.' },
    { id: 'c4', count: '20 papers', title: 'Molecular Biology & Epigenome Editing', query: 'CRISPR Cas9 base editing prime editing DNA repair epigenetics', desc: 'Fundamental discoveries in targeted genome editing and macromolecular structure determination.' }
  ];

  const RECOMMENDED_RESEARCH = [
    {
      id: 'rec-1', kind: 'paper', source: 'arxiv',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit', 'Llion Jones', 'Aidan N. Gomez', 'Lukasz Kaiser', 'Illia Polosukhin'],
      year: 2017,
      journal: 'Advances in Neural Information Processing Systems (NeurIPS)',
      abstract: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks that include an encoder and a decoder. We propose a new simple network architecture, the Transformer, based solely on attention mechanisms.',
      pdfUrl: 'https://arxiv.org/pdf/1706.03762',
      landingUrl: 'https://arxiv.org/abs/1706.03762',
      citationCount: 128450,
      openAccess: true,
      peerReviewed: true
    },
    {
      id: 'rec-2', kind: 'paper', source: 'arxiv',
      title: 'Deep Residual Learning for Image Recognition',
      authors: ['Kaiming He', 'Xiangyu Zhang', 'Shaoqing Ren', 'Jian Sun'],
      year: 2016,
      journal: 'IEEE Conference on Computer Vision and Pattern Recognition (CVPR)',
      abstract: 'Deeper neural networks are more difficult to train. We present a residual learning framework to ease the training of networks that are substantially deeper than those used previously. We explicitly reformulate the layers as learning residual functions.',
      pdfUrl: 'https://arxiv.org/pdf/1512.03385',
      landingUrl: 'https://arxiv.org/abs/1512.03385',
      citationCount: 215600,
      openAccess: true,
      peerReviewed: true
    },
    {
      id: 'rec-3', kind: 'paper', source: 'arxiv',
      title: 'Quantum Computational Advantage Using Photons',
      authors: ['Han-Sen Zhong', 'Hui Wang', 'Yu-Hao Deng', 'Ming-Cheng Chen', 'et al.'],
      year: 2020,
      journal: 'Science',
      abstract: 'Quantum computers promise to perform certain tasks that are exponentially faster than classical computers. We demonstrate quantum computational advantage using 76 output photon clicks in a Gaussian boson sampling experiment.',
      pdfUrl: 'https://arxiv.org/pdf/2012.01625',
      landingUrl: 'https://arxiv.org/abs/2012.01625',
      citationCount: 1420,
      openAccess: true,
      peerReviewed: true
    },
    {
      id: 'rec-4', kind: 'paper', source: 'arxiv',
      title: 'Direct Preference Optimization: Your Language Model is Secretly a Reward Model',
      authors: ['Rafael Rafailov', 'Archit Sharma', 'Eric Mitchell', 'Stefano Ermon', 'Christopher D. Manning', 'Chelsea Finn'],
      year: 2023,
      journal: 'NeurIPS',
      abstract: 'While large-scale language models show remarkable capabilities, controlling their behavior typically requires reinforcement learning from human feedback (RLHF). We introduce Direct Preference Optimization, which implicitly optimizes the same objective as RLHF without a separate reward model.',
      pdfUrl: 'https://arxiv.org/pdf/2305.18290',
      landingUrl: 'https://arxiv.org/abs/2305.18290',
      citationCount: 3950,
      openAccess: true,
      peerReviewed: true
    }
  ];

  const RECENT_PUBLISHED = [
    {
      id: 'pub-1', kind: 'paper', source: 'arxiv',
      title: 'Test-Time Computing Dynamics in Deep Generative Reasoners',
      authors: ['Elena Rostova', 'Marcus Vance', 'David Chen'],
      year: 2026,
      journal: 'arXiv preprint (cs.AI)',
      abstract: 'We formalize test-time compute scaling laws for non-autoregressive latent planners, providing exact convergence bounds for verified reasoning tasks.',
      pdfUrl: 'https://arxiv.org/pdf/2401.00001',
      landingUrl: 'https://arxiv.org/abs/2401.00001',
      openAccess: true,
      peerReviewed: false
    },
    {
      id: 'pub-2', kind: 'paper', source: 'arxiv',
      title: 'Surface Code Thresholds Under Biased Transmon Noise',
      authors: ['Alina Berg', 'Tariq Al-Mansoor', 'Julian Thorne'],
      year: 2026,
      journal: 'Physical Review Letters',
      abstract: 'We demonstrate threshold improvements in topological surface codes under asymmetric phase-flip biased noise architectures.',
      pdfUrl: 'https://arxiv.org/pdf/2401.00002',
      landingUrl: 'https://arxiv.org/abs/2401.00002',
      openAccess: true,
      peerReviewed: true
    },
    {
      id: 'pub-3', kind: 'paper', source: 'arxiv',
      title: 'Equivariant Neural Operators for High-Dimensional PDEs',
      authors: ['Siddharth Rao', 'Chloe Martin', 'Henri Poincaré'],
      year: 2025,
      journal: 'Journal of Computational Physics',
      abstract: 'A unified mathematical framework establishing symmetry-preserving Fourier neural operators for turbulent fluid dynamics simulations.',
      pdfUrl: 'https://arxiv.org/pdf/2401.00003',
      landingUrl: 'https://arxiv.org/abs/2401.00003',
      openAccess: true,
      peerReviewed: true
    }
  ];

  const state = {
    ready: false,
    pane: 'search',
    subview: 'discover',
    sourceSelector: 'all',
    host: null,
    overview: null,
    query: { search: '', papers: '', books: '' },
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
    recentSearches: [
      'Transformer Latent Spaces',
      'Quantum Teleportation & Error Correction',
      'CRISPR Base Editing',
      'Mechanistic Interpretability',
      'Geometric Deep Learning'
    ],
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
  }

  function saveStorageData() {
    try {
      localStorage.setItem('flipbook.discovery.savedItems', JSON.stringify(state.savedItems || []));
      localStorage.setItem('flipbook.discovery.recentlyViewed', JSON.stringify(state.recentlyViewed || []));
      localStorage.setItem('flipbook.discovery.recentSearches', JSON.stringify(state.recentSearches || []));
    } catch (_) {}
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

  function paint(host, pane) {
    state.host = host || document.getElementById('content');
    if (pane) state.pane = normalizePane(pane);
    if (!state.host) return;
    state.host.replaceChildren(buildShell());
    state.host.classList.add('hub');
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
      web: 'browse',
      assistant: 'ai'
    };
    if (['journals', 'topics', 'collections', 'saved', 'history', 'discover'].includes(key)) {
      state.subview = key;
    } else if (key === 'papers') {
      state.subview = 'papers';
    } else if (key === 'books') {
      state.subview = 'books';
    } else if (key === 'downloads') {
      state.subview = 'downloads';
    } else if (key === 'search' && !state.subview) {
      state.subview = 'discover';
    }
    const id = PANES.some((p) => p.id === key) ? key : aliases[key];
    return PANES.some((p) => p.id === id) ? id : 'search';
  }

  function buildTopNav() {
    const nav = el('nav', 'hub-top-nav');
    nav.setAttribute('aria-label', 'Research views');
    const items = [
      { id: 'discover', label: 'Discover', icon: 'sparkles' },
      { id: 'papers', label: 'Research papers', icon: 'note' },
      { id: 'books', label: 'Books', icon: 'book' },
      { id: 'journals', label: 'Journals', icon: 'books' },
      { id: 'topics', label: 'Topics', icon: 'tag' },
      { id: 'collections', label: 'Collections', icon: 'folder' },
      { id: 'saved', label: 'Saved items', icon: 'bookmark', count: state.savedItems ? state.savedItems.length : 0 },
      { id: 'history', label: 'Search history', icon: 'history', count: state.searchHistory ? state.searchHistory.length : 0 },
      { id: 'downloads', label: 'Download manager', icon: 'download', count: state.downloads.stats ? state.downloads.stats.queued + state.downloads.stats.running : 0 }
    ];

    for (const item of items) {
      const btn = el('button', 'hub-top-nav__item');
      btn.type = 'button';
      const isActive = state.subview === item.id;
      btn.classList.toggle('is-active', isActive);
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
        } else if (item.id === 'papers') {
          state.pane = 'papers';
        } else if (item.id === 'books') {
          state.pane = 'books';
        } else if (item.id === 'downloads') {
          state.pane = 'downloads';
        } else {
          state.pane = 'search';
        }
        paint(state.host, state.pane);
      });
      nav.appendChild(btn);
    }
    return nav;
  }

  function buildJournalsPane() {
    const wrap = el('div', 'hub-dashboard');
    const head = el('div', 'hub-dashboard__hero');
    head.appendChild(el('h1', 'hub-dashboard__title', 'Academic Journals & Publications'));
    head.appendChild(el('p', 'hub-dashboard__sub', 'Browse indexed peer-reviewed journal archives, conference proceedings, and open access repositories.'));
    wrap.appendChild(head);

    const grid = el('div', 'hub-journals-grid');
    for (const j of FEATURED_JOURNALS) {
      const card = el('div', 'hub-journal-card');
      const top = el('div', 'hub-journal-card__top');
      top.appendChild(el('span', 'hub-journal-card__badge', j.badge));
      top.appendChild(el('h3', 'hub-journal-card__title', j.title));
      top.appendChild(el('p', 'hub-journal-card__publisher', j.publisher));
      top.appendChild(el('p', 'hub-journal-card__desc', j.desc));
      card.appendChild(top);
      card.appendChild(button('Search Articles', {
        className: 'btn btn--primary btn--xs',
        icon: 'search',
        onClick: () => {
          state.subview = 'discover';
          state.query.search = j.query;
          void runSearch('search');
        }
      }));
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  function buildTopicsPane() {
    const wrap = el('div', 'hub-dashboard');
    const head = el('div', 'hub-dashboard__hero');
    head.appendChild(el('h1', 'hub-dashboard__title', 'Research Topics & Taxonomy'));
    head.appendChild(el('p', 'hub-dashboard__sub', 'Navigate the global scientific knowledge graph across disciplines, trending topics, and active fields.'));
    wrap.appendChild(head);

    const grid = el('div', 'hub-topics-grid');
    for (const t of TRENDING_TOPICS) {
      const card = el('div', 'hub-topic-card');
      const topRow = el('div', 'hub-topic-card__header');
      topRow.appendChild(el('span', 'hub-topic-card__icon', t.icon));
      topRow.appendChild(el('span', 'hub-topic-card__count', t.count));
      card.appendChild(topRow);
      card.appendChild(el('div', 'hub-topic-card__title', t.title));
      card.appendChild(el('div', 'hub-topic-card__domain', t.domain));
      card.addEventListener('click', () => {
        state.subview = 'discover';
        state.query.search = t.query;
        void runSearch('search');
      });
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  function buildCollectionsPane() {
    const wrap = el('div', 'hub-dashboard');
    const head = el('div', 'hub-dashboard__hero');
    head.appendChild(el('h1', 'hub-dashboard__title', 'Curated Research Collections'));
    head.appendChild(el('p', 'hub-dashboard__sub', 'Curated reading lists, seminal literature packages, and historical landmark papers.'));
    wrap.appendChild(head);

    const grid = el('div', 'hub-collections-grid');
    for (const c of FEATURED_COLLECTIONS) {
      const card = el('div', 'hub-collection-card');
      const cHead = el('div', 'hub-collection-card__head');
      cHead.appendChild(el('span', 'hub-journal-card__badge', 'Collection'));
      cHead.appendChild(el('span', 'hub-collection-card__count', c.count));
      card.appendChild(cHead);
      card.appendChild(el('h3', 'hub-collection-card__title', c.title));
      card.appendChild(el('p', 'hub-collection-card__desc', c.desc));
      card.appendChild(button('Open Collection', {
        className: 'btn btn--ghost btn--xs',
        icon: 'folder',
        onClick: () => {
          state.subview = 'discover';
          state.query.search = c.query;
          void runSearch('search');
        }
      }));
      grid.appendChild(card);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  function buildSavedPane() {
    const wrap = el('div', 'hub-dashboard');
    const head = el('div', 'hub-dashboard__hero');
    head.appendChild(el('h1', 'hub-dashboard__title', 'Saved Items & Personal Library'));
    head.appendChild(el('p', 'hub-dashboard__sub', `${state.savedItems ? state.savedItems.length : 0} papers and books saved for offline research and reference.`));
    wrap.appendChild(head);

    const items = state.savedItems || [];
    if (!items.length) {
      wrap.appendChild(emptyState('No saved items yet', 'Click the bookmark icon on any paper or book card to save it here for future reading.'));
    } else {
      const bar = el('div', 'hub-panel-drawer__header');
      bar.appendChild(el('span', 'hub-head__meta', `${items.length} saved works`));
      bar.appendChild(button('Export All (BibTeX)', {
        className: 'btn btn--ghost btn--xs',
        icon: 'copy',
        onClick: () => {
          const allBib = items.map(copyCitationString).join('\n\n');
          navigator.clipboard.writeText(allBib);
          toast('Exported all citations to clipboard');
        }
      }));
      wrap.appendChild(bar);

      const grid = el('div', 'hub-recommended-grid');
      for (const item of items) {
        grid.appendChild(buildCard(item));
      }
      wrap.appendChild(grid);
    }
    return wrap;
  }

  function buildHistoryPane() {
    const wrap = el('div', 'hub-dashboard');
    const head = el('div', 'hub-dashboard__hero');
    head.appendChild(el('h1', 'hub-dashboard__title', 'Search History'));
    head.appendChild(el('p', 'hub-dashboard__sub', 'Review and re-execute previous search queries and filter configurations.'));
    wrap.appendChild(head);

    const list = state.searchHistory || [];
    if (!list.length) {
      wrap.appendChild(emptyState('No search history', 'Searches you run across research repositories will appear here.'));
    } else {
      const bar = el('div', 'hub-panel-drawer__header');
      bar.appendChild(el('span', 'hub-head__meta', `${list.length} recorded searches`));
      bar.appendChild(button('Clear history', {
        className: 'btn btn--ghost btn--xs',
        icon: 'trash',
        onClick: async () => {
          await api.clearHistory();
          state.searchHistory = [];
          paint(state.host, state.pane);
        }
      }));
      wrap.appendChild(bar);

      const historyList = el('div', 'hub-history-list');
      for (const h of list) {
        const row = el('div', 'hub-history-row');
        const qSpan = el('span', 'hub-history-query', h.query);
        qSpan.addEventListener('click', () => {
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
    inputWrap.appendChild(input);

    // Autocomplete dropdown
    const suggBox = el('div', 'hub-suggestions-dropdown');
    suggBox.style.display = 'none';
    inputWrap.appendChild(suggBox);

    let sTimer = null;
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
              if (res && res.ok && Array.isArray(res.value)) list = res.value;
            } catch (_) {}
          }
          if (!list.length) {
            const qLower = q.toLowerCase();
            const matchedTopics = TRENDING_TOPICS.filter(t => t.title.toLowerCase().includes(qLower) || t.query.toLowerCase().includes(qLower)).map(t => t.title);
            const matchedRecents = (state.recentSearches || []).filter(r => r.toLowerCase().includes(qLower));
            list = [...new Set([...matchedRecents, ...matchedTopics])].slice(0, 6);
          }
          if (list.length) {
            suggBox.replaceChildren();
            for (const item of list) {
              const row = el('div', 'hub-suggestion-item');
              row.appendChild(icon('search', 'hub-suggestion-item__icon'));
              row.appendChild(el('span', null, item));
              row.addEventListener('mousedown', (e) => {
                e.preventDefault();
                input.value = item;
                state.query.search = item;
                suggBox.style.display = 'none';
                void runSearch('search');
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

  function buildShell() {
    const shell = el('div', 'hub-shell');
    shell.appendChild(buildRail());
    const pane = el('section', `hub-pane hub-pane--${state.pane}`);
    pane.setAttribute('aria-label', paneById(state.pane).label);
    if (state.pane === 'search') pane.appendChild(buildSearchPane('search'));
    if (state.pane === 'papers') pane.appendChild(buildSearchPane('papers'));
    if (state.pane === 'books') pane.appendChild(buildSearchPane('books'));
    if (state.pane === 'browse') pane.appendChild(buildBrowsePane());
    if (state.pane === 'ai') pane.appendChild(buildAiPane());
    if (state.pane === 'downloads') pane.appendChild(buildDownloadsPane());
    shell.appendChild(pane);
    return shell;
  }

  function buildRail() {
    const rail = el('nav', 'hub-rail');
    rail.setAttribute('aria-label', 'Discovery sections');
    const head = el('div', 'hub-rail__head');
    head.appendChild(el('h1', 'hub-rail__title', 'Discovery'));
    head.appendChild(el('p', 'hub-rail__sub', 'Search, read and acquire'));
    rail.appendChild(head);

    for (const pane of PANES) {
      const btn = el('button', 'hub-tab');
      btn.type = 'button';
      btn.classList.toggle('is-active', pane.id === state.pane);
      btn.title = pane.hint;
      btn.appendChild(icon(pane.icon));
      btn.appendChild(el('span', 'hub-tab__label', pane.label));
      if (pane.id === 'downloads') {
        const active = state.downloads.stats ? state.downloads.stats.queued + state.downloads.stats.running : 0;
        if (active > 0) btn.appendChild(el('span', 'hub-tab__count', String(active)));
      }
      if (pane.id === 'search' && state.selection.size > 0) btn.appendChild(el('span', 'hub-tab__count', String(state.selection.size)));
      btn.addEventListener('click', () => {
        if (pane.id === state.pane) return;
        state.pane = pane.id;
        if (pane.id === 'search') state.subview = 'discover';
        else if (pane.id === 'papers') state.subview = 'papers';
        else if (pane.id === 'books') state.subview = 'books';
        else if (pane.id === 'downloads') state.subview = 'downloads';
        if (window.Store && typeof window.Store.openDiscovery === 'function') window.Store.openDiscovery(pane.id);
        paint(state.host, pane.id);
      });
      rail.appendChild(btn);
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
    inputWrap.appendChild(input);

    // Suggestions container
    const suggBox = el('div', 'hub-suggestions-dropdown');
    suggBox.style.display = 'none';
    inputWrap.appendChild(suggBox);

    let suggestTimer = null;
    function renderSuggestions(list) {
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
          input.value = s;
          state.query[kind] = s;
          suggBox.style.display = 'none';
          void runSearch(kind);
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
            if (res && res.ok && Array.isArray(res.value)) {
              renderSuggestions(res.value);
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
    if (state.intelligence && state.intelligence.didYouMean) {
      const typoBar = el('div', 'hub-typo-bar');
      typoBar.appendChild(icon('sparkles', 'hub-typo-icon'));
      typoBar.appendChild(el('span', null, 'Did you mean: '));
      const typoLink = el('span', 'hub-typo-link', state.intelligence.didYouMean);
      typoLink.addEventListener('click', () => {
        state.query[kind] = state.intelligence.didYouMean;
        void runSearch(kind);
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
        pdfUrl: item.pdfUrl,
        landingUrl: item.landingUrl,
        savedAt: Date.now()
      });
      toast('Saved to research items');
    }
    saveStorageData();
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
      pdfUrl: item.pdfUrl,
      landingUrl: item.landingUrl,
      viewedAt: Date.now()
    });
    if (state.recentlyViewed.length > 20) state.recentlyViewed.pop();
    saveStorageData();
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
    const head = el('header', 'hub-sheet__head');
    head.appendChild(el('h3', 'hub-sheet__title', page.title || page.url));
    head.appendChild(button(null, { className: 'iconbtn iconbtn--sm', icon: 'close', ariaLabel: 'Close', onClick: () => sheet.remove() }));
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
        sheet.remove();
        openPane('ai');
      }
    }));
    sheet.appendChild(foot);
    document.body.appendChild(sheet);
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
    if (window.Store && typeof window.Store.openDiscovery === 'function') window.Store.openDiscovery(pane);
    paint(state.host, pane);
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
      const unsub = window.Store.subscribe((next) => {
        if (next && next.view !== 'discovery') {
          if (slotObserver) slotObserver.disconnect();
          slotObserver = null;
          void api.browse.hide();
        }
      });
      unsubs.push(unsub);
    }
  }

  async function loadOverview() {
    const res = await api.overview();
    if (!res || res.ok === false) return null;
    state.overview = res.value || null;
    if (state.overview) {
      state.concurrency = state.overview.settings.concurrency || state.concurrency;
      state.history = state.overview.history || [];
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
      paint(host, target);
      if (!unsubs.length) subscribe();
      if (target === 'search' && !state.results.search) {
        // The hub opens with the most recent query the app already knows about:
        // the reader's search field, when they typed one on another view.
        const seed = window.Store && window.Store.state ? String(window.Store.state.query || '').trim() : '';
        if (seed.length >= 2) {
          state.query.search = seed;
          await runSearch('search');
        }
      }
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
