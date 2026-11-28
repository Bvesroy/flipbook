'use strict';

/* The IPC contract is the authority for the two hard caps that cross the
   process boundary: LIMITS.maxSources and LIMITS.maxNodes. It is pure CommonJS
   (no imports, no Electron), so requiring it from a budget module is safe. */
const { LIMITS: IPC_LIMITS } = require('../ipc-contract');

/**
 * Quota guards for federated discovery searches.
 *
 * Purpose: make runaway fan-out impossible by construction. Every expensive
 * action (dispatching a source, issuing an HTTP call, accepting a result,
 * materialising a graph node, feeding an embedder) must first reserve against
 * a named bucket. Overruns fail closed; nothing is partially consumed.
 *
 * Buckets
 *  - per-source requests: `source:<id>` (alias `requests:<id>`) — each source
 *    gets an independent pool capped by `limits.perSourceRequests`.
 *  - global pools: `fanout`, `apiCalls`, `results`, `graphNodes`,
 *    `embeddingTokens` (aliases below).
 *  - any other string key is treated as a source id (small, fail-closed cap),
 *    or as a named custom cap if `limits` defines that exact key.
 *
 * Signals: `createBudget({signal})` sets a default AbortSignal; `reserve(key,
 * cost, opts)` accepts `opts.signal` (or a bare signal) as an override. An
 * aborted signal makes reservations fail with code `ABORTED` even if quota is
 * still available. Checks are lazy — no listeners are registered, so no
 * leaks across budgets.
 *
 * Pure CommonJS, zero dependencies, no timers and no Electron APIs.
 */

const BUDGET_ERROR_CODES = Object.freeze({
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED',
  ABORTED: 'ABORTED',
  TOO_MANY_KEYS: 'TOO_MANY_KEYS'
});

/** Dimensions that are capped once per search (not once per source). @type {ReadonlyArray<string>} */
const QUOTA_DIMENSIONS = Object.freeze([
  'fanout', 'apiCalls', 'results', 'graphNodes', 'embeddingTokens', 'sourceRequests'
]);

/** Fallback caps used when no preset is supplied. Presets live in `./presets`. */
const DEFAULT_LIMITS = Object.freeze({
  perSourceRequests: 1,
  fanout: 25,
  apiCalls: 25,
  results: 500,
  graphNodes: 400,
  embeddingTokens: 25000,
  timeoutMs: 8000,
  maxKeys: 1000
});

/* -------------------------------------------------------------------------- *
 * Search budgets (query-time caps) — hard ceilings.
 *
 * These are ceilings, never targets: budgetFor() may only choose values at or
 * below them, and normalizeBudget() re-clamps any caller-supplied budget.
 * Sources: ipc-contract.js LIMITS.maxSources (26), LIMITS.maxNodes (500),
 * ipc-contract.js search.limit max (50, per source), quotas.js DESKTOP
 * results (500) and embeddingTokens (25000), ipc-contract.js graphExpand.hops
 * max (2, on-demand neighbourhood depth). deadlineMs 15s is the outermost
 * wall-clock guard; cacheTTLms one day keeps cache reuse deterministic and
 * bounded. Nothing here starts a timer or reads the clock.
 * -------------------------------------------------------------------------- */
const BUDGET_CEILINGS = Object.freeze({
  maxSources: IPC_LIMITS.maxSources,
  maxResultsPerSource: 50,
  results: 500,
  maxNodes: IPC_LIMITS.maxNodes,
  maxEdges: 2000,
  maxExpansionDepth: 2,
  deadlineMs: 15000,
  cacheTTLms: 86400000,
  embeddingTokens: 25000
});

/** Fail-closed defaults for a missing/malformed budget (the "quick" profile). */
const BUDGET_DEFAULTS = Object.freeze({
  maxSources: 5,
  maxResultsPerSource: 12,
  results: 60,
  maxNodes: 40,
  maxEdges: 80,
  maxExpansionDepth: 0,
  deadlineMs: 2500,
  cacheTTLms: 900000,
  embeddingTokens: 0
});

/** Canonical streaming dimensions → the cap key in a normalized budget. */
const BUDGET_DIMENSIONS = Object.freeze({
  sources: 'maxSources',
  results: 'results',
  resultsPerSource: 'maxResultsPerSource',
  nodes: 'maxNodes',
  edges: 'maxEdges',
  expansions: 'maxExpansionDepth',
  tokens: 'embeddingTokens',
  time: 'deadlineMs'
});

