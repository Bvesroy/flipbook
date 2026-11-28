/* ============================================================================
   Research Lab: shared vocabulary and pure helpers.

   This file is the interface lock for Batch 2. It has no dependencies, touches
   no database and performs no I/O. Every other module in `main/research-lab`
   and every renderer module under `renderer/research-lab` uses the identifiers
   defined here rather than inventing its own spelling of a status, a verdict
   or an evidence kind.

   The single most important rule encoded here is provenance: an evidence item
   is only allowed to carry a `quote` when that exact string was retrieved
   from a document or a source record. Claims written by a model are stored in
   `analysis`, never in `quote`. Nothing in this layer fabricates a source.
   ========================================================================== */

const crypto = require('node:crypto');

const FEATURES = Object.freeze({
  AGENT: 'agent',
  SWARM: 'swarm',
  REVIEW: 'review',
  GAPS: 'gaps',
  COMPARE: 'compare',
  VERIFY: 'verify',
  CITATIONS: 'citations',
  QUESTIONS: 'questions',
  CHAT: 'chat',
  NOTEBOOK: 'notebook'
});

/** The six research modes the UI offers. */
const MODES = Object.freeze({
  QUICK: 'quick',
  DETAILED: 'detailed',
  DEEP: 'deep',
  LITERATURE: 'literature',
  TECHNICAL: 'technical',
  COMPARATIVE: 'comparative'
});
const MODE_LIST = Object.freeze(Object.values(MODES));

/** Ordered stages shown as "current research stage" in the UI. */
const STAGES = Object.freeze([
  { id: 'objective', label: 'Understanding the objective', order: 1 },
  { id: 'decompose', label: 'Decomposing the question', order: 2 },
  { id: 'discover', label: 'Discovering sources', order: 3 },
  { id: 'retrieve', label: 'Retrieving documents', order: 4 },
  { id: 'extract', label: 'Extracting evidence', order: 5 },
  { id: 'compare', label: 'Comparing findings', order: 6 },
  { id: 'gaps', label: 'Identifying gaps', order: 7 },
  { id: 'synthesize', label: 'Synthesizing report', order: 8 },
  { id: 'done', label: 'Complete', order: 9 }
]);

const SESSION_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  PAUSED: 'paused',
  CANCELLED: 'cancelled',
  DONE: 'done',
  ERROR: 'error'
});
const TERMINAL_SESSION_STATUS = new Set([
  SESSION_STATUS.CANCELLED, SESSION_STATUS.DONE, SESSION_STATUS.ERROR
]);

const AGENT_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  WAITING: 'waiting',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});

/** The six specialist roles from the swarm brief, plus a generalist. */
const AGENT_ROLES = Object.freeze({
  PHYSICS: 'physics',
  CHEMISTRY: 'chemistry',
  ENGINEERING: 'engineering',
  ACADEMIC: 'academic',
  CRITIC: 'critic',
  SYNTHESIZER: 'synthesizer',
  GENERAL: 'general'
});
const ROLE_LIST = Object.freeze(Object.values(AGENT_ROLES));

const EVIDENCE_KIND = Object.freeze({
  PASSAGE: 'passage',       // exact text retrieved from an indexed document
  METADATA: 'metadata',     // verified bibliographic metadata
  ABSTRACT: 'abstract',     // source-supplied abstract, not a quote
  CLAIM: 'claim',           // an analysis statement derived from evidence
  OBSERVATION: 'observation'
});

const SOURCE_TYPE = Object.freeze({
  LIBRARY: 'library',
  EXTERNAL: 'external',
  NOTEBOOK: 'notebook',
  GRAPH: 'graph'
});

/** Source-grounded claim verification verdicts. */
const VERDICTS = Object.freeze({
  SUPPORTED: 'supported',
  PARTIALLY_SUPPORTED: 'partially-supported',
  CONTRADICTED: 'contradicted',
  CONTEXT_DEPENDENT: 'context-dependent',
  INSUFFICIENT: 'insufficient-evidence'
});
const VERDICT_LIST = Object.freeze(Object.values(VERDICTS));

/** Research-gap classes. The distinction is mandatory in the UI. */
const GAP_KINDS = Object.freeze({
  ACKNOWLEDGED: 'acknowledged', // stated explicitly by a source
  INFERRED: 'inferred',         // derived from coverage patterns
  SPECULATIVE: 'speculative'    // unverified opportunity
});
const GAP_KIND_LIST = Object.freeze(Object.values(GAP_KINDS));

const QUESTION_LEVELS = Object.freeze({
  FOUNDATIONAL: 'foundational',
  INTERMEDIATE: 'intermediate',
  ADVANCED: 'advanced',
  EXPERIMENTAL: 'experimental',
  ENGINEERING: 'engineering',
  THEORETICAL: 'theoretical',
  INTERDISCIPLINARY: 'interdisciplinary'
});
const QUESTION_LEVEL_LIST = Object.freeze(Object.values(QUESTION_LEVELS));

const REPORT_SECTIONS = Object.freeze([
  'executive-summary', 'objectives', 'methodology', 'background',
  'historical-development', 'theories', 'findings', 'agreement',
  'conflicts', 'comparison', 'limitations', 'gaps', 'conclusions',
  'bibliography'
]);

