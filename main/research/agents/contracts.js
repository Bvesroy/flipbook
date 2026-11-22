/* ============================================================================
   Deep Research: the vocabulary every other file in this module shares.

   This file has no dependencies and touches nothing. It exists so that a status
   string, a stage id, a budget ceiling or a rejection reason is spelled once and
   a test can assert against the same constant the engine reads.

   The two vocabulary rules that matter most:

     * **Status is exact.** An agent is `queued` until a worker picks it up, and
       `running` only while its task holds a slot. The dashboard renders these
       values directly, so there is no "in progress" that is really a timer.
     * **A reason is one of a closed set.** `RETHINK` in the old sense — a
       rejection reason, a failure reason, an event type — is chosen from a list
       here, not invented at a call site, because the UI groups by it.
   ========================================================================== */

const SESSION_STATUS = Object.freeze({
  QUEUED: 'queued',
  PROFILING: 'profiling',
  RESEARCHING: 'researching',
  VERIFYING: 'verifying',
  SYNTHESIZING: 'synthesizing',
  DONE: 'done',
  PAUSED: 'paused',
  CANCELLED: 'cancelled',
  ERROR: 'error'
});

const TERMINAL_SESSION_STATUS = new Set([
  SESSION_STATUS.DONE,
  SESSION_STATUS.CANCELLED,
  SESSION_STATUS.ERROR
]);

const AGENT_STATUS = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  WAITING: 'waiting',       // yielded for a rate limit or a dependency
  PAUSED: 'paused',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  SKIPPED: 'skipped'
});

const TERMINAL_AGENT_STATUS = new Set([
  AGENT_STATUS.DONE,
  AGENT_STATUS.FAILED,
  AGENT_STATUS.CANCELLED,
  AGENT_STATUS.SKIPPED
]);

/** The named steps the dashboard shows as "current research stage". */
const STAGES = Object.freeze([
  { id: 'profile', label: 'Analysing the paper', order: 1 },
  { id: 'plan', label: 'Planning research directions', order: 2 },
  { id: 'research', label: 'Running research agents', order: 3 },
  { id: 'verify', label: 'Verifying publications', order: 4 },
  { id: 'gaps', label: 'Looking for research gaps', order: 5 },
  { id: 'synthesize', label: 'Consolidating the collection', order: 6 },
  { id: 'done', label: 'Complete', order: 7 }
]);

/** Why a discovered record did not make the final collection. Closed set. */
const REJECT_REASONS = Object.freeze({
  NO_TITLE: 'no-title',
  NO_IDENTIFIER: 'no-identifier',
  UNRESOLVED_IDENTIFIER: 'unresolved-identifier',
  METADATA_CONFLICT: 'metadata-conflict',
  SINGLE_SOURCE: 'single-source',
  DUPLICATE: 'duplicate',
  NOT_RELEVANT: 'not-relevant',
  ABOVE_LIMIT: 'above-limit',
  ANCHOR: 'anchor'
});

/** Why an agent task failed. Closed set; retryable failures are marked below. */
const FAILURE = Object.freeze({
  TIMEOUT: 'timeout',
  CANCELLED: 'cancelled',
  RATE_LIMITED: 'rate-limited',
  PROVIDER: 'provider',
  NETWORK: 'network',
  INVALID_OUTPUT: 'invalid-output',
  BUDGET: 'budget',
  NO_PROVIDER: 'no-provider',
  INTERNAL: 'internal'
});

const RETRYABLE_FAILURES = new Set([
  FAILURE.TIMEOUT,
  FAILURE.RATE_LIMITED,
  FAILURE.PROVIDER,
  FAILURE.NETWORK,
  FAILURE.INVALID_OUTPUT
]);

/** Confidence bands. Every verified paper is placed in exactly one. */
const CONFIDENCE = Object.freeze({
  VERIFIED: 'verified',      // identifier resolves at the source that issues it
  CORROBORATED: 'corroborated', // no identifier, but >= 2 independent sources agree
  UNVERIFIED: 'unverified'   // kept with provenance, excluded from the collection
});

/** Hard ceilings. A caller may lower these; none of them may be raised past. */
const CEILINGS = Object.freeze({
  agents: 32,
  dynamicAgents: 12,
  concurrency: 8,
  llmConcurrency: 3,
  queriesPerAgent: 12,
  llmCallsPerAgent: 8,
  tokensPerAgent: 12000,
  tokensPerSession: 200000,
  timePerAgentMs: 180000,
  timePerSessionMs: 900000,
  papers: 400,
  rounds: 4,
  webPages: 40
});

/** Defaults, under the ceilings. */
const DEFAULTS = Object.freeze({
  concurrency: 5,
  llmConcurrency: 2,
  dynamicAgents: 6,
  queriesPerAgent: 6,
  llmCallsPerAgent: 4,
  tokensPerAgent: 6000,
  tokensPerSession: 120000,
  timePerAgentMs: 90000,
  timePerSessionMs: 420000,
  papers: 160,
  rounds: 3,
  webPages: 16,
  // A follow-up round that adds fewer than this many newly verified papers is
  // the point of diminishing returns; the engine stops rather than spinning.
  diminishingReturns: 3,
  // Reported relevance floor for the final collection.
  minRelevance: 0.35
});