/** Dimensions tracked in budget state (each also has a per-key sub-ledger). */
const BUDGET_STATE_DIMENSIONS = Object.freeze(Object.keys(BUDGET_DIMENSIONS));

/** Lower-cased, separator-stripped aliases accepted by consumeBudget(). */
const COST_DIMENSION_ALIASES = Object.freeze({
  source: 'sources', sources: 'sources', fanout: 'sources', maxsources: 'sources',
  result: 'results', results: 'results', documents: 'results',
  resultspersource: 'resultsPerSource', resultsource: 'resultsPerSource',
  persource: 'resultsPerSource', maxresultspersource: 'resultsPerSource',
  persourceresults: 'resultsPerSource',
  node: 'nodes', nodes: 'nodes', graphnodes: 'nodes', maxnodes: 'nodes',
  edge: 'edges', edges: 'edges', maxedges: 'edges',
  expansion: 'expansions', expansions: 'expansions', depth: 'expansions',
  hop: 'expansions', hops: 'expansions', maxexpansiondepth: 'expansions',
  token: 'tokens', tokens: 'tokens', embeddingtokens: 'tokens',
  time: 'time', ms: 'time', deadline: 'time', duration: 'time', elapsed: 'time'
});

/** Lower-cased aliases for the global pools. */
const GLOBAL_KEY_ALIASES = Object.freeze({
  fanout: 'fanout', fanoutslots: 'fanout', 'fan-out': 'fanout', fan_out: 'fanout',
  apicalls: 'apiCalls', api: 'apiCalls', requests: 'apiCalls',
  'requests.total': 'apiCalls', 'search.apicalls': 'apiCalls',
  results: 'results', result: 'results', maxresults: 'results',
  graphnodes: 'graphNodes', 'graph.nodes': 'graphNodes', nodes: 'graphNodes',
  embeddingtokens: 'embeddingTokens', 'embedding.tokens': 'embeddingTokens', tokens: 'embeddingTokens'
});

const SOURCE_PREFIX_RE = /^(?:source|requests|request|persource):(.+)$/i;
const MAX_KEY_LENGTH = 256;

/** Error raised when a reservation cannot be honoured. `code` is always one of BUDGET_ERROR_CODES. */
class BudgetExceeded extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {object} [details]
   */
  constructor(code, message, details) {
    super(message);
    this.name = 'BudgetExceeded';
    this.code = code;
    if (details && typeof details === 'object') {
      for (const k of Object.keys(details)) this[k] = details[k];
    }
  }
}

/** @param {unknown} err @returns {boolean} */
function isBudgetExceeded(err) {
  return err instanceof BudgetExceeded ||
    (!!err && typeof err === 'object' && err.name === 'BudgetExceeded');
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Coerce one numeric cap. Invalid input falls back; negative fails closed to 0. */
function coerceLimit(value, fallback, integer) {
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else return fallback;
  if (n === Infinity) return Infinity;
  if (!Number.isFinite(n)) return fallback;
  if (n < 0) n = 0;
  return integer ? Math.floor(n) : n;
}

/**
 * Produce a complete, flat limits object. Known keys always exist; extra
 * numeric keys are preserved so callers can define named custom caps.
 *
 * @param {object} [limits]
 * @param {object} [defaults]
 * @returns {object} fresh normalized limits
 */
function normalizeLimits(limits, defaults) {
  const src = isPlainObject(limits) ? limits : {};
  const def = isPlainObject(defaults) ? defaults : DEFAULT_LIMITS;
  const out = Object.create(null);
  for (const key of Object.keys(DEFAULT_LIMITS)) {
    const integer = key === 'maxKeys' || key === 'timeoutMs';
    out[key] = coerceLimit(src[key] === undefined ? def[key] : src[key], DEFAULT_LIMITS[key], integer);
  }
  out.maxKeys = Math.max(1, out.maxKeys);
  for (const key of Object.keys(src)) {
    if (key.length > MAX_KEY_LENGTH || Object.prototype.hasOwnProperty.call(out, key)) continue;
    const value = coerceLimit(src[key], null, false);
    if (value !== null) out[key] = value;
  }
  // Return a plain object (JSON-safe, no null prototype surprises for callers).
  return Object.assign({}, out);
}

function validateKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY_LENGTH) {
    throw new TypeError('quota key must be a non-empty string of at most 256 characters');
  }
  return key;
}

