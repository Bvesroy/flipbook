'use strict';

/**
 * Tuned quota presets for federated discovery.
 *
 * DESKTOP is the default: fan-out to at most 25 sources, one request per
 * source (25 API calls per search worst case), an 8s per-source timeout
 * carried through as config, at most 500 accepted results and 400 graph
 * nodes. `timeoutMs` is configuration for connectors — quotas.js starts no
 * timers — but it is preserved in `snapshot().limits` so a caller can read a
 * single source of truth.
 *
 * Pure data + pure helpers. Zero npm dependencies.
 */

const { normalizeLimits, normalizeBudget, BUDGET_CEILINGS } = require('./quotas');

/** @type {Readonly<object>} */
const DESKTOP = Object.freeze({
  perSourceRequests: 1,
  fanout: 25,
  apiCalls: 25,
  results: 500,
  graphNodes: 400,
  embeddingTokens: 25000,
  timeoutMs: 8000,
  maxKeys: 1000
});

/** Reduced footprint for narrow connections / low-power machines. */
const COMPACT = Object.freeze({
  perSourceRequests: 1,
  fanout: 10,
  apiCalls: 10,
  results: 200,
  graphNodes: 180,
  embeddingTokens: 12000,
  timeoutMs: 6000,
  maxKeys: 256
});

/** Worst-case guard for background jobs or untrusted queries. */
const MINIMAL = Object.freeze({
  perSourceRequests: 1,
  fanout: 5,
  apiCalls: 5,
  results: 80,
  graphNodes: 80,
  embeddingTokens: 4000,
  timeoutMs: 4000,
  maxKeys: 64
});

const PRESETS = Object.freeze({ desktop: DESKTOP, compact: COMPACT, minimal: MINIMAL });
const DEFAULT_PRESET = 'desktop';

/** @param {string|object} [name] @returns {object} frozen preset */
function getPreset(name) {
  if (typeof name === 'string' && PRESETS[name.toLowerCase()]) return PRESETS[name.toLowerCase()];
  return DESKTOP;
}

/**
 * Merge overrides over a preset, using the same coercion as createBudget.
 *
 * @param {string|object} [preset] preset name or base limits object
 * @param {object} [overrides]
 * @returns {object} fresh normalized limits
 */
function withOverrides(preset, overrides) {
  const base = typeof preset === 'string' ? getPreset(preset)
    : (preset && typeof preset === 'object' ? preset : DESKTOP);
  return normalizeLimits(overrides, base);
}

/* -------------------------------------------------------------------------- *
 * Query budgets — deterministic caps for a single search.
 *
 * Profiles (every value is at or below quotas.js BUDGET_CEILINGS):
 *   quick    trivial/≤2-word keyword query: local keyword fan-out only, no
 *            semantic inference and no graph expansion (depth 0).
 *   keyword  ordinary keyword query (3–4 words): bounded fan-out, still no
 *            inference; the cheapest path for simple searches.
 *   semantic complex keyword query (quoted/fielded/expanded/long) or explicit
 *            `semantic` intent: one expansion hop, bounded embedding tokens.
 *   deep     `question`/`entity` intent: widest bounded fan-out, two expansion
 *            hops (ipc-contract graphExpand.hops max), shortest cache TTL.
 *
 * Scope `library` halves sources and deadline and doubles cache TTL (local
 * data is cheap and slow-changing); `external`/`all` use the profile values.
 * `sourceCount` only ever *lowers* maxSources. budgetFor() reads no clock and
 * produces no side effects: identical inputs give identical frozen caps.
 * -------------------------------------------------------------------------- */
