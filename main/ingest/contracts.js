/* ============================================================================
   Research Ingest: the vocabulary every other file in this module shares.

   This module is the second half of Deep Research. Discovery answers "which
   papers exist and are they real"; this module answers "can I read them, where
   are they now, and in what order should I read them".

   The file has no dependencies and touches nothing. That is deliberate: a
   status, a stage, a rejection reason and a settings ceiling are spelled once
   here, and every other module (and the test suite) reads the same constant
   instead of inventing a synonym at a call site.

   Three vocabulary rules:

     * **A document state is exact.** Nothing is `imported` until a verified
       file exists on disk and a library row points at it. `metadata-only` is a
       real, named, successful outcome, not a failure with a nicer word.
     * **A rejection reason is one of a closed set.** The UI groups by it, the
       export writes it, and a test asserts against it.
     * **A ceiling is a ceiling.** `LIMITS` is the maximum a caller may ask for;
       settings are clamped to it, never past it.
   ========================================================================== */

/** IPC channels. Registered by `ingest/ipc.js`, consumed by the renderer. */
const CHANNELS = Object.freeze({
  status: 'ingest:status',
  settingsGet: 'ingest:settings:get',
  settingsUpdate: 'ingest:settings:update',
  settingsDescribe: 'ingest:settings:describe',
  start: 'ingest:start',
  cancel: 'ingest:cancel',
  pause: 'ingest:pause',
  resume: 'ingest:resume',
  retry: 'ingest:retry',
  session: 'ingest:session',
  sessions: 'ingest:sessions',
  documents: 'ingest:documents',
  document: 'ingest:document',
  collections: 'ingest:collections',
  destination: 'ingest:destination',
  order: 'ingest:reading-order',
  orderRecompute: 'ingest:reading-order:recompute',
  queue: 'ingest:queue',
  queueUpdate: 'ingest:queue:update',
  queueReorder: 'ingest:queue:reorder',
  queueSkip: 'ingest:queue:skip',
  queueNote: 'ingest:queue:note',
  queueContinue: 'ingest:queue:continue',
  queueResume: 'ingest:reading-queue:resume',
  progress: 'ingest:progress',
  intelligence: 'ingest:intelligence',
  ask: 'ingest:ask',
  compare: 'ingest:compare',
  graph: 'ingest:graph',
  export: 'ingest:export',
  exportSave: 'ingest:export:save',
  openBook: 'ingest:open',
  reveal: 'ingest:reveal',
  event: 'ingest:event'
});

/** Session lifecycle. `ready` means "documents verified, order written". */
const SESSION_STATUS = Object.freeze({
  QUEUED: 'queued',
  REVIEW: 'review',            // located, waiting for the reader to approve the list
  LOCATING: 'locating',
  RETRIEVING: 'retrieving',
  IMPORTING: 'importing',
  ORDERING: 'ordering',
  READY: 'ready',
  PAUSED: 'paused',
  CANCELLED: 'cancelled',
  ERROR: 'error'
});

const TERMINAL_SESSION_STATUS = new Set([
  SESSION_STATUS.READY,
  SESSION_STATUS.CANCELLED,
  SESSION_STATUS.ERROR
]);

/**
 * Per-document state. The order below is the pipeline order, and the renderer
 * draws it as-is, so a document cannot appear "imported" before "verifying".
 */
const DOC_STATUS = Object.freeze({
  PENDING: 'pending',
  LOCATING: 'locating',
  RESOLVING: 'resolving',
  DOWNLOADING: 'downloading',
  VERIFYING: 'verifying',
  IMPORTING: 'importing',
  IMPORTED: 'imported',
  METADATA_ONLY: 'metadata-only',
  DUPLICATE: 'duplicate',
  SKIPPED: 'skipped',
  FAILED: 'failed'
});