function normalizeCost(cost) {
  if (cost === undefined || cost === null) return 1;
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
    throw new TypeError('quota cost must be a finite, non-negative number');
  }
  return cost;
}

/**
 * Map a caller key onto a bucket + cap.
 *
 * @returns {{dimension: string, bucket: string, limit: number, scope: string|null}}
 */
function resolveKey(key, limits) {
  const raw = validateKey(key);
  const src = isPlainObject(limits) ? limits : DEFAULT_LIMITS;
  const perSource = SOURCE_PREFIX_RE.exec(raw);
  if (perSource && perSource[1].trim()) {
    const id = perSource[1].trim();
    return { dimension: 'sourceRequests', bucket: 'source:' + id, limit: src.perSourceRequests, scope: id };
  }
  const lower = raw.toLowerCase();
  const global = GLOBAL_KEY_ALIASES[lower];
  if (global) return { dimension: global, bucket: global, limit: src[global], scope: null };
  if (Object.prototype.hasOwnProperty.call(src, raw)) {
    return { dimension: 'custom', bucket: raw, limit: src[raw], scope: null };
  }
  // Unknown bare key: assume a source id so a typo can never mean "unlimited".
  return { dimension: 'sourceRequests', bucket: 'source:' + raw, limit: src.perSourceRequests, scope: raw };
}

/**
 * @param {object} [options]
 * @param {object} [options.limits]
 * @param {object} [options.defaults]
 * @param {AbortSignal} [options.signal]
 */