const BUDGET_PROFILES = Object.freeze({
  quick: Object.freeze({
    maxSources: 5, maxResultsPerSource: 12, maxNodes: 40, maxEdges: 80,
    maxExpansionDepth: 0, deadlineMs: 2500, cacheTTLms: 900000,
    embeddingTokens: 0, allowSemantic: false
  }),
  keyword: Object.freeze({
    maxSources: 12, maxResultsPerSource: 20, maxNodes: 120, maxEdges: 300,
    maxExpansionDepth: 0, deadlineMs: 5000, cacheTTLms: 600000,
    embeddingTokens: 0, allowSemantic: false
  }),
  semantic: Object.freeze({
    maxSources: 20, maxResultsPerSource: 30, maxNodes: 240, maxEdges: 600,
    maxExpansionDepth: 1, deadlineMs: 8000, cacheTTLms: 300000,
    embeddingTokens: 12000, allowSemantic: true
  }),
  deep: Object.freeze({
    maxSources: 26, maxResultsPerSource: 50, maxNodes: 400, maxEdges: 1000,
    maxExpansionDepth: 2, deadlineMs: 12000, cacheTTLms: 180000,
    embeddingTokens: 25000, allowSemantic: true
  })
});

const QUERY_INTENTS = Object.freeze(['keyword', 'semantic', 'question', 'entity']);
const QUERY_SCOPES = Object.freeze(['all', 'external', 'library']);
const SCOPE_FACTORS = Object.freeze({
  all: Object.freeze({ sources: 1, deadline: 1, cache: 1 }),
  external: Object.freeze({ sources: 1, deadline: 1, cache: 1 }),
  library: Object.freeze({ sources: 2, deadline: 0.5, cache: 2 })
});

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

/** Count only fields that actually carry a constraint (false/empty = absent). */
function countMeaningful(obj) {
  if (!isPlain(obj)) return 0;
  let n = 0;
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    if (Array.isArray(value) ? value.length > 0
      : typeof value === 'string' ? value.trim() !== ''
        : value !== null && value !== undefined && value !== false) n += 1;
  }
  return n;
}

/**
 * Pure query classification shared by budgetFor() and callers that need to
 * explain why a profile was picked.
 *
 * @param {string|object} [query] text or a unified:search query object
 * @param {object} [options] {intent, scope, sourceCount} overrides
 * @returns {{text:string, tokens:number, intent:string, scope:string, sourceCount:number|null, profile:string, complex:boolean}}
 */
