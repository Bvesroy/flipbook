/* ============================================================================
   Settings descriptors: discovery and research sources.

   `main/discovery/constants.js` already names every source the hub can query
   and `service.js` already reads a settings row for concurrency, auto-download
   and the home page. The descriptors below expose that same row, plus a source
   order, so the research hub's behaviour is configurable from settings rather
   than only from inside the hub.
   ========================================================================== */

const discoveryDescriptors = [
  {
    id: 'discovery.sources.enabled',
    category: 'discovery',
    group: 'Sources',
    name: 'Enabled sources',
    description: 'The catalogues a search may query. Fewer sources answer faster.',
    type: 'array',
    default: ['arxiv', 'semanticscholar', 'openalex', 'crossref', 'annas', 'openlibrary', 'googlebooks'],
    keywords: ['sources', 'arxiv', 'openalex', 'annas', 'openlibrary', 'catalogues', 'libraries'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.sources.primary',
    category: 'discovery',
    group: 'Sources',
    name: 'Preferred source',
    description: 'Which source is asked first, and whose duplicates win.',
    type: 'enum',
    options: [
      { value: 'arxiv', label: 'arXiv' },
      { value: 'semanticscholar', label: 'Semantic Scholar' },
      { value: 'openalex', label: 'OpenAlex' },
      { value: 'crossref', label: 'Crossref' },
      { value: 'annas', label: 'Anna’s Archive' },
      { value: 'openlibrary', label: 'Open Library' }
    ],
    default: 'arxiv',
    keywords: ['primary', 'preferred', 'order', 'priority', 'duplicates'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.search.concurrency',
    category: 'discovery',
    group: 'Search',
    name: 'Parallel lookups',
    description: 'How many sources are queried at the same time.',
    type: 'number',
    range: { min: 1, max: 8, step: 1, integer: true },
    default: 3,
    keywords: ['concurrency', 'parallel', 'speed', 'queries'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.search.sort',
    category: 'discovery',
    group: 'Search',
    name: 'Default sort',
    description: 'The order results are listed in before you change it.',
    type: 'enum',
    options: [
      { value: 'relevance', label: 'Relevance' },
      { value: 'newest', label: 'Newest first' },
      { value: 'oldest', label: 'Oldest first' },
      { value: 'cited', label: 'Most cited' },
      { value: 'title', label: 'Title' }
    ],
    default: 'relevance',
    keywords: ['sort', 'order', 'relevance', 'newest', 'cited'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.search.resultsPerSource',
    category: 'discovery',
    group: 'Search',
    name: 'Results per source',
    description: 'How many results each catalogue may return for one query.',
    type: 'number',
    range: { min: 5, max: 100, step: 5, integer: true },
    default: 20,
    keywords: ['results', 'limit', 'per page', 'page size'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.search.history',
    category: 'discovery',
    group: 'Search',
    name: 'Remember searches',
    description: 'Keep the queries you have run so they can be reused.',
    type: 'boolean',
    default: true,
    keywords: ['history', 'recent searches', 'remember'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.downloads.autoDownload',
    category: 'discovery',
    group: 'Downloads',
    name: 'Download open-access results automatically',
    description: 'Fetch a PDF when a result is legally open access, without asking.',
    type: 'boolean',
    default: false,
    keywords: ['auto download', 'open access', 'pdf', 'fetch'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.downloads.concurrency',
    category: 'discovery',
    group: 'Downloads',
    name: 'Simultaneous downloads',
    description: 'How many result files may download at once.',
    type: 'number',
    range: { min: 1, max: 8, step: 1, integer: true },
    default: 2,
    keywords: ['downloads', 'concurrency', 'workers', 'bandwidth'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.downloads.folder',
    category: 'discovery',
    group: 'Downloads',
    name: 'Download folder',
    description: 'Where downloaded papers and books are filed before they reach the library.',
    type: 'string',
    default: '',
    keywords: ['folder', 'destination', 'downloads', 'path'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.research.citationStyle',
    category: 'discovery',
    group: 'Citations',
    name: 'Citation style',
    description: 'The format used when a result is cited in notes or exported.',
    type: 'enum',
    options: [
      { value: 'apa', label: 'APA' },
      { value: 'mla', label: 'MLA' },
      { value: 'chicago', label: 'Chicago' },
      { value: 'ieee', label: 'IEEE' },
      { value: 'bibtex', label: 'BibTeX' }
    ],
    default: 'apa',
    keywords: ['citation', 'style', 'apa', 'mla', 'bibtex', 'reference'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.research.autoSummarise',
    category: 'discovery',
    group: 'Citations',
    name: 'Summarise imported results',
    description: 'Write a short abstract summary when a result is added to the research library.',
    type: 'boolean',
    default: false,
    keywords: ['summary', 'abstract', 'auto', 'ai'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  },
  {
    id: 'discovery.hub.homePage',
    category: 'discovery',
    group: 'Web',
    name: 'Browse home page',
    description: 'The page the discovery browser opens on.',
    type: 'string',
    default: 'https://www.google.com',
    keywords: ['home page', 'browser', 'start page', 'web'],
    apply: 'apply-discovery',
    owner: 'agent4',
    unavailable: { reason: "Discovery runs with fixed source lists and download rules in this build, so this value is not read." }
  }
];

module.exports = { discoveryDescriptors };