const EXPORT_FORMATS = Object.freeze({
  MARKDOWN: 'markdown', PDF: 'pdf', DOCX: 'docx', BIBTEX: 'bibtex', RIS: 'ris'
});
const EXPORT_FORMAT_LIST = Object.freeze(Object.values(EXPORT_FORMATS));

/** Hard ceilings. A caller may lower these; none may be raised past them. */
const CEILINGS = Object.freeze({
  agents: 12,
  concurrency: 6,
  evidence: 400,
  externalResults: 120,
  passages: 200,
  llmCalls: 40,
  tokens: 160000,
  timeMs: 900000,
  reportChars: 120000
});

const DEFAULTS = Object.freeze({
  agents: 6,
  concurrency: 4,
  evidence: 120,
  externalResults: 60,
  passages: 80,
  llmCalls: 20,
  tokens: 80000,
  timeMs: 420000,
  // A run that discovers nothing from any source must say so, never invent.
  minEvidence: 1
});

const FAILURE = Object.freeze({
  CANCELLED: 'cancelled',
  TIMEOUT: 'timeout',
  NO_PROVIDER: 'no-provider',
  RATE_LIMITED: 'rate-limited',
  NETWORK: 'network',
  INVALID_OUTPUT: 'invalid-output',
  BUDGET: 'budget',
  NO_EVIDENCE: 'no-evidence',
  INTERNAL: 'internal'
});

const EVENT = Object.freeze({
  SESSION: 'session',
  STAGE: 'stage',
  AGENT: 'agent',
  EVIDENCE: 'evidence',
  PROGRESS: 'progress',
  LOG: 'log',
  DONE: 'done',
  ERROR: 'error'
});

/* ------------------------------------------------------------------------- */
/* Pure helpers                                                              */
/* ------------------------------------------------------------------------- */

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function nowIso(now) {
  const ms = typeof now === 'function' ? now() : Date.now();
  const d = ms instanceof Date ? ms : new Date(Number(ms) || Date.now());
  return d.toISOString();
}

function id(prefix = 'lab', seed = '') {
  const raw = `${prefix}:${seed}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value == null ? '' : value)).digest('hex');
}

function oneLine(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function normalizeText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueStrings(list, limit = Infinity) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(list) ? list : []) {
    const text = oneLine(value);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

/** Small deterministic tokenizer. No dependency, identical in tests and app. */
function tokenize(text) {
  return normalizeText(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
  'has', 'have', 'had', 'but', 'not', 'you', 'your', 'our', 'their', 'its',
  'into', 'than', 'then', 'about', 'which', 'what', 'when', 'where', 'why',
  'how', 'can', 'could', 'would', 'should', 'does', 'did', 'done', 'all',
  'any', 'some', 'more', 'most', 'other', 'over', 'under', 'between', 'also'
]);

function splitSentences(text) {
  return String(text == null ? '' : text)
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function ok(data, extra = {}) {
  return { ok: true, data, ...extra };
}

function fail(message, code = FAILURE.INTERNAL, extra = {}) {
  return { ok: false, code, message: oneLine(message) || code, ...extra };
}

function safeJson(value, fallback = null) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  try { return JSON.parse(value); } catch (_) { return fallback; }
}

function toJson(value) {
  try { return JSON.stringify(value == null ? null : value); } catch (_) { return 'null'; }
}

/**
 * Evidence identity is content-based. Two sources that surface the same passage
 * or the same external identifier must collapse to one evidence row; this is
 * the duplicate-source elimination the swarm brief asks for.
 */
function evidenceKey(item = {}) {
  const source = oneLine(item.sourceId || item.documentId || item.url || item.source || 'unknown').toLowerCase();
  const text = normalizeText(item.quote || item.abstract || item.title || '').toLowerCase();
  return digest(`${source}|${text.slice(0, 400)}`);
}

/** Confidence scale: high/medium/low with a numeric score for sorting. */
function confidenceFor(score, corroborations = 0) {
  const s = Number(score);
  const n = Number(corroborations);
  const value = Number.isFinite(s) ? Math.max(0, Math.min(1, s)) : 0;
  const adjusted = Math.min(1, value + (Number.isFinite(n) ? Math.min(0.2, n * 0.05) : 0));
  return {
    level: adjusted >= 0.75 ? 'high' : adjusted >= 0.4 ? 'medium' : 'low',
    score: Math.round(adjusted * 1000) / 1000
  };
}

module.exports = {
  FEATURES, MODES, MODE_LIST, STAGES, SESSION_STATUS, TERMINAL_SESSION_STATUS,
  AGENT_STATUS, AGENT_ROLES, ROLE_LIST, EVIDENCE_KIND, SOURCE_TYPE,
  VERDICTS, VERDICT_LIST, GAP_KINDS, GAP_KIND_LIST,
  QUESTION_LEVELS, QUESTION_LEVEL_LIST, REPORT_SECTIONS,
  EXPORT_FORMATS, EXPORT_FORMAT_LIST, CEILINGS, DEFAULTS, FAILURE, EVENT,
  clampInt, nowIso, id, digest, oneLine, normalizeText, tokenize, splitSentences,
  uniqueStrings, ok, fail, safeJson, toJson, evidenceKey, confidenceFor
};