function createBudget(options) {
  const opts = isPlainObject(options) ? options : {};
  const limits = normalizeLimits(opts.limits, opts.defaults);
  const defaultSignal = opts.signal && typeof opts.signal.aborted === 'boolean' ? opts.signal : null;
  const buckets = new Map();
  const totals = Object.create(null);
  totals.reserved = 0;
  totals.released = 0;
  totals.rejections = 0;
  totals.aborts = 0;

  function signalFrom(arg) {
    if (arg && typeof arg.aborted === 'boolean') return arg; // bare AbortSignal
    if (isPlainObject(arg) && Object.prototype.hasOwnProperty.call(arg, 'signal')) {
      const s = arg.signal;
      return s && typeof s.aborted === 'boolean' ? s : defaultSignal;
    }
    return defaultSignal;
  }

  function checkAbort(signal, resolved) {
    if (!signal || !signal.aborted) return;
    totals.aborts += 1;
    throw new BudgetExceeded(BUDGET_ERROR_CODES.ABORTED,
      `Budget '${resolved.bucket}' aborted`,
      { key: resolved.bucket, dimension: resolved.dimension, requested: 0 });
  }

  function remainingOf(resolved) {
    const b = buckets.get(resolved.bucket);
    const limit = resolved.limit;
    if (!b) return limit;
    let rem = limit - b.reserved + b.released;
    if (rem < 0) rem = 0;
    else if (rem > limit) rem = limit;
    return rem;
  }

  function ensureBucket(resolved) {
    let b = buckets.get(resolved.bucket);
    if (b) return b;
    if (buckets.size >= limits.maxKeys) {
      totals.rejections += 1;
      throw new BudgetExceeded(BUDGET_ERROR_CODES.TOO_MANY_KEYS,
        `Budget key limit reached (${limits.maxKeys})`,
        { key: resolved.bucket, limit: limits.maxKeys });
    }
    b = Object.create(null);
    b.dimension = resolved.dimension;
    b.limit = resolved.limit;
    b.reserved = 0;
    b.released = 0;
    buckets.set(resolved.bucket, b);
    return b;
  }

  function assertCapacity(resolved, amount) {
    const available = remainingOf(resolved);
    if (amount > available) {
      totals.rejections += 1;
      throw new BudgetExceeded(BUDGET_ERROR_CODES.BUDGET_EXCEEDED,
        `Budget '${resolved.bucket}' exceeded: requested ${amount}, ${available} remaining (limit ${resolved.limit})`,
        {
          key: resolved.bucket, dimension: resolved.dimension,
          limit: resolved.limit, requested: amount, remaining: available
        });
    }
    return available;
  }

  function charge(resolved, amount) {
    const b = ensureBucket(resolved);
    b.reserved += amount;
    totals.reserved += amount;
    return remainingOf(resolved);
  }

  /** Reserve `cost` units; throws BudgetExceeded on overrun or abort. Returns new remaining. */
  function reserve(key, cost, opts) {
    let k = key;
    let c = cost;
    let o = opts;
    if (isPlainObject(key)) {
      o = key;
      c = key.cost;
      k = key.key;
    }
    validateKey(k);
    const amount = normalizeCost(c);
    const resolved = resolveKey(k, limits);
    checkAbort(signalFrom(o), resolved);
    if (amount === 0) return remainingOf(resolved);
    assertCapacity(resolved, amount);
    return charge(resolved, amount);
  }

  /**
   * Atomically reserve several buckets. Aggregates repeated keys; on any
   * failure nothing is consumed. Returns an array of
   * `{key, dimension, limit, remaining}` for the unique buckets.
   */
  function reserveMany(entries, opts) {
    if (!Array.isArray(entries)) throw new TypeError('reserveMany expects an array');
    const signal = signalFrom(opts);
    const plans = new Map();
    const order = [];
    for (const entry of entries) {
      const k = Array.isArray(entry) ? entry[0] : (entry && entry.key);
      const c = Array.isArray(entry) ? entry[1] : (entry && entry.cost);
      validateKey(k);
      const amount = normalizeCost(c);
      const resolved = resolveKey(k, limits);
      checkAbort(signal, resolved);
      if (plans.has(resolved.bucket)) plans.get(resolved.bucket).amount += amount;
      else {
        const plan = { resolved, amount };
        plans.set(resolved.bucket, plan);
        order.push(plan);
      }
    }
    for (const plan of order) assertCapacity(plan.resolved, plan.amount);
    return order.map((plan) => {
      const remaining = charge(plan.resolved, plan.amount);
      return {
        key: plan.resolved.bucket, dimension: plan.resolved.dimension,
        limit: plan.resolved.limit, remaining
      };
    });
  }

  /** Reserve fanout + apiCalls + one request for a source, atomically. */
  function reserveSource(id, opts) {
    const source = typeof id === 'string' ? id : (id && id.id);
    validateKey(source);
    return reserveMany([
      ['source:' + source, 1],
      ['fanout', 1],
      ['apiCalls', 1]
    ], opts);
  }

  /** Non-throwing wrapper. Returns `{ok, value, error}` with the BudgetExceeded instance on failure. */
  function tryReserve(key, cost, opts) {
    try {
      return { ok: true, value: reserve(key, cost, opts), error: null };
    } catch (err) {
      return { ok: false, value: null, error: err };
    }
  }

  /** Give units back. Never throws; clamps at the configured cap so nobody can mint budget. */
  function release(key, cost) {
    validateKey(key);
    const amount = normalizeCost(cost);
    const resolved = resolveKey(key, limits);
    const b = buckets.get(resolved.bucket);
    if (!b || amount === 0) return remainingOf(resolved);
    b.released += amount;
    totals.released += amount;
    return remainingOf(resolved);
  }

  /** Read-only: does not create buckets, so hostile probes cannot grow state. */
  function remaining(key) {
    validateKey(key);
    return remainingOf(resolveKey(key, limits));
  }

  /** Fresh, JSON-safe deep copy of all state. */
  function snapshot() {
    const outBuckets = Object.create(null);
    for (const name of Array.from(buckets.keys()).sort()) {
      const b = buckets.get(name);
      const resolved = { bucket: name, limit: b.limit };
      outBuckets[name] = {
        dimension: b.dimension,
        limit: b.limit,
        reserved: b.reserved,
        released: b.released,
        remaining: remainingOf(resolved)
      };
    }
    const out = Object.create(null);
    out.version = 1;
    out.limits = Object.assign({}, limits);
    out.buckets = outBuckets;
    out.totals = Object.assign({}, totals);
    out.keys = buckets.size;
    out.signalAborted = !!(defaultSignal && defaultSignal.aborted);
    return Object.assign({}, out);
  }

  /** Clear all usage and counters. The injected signal (external) is untouched. */
  function reset() {
    buckets.clear();
    totals.reserved = 0;
    totals.released = 0;
    totals.rejections = 0;
    totals.aborts = 0;
    return snapshot();
  }

  return {
    reserve, reserveMany, reserveSource, tryReserve, release, remaining, snapshot, reset,
    limits: Object.assign({}, limits)
  };
}