const TERMINAL_DOC_STATUS = new Set([
  DOC_STATUS.IMPORTED,
  DOC_STATUS.METADATA_ONLY,
  DOC_STATUS.DUPLICATE,
  DOC_STATUS.SKIPPED,
  DOC_STATUS.FAILED
]);

/** How much of a document we actually hold. */
const ACQUISITION = Object.freeze({
  FULL_TEXT: 'full-text',        // a verified PDF on disk
  HTML_FULL_TEXT: 'html',        // a readable HTML full text, no PDF
  METADATA: 'metadata',          // record and source link only
  NONE: 'none'
});

/** The verification verdict for a downloaded file. */
const VERIFY_STATUS = Object.freeze({
  VERIFIED: 'verified',
  NOT_PDF: 'not-pdf',
  TRUNCATED: 'truncated',
  CORRUPT: 'corrupt',
  MISMATCH: 'mismatch',
  OVERSIZE: 'oversize',
  MISSING: 'missing-file',
  UNCHECKED: 'unchecked'
});

const IMPORT_MODE = Object.freeze({
  AUTO: 'auto',
  MANUAL: 'manual'
});

/** Reading-queue state. Distinct from discovery's catalogue queue. */
const QUEUE_STATUS = Object.freeze({
  UNREAD: 'unread',
  READING: 'reading',
  COMPLETED: 'completed',
  SKIPPED: 'skipped'
});

const QUEUE_STATUSES = Object.freeze([
  { id: 'unread', label: 'Unread', terminal: false },
  { id: 'reading', label: 'Reading', terminal: false },
  { id: 'completed', label: 'Completed', terminal: true },
  { id: 'skipped', label: 'Skipped', terminal: true }
]);

/**
 * The five reading stages. Every paper in a collection lands in exactly one.
 * `order` is what the renderer sorts by; `label` is what a reader sees.
 */
const READING_STAGES = Object.freeze([
  {
    id: 'foundations',
    order: 1,
    label: 'Foundations',
    hint: 'Background, theory and prerequisites. Read these first or the rest will not land.'
  },
  {
    id: 'core',
    order: 2,
    label: 'Core Research',
    hint: 'The open paper and the work closest to it: same problem, same method family.'
  },
  {
    id: 'advanced',
    order: 3,
    label: 'Advanced Developments',
    hint: 'Later architectures, improvements and extensions that build on the core.'
  },
  {
    id: 'critical',
    order: 4,
    label: 'Critical Analysis',
    hint: 'Competing approaches and results that qualify or contradict what came before.'
  },
  {
    id: 'future',
    order: 5,
    label: 'Future Directions',
    hint: 'Open problems, emerging methods and the questions the field has not settled.'
  }
]);

const READING_STAGE_IDS = READING_STAGES.map((stage) => stage.id);

/** A closed set of reasons a document did not become a readable PDF. */
const REJECTIONS = Object.freeze({
  'no-identifier': 'The record has no DOI, arXiv id or open URL to look up.',
  'no-open-copy': 'No open-access copy was found in any enabled source.',
  paywalled: 'Every copy found sits behind a publisher paywall.',
  auth: 'The source requires a subscription or an API key.',
  blocked: 'The source refused the request or rate-limited it.',
  'invalid-file': 'The download is not a valid PDF.',
  'not-pdf': 'The server returned something other than a PDF.',
  truncated: 'The download ended before the whole file arrived.',
  'hash-mismatch': 'The bytes on disk do not match the bytes that were recorded.',
  'too-large': 'The file is larger than the configured limit.',
  disk: 'There was not enough free disk space.',
  'storage-limit': 'The research storage budget is full.',
  duplicate: 'This work is already in the library.',
  'max-imports': 'The session reached its import limit.',
  'metadata-only': 'Imported as metadata and a source link; no open full text exists.',
  cancelled: 'The session was cancelled before this document finished.',
  network: 'The network request failed.',
  timeout: 'The request timed out.',
  'unsupported-format': 'The available full text is in a format Flipbook cannot read.',
  unknown: 'An unexpected error occurred.'
});

