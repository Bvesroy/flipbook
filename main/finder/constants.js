/* ============================================================================
   PDF Finder: the numbers and names the rest of the module shares.

   Nothing here reaches the network. It exists so that a setting, a failure
   reason or a priority band is spelled once and comparison against it cannot
   drift between the pipeline, the UI and the tests.
   ========================================================================== */

/** Bumped when a stored batch record changes shape. */
const STATE_VERSION = 1;

/** The `library_state` key that holds user settings. */
const SETTINGS_KEY = 'finder.settings';

/** The `library_state` key that holds persisted batch history. */
const HISTORY_KEY = 'finder.history';

/** Keychain service name; one account per credential (see credentials.js). */
const KEYCHAIN_SERVICE = 'com.flipbook.pdf-finder';

/**
 * Why an item did not produce a PDF. These are the strings the UI renders, so
 * they are user-facing vocabulary rather than internal error codes.
 */
const REASONS = {
  ok: 'Found and downloaded',
  nopdf: 'No open PDF found',
  auth: 'Authentication required',
  captcha: 'Verification required',
  cloudflare: 'Publisher blocked the request',
  blocked: 'Rate limited by the publisher',
  timeout: 'Network timeout',
  network: 'Network error',
  invalid: 'Invalid PDF',
  'no-identifiers': 'No DOI, arXiv ID or identifier to search with',
  unsupported: 'Unsupported source',
  disk: 'Not enough disk space',
  cancelled: 'Cancelled',
  duplicate: 'Already in the library',
  exists: 'PDF already downloaded',
  'not-registered': 'Not a library book'
};

/** Reasons that will never resolve by retrying unchanged. */
const PERMANENT_REASONS = new Set(['no-identifiers', 'unsupported', 'duplicate', 'not-registered']);
/** Reasons that mean "the reader must authenticate, then retry". */
const AUTH_REASONS = new Set(['auth', 'captcha', 'cloudflare', 'blocked']);
/** Reasons worth one automatic retry with backoff. */
const TRANSIENT_REASONS = new Set(['timeout', 'network']);

/**
 * Severity order when several candidate attempts fail differently: the most
 * informative reason wins, so "Authentication required" is not hidden behind a
 * later "No open PDF found".
 */
const REASON_SEVERITY = {
  cloudflare: 7,
  captcha: 6,
  auth: 5,
  blocked: 4,
  timeout: 3,
  network: 2,
  invalid: 1,
  nopdf: 0,
  // Nothing was attempted, or the attempt was declined on purpose. These rank
  // below `nopdf` so they can never mask a real per-source failure.
  'no-identifiers': -1,
  unsupported: -1,
  'not-registered': -1,
  duplicate: -1,
  exists: -1,
  cancelled: -2,
  disk: -1
};

/** Provider ids, in the order the README documents. */
const PROVIDERS = [
  'unpaywall',
  'semanticscholar',
  'openalex',
  'europepmc',
  'core',
  'arxiv',
  'oa-repository',
  'doi-landing',
  'institutional-proxy'
];

/** Default priority per provider. Higher is tried first. */
const DEFAULT_PRIORITIES = {
  unpaywall: 100,
  semanticscholar: 95,
  openalex: 90,
  europepmc: 89,
  core: 88,
  arxiv: 86,
  'oa-repository': 85,
  'doi-landing': 80,
  'institutional-proxy': 75
};

/**
 * Hosts that serve open-access PDFs directly. Used to prefer a repository copy
 * over a publisher landing page when both are available, and to decide whether
 * a bare item URL is worth trying at all.
 */
const SAFE_OA_HOSTS = [
  'arxiv.org', 'ar5iv.labs.arxiv.org',
  'europepmc.org', 'ncbi.nlm.nih.gov', 'pmc.ncbi.nlm.nih.gov',
  'biorxiv.org', 'medrxiv.org', 'chemrxiv.org',
  'hal.science', 'hal.archives-ouvertes.fr',
  'zenodo.org', 'figshare.com',
  'core.ac.uk',
  'doaj.org', 'oapen.org',
  'psyarxiv.com', 'osf.io',
  'mdpi.com', 'plos.org', 'elifesciences.org', 'biomedcentral.com',
  'f1000research.com',
  'pdfs.semanticscholar.org', 'semanticscholar.org',
  'scholar.archive.org', 'web.archive.org',
  'peerj.com', 'frontiersin.org',
  'preprints.org', 'researchsquare.com', 'authorea.com',
  'dash.harvard.edu', 'escholarship.org', 'digitalcommons.unl.edu',
  'repository.upenn.edu', 'scholarworks.umass.edu',
  'paperity.org', 'oa.mg', 'fatcat.wiki', 'api.fatcat.wiki'
];

