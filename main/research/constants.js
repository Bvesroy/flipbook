/* ============================================================================
   Research Discovery: the vocabulary the whole module shares.

   Nothing here reaches the network. It exists so that a source id, a cache TTL,
   a ranking weight or a failure reason is spelled once, and so a test can assert
   against the same constant the code reads instead of a copied literal.
   ========================================================================== */

/** `library_state` keys for settings and the last discovery run. */
const SETTINGS_KEY = 'research.settings';
const LAST_RUN_KEY = 'research.lastRun';

/** Keychain service for connector API keys. One account per credential. */
const KEYCHAIN_SERVICE = 'com.flipbook.research-discovery';

/** Cache namespaces inside the existing `research_cache` table. */
const CACHE_PREFIX = {
  search: 'rs:search:',
  paper: 'rs:paper:',
  references: 'rs:refs:',
  citations: 'rs:cites:',
  recommendations: 'rs:rec:',
  graph: 'rs:graph:',
  gaps: 'rs:gaps:',
  profile: 'rs:profile:',
  discover: 'rs:discover:',
  negative: 'rs:neg:'
};

/**
 * How long a cached answer stays good. The rule behind the numbers: metadata
 * about a published paper changes slowly, but a "newer research" list changes
 * whenever something is published, so search-heavy namespaces expire much
 * sooner than identifier lookups.
 */
const TTL_MS = {
  search: 6 * 60 * 60 * 1000,          // 6 hours
  paper: 7 * 24 * 60 * 60 * 1000,      // 7 days
  references: 7 * 24 * 60 * 60 * 1000,
  citations: 24 * 60 * 60 * 1000,      // forward citations grow; refresh daily
  recommendations: 3 * 60 * 60 * 1000,
  graph: 6 * 60 * 60 * 1000,
  gaps: 24 * 60 * 60 * 1000,
  profile: 60 * 60 * 1000,
  discover: 3 * 60 * 60 * 1000,
  negative: 10 * 60 * 1000             // a source that just failed gets a rest
};

/**
 * The recommendation groups. `id` is what the IPC and the renderer pass around;
 * `label` is what a reader sees; `hint` is the one-line description shown under
 * a group heading.
 *
 * The first two are facts and the rest are inferences:
 *   citing / cited   - a real citation edge in the graph
 *   surveys          - a declared review in the title or publication type
 *   foundational ... - derived from year, impact and topical evidence
 *
 * A paper is drawn once, in its primary group. Secondary groups carry its key
 * so the UI can cross-link without repeating the card.
 */
const CATEGORIES = [
  {
    id: 'similar',
    label: 'Similar Papers',
    hint: 'Closely related research questions, models or problems.',
    order: 1
  },
  {
    id: 'related',
    label: 'Related Research',
    hint: 'Broader research questions and surrounding literature in this field.',
    order: 2
  },
  {
    id: 'latest',
    label: 'Latest Publications',
    hint: 'Recent publications and newer developments building on this work.',
    order: 3
  },
  {
    id: 'highly-cited',
    label: 'Highly Cited Research',
    hint: 'Widely recognized and highly cited research in this problem space.',
    order: 4
  },
  {
    id: 'foundational',
    label: 'Foundational Papers',
    hint: 'Earlier landmark work that established the methods and theories in play.',
    order: 5
  },
  {
    id: 'emerging',
    label: 'Emerging Research',
    hint: 'Recent work in the same area that has not accumulated citations yet.',
    order: 6
  },
  {
    id: 'same-authors',
    label: 'Research from the Same Authors',
    hint: 'Other publications and preprints authored by the contributors of this paper.',
    order: 7
  },
  {
    id: 'citing',
    label: 'Papers Citing This Paper',
    hint: 'Later work that references the open paper directly.',
    order: 8
  },
  {
    id: 'cited',
    label: 'Papers Cited by This Paper',
    hint: 'Work the open paper references directly.',
    order: 9
  },
  {
    id: 'alternative',
    label: 'Alternative Versions',
    hint: 'Alternative versions, preprints, competing or contrasting methodologies.',
    order: 10
  },
  {
    id: 'method',
    label: 'Similar Methodology',
    hint: 'Different questions approached with the same experimental or computational method.',
    order: 11
  },
  {
    id: 'newer',
    label: 'Newer Developments',
    hint: 'Publications that build on, improve or challenge this paper.',
    order: 12
  },
  {
    id: 'competing',
    label: 'Competing Approaches',
    hint: 'The same problem and comparable method, published around the same time.',
    order: 13
  },
  {
    id: 'surveys',
    label: 'Surveys & Literature Reviews',
    hint: 'Reviews that map the field rather than report one experiment.',
    order: 14
  },
  {
    id: 'interdisciplinary',
    label: 'Research Beyond the Current Domain',
    hint: 'Useful work from neighbouring fields.',
    order: 15
  }
];