const REJECTION_IDS = Object.keys(REJECTIONS);

/**
 * Source tiers, highest first. This is the order the locator tries copies in,
 * and it is the same order Section 3 of the specification names.
 */
const SOURCE_TIERS = Object.freeze([
  { id: 'publisher-oa', tier: 100, label: 'Publisher open access' },
  { id: 'arxiv', tier: 95, label: 'arXiv' },
  { id: 'repository', tier: 80, label: 'Institutional repository' },
  { id: 'author', tier: 70, label: 'Author-hosted copy' },
  { id: 'aggregator', tier: 60, label: 'Open-access aggregator (CORE, OpenAlex, Unpaywall)' },
  { id: 'pmc', tier: 55, label: 'PubMed Central / Europe PMC' },
  { id: 'html', tier: 40, label: 'HTML full text' },
  { id: 'archive', tier: 20, label: 'Catalogue metadata only' }
]);

const SOURCE_TIER_BY_ID = Object.freeze(
  SOURCE_TIERS.reduce((acc, entry) => { acc[entry.id] = entry.tier; return acc; }, {})
);

/** A candidate is a *place we might read the paper*, with the reason we believe it. */
const CANDIDATE_KIND = Object.freeze({
  PDF: 'pdf',
  HTML: 'html',
  LANDING: 'landing',
  METADATA: 'metadata'
});

/**
 * Ceilings. A caller may lower these; nothing may raise them. They exist so a
 * runaway session cannot turn into hundreds of parallel downloads.
 */
const LIMITS = Object.freeze({
  maxDiscover: { min: 1, max: 200, default: 60 },
  maxImport: { min: 1, max: 80, default: 25 },
  maxConcurrentDownloads: { min: 1, max: 6, default: 3 },
  maxAttemptsPerDocument: { min: 1, max: 4, default: 2 },
  storageLimitBytes: { min: 64 * 1024 * 1024, max: 20 * 1024 * 1024 * 1024, default: 2 * 1024 * 1024 * 1024 },
  requestTimeoutMs: { min: 5000, max: 120000, default: 30000 },
  // Hard ceiling on a single file, matching the finder's own download guard.
  maxFileBytes: { min: 1 * 1024 * 1024, max: 500 * 1024 * 1024, default: 200 * 1024 * 1024 },
  maxQueueNoteChars: { min: 200, max: 8000, default: 4000 }
});

/** Research depth presets. Depth changes breadth, never the verification rule. */
const DEPTHS = Object.freeze({
  quick: { id: 'quick', label: 'Quick', maxDiscover: 20, maxImport: 8, rounds: 1 },
  standard: { id: 'standard', label: 'Standard', maxDiscover: 60, maxImport: 25, rounds: 2 },
  deep: { id: 'deep', label: 'Deep', maxDiscover: 140, maxImport: 60, rounds: 3 }
});
const DEPTH_IDS = Object.keys(DEPTHS);

/** Defaults, all persisted under one `library_state` key. */
const DEFAULTS = Object.freeze({
  maxDiscover: 60,
  maxImport: 25,
  maxConcurrentDownloads: 3,
  maxAttemptsPerDocument: 2,
  preferredSources: ['publisher-oa', 'arxiv', 'repository', 'aggregator', 'pmc'],
  openAccessOnly: true,
  autoImport: false,              // manual review is the default; opt in to autonomy
  autoReadingOrder: true,
  dedupe: true,
  createCollection: true,
  collectionMode: 'session',      // 'session' | 'existing' | 'none'
  destinationCollectionId: null,  // when collectionMode === 'existing'
  htmlFullText: true,
  storageLimitBytes: 2 * 1024 * 1024 * 1024,
  requestTimeoutMs: 30000,
  maxFileBytes: 200 * 1024 * 1024,
  researchDepth: 'standard',
  importMode: 'manual',
  // Cross-paper answers are retrieval-grounded; this is how many passages per
  // document the assistant may draw on.
  perDocumentPassages: 3
});