const EVENT = Object.freeze({
  SESSION: 'session',
  STAGE: 'stage',
  AGENT: 'agent',
  PAPER: 'paper',
  GAP: 'gap',
  COUNTERS: 'counters',
  LOG: 'log',
  DONE: 'done'
});

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function oneLine(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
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

/**
 * A query key that makes "the same search" recognisable.
 *
 * Case, punctuation, spacing and word order beyond a pair of swapped terms are
 * the four ways two agents ask the same question. The key folds the first three
 * and sorts the tokens so a swap still collides; it deliberately does not stem,
 * because "embedding" and "embeddings" are different arXiv queries.
 */
function queryKey(query) {
  return String(query || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .sort()
    .join(' ');
}

/** `{ ms, llmCalls, tokens, queries }` merged with defaults and clamped. */
function resolveBudgets(raw = {}) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    ms: clampInt(value.ms, 5000, 600000, DEFAULTS.timePerAgentMs),
    llmCalls: clampInt(value.llmCalls, 0, CEILINGS.llmCallsPerAgent, DEFAULTS.llmCallsPerAgent),
    tokens: clampInt(value.tokens, 0, 60000, DEFAULTS.tokensPerAgent),
    queries: clampInt(value.queries, 0, CEILINGS.queriesPerAgent, DEFAULTS.queriesPerAgent)
  };
}

/** Session-wide limits, resolved from a caller's partial options. */
function resolveLimits(raw = {}) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    concurrency: clampInt(value.concurrency, 1, CEILINGS.concurrency, DEFAULTS.concurrency),
    llmConcurrency: clampInt(value.llmConcurrency, 1, CEILINGS.llmConcurrency, DEFAULTS.llmConcurrency),
    dynamicAgents: clampInt(value.dynamicAgents, 0, CEILINGS.dynamicAgents, DEFAULTS.dynamicAgents),
    maxAgents: clampInt(value.maxAgents, 4, CEILINGS.agents, 20),
    maxPapers: clampInt(value.maxPapers, 10, CEILINGS.papers, DEFAULTS.papers),
    maxRounds: clampInt(value.maxRounds, 1, CEILINGS.rounds, DEFAULTS.rounds),
    maxWebPages: clampInt(value.maxWebPages, 0, CEILINGS.webPages, DEFAULTS.webPages),
    timeBudgetMs: clampInt(value.timeBudgetMs, 20000, CEILINGS.timePerSessionMs, DEFAULTS.timePerSessionMs),
    tokenBudget: clampInt(value.tokenBudget, 8000, CEILINGS.tokensPerSession, DEFAULTS.tokensPerSession),
    queriesPerAgent: clampInt(value.queriesPerAgent, 1, CEILINGS.queriesPerAgent, DEFAULTS.queriesPerAgent),
    llmCallsPerAgent: clampInt(value.llmCallsPerAgent, 0, CEILINGS.llmCallsPerAgent, DEFAULTS.llmCallsPerAgent),
    timePerAgentMs: clampInt(value.timePerAgentMs, 10000, CEILINGS.timePerAgentMs, DEFAULTS.timePerAgentMs),
    tokensPerAgent: clampInt(value.tokensPerAgent, 1000, 40000, DEFAULTS.tokensPerAgent),
    diminishingReturns: clampInt(value.diminishingReturns, 1, 25, DEFAULTS.diminishingReturns),
    minRelevance: Math.max(0, Math.min(1, Number(value.minRelevance) || DEFAULTS.minRelevance))
  };
}

/**
 * Validate an agent spec.
 *
 * Throws rather than returning a flag: a malformed spec means the orchestrator
 * would enqueue a task with no run function, and an agent that silently does
 * nothing is worse than a failed start.
 */
function assertAgentSpec(spec) {
  if (!spec || typeof spec !== 'object') throw new TypeError('An agent spec must be an object');
  const id = oneLine(spec.id);
  if (!id || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) {
    throw new TypeError(`Agent id "${spec.id}" is not a stable lowercase identifier`);
  }
  if (typeof spec.run !== 'function') throw new TypeError(`Agent "${id}" has no run function`);
  if (typeof spec.title !== 'string' || !spec.title.trim()) throw new TypeError(`Agent "${id}" has no title`);
  const permissions = spec.permissions && typeof spec.permissions === 'object' ? spec.permissions : {};
  return {
    id,
    title: spec.title.trim().slice(0, 80),
    role: oneLine(spec.role) || 'researcher',
    icon: oneLine(spec.icon) || 'search',
    description: oneLine(spec.description).slice(0, 300),
    instructions: String(spec.instructions || '').slice(0, 12000),
    permissions: {
      // `sources` is an allowlist of registry source ids. An empty list means
      // "no academic source access", not "all of them"; widening is explicit.
      sources: Array.isArray(permissions.sources) ? permissions.sources.map(String).slice(0, 40) : [],
      llm: permissions.llm === true,
      web: permissions.web === true,
      archive: permissions.archive === true,
      citations: permissions.citations === true
    },
    budget: resolveBudgets(spec.budget),
    run: spec.run,
    dynamic: Boolean(spec.dynamic),
    parentId: spec.parentId ? String(spec.parentId) : null,
    reason: oneLine(spec.reason) || null
  };
}

module.exports = {
  SESSION_STATUS,
  TERMINAL_SESSION_STATUS,
  AGENT_STATUS,
  TERMINAL_AGENT_STATUS,
  STAGES,
  REJECT_REASONS,
  FAILURE,
  RETRYABLE_FAILURES,
  CONFIDENCE,
  CEILINGS,
  DEFAULTS,
  EVENT,
  clampInt,
  oneLine,
  uniqueStrings,
  queryKey,
  resolveBudgets,
  resolveLimits,
  assertAgentSpec
};