const CATEGORY_IDS = CATEGORIES.map((entry) => entry.id);

/**
 * Ranking presets. `weights` are the multipliers applied inside the ranking
 * engine; a preset that sets recency to 0 still shows the year, it just stops
 * letting the year decide the order.
 */
const SORTS = [
  {
    id: 'relevant',
    label: 'Most relevant',
    weights: { semantic: 1, topic: 1, methodology: 1, citation: 1, recency: 1, author: 1, impact: 1, domain: 1, novelty: 1, oa: 1, relation: 1 }
  },
  {
    id: 'recent',
    label: 'Most recent',
    weights: { semantic: 0.5, topic: 0.5, methodology: 0.4, citation: 0.3, recency: 4, author: 0.5, impact: 0.6, domain: 0.5, novelty: 1.6, oa: 0.4, relation: 0.5 }
  },
  {
    id: 'cited',
    label: 'Most cited',
    weights: { semantic: 0.3, topic: 0.3, titleSimilarity: 0.2, abstractSimilarity: 0.2, keywords: 0.2, methodology: 0.4, citation: 0.6, recency: 0.2, author: 0.6, impact: 8, domain: 0.5, novelty: 0.3, oa: 0.3, relation: 0.4 }
  },
  {
    id: 'foundational',
    label: 'Foundational',
    weights: { semantic: 0.7, topic: 0.8, methodology: 0.7, citation: 1.6, recency: 0.15, author: 0.6, impact: 2.2, domain: 0.7, novelty: 0.2, oa: 0.2, relation: 1.4 }
  },
  {
    id: 'novel',
    label: 'Most novel',
    weights: { semantic: 0.8, topic: 0.6, methodology: 0.6, citation: 0.4, recency: 2.2, author: 0.4, impact: 0.5, domain: 0.8, novelty: 4, oa: 0.4, relation: 0.6 }
  },
  {
    id: 'open-access',
    label: 'Open access available',
    weights: { semantic: 0.8, topic: 0.8, methodology: 0.7, citation: 0.7, recency: 0.8, author: 0.6, impact: 0.8, domain: 0.7, novelty: 0.6, oa: 6, relation: 0.8 }
  }
];

const SORT_IDS = SORTS.map((entry) => entry.id);

/**
 * Search-depth presets for the Discover panel.
 *
 * Depth is not a cosmetic toggle: it decides how many candidates each source is
 * asked for, how many passes run, whether the citation graph is queried, and how
 * strict the relevance floor is. A quick scan is meant to finish before the
 * reader loses interest; a deep dive is allowed to take longer and return more
 * marginal material.
 */
const DEPTHS = [
  {
    id: 'quick',
    label: 'Quick scan',
    hint: 'A fast pass. One search per source, no citation walk.',
    limit: 12,
    perSourceLimit: 8,
    minRelevance: 0.34,
    includeCitations: false,
    extraPass: false
  },
  {
    id: 'standard',
    label: 'Standard',
    hint: 'Topic, recent and foundational passes, plus the citation graph.',
    limit: 24,
    perSourceLimit: 14,
    minRelevance: 0.28,
    includeCitations: true,
    extraPass: true
  },
  {
    id: 'deep',
    label: 'Deep dive',
    hint: 'More results per source, every pass, and the full citation neighbourhood.',
    limit: 40,
    perSourceLimit: 24,
    minRelevance: 0.22,
    includeCitations: true,
    extraPass: true
  }
];

const DEPTH_IDS = DEPTHS.map((entry) => entry.id);

/**
 * Base weights for the thirteen signals. A sort multiplies these; it never
 * replaces them, so "Most recent" is still a relevance-ranked recent list
 * rather than a raw date sort wearing a relevance label.
 */
const BASE_WEIGHTS = {
  semantic: 0.24,
  topic: 0.17,
  methodology: 0.09,
  citation: 0.12,
  recency: 0.07,
  author: 0.05,
  impact: 0.08,
  domain: 0.06,
  novelty: 0.04,
  oa: 0.03,
  relation: 0.02,
  // Two signals that only count when both papers declare the thing. They are
  // small on purpose: a shared dataset is corroborating evidence, not proof of
  // a shared research programme.
  dataset: 0.05,
  institution: 0.03,
  // Explicit discovery signals
  titleSimilarity: 0.08,
  abstractSimilarity: 0.08,
  keywords: 0.06,
  readingHistory: 0.05,
  savedDocuments: 0.05,
  userTopics: 0.07
};

/**
 * Reading-queue states. `terminal: true` means the paper is no longer an active
 * recommendation, which is what stops a completed paper being suggested again.
 */