const SETTINGS_KEY = 'research.ingest';

/** Clamp a number into a named limit. */
function clampNumber(value, limit, fallback) {
  const raw = Number(value);
  const base = Number.isFinite(raw) ? raw : fallback;
  return Math.min(limit.max, Math.max(limit.min, Math.round(base)));
}

/**
 * Normalise a settings object (a saved one, a partial patch, or a renderer
 * payload) into a complete, clamped settings record.
 *
 * Unknown keys are dropped: a renderer cannot smuggle a new setting into the
 * store, and an older build reading a newer file simply ignores what it does
 * not know.
 */
function normalizeSettings(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const bool = (key) => (typeof source[key] === 'boolean' ? source[key] : DEFAULTS[key]);
  const depth = DEPTH_IDS.includes(source.researchDepth) ? source.researchDepth : DEFAULTS.researchDepth;
  const preset = DEPTHS[depth];

  const preferred = Array.isArray(source.preferredSources)
    ? source.preferredSources.filter((id) => SOURCE_TIER_BY_ID[id] != null)
    : DEFAULTS.preferredSources.slice();

  const collectionMode = ['session', 'existing', 'none'].includes(source.collectionMode)
    ? source.collectionMode
    : DEFAULTS.collectionMode;

  return {
    depth,
    researchDepth: depth,
    maxDiscover: clampNumber(source.maxDiscover, LIMITS.maxDiscover, Math.min(preset.maxDiscover, LIMITS.maxDiscover.default)),
    maxImport: clampNumber(source.maxImport, LIMITS.maxImport, Math.min(preset.maxImport, LIMITS.maxImport.default)),
    maxConcurrentDownloads: clampNumber(source.maxConcurrentDownloads, LIMITS.maxConcurrentDownloads, DEFAULTS.maxConcurrentDownloads),
    maxAttemptsPerDocument: clampNumber(source.maxAttemptsPerDocument, LIMITS.maxAttemptsPerDocument, DEFAULTS.maxAttemptsPerDocument),
    maxFileBytes: clampNumber(source.maxFileBytes, LIMITS.maxFileBytes, DEFAULTS.maxFileBytes),
    requestTimeoutMs: clampNumber(source.requestTimeoutMs, LIMITS.requestTimeoutMs, DEFAULTS.requestTimeoutMs),
    storageLimitBytes: clampNumber(source.storageLimitBytes, LIMITS.storageLimitBytes, DEFAULTS.storageLimitBytes),
    preferredSources: preferred.length ? preferred : DEFAULTS.preferredSources.slice(),
    openAccessOnly: bool('openAccessOnly'),
    autoImport: bool('autoImport'),
    autoReadingOrder: bool('autoReadingOrder'),
    dedupe: bool('dedupe'),
    createCollection: bool('createCollection'),
    htmlFullText: bool('htmlFullText'),
    collectionMode,
    destinationCollectionId: source.destinationCollectionId == null ? null : String(source.destinationCollectionId),
    importMode: source.importMode === IMPORT_MODE.AUTO || bool('autoImport') ? IMPORT_MODE.AUTO : IMPORT_MODE.MANUAL,
    perDocumentPassages: clampNumber(source.perDocumentPassages, { min: 1, max: 6 }, DEFAULTS.perDocumentPassages)
  };
}

/** The settings a run actually uses: every ceiling applied, nothing invented. */
function resolveLimits(settings = {}) {
  const normalized = normalizeSettings(settings);
  return {
    settings: normalized,
    maxDiscover: Math.min(normalized.maxDiscover, LIMITS.maxDiscover.max),
    maxImport: Math.min(normalized.maxImport, LIMITS.maxImport.max),
    concurrency: Math.min(normalized.maxConcurrentDownloads, LIMITS.maxConcurrentDownloads.max),
    attempts: Math.min(normalized.maxAttemptsPerDocument, LIMITS.maxAttemptsPerDocument.max),
    maxFileBytes: Math.min(normalized.maxFileBytes, LIMITS.maxFileBytes.max),
    storageLimitBytes: Math.min(normalized.storageLimitBytes, LIMITS.storageLimitBytes.max),
    timeoutMs: Math.min(normalized.requestTimeoutMs, LIMITS.requestTimeoutMs.max),
    perDocumentPassages: normalized.perDocumentPassages
  };
}

