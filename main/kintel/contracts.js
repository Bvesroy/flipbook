/* ============================================================================
   Batch 1 — Knowledge Intelligence Foundation: shared vocabulary.

   One rule is enforced here for every engine in this batch: a claim is never
   stronger than its evidence. Each payload carries its origin, confidence and
   a caveat string, and the renderer is expected to display them verbatim.

   This module reuses the knowledge/contracts vocabulary instead of inventing a
   competing one. It only adds the terms this batch needs (review states,
   feedback actions, timeline scopes, request limits).
   ========================================================================== */

const crypto = require('node:crypto');
const base = require('../knowledge/contracts');

/** How strongly a claim may be stated. */
const CLAIM_KINDS = {
  fact: 'a bibliographic or user-asserted fact; may be stated directly',
  inference: 'computed from library contents; must be qualified',
  suggestion: 'a recommendation, never authoritative',
  unverified: 'extracted but not confirmed against the source text'
};

/** Origins, inherited from knowledge/contracts plus this batch's extractors. */
const ORIGINS = [...base.ORIGINS, 'local-extract', 'query-parse', 'user-feedback', 'subject-history'];

const CONFIDENCE = {
  user: 1,
  taxonomy: 1,
  'user-feedback': 1,
  citation: 0.95,
  library: 0.9,
  metadata: 0.8,
  reading: 0.75,
  extracted: 0.7,
  'local-extract': 0.7,
  derived: 0.5,
  'query-parse': 0.5,
  suggestion: 0.4,
  'subject-history': 0.6
};

/** Review states for an extracted concept or an inferred edge. */
const REVIEW_STATES = ['unverified', 'confirmed', 'rejected', 'user-corrected'];

/** Reader feedback actions. Append-only; later actions never erase earlier ones. */
const FEEDBACK_ACTIONS = [
  'explore', 'save', 'hide', 'not-interested', 'find-related', 'confirm', 'reject'
];

/** Mastery states. Absence of a row means unexplored, never mastered. */
const MASTERY_STATES = ['unexplored', 'partial', 'covered', 'advanced'];

/** Timeline scopes must never be mixed in one series. */
const TIMELINE_SCOPES = ['personal', 'subject_history'];

/** Extra caveats. The base caveats stay available via `CAVEATS.base`. */
const CAVEATS = {
  base: {
    gap: base.GAP_CAVEAT,
    recommendation: base.RECOMMENDATION_CAVEAT,
    identity: base.IDENTITY_CAVEAT,
    pathway: base.PATHWAY_CAVEAT
  },
  concept: 'Extracted concepts are machine suggestions until you confirm them. Each one records the exact text it came from; "not found in text" means no verbatim evidence was located.',
  connection: 'Connections are derived from shared concepts, citations or metadata. A connection is not a claim that one document endorses another, and page references are shown only when they came from indexed text.',
  serendipity: 'Unexpected Discoveries rank novelty against your library as well as relevance. They are exploration prompts, not an assessment of what you should study.',
  timeline: 'Personal activity dates come from this machine. Historical dates come from curated subject records and are labelled separately; the two are never placed on the same scale.',
  gapDetail: 'Covered means documents exist here, not that the material has been mastered. Partial and unexplored are estimates from reading activity, which you can correct.',
  search: 'Match reasons are computed from indexed text and metadata. A high score is a retrieval signal, not a verification that the document is correct.'
};

/** Request limits, kept separate from the knowledge module's caps. */
const LIMITS = {
  searchResults: 50,
  suggestions: 12,
  concepts: 200,
  edges: 400,
  connections: 40,
  recommendations: 40,
  discoveries: 24,
  timelineEvents: 240,
  altPaths: 12,
  history: 40,
  jobBatch: 20,
  maxQueryChars: 2000
};

/* --- small shared helpers -------------------------------------------------- */

const fold = base.fold;
const slugify = base.slugify;
const clamp01 = base.clamp01;
const timestamp = base.timestamp;
const dayKey = base.dayKey;
const monthKey = base.monthKey;
const monthsBetween = base.monthsBetween;

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function hashOf(value) {
  return crypto.createHash('sha256').update(stableStringify(value)).digest('hex');
}

/** Parse a JSON column defensively. A corrupt row yields the fallback. */
function parseJson(text, fallback) {
  if (text == null) return fallback;
  try {
    const parsed = JSON.parse(text);
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

/** Split free text into comparable tokens without adding a dependency. */
function tokenize(value) {
  return fold(value).split(' ').filter((token) => token.length >= 3);
}

/** Canonical node id, shared with the Feature 02 graph. */
const nodeId = base.nodeId;
const parseNodeId = base.parseNodeId;

/** Build a claim payload with the mandatory fields always present. */
function claim({ explanation = '', origin = 'derived', confidence, evidence = [], caveat = '' } = {}) {
  return {
    explanation,
    origin,
    confidence: clamp01(confidence == null ? CONFIDENCE[origin] : confidence),
    evidence: Array.isArray(evidence) ? evidence : [],
    caveat
  };
}

module.exports = {
  ClaimKinds: CLAIM_KINDS,
  ORIGINS,
  CONFIDENCE,
  REVIEW_STATES,
  FEEDBACK_ACTIONS,
  MASTERY_STATES,
  TIMELINE_SCOPES,
  CAVEATS,
  LIMITS,
  fold,
  slugify,
  clamp01,
  timestamp,
  dayKey,
  monthKey,
  monthsBetween,
  stableStringify,
  hashOf,
  parseJson,
  tokenize,
  nodeId,
  parseNodeId,
  claim
};
