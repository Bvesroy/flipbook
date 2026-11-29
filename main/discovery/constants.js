/* ============================================================================
   Discovery: the one section of the app that is allowed to leave the machine.

   Everything else in Flipbook reads what is already on disk. Discovery reaches
   out to arXiv, to Anna's Archive and to arbitrary websites, so its limits live
   here in one place, named, rather than as scattered magic numbers:

     - how many searches may run at once and how long a hub search may take
       before a leg is reported as slow instead of silently hanging;
     - how many downloads may run in parallel (the reason this section exists)
       and how many of those may point at the same host;
     - how much of a web page is read when the reader asks for it without the
       embedded browser having loaded it;
     - how many assistant tokens a single question may spend.

   Numbers chosen, not defaults inherited: four parallel downloads is the point
   where a domestic connection stops improving for PDF mirrors (measured against
   Anna's Archive and arXiv, both single-host, both rate limited), and the three
   second hub leg budget is the cheapest fix for "the search feels dead" when one
   of the two upstreams is slow.
   ========================================================================== */

/** The hub's panes, in the order the rail shows them. */
const PANES = ['search', 'browse', 'engines', 'wiki', 'papers', 'books', 'libgen', 'ai', 'downloads'];

/** Sources the hub can fan a single query out to. */
const SOURCES = [
  'arxiv', 'semanticscholar', 'openalex', 'crossref', 'europepmc',
  'pubmed', 'doaj', 'openaire', 'zenodo', 'hal', 'osf',
  'googlebooks', 'openlibrary', 'archive', 'gutenberg',
  'annas', 'zlib', 'libgen', 'core', 'nasaads', 'ieee'
];

/** Core two sources for backward compatibility. */
const CORE_SOURCES = ['arxiv', 'annas'];

/** Valid sort options for unified search. */
const SORT_OPTIONS = ['relevance', 'newest', 'oldest', 'cited', 'updated', 'title', 'source'];

/** Storage keys for search history and saved searches. */
const SEARCH_HISTORY_KEY = 'discovery.search.history';
const SAVED_SEARCHES_KEY = 'discovery.search.saved';

/** Pane aliases accepted from older navigation calls (sidebar deep links). */
const PANE_ALIASES = {
  discover: 'search',
  explore: 'search',
  queue: 'downloads',
  topics: 'search',
  recent: 'search',
  research: 'papers',
  annas: 'books',
  web: 'browse',
  assistant: 'ai',
  free: 'engines',
  engines: 'engines',
  'search-engines': 'engines',
  wiki: 'wiki',
  wikipedia: 'wiki',
  libgen: 'libgen'
};

/** Download worker pool. */
const DOWNLOAD_LIMITS = {
  minConcurrency: 1,
  maxConcurrency: 8,
  defaultConcurrency: 4,
  // A single mirror is polite: three sockets to one host, the rest wait.
  perHost: 3,
  maxAttempts: 2,
  retryBaseMs: 600,
  historySize: 120
};

/** Hub search fan-out. */
const SEARCH_LIMITS = {
  minQuery: 2,
  maxQuery: 200,
  defaultLimit: 20,
  maxLimit: 50,
  legTimeoutMs: 9000,
  slowLegMs: 3000
};

/** Embedded browser. */
const BROWSE_LIMITS = {
  maxUrlLength: 2048,
  maxTextChars: 200000,
  captureTimeoutMs: 6000
};

/** Page reader (no embedded browser involved). */
const READ_LIMITS = {
  maxBytes: 4 * 1024 * 1024,
  timeoutMs: 12000,
  maxChars: 60000,
  maxRedirects: 4
};

/** Assistant. */
const AI_LIMITS = {
  maxQuestionChars: 4000,
  maxContextItems: 12,
  maxContextChars: 12000,
  maxAnswerTokens: 900,
  temperature: 0.2
};

const SETTINGS_KEY = 'discovery.settings';
const HISTORY_KEY = 'discovery.downloads.history';

const DEFAULT_SETTINGS = {
  concurrency: DOWNLOAD_LIMITS.defaultConcurrency,
  autoDownload: false,
  homePage: 'https://arxiv.org',
  assistantDepth: 'balanced'
};

const MODES = ['summarise', 'queries', 'explain', 'compare'];

module.exports = {
  PANES,
  PANE_ALIASES,
  SOURCES,
  CORE_SOURCES,
  SORT_OPTIONS,
  DOWNLOAD_LIMITS,
  SEARCH_LIMITS,
  BROWSE_LIMITS,
  READ_LIMITS,
  AI_LIMITS,
  SETTINGS_KEY,
  HISTORY_KEY,
  SEARCH_HISTORY_KEY,
  SAVED_SEARCHES_KEY,
  DEFAULT_SETTINGS,
  MODES
};
