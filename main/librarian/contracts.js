/* ============================================================================
   Research Librarian: shared vocabulary.

   Everything the subsystem agrees on lives here once: the lifecycle of a
   document, the kinds of decision a model may propose, the bands a confidence
   score is reported in, the limits that keep a prompt bounded, and the error
   codes the IPC layer returns. Tests assert against these constants instead of
   copying literals, so changing a threshold changes behaviour and the test at
   the same time rather than letting them drift apart.

   Nothing here reaches a provider and nothing here reads the database.
   ========================================================================== */

/** `library_state` keys. The schema has its own version key so a future
 *  migration can be applied without touching PRAGMA user_version, which the
 *  store already owns by convention. */
const SETTINGS_KEY = 'librarian.settings';
const SCHEMA_KEY = 'librarian.schema';
const LAST_RUN_KEY = 'librarian.lastRun';

/** Bumped whenever a prompt or a validator changes in a way that makes a cached
 *  answer untrustworthy. It is part of the cache key and is stored with every
 *  decision, so an explanation can always be traced to the prompt that produced
 *  it. */
const PROMPT_VERSION = 'librarian@1';

/** Document lifecycle. `ready` means a pass completed; `needs_review` means it
 *  completed but at least one proposal is below the confidence floor. */
const DOC_STATUS = Object.freeze({
  pending: 'pending',
  queued: 'queued',
  running: 'running',
  ready: 'ready',
  needsReview: 'needs_review',
  failed: 'failed',
  skipped: 'skipped'
});

const DOC_STATUSES = Object.freeze(Object.values(DOC_STATUS));

/** Pipeline stages, in the order a pass runs them. Classification and metadata
 *  are independent and may run concurrently; relationship work depends on
 *  classification; recommendations depend on relationships. */
const STAGES = Object.freeze(['extract', 'classify', 'metadata', 'quality', 'relationships', 'recommendations']);

/** Kinds of proposal a worker may write. A decision is never applied directly;
 *  it is a reviewable row and the user accepts, rejects or edits it. */
const DECISION_KINDS = Object.freeze([
  'classification',
  'metadata',
  'tag',
  'concept',
  'category',
  'relationship',
  'duplicate',
  'recommendation'
]);

const DECISION_STATUS = Object.freeze({
  pending: 'pending',
  accepted: 'accepted',
  rejected: 'rejected',
  edited: 'edited',
  superseded: 'superseded'
});

const REVIEW_ACTIONS = Object.freeze(['accept', 'reject', 'edit']);

/**
 * Relationship vocabulary.
 *
 * These names are deliberately the same words Feature 02's graph engine uses.
 * The librarian owns the proposal ledger; the graph owns the projection. Using
 * one vocabulary means an accepted proposal is not translated on the way to the
 * graph, which is where facts quietly become different facts.
 */
const EDGE_KINDS = Object.freeze([
  'same-subject',
  'shared-concept',
  'citation',
  'same-author',
  'similar-methodology',
  'related-research',
  'shared-keyword',
  'prerequisite',
  'user-link',
  'ai-link'
]);

/** Directed edges. A prerequisite and a citation have a direction; "shares a
 *  concept" does not. */
const DIRECTED_EDGE_KINDS = Object.freeze(['citation', 'prerequisite']);

const EDGE_STATUS = Object.freeze({
  suggested: 'suggested',
  accepted: 'accepted',
  rejected: 'rejected'
});

const EDGE_SOURCES = Object.freeze(['ai', 'heuristic', 'user', 'citation']);

/** How a confidence number is described in the interface. The cut points are
 *  policy, not science; they exist so that "0.62" is never shown without a word
 *  a person can act on. */
const CONFIDENCE_BANDS = Object.freeze([
  { id: 'high', label: 'High confidence', min: 0.8 },
  { id: 'medium', label: 'Medium confidence', min: 0.55 },
  { id: 'low', label: 'Low confidence', min: 0 }
]);

/** The sentence every surface repeats. A suggestion is a suggestion. */
const DISCLOSURE = 'AI suggestions are inferences from document text and metadata, not verified scientific facts. Accept, edit or reject them before treating them as part of your library.';

/** Prompt and storage limits. Keeping these in one place is what stops a large
 *  PDF from being re-sent on every pass: the prompt sees a bounded sample, and
 *  the full text never leaves this process. */
const LIMITS = Object.freeze({
  maxTextChars: 14000,
  maxAbstractChars: 4000,
  maxExcerptChars: 1800,
  maxChunks: 8,
  maxKeywords: 12,
  maxConcepts: 16,
  maxSecondarySubjects: 4,
  maxTags: 10,
  maxCandidates: 8,
  maxRelationshipsPerDoc: 8,
  maxRecommendations: 12,
  maxAuthors: 30,
  maxFieldChars: 240,
  maxExplanationChars: 1200,
  maxDecisionsPerBook: 400,
  maxAttempts: 3,
  retryBaseMs: 500,
  defaultTimeoutMs: 45000,
  extractTimeoutMs: 30000,
  relationshipFloor: 0.34,
  duplicateFloor: 0.9,
  cacheTtlMs: 30 * 24 * 60 * 60 * 1000,
  interestWindowDays: 120,
  batchSize: 12
});

const ERROR = Object.freeze({
  NO_PROVIDER: 'librarian_no_provider',
  CONSENT: 'librarian_consent_required',
  BUDGET: 'librarian_budget_exhausted',
  INVALID: 'librarian_invalid',
  NOT_FOUND: 'librarian_not_found',
  BUSY: 'librarian_busy',
  CANCELLED: 'librarian_cancelled',
  EXTRACT: 'librarian_extract_failed',
  NO_LOCAL_COPY: 'librarian_no_local_copy',
  PROVIDER: 'librarian_provider_error'
});

/** A typed error, so the IPC layer can return a code the interface branches on
 *  instead of a message it has to pattern-match. */
class LibrarianError extends Error {
  constructor(message, { code = ERROR.INVALID, cause = null, detail = null } = {}) {
    super(message);
    this.name = 'LibrarianError';
    this.code = code;
    if (cause) this.cause = cause;
    this.detail = detail;
  }
}

function bandFor(confidence) {
  const value = Number(confidence);
  const score = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  return CONFIDENCE_BANDS.find((band) => score >= band.min) || CONFIDENCE_BANDS[CONFIDENCE_BANDS.length - 1];
}

function isEdgeKind(kind) {
  return EDGE_KINDS.includes(String(kind || ''));
}

function isDirectedEdge(kind) {
  return DIRECTED_EDGE_KINDS.includes(String(kind || ''));
}

module.exports = {
  SETTINGS_KEY,
  SCHEMA_KEY,
  LAST_RUN_KEY,
  PROMPT_VERSION,
  DOC_STATUS,
  DOC_STATUSES,
  STAGES,
  DECISION_KINDS,
  DECISION_STATUS,
  REVIEW_ACTIONS,
  EDGE_KINDS,
  DIRECTED_EDGE_KINDS,
  EDGE_STATUS,
  EDGE_SOURCES,
  CONFIDENCE_BANDS,
  DISCLOSURE,
  LIMITS,
  ERROR,
  LibrarianError,
  bandFor,
  isEdgeKind,
  isDirectedEdge
};