const QUEUE_STATUSES = [
  { id: 'to-read', label: 'To Read', terminal: false },
  { id: 'reading', label: 'Currently Reading', terminal: false },
  { id: 'completed', label: 'Completed', terminal: true },
  { id: 'important', label: 'Important', terminal: false },
  { id: 'revisit', label: 'Revisit Later', terminal: false },
  { id: 'dismissed', label: 'Not Interested', terminal: true }
];

const QUEUE_STATUS_IDS = QUEUE_STATUSES.map((entry) => entry.id);

/** Edge kinds stored in `research_edges`. A citation is never merged with a similarity. */
const EDGE_KINDS = ['cites', 'cited-by', 'shared-reference', 'semantic', 'methodology', 'interdisciplinary'];

/**
 * Why a discovery run produced less than the reader asked for. User-facing
 * vocabulary, in the same spirit as the finder's reasons.
 */
const REASONS = {
  ok: 'Discovery complete',
  'no-document': 'No document is open',
  'no-metadata': 'This document has no title or abstract to search with',
  'no-sources': 'No academic sources are enabled',
  'no-results': 'No publications matched',
  'not-a-paper': 'This document does not look like a research paper',
  'all-sources-failed': 'Every enabled source failed',
  timeout: 'A source timed out',
  network: 'A source could not be reached',
  auth: 'A source requires an API key',
  blocked: 'A source rate-limited the request',
  invalid: 'A source returned something unreadable',
  cancelled: 'Cancelled',
  cached: 'Served from cache',
  'ai-unavailable': 'The AI assistant is not configured',
  'insufficient-papers': 'Select at least two papers to compare'
};

/** How far back a "newer research" query starts relative to the anchor paper. */
const NEWER_MIN_MONTHS = 1;
const NEWER_MAX_YEARS = 6;

/** A discovery run never asks one source for more than this. */
const MAX_RESULTS_PER_SOURCE = 40;
const DEFAULT_RESULT_LIMIT = 60;

/** Hard bounds for user-configurable values. */
const LIMITS = {
  minRelevance: { min: 0, max: 1 },
  resultLimit: { min: 5, max: 200 },
  maxGraphNodes: { min: 5, max: 120 },
  discoveryFrequency: { min: 0, max: 1 }
};

/** Defaults for every configurable value. */
const DEFAULTS = {
  enabledSources: [],                       // empty means "every source not requiring a key"
  // Raw-score floor. 0.18 keeps a topical match with little corroborating
  // evidence while dropping papers that share only a stray word; the display
  // percentage for this floor is ~38%.
  minRelevance: 0.18,
  resultLimit: DEFAULT_RESULT_LIMIT,
  maxGraphNodes: 30,
  openAccessOnly: false,
  openAccessPreference: 'prefer',           // 'prefer' | 'only' | 'ignore'
  yearFrom: null,
  yearTo: null,
  sort: 'relevant',
  includeInterdisciplinary: true,
  // Discovery runs when a document opens, because that is the moment the reader
  // is looking at it. 'manual' is offered for readers who want only on demand,
  // and 'daily' / 'weekly' for a background sweep.
  discoveryFrequency: 'on-open',            // 'on-open' | 'manual' | 'daily' | 'weekly'
  personalized: true,                       // personalize recommendations based on reading history & saved docs
  preferredTopics: [],                      // reader's selected topics of interest
  excludedTopics: [],                       // reader's excluded topics
  // Notifications are in-app only and off until the operator turns them on.
  notifications: {
    enabled: false,
    newerWork: true,                        // announce work published after the open paper
    gaps: false,                            // announcement for gap candidates
    desktop: false                          // macOS notification centre is never used
  },
  analyst: {
    enabled: true,
    providerId: null                        // null means "whatever Flipbook AI is set to"
  },
  sources: {
    extraPass: true                         // run the narrow recent/earlier passes
  },
  domains: [],
  excludedPaperKeys: [],
  cacheExpiryHours: 6,
  requestTimeoutMs: 15000,
  perSourceLimit: 20,
  enableAnnas: false,
  annasMetadataOnly: true,
  // Z-Library is a downloadable catalogue, so it is off until the reader turns
  // it on in Settings → Z-Library. Search needs no account; a download does.
  enableZlib: false
};

module.exports = {
  SETTINGS_KEY,
  LAST_RUN_KEY,
  KEYCHAIN_SERVICE,
  CACHE_PREFIX,
  TTL_MS,
  CATEGORIES,
  CATEGORY_IDS,
  SORTS,
  SORT_IDS,
  DEPTHS,
  DEPTH_IDS,
  BASE_WEIGHTS,
  QUEUE_STATUSES,
  QUEUE_STATUS_IDS,
  EDGE_KINDS,
  REASONS,
  NEWER_MIN_MONTHS,
  NEWER_MAX_YEARS,
  MAX_RESULTS_PER_SOURCE,
  DEFAULT_RESULT_LIMIT,
  LIMITS,
  DEFAULTS
};
