'use strict';

/**
 * Deterministic, dependency-free IR evaluation harness for the Flipbook
 * Discovery Engine (FDE). No timers, no clocks, no randomness, no npm deps.
 *
 * Public API:
 *   runCase({name, query, expectedIds, docs, ranker, k, excludedIds}) -> caseReport
 *   runSuite(cases)                                                  -> suiteReport
 *   assertGate(report, thresholds)                                  -> gateResult
 *
 * Ranker contract: `ranker(query, docs)` returns an ordered collection of ids
 * or objects carrying `id`/`docId`, or a `{ranked:[...]}` envelope. Only the
 * order is scored; scores are ignored by the metrics.
 *
 * Metric definitions (all deterministic, binary relevance):
 *   precision@k = |relevant in top k| / k
 *   recall@k    = |relevant in top k| / |expected|   (null when expected = [])
 *   MRR         = 1 / (1-based rank of the first relevant hit in the FULL list),
 *                 0 when no expected id is returned (null when expected = [])
 *   nDCG@k      = DCG@k / IDCG@k with gain 1/log2(rank+1) and binary relevance
 *                 (null when expected = [], since the ideal DCG is undefined)
 *
 * `excludedIds` are negative judgements: an excluded id appearing in top k is
 * a violation, counted independently of the four ranking metrics.
 *
 * A case with `expectedIds: []` is a no-match case: the four IR metrics are
 * null (not applicable) and only the exclusion discipline is gated.
 */

const DEFAULT_K = 10;

const round6 = (x) => Math.round(x * 1e6) / 1e6;

/** Normalize a scalar/list of ids into a Set of strings. */
function idSet(value) {
  const out = new Set();
  const list = Array.isArray(value) ? value : (value === undefined || value === null ? [] : [value]);
  for (const item of list) {
    const id = idOf(item);
    if (id !== null) out.add(id);
  }
  return out;
}

/** Extract a string id from a primitive, {id}, {docId} or {ranked} member. */
function idOf(item) {
  if (item === undefined || item === null) return null;
  if (typeof item === 'string' || typeof item === 'number') {
    const s = String(item);
    return s.length > 0 ? s : null;
  }
  if (typeof item === 'object' && !Array.isArray(item)) {
    for (const key of ['id', 'docId', 'documentId']) {
      if (item[key] === undefined || item[key] === null) continue;
      const s = String(item[key]);
      if (s.length > 0) return s;
    }
  }
  return null;
}