/* -------------------------------------------------------------------------- *
 * Streaming budget state
 *
 * createBudgetState() wraps a budgetFor() result into a mutable ledger.
 * consumeBudget() charges one unit of work (results, graph nodes, edges,
 * on-demand expansions, tokens, elapsed time...) and refuses atomically once
 * a cap, the deadline or a cancellation fires — it never throws into a
 * stream. budgetExceeded() is the single stop predicate for producers.
 *
 * Cost forms:
 *   number                                      → one results charge
 *   string                                      → dimension name, amount 1
 *   {dimension, amount?, key?}                   → explicit charge
 * `key` scopes resultsPerSource to one connector; without it a single '*'
 * pool is used. An unknown dimension fails closed (nothing is consumed).
 * -------------------------------------------------------------------------- */

/** @param {unknown} value @param {number} fallback @param {number} ceiling */
function clampBudgetNumber(value, fallback, ceiling) {
  let n;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else n = fallback;
  if (!Number.isFinite(n)) n = fallback;
  return Math.max(0, Math.min(ceiling, Math.floor(n)));
}

/**
 * Re-clamp any budget to the hard ceilings. Returns a frozen, JSON-safe caps
 * object; a forged or partial budget cannot raise a cap or enable inference.
 *
 * @param {object} [budget]
 * @returns {object} frozen normalized caps
 */
function normalizeBudget(budget) {
  const raw = isPlainObject(budget) ? budget : {};
  const out = Object.create(null);
  for (const key of Object.keys(BUDGET_CEILINGS)) {
    const fallback = BUDGET_DEFAULTS[key] === undefined ? BUDGET_CEILINGS[key] : BUDGET_DEFAULTS[key];
    out[key] = clampBudgetNumber(raw[key], fallback, BUDGET_CEILINGS[key]);
  }
  out.allowSemantic = raw.allowSemantic === true;
  if (!out.allowSemantic) out.embeddingTokens = 0;
  out.maxEdges = Math.min(out.maxEdges, out.maxNodes * 4, BUDGET_CEILINGS.maxEdges);
  out.maxExpansionDepth = Math.min(out.maxExpansionDepth, BUDGET_CEILINGS.maxExpansionDepth);
  out.results = Math.min(out.results, out.maxSources * out.maxResultsPerSource);
  out.profile = typeof raw.profile === 'string' ? raw.profile.slice(0, 32) : 'custom';
  out.intent = typeof raw.intent === 'string' ? raw.intent.slice(0, 32) : 'keyword';
  out.scope = typeof raw.scope === 'string' ? raw.scope.slice(0, 32) : 'all';
  return Object.freeze(Object.assign({}, out));
}