function classifyQuery(query, options) {
  const opts = isPlain(options) ? options : {};
  const q = isPlain(query) ? query : {};
  const rawText = typeof query === 'string' ? query : (typeof q.text === 'string' ? q.text : '');
  const text = rawText.trim().slice(0, 200);
  const tokens = text.match(/[\p{L}\p{N}]+/gu) || [];
  const rawIntent = opts.intent !== undefined ? opts.intent : q.intent;
  const rawScope = opts.scope !== undefined ? opts.scope : q.scope;
  const intent = QUERY_INTENTS.indexOf(rawIntent) >= 0 ? rawIntent : 'keyword';
  const scope = QUERY_SCOPES.indexOf(rawScope) >= 0 ? rawScope : 'all';
  let count = opts.sourceCount !== undefined
    ? opts.sourceCount
    : (Array.isArray(q.sources) ? q.sources.length : undefined);
  if (typeof count === 'string' && count.trim() !== '') count = Number(count);
  const sourceCount = typeof count === 'number' && Number.isFinite(count)
    ? Math.max(0, Math.floor(count)) : null;
  const expanded = Array.isArray(q.expanded) ? q.expanded : [];
  const quoted = /["“”]/.test(text);
  const question = /\?/.test(text) ||
    /^(?:what|why|how|when|where|who|which|can|does|do|is|are|should|find|compare)\b/i.test(text);
  const fielded = /(?:^|\s)(?:site|author|doi|isbn|arxiv|year|intitle):/i.test(text);
  const complex = intent !== 'keyword' || tokens.length > 4 || text.length > 48 ||
    quoted || question || fielded || expanded.length > 0 ||
    countMeaningful(q.operators) > 0 || countMeaningful(q.filters) > 0 ||
    (isPlain(q.advanced) && Object.keys(q.advanced).length > 0);
  const profile = complex
    ? (intent === 'question' || intent === 'entity' ? 'deep' : 'semantic')
    : (tokens.length <= 2 ? 'quick' : 'keyword');
  return { text, tokens: tokens.length, intent, scope, sourceCount, profile, complex };
}

/** @param {string} [name] @returns {object} frozen query-budget profile */
function getBudgetProfile(name) {
  if (typeof name === 'string' && BUDGET_PROFILES[name.toLowerCase()]) {
    return BUDGET_PROFILES[name.toLowerCase()];
  }
  return BUDGET_PROFILES.quick;
}

/**
 * Deterministic, bounded caps for one discovery search. No clock, no I/O.
 *
 * @param {string|object} [query]
 * @param {{intent?:string, scope?:string, sourceCount?:number}} [options]
 * @returns {object} frozen caps: maxSources, maxResultsPerSource, maxNodes,
 *   maxEdges, maxExpansionDepth, deadlineMs, allowSemantic, cacheTTLms,
 *   plus profile/intent/scope, embeddingTokens and a quotas-compatible `limits`
 */
function budgetFor(query, options) {
  const info = classifyQuery(query, options);
  const profile = BUDGET_PROFILES[info.profile];
  const factor = SCOPE_FACTORS[info.scope];
  const baseSources = Math.floor(Math.min(profile.maxSources, BUDGET_CEILINGS.maxSources) / factor.sources);
  const maxSources = info.sourceCount === null ? baseSources : Math.min(baseSources, info.sourceCount);
  const deadlineMs = Math.min(BUDGET_CEILINGS.deadlineMs,
    Math.max(500, Math.round(profile.deadlineMs * factor.deadline)));
  const cacheTTLms = Math.min(BUDGET_CEILINGS.cacheTTLms,
    Math.max(60000, Math.round(profile.cacheTTLms * factor.cache)));
  const caps = normalizeBudget({
    profile: info.profile,
    intent: info.intent,
    scope: info.scope,
    maxSources,
    maxResultsPerSource: profile.maxResultsPerSource,
    results: Math.min(BUDGET_CEILINGS.results, maxSources * profile.maxResultsPerSource),
    maxNodes: profile.maxNodes,
    maxEdges: profile.maxEdges,
    maxExpansionDepth: profile.maxExpansionDepth,
    deadlineMs,
    cacheTTLms,
    embeddingTokens: profile.allowSemantic ? profile.embeddingTokens : 0,
    allowSemantic: profile.allowSemantic
  });
  return Object.freeze({
    profile: caps.profile,
    intent: caps.intent,
    scope: caps.scope,
    maxSources: caps.maxSources,
    maxResultsPerSource: caps.maxResultsPerSource,
    maxNodes: caps.maxNodes,
    maxEdges: caps.maxEdges,
    maxExpansionDepth: caps.maxExpansionDepth,
    deadlineMs: caps.deadlineMs,
    allowSemantic: caps.allowSemantic,
    cacheTTLms: caps.cacheTTLms,
    embeddingTokens: caps.embeddingTokens,
    limits: Object.freeze({
      perSourceRequests: 1,
      fanout: caps.maxSources,
      apiCalls: caps.maxSources,
      results: caps.results,
      graphNodes: caps.maxNodes,
      embeddingTokens: caps.embeddingTokens,
      timeoutMs: caps.deadlineMs,
      maxKeys: Math.max(64, caps.maxSources * 4)
    })
  });
}

module.exports = {
  DESKTOP,
  DEFAULT: DESKTOP,
  COMPACT,
  MINIMAL,
  PRESETS,
  DEFAULT_PRESET,
  getPreset,
  withOverrides,
  BUDGET_PROFILES,
  QUERY_INTENTS,
  QUERY_SCOPES,
  getBudgetProfile,
  classifyQuery,
  budgetFor
};