/** The stage record for an id, or the core stage as a safe fallback. */
function stageById(id) {
  return READING_STAGES.find((stage) => stage.id === id) || READING_STAGES[1];
}

/** A user-facing sentence for a rejection id. */
function describeRejection(reason) {
  return REJECTIONS[reason] || REJECTIONS.unknown;
}

/** A tier for a source id, defaulting to aggregator. */
function tierFor(sourceId) {
  const tier = SOURCE_TIER_BY_ID[sourceId];
  return tier == null ? SOURCE_TIER_BY_ID.aggregator : tier;
}

const EXPORT_FORMATS = Object.freeze([
  { id: 'manifest', label: 'Collection manifest (JSON)', extension: 'json', mime: 'application/json' },
  { id: 'bibtex', label: 'BibTeX', extension: 'bib', mime: 'application/x-bibtex' },
  { id: 'ris', label: 'RIS', extension: 'ris', mime: 'application/x-research-info-systems' },
  { id: 'csv', label: 'CSV', extension: 'csv', mime: 'text/csv' },
  { id: 'markdown', label: 'Markdown research report', extension: 'md', mime: 'text/markdown' },
  { id: 'roadmap', label: 'Reading roadmap', extension: 'md', mime: 'text/markdown' }
]);

const EXPORT_FORMAT_IDS = EXPORT_FORMATS.map((format) => format.id);

/**
 * Questions the cross-paper assistant is designed to answer. They are offered
 * as chips in the UI so the honest capabilities are discoverable, and they are
 * listed here so the renderer and the prompt agree on the wording.
 */
const INTELLIGENCE_QUESTIONS = Object.freeze([
  { id: 'strongest-evidence', question: 'Which paper provides the strongest evidence, and on what grounds?' },
  { id: 'similar-methodology', question: 'Which papers use a similar methodology?' },
  { id: 'evolution', question: 'How has this research evolved over the last five years?' },
  { id: 'contradictions', question: 'Which papers contradict the original paper, and where?' },
  { id: 'gaps', question: 'What are the biggest unresolved research problems in this collection?' },
  { id: 'next', question: 'Which paper should I read next, and why?' }
]);

/** Analysis kinds the intelligence layer can produce, each cached per session. */
const INSIGHT_KINDS = Object.freeze([
  'comparison',
  'methodology',
  'datasets',
  'conflicts',
  'timeline',
  'gaps',
  'answer',
  'next'
]);

module.exports = {
  CHANNELS,
  SESSION_STATUS,
  TERMINAL_SESSION_STATUS,
  DOC_STATUS,
  TERMINAL_DOC_STATUS,
  ACQUISITION,
  VERIFY_STATUS,
  IMPORT_MODE,
  QUEUE_STATUS,
  QUEUE_STATUSES,
  READING_STAGES,
  READING_STAGE_IDS,
  REJECTIONS,
  REJECTION_IDS,
  SOURCE_TIERS,
  SOURCE_TIER_BY_ID,
  CANDIDATE_KIND,
  LIMITS,
  DEPTHS,
  DEPTH_IDS,
  DEFAULTS,
  SETTINGS_KEY,
  EXPORT_FORMATS,
  EXPORT_FORMAT_IDS,
  INTELLIGENCE_QUESTIONS,
  INSIGHT_KINDS,
  normalizeSettings,
  resolveLimits,
  stageById,
  describeRejection,
  tierFor
};