/** Ordered, first-occurrence-deduplicated ids from any supported ranker shape. */
function normalizeRanked(value) {
  let list;
  if (Array.isArray(value)) {
    list = value;
  } else if (value && typeof value === 'object' && Array.isArray(value.ranked)) {
    list = value.ranked;
  } else {
    list = [];
  }
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const id = idOf(item);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Score one case. Throws TypeError on a non-function ranker so a broken wiring
 * surfaces as an error (and therefore a gate failure) instead of a silent pass.
 */
function runCase(spec) {
  const input = spec && typeof spec === 'object' ? spec : {};
  const ranker = input.ranker;
  if (typeof ranker !== 'function') {
    throw new TypeError('runCase: ranker must be a function(query, docs)');
  }
  const k = Number.isFinite(input.k) && input.k > 0 ? Math.floor(input.k) : DEFAULT_K;
  const docs = Array.isArray(input.docs) ? input.docs : [];

  const ranked = normalizeRanked(ranker(input.query, docs));
  const expected = idSet(input.expectedIds);
  const excluded = idSet(input.excludedIds);
  const topK = ranked.slice(0, k);

  const hits = topK.filter((id) => expected.has(id));
  const excludedInTopK = topK.filter((id) => excluded.has(id));
  const missingIds = [...expected].filter((id) => !topK.includes(id)).sort();

  const isNegative = expected.size === 0;
  const precisionAtK = isNegative ? null : round6(hits.length / k);
  const recallAtK = isNegative ? null : round6(hits.length / expected.size);

  const firstRank = ranked.findIndex((id) => expected.has(id));
  const reciprocalRank = isNegative ? null : (firstRank === -1 ? 0 : round6(1 / (firstRank + 1)));

  let dcg = 0;
  for (let i = 0; i < topK.length; i += 1) {
    if (expected.has(topK[i])) dcg += 1 / Math.log2(i + 2);
  }
  let idcg = 0;
  for (let i = 0; i < Math.min(k, expected.size); i += 1) idcg += 1 / Math.log2(i + 2);
  const ndcgAtK = idcg > 0 ? round6(dcg / idcg) : null;

  return {
    name: typeof input.name === 'string' ? input.name : 'unnamed-case',
    category: typeof input.category === 'string' ? input.category : null,
    query: typeof input.query === 'string' ? input.query : String(input.query == null ? '' : input.query),
    rankerKind: typeof input.rankerKind === 'string' ? input.rankerKind : null,
    k,
    negative: isNegative,
    expectedIds: [...expected].sort(),
    excludedIds: [...excluded].sort(),
    returnedCount: ranked.length,
    rankedIdsTopK: topK,
    hits,
    missingIds,
    excludedInTopK,
    precisionAtK,
    recallAtK,
    mrr: reciprocalRank,
    ndcgAtK,
    rationale: typeof input.rationale === 'string' ? input.rationale : null,
    error: null
  };
}

/** Average a metric over non-null finite values; null when no values exist. */
function meanOf(cases, key) {
  const values = cases.map((c) => c[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (values.length === 0) return null;
  return round6(values.reduce((a, b) => a + b, 0) / values.length);
}

/**
 * Run a suite. A throwing ranker is recorded as a case error with null metrics
 * (never skipped), so failures are visible and gate-fatal.
 */
function runSuite(cases) {
  const list = Array.isArray(cases) ? cases : [];
  const results = list.map((spec, index) => {
    try {
      return runCase(spec);
    } catch (error) {
      const input = spec && typeof spec === 'object' ? spec : {};
      const k = Number.isFinite(input.k) && input.k > 0 ? Math.floor(input.k) : DEFAULT_K;
      return {
        name: typeof input.name === 'string' ? input.name : `unnamed-case-${index}`,
        category: typeof input.category === 'string' ? input.category : null,
        query: typeof input.query === 'string' ? input.query : '',
        rankerKind: typeof input.rankerKind === 'string' ? input.rankerKind : null,
        k,
        negative: false,
        expectedIds: [...idSet(input.expectedIds)].sort(),
        excludedIds: [...idSet(input.excludedIds)].sort(),
        returnedCount: 0,
        rankedIdsTopK: [],
        hits: [],
        missingIds: [...idSet(input.expectedIds)].sort(),
        excludedInTopK: [],
        precisionAtK: null,
        recallAtK: null,
        mrr: null,
        ndcgAtK: null,
        rationale: typeof input.rationale === 'string' ? input.rationale : null,
        error: error && error.message ? String(error.message) : String(error)
      };
    }
  });

  const aggregate = {
    caseCount: results.length,
    scoredCaseCount: results.filter((c) => c.error === null && !c.negative).length,
    negativeCaseCount: results.filter((c) => c.negative).length,
    errorCount: results.filter((c) => c.error !== null).length,
    meanPrecisionAtK: meanOf(results, 'precisionAtK'),
    meanRecallAtK: meanOf(results, 'recallAtK'),
    meanMRR: meanOf(results, 'mrr'),
    meanNDCGAtK: meanOf(results, 'ndcgAtK'),
    totalExcludedInTopK: results.reduce((sum, c) => sum + (c.excludedInTopK || []).length, 0)
  };

  return {
    schemaVersion: 1,
    harness: 'benchmarks/discovery/evals/harness.js',
    defaultK: DEFAULT_K,
    cases: results,
    aggregate
  };
}

const GATE_DEFAULTS = Object.freeze({
  minPrecisionAtK: 0.30,
  minRecallAtK: 0.60,
  minMRR: 0.50,
  minNDCGAtK: 0.50,
  maxExcludedInTopK: 0,
  minCases: 12,
  maxErrors: 0
});

/**
 * Fail-closed gate. Returns {pass, violations, thresholds, summary}; set
 * `throwOnFail: true` in the third argument to throw instead. Any structural
 * defect, case error, missing metric or threshold breach makes pass === false.
 */
function assertGate(report, thresholds, options) {
  const t = thresholds && typeof thresholds === 'object' ? thresholds : {};
  const resolved = {};
  for (const key of Object.keys(GATE_DEFAULTS)) {
    resolved[key] = Number.isFinite(t[key]) ? t[key] : GATE_DEFAULTS[key];
  }
  const violations = [];
  const add = (scope, metric, expected, actual) => {
    violations.push({ scope, metric, expected, actual: actual === undefined ? null : actual });
  };

  if (!report || typeof report !== 'object' || !Array.isArray(report.cases)) {
    add('report', 'structure', 'object with cases[]', report === null ? 'null' : typeof report);
    return finalize(violations, resolved, options);
  }
  const cases = report.cases;
  if (cases.length < resolved.minCases) add('suite', 'caseCount>=', resolved.minCases, cases.length);

  for (const c of cases) {
    const scope = c && typeof c.name === 'string' ? c.name : 'unnamed-case';
    if (!c || typeof c !== 'object') { add(scope, 'structure', 'object', typeof c); continue; }
    if (c.error !== null && c.error !== undefined) add(scope, 'error', 'none', c.error);
    for (const key of ['precisionAtK', 'recallAtK', 'mrr', 'ndcgAtK']) {
      if (c.negative === true && c[key] === null) continue; // no-match case: metric not applicable
      const value = c[key];
      const floor = resolved[{ precisionAtK: 'minPrecisionAtK', recallAtK: 'minRecallAtK', mrr: 'minMRR', ndcgAtK: 'minNDCGAtK' }[key]];
      if (typeof value !== 'number' || !Number.isFinite(value)) add(scope, key, `>=${floor}`, value === undefined ? 'missing' : value);
      else if (value < floor) add(scope, key, `>=${floor}`, value);
    }
    const excluded = Array.isArray(c.excludedInTopK) ? c.excludedInTopK.length : null;
    if (excluded === null) add(scope, 'excludedInTopK', `<=${resolved.maxExcludedInTopK}`, 'missing');
    else if (excluded > resolved.maxExcludedInTopK) add(scope, 'excludedInTopK', `<=${resolved.maxExcludedInTopK}`, excluded);
  }

  const agg = report.aggregate && typeof report.aggregate === 'object' ? report.aggregate : {};
  if (!Number.isFinite(agg.errorCount) || agg.errorCount > resolved.maxErrors) {
    add('suite', 'errorCount<=', resolved.maxErrors, agg.errorCount === undefined ? 'missing' : agg.errorCount);
  }
  return finalize(violations, resolved, options);
}

function finalize(violations, thresholds, options) {
  const result = {
    pass: violations.length === 0,
    violations,
    thresholds: Object.assign({}, thresholds),
    summary: { violationCount: violations.length }
  };
  if (options && options.throwOnFail === true && !result.pass) {
    throw new Error(`eval gate failed: ${JSON.stringify(violations)}`);
  }
  return result;
}

module.exports = {
  DEFAULT_K,
  GATE_DEFAULTS,
  runCase,
  runSuite,
  assertGate,
  // exported for direct unit-style verification / reuse
  _internal: { idSet, idOf, normalizeRanked, meanOf }
};