/**
 * Hosts that link *to* papers but never serve one. A URL on one of these is
 * never used as a download source: it wastes a request and can loop through a
 * login wall.
 */
const AGGREGATOR_HOSTS = [
  'consensus.app',
  'connected-papers.com', 'connectedpapers.com',
  'inciteful.xyz',
  'elicit.org',
  'scispace.com', 'typeset.io',
  'lens.org',
  'base-search.net',
  'dimensions.ai', 'app.dimensions.ai',
  'scholar.google.com', 'scholar.google.com.br', 'scholar.google.co.uk',
  'scholar.google.co.in', 'scholar.google.de', 'scholar.google.fr',
  'scholar.google.es', 'scholar.google.com.mx',
  'researchgate.net', 'academia.edu',
  'worldcat.org',
  'scopus.com', 'webofscience.com', 'webofknowledge.com',
  'perplexity.ai',
  'zotero.org', 'endnote.com'
];

/**
 * Publisher hosts that return HTTP 200 with a verification page instead of a
 * PDF. A busted challenge on one of these blocks the item for the run rather
 * than producing N identical requests.
 */
const CHALLENGE_PRONE_HOSTS = [
  'sciencedirect.com', 'linkinghub.elsevier.com', 'cell.com',
  'onlinelibrary.wiley.com',
  'link.springer.com', 'nature.com', 'biomedcentral.com',
  'tandfonline.com',
  'pubs.acs.org', 'pubs.rsc.org',
  'academic.oup.com',
  'journals.sagepub.com',
  'ieeexplore.ieee.org',
  'jamanetwork.com', 'jama.com',
  'nejm.org', 'bmj.com', 'thelancet.com', 'annals.org',
  'ahajournals.org', 'circulation.org',
  'science.org'
];

/** Defaults for every configurable value. */
const DEFAULTS = {
  concurrency: 3,
  requestDelayMs: 900,
  domainGapMs: 1500,
  requestTimeoutMs: 15000,
  maxDownloadBytes: 200 * 1024 * 1024,
  maxRedirects: 5,
  fastMode: true,
  ultraFast: false,
  retries: 1,
  enabledSources: PROVIDERS.slice(),
  priorities: { ...DEFAULT_PRIORITIES },
  downloadDir: null,
  institutionalProxyUrl: '',
  institutionalProxyEnabled: false,
  useJsBrowser: true,
  unpaywallEmail: '',
  coreApiKey: '',
  openalexApiKey: '',
  semanticscholarApiKey: ''
};

/** Hard bounds so a settings file cannot ask for something destructive. */
const LIMITS = {
  concurrency: { min: 1, max: 6 },
  requestDelayMs: { min: 0, max: 10000 },
  domainGapMs: { min: 0, max: 30000 },
  requestTimeoutMs: { min: 2000, max: 120000 },
  maxDownloadBytes: { min: 1024 * 1024, max: 2 * 1024 * 1024 * 1024 },
  retries: { min: 0, max: 3 }
};

/** The user agent every outward request identifies itself with. */
const USER_AGENT = 'Flipbook/1.0 (PDF Finder; scholarly PDF resolution)';

module.exports = {
  STATE_VERSION,
  SETTINGS_KEY,
  HISTORY_KEY,
  KEYCHAIN_SERVICE,
  REASONS,
  PERMANENT_REASONS,
  AUTH_REASONS,
  TRANSIENT_REASONS,
  REASON_SEVERITY,
  PROVIDERS,
  DEFAULT_PRIORITIES,
  SAFE_OA_HOSTS,
  AGGREGATOR_HOSTS,
  CHALLENGE_PRONE_HOSTS,
  DEFAULTS,
  LIMITS,
  USER_AGENT
};