/** @param {object} budget @param {string} dimension @returns {number} cap (0 = unknown/forbidden) */
function budgetCapFor(budget, dimension) {
  const key = BUDGET_DIMENSIONS[dimension];
  if (!key) return 0;
  const caps = isPlainObject(budget) && isPlainObject(budget.budget) ? budget.budget : budget;
  const normalized = isPlainObject(caps) ? caps : normalizeBudget(null);
  const value = normalized[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * @param {object} budget a budgetFor() result (or a partial budget)
 * @param {object} [options]
 * @param {AbortSignal} [options.signal] cooperative cancellation
 * @param {() => number} [options.now] injected clock (no real timers started)
 * @param {number} [options.startedAt] deterministic start instant
 * @returns {object} mutable state; `budget` inside is frozen
 */
function createBudgetState(budget, options) {
  const opts = isPlainObject(options) ? options : {};
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  let startedAt = typeof opts.startedAt === 'number' && Number.isFinite(opts.startedAt)
    ? opts.startedAt : now();
  if (!Number.isFinite(startedAt)) startedAt = 0;
  const used = Object.create(null);
  const byKey = Object.create(null);
  for (const dim of BUDGET_STATE_DIMENSIONS) {
    used[dim] = 0;
    byKey[dim] = Object.create(null);
  }
  return {
    budget: normalizeBudget(budget),
    used,
    byKey,
    startedAt,
    now,
    signal: opts.signal && typeof opts.signal.aborted === 'boolean' ? opts.signal : null,
    cancelled: false,
    reason: null,
    consumptions: 0,
    rejections: 0
  };
}

/** Lazily record cancellation / deadline without registering signal listeners. */
function syncBudgetState(state) {
  if (state.reason) return state.reason;
  if (state.cancelled === true || (state.signal && state.signal.aborted === true)) {
    state.reason = 'cancelled';
    return state.reason;
  }
  let instant = state.now();
  if (!Number.isFinite(instant)) instant = state.startedAt;
  const elapsed = Math.max(0, instant - state.startedAt) + (state.used.time || 0);
  if (elapsed >= state.budget.deadlineMs) {
    state.reason = 'deadline';
    return state.reason;
  }
  return null;
}

/** Cooperative cancel; idempotent and safe to call from an IPC cancel handler. */
function cancelBudget(state) {
  if (!isPlainObject(state)) return false;
  state.cancelled = true;
  if (!state.reason) state.reason = 'cancelled';
  return true;
}

/** True when no further work may be started (cancelled, deadline or cap hit). */
function budgetExceeded(state) {
  if (!isPlainObject(state) || !isPlainObject(state.budget) || !isPlainObject(state.used)) return true;
  return syncBudgetState(state) !== null;
}

/**
 * Atomically charge work against the state ledger.
 * @param {object} state from createBudgetState()
 * @param {number|string|{dimension:string, amount?:number, key?:string}} cost
 * @returns {boolean} true when charged; false (with state.reason set) when refused
 */
function consumeBudget(state, cost) {
  if (!isPlainObject(state) || budgetExceeded(state)) {
    if (isPlainObject(state)) state.rejections += 1;
    return false;
  }
  let dimension = 'results';
  let amount = 1;
  let key = null;
  if (typeof cost === 'number') amount = cost;
  else if (typeof cost === 'string') dimension = cost;
  else if (isPlainObject(cost)) {
    if (cost.dimension !== undefined) dimension = cost.dimension;
    else if (cost.dim !== undefined) dimension = cost.dim;
    amount = cost.amount === undefined ? 1 : cost.amount;
    key = cost.key === undefined ? (cost.source === undefined ? null : cost.source) : cost.key;
  } else {
    state.reason = state.reason || 'invalid_cost';
    state.rejections += 1;
    return false;
  }
  if (typeof dimension !== 'string') {
    state.reason = state.reason || 'invalid_dimension';
    state.rejections += 1;
    return false;
  }
  const alias = dimension.replace(/[-_\s]/g, '').toLowerCase();
  const canonical = COST_DIMENSION_ALIASES[alias];
  if (!canonical || typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 ||
      (key !== null && (typeof key !== 'string' || key.length > 160))) {
    state.reason = state.reason || (canonical ? 'invalid_cost' : 'dimension:' + dimension);
    state.rejections += 1;
    return false;
  }
  const scoped = canonical === 'resultsPerSource';
  const usageKey = scoped ? (key === null ? '*' : key) : null;
  const current = usageKey
    ? (state.byKey[canonical][usageKey] || 0)
    : (state.used[canonical] || 0);
  if (amount > budgetCapFor(state.budget, canonical) - current) {
    state.reason = state.reason || ('quota:' + canonical);
    state.rejections += 1;
    return false;
  }
  if (usageKey) state.byKey[canonical][usageKey] = current + amount;
  state.used[canonical] = (state.used[canonical] || 0) + amount;
  state.consumptions += 1;
  return true;
}

module.exports = {
  createBudget,
  BudgetExceeded,
  isBudgetExceeded,
  BUDGET_ERROR_CODES,
  ERROR_CODES: BUDGET_ERROR_CODES,
  QUOTA_DIMENSIONS,
  DEFAULT_LIMITS,
  GLOBAL_KEY_ALIASES,
  resolveKey,
  normalizeLimits,
  BUDGET_CEILINGS,
  BUDGET_DEFAULTS,
  BUDGET_DIMENSIONS,
  BUDGET_STATE_DIMENSIONS,
  COST_DIMENSION_ALIASES,
  normalizeBudget,
  budgetCapFor,
  createBudgetState,
  consumeBudget,
  budgetExceeded,
  cancelBudget
};
