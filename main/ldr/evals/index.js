/* ============================================================================
   LDR evaluation / benchmarking capability.

   runSuite() executes research strategies against a STUBBED in-memory engine
   registry. Fixtures are pure functions of the query (SHA-256 derived), so a
   suite is hermetic: no network, no model, no filesystem reads beyond the
   injected store. It scores five dimensions — coverage, source diversity,
   latency, honesty and determinism — and persists the last MAX_SUITES suites
   in the `evals` collection.

   IMPORTANT: these scores are INTERNAL SANITY METRICS used for deterministic
   regression checks. They are NOT scientific benchmarks. Stub engines return
   synthetic findings and latency measures in-process evaluation overhead, not
   real retrieval performance. Every returned summary/suite carries that label.

   No new dependencies. CommonJS. Every public method never throws and returns
   a plain { ok, value } / { ok:false, error, code } envelope.
   ========================================================================== */
'use strict';

const crypto = require('node:crypto');
const contracts = require('../contracts');

const COLLECTION = 'evals';
const MAX_SUITES = 20;
const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 8;
const MAX_CASES = 50;
const MAX_IDS = 12;
const RUNS_PER_RECORD = 2; // determinism: same query executed twice
const BASIS = 'internal-sanity-metrics';
const DISCLAIMER =
  'Internal sanity metrics for deterministic regression checks only — NOT a scientific benchmark. ' +
  'Engines are stubbed with synthetic fixtures derived from the query; no network or model is used, ' +
  'and latency measures in-process evaluation overhead rather than real retrieval performance.';

const METRIC_KEYS = Object.freeze([
  'findingsCount', 'sourcesCount', 'latencyMs',
  'coverageScore', 'diversityScore', 'honestyScore', 'determinismScore'
]);

/* ------------------------------------------------------------------ helpers */

function safeLog(log, message) {
  if (typeof log !== 'function') return;
  try { log(message); } catch (_) { /* diagnostics are optional */ }
}

function errorText(error) {
  if (error instanceof Error) return error.message || String(error);
  if (error && typeof error === 'object' && typeof error.message === 'string') return error.message;
  return String(error || 'The evaluation failed.');
}

function errorCode(error, fallback) {
  return (error && error.code) || fallback || contracts.CODES.error;
}

/** Wrap any method so it never throws and always returns an { ok } envelope. */
function guard(fn) {
  return function guarded(...args) {
    let result;
    try {
      result = fn.apply(this, args);
    } catch (error) {
      return contracts.fail(error, errorCode(error));
    }
    if (result && typeof result.then === 'function') {
      return result.then(
        (value) => (value && typeof value === 'object' && 'ok' in value) ? value : contracts.ok(value),
        (error) => contracts.fail(error, errorCode(error))
      );
    }
    return (result && typeof result === 'object' && 'ok' in result) ? result : contracts.ok(result);
  };
}

function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

function round(value) {
  return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0;
}

function mean(values) {
  if (!values.length) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

function slugify(value) {
  return String(value == null ? '' : value)
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'q';
}

function safeHost(id) {
  const name = String(id == null ? '' : id)
    .toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'source';
  return `${name}.example.org`; // public, dotted host — passes contracts.assertPublicUrl
}

function idOf(entry) {
  return typeof entry === 'string' ? entry : (entry && typeof entry === 'object' ? entry.id : null);
}

function canonicalUrl(raw) {
  try {
    const parsed = new URL(String(raw || ''));
    return `${parsed.hostname.toLowerCase()}${parsed.pathname}${parsed.search}`;
  } catch (_) {
    return String(raw || '');
  }
}

/* --------------------------------------------------- deterministic fixtures */

/** Build synthetic result rows whose content depends only on (query, engines). */
function buildRows(query, engineIds, limit) {
  const rows = [];
  const baseSlug = slugify(query);
  for (const engineId of engineIds) {
    const seed = sha256(`${query}|${engineId}|count`);
    const count = 1 + (parseInt(seed.slice(0, 2), 16) % 3); // 1..3 per engine
    for (let index = 0; index < count; index += 1) {
      const digest = sha256(`${query}|${engineId}|${index}`);
      rows.push({
        title: `${String(engineId)} — ${baseSlug} (${digest.slice(0, 6)})`,
        url: `https://${safeHost(engineId)}/${baseSlug}/${digest.slice(0, 10)}.html`,
        snippet: `Synthetic fixture for query "${String(query).slice(0, 80)}" from ${engineId}. ${digest.slice(0, 12)}`,
        source: String(engineId),
        publishedAt: '2020-01-01T00:00:00.000Z',
        score: (parseInt(digest.slice(0, 4), 16) % 1000) / 1000
      });
    }
  }
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : rows.length;
  return rows.slice(0, cap);
}

/** Hermetic in-memory engine registry shaped like main/ldr/engines/index.js. */
function makeStubEngines(engineIds) {
  const ids = engineIds.slice();
  function search(params) {
    const p = params && typeof params === 'object' ? params : {};
    const requested = Array.isArray(p.engines) && p.engines.length
      ? p.engines.map(idOf).filter((id) => typeof id === 'string' && id)
      : ids;
    return Promise.resolve(buildRows(String(p.query || ''), requested, p.limit));
  }
  return {
    defaults: ids.slice(),
    listEngines() {
      return ids.map((id) => ({ id, label: id, kind: 'web', public: true, requiresKey: false }));
    },
    searchMany: search,
    search
  };
}

/** Resolve a strategy from the injected registry, then lazily from its module. */
function makeStrategyResolver(strategies) {
  return function resolve(id) {
    const key = String(id == null ? '' : id);
    if (!key) return null;
    if (strategies && typeof strategies === 'object') {
      for (const method of ['getStrategy', 'resolve', 'get']) {
        if (typeof strategies[method] !== 'function') continue;
        try {
          const found = strategies[method](key);
          if (found && typeof found.run === 'function') return found;
        } catch (_) { /* try the next shape */ }
      }
      const direct = strategies[key];
      if (direct && typeof direct.run === 'function') return direct;
      for (const method of ['listStrategies', 'list']) {
        if (typeof strategies[method] !== 'function') continue;
        try {
          const list = strategies[method]() || [];
          const found = list.find((entry) => entry && entry.id === key);
          if (found && typeof found.run === 'function') return found;
          const runnable = list.find((entry) => entry && typeof entry.run === 'function' && !entry.id);
          if (runnable) return runnable;
        } catch (_) { /* try the next shape */ }
      }
    }
    if (Array.isArray(contracts.STRATEGIES) && contracts.STRATEGIES.indexOf(key) >= 0) {
      try {
        const module = require(`../strategies/${key}.js`);
        if (module && typeof module.run === 'function') return module;
      } catch (_) { /* module not present yet */ }
    }
    return null;
  };
}

/* ------------------------------------------------------------ normalisation */

function normalizeCases(raw) {
  const cases = [];
  const list = Array.isArray(raw) ? raw : [];
  for (const item of list.slice(0, MAX_CASES)) {
    if (!item || typeof item !== 'object') continue;
    let query;
    try { query = contracts.normalizeQuery(item.query); } catch (_) { continue; }
    cases.push({
      query,
      expectFindingsMin: positiveInt(item.expectFindingsMin, 1),
      expectSources: positiveInt(item.expectSources, 1)
    });
  }
  return cases;
}

function normalizeIds(raw, fallbackIds) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const entry of list.slice(0, MAX_IDS)) {
    const id = idOf(entry);
    if (typeof id !== 'string' || !id || out.indexOf(id) >= 0) continue;
    out.push(id);
  }
  return out.length ? out : fallbackIds.slice();
}

function normalizeResult(raw) {
  let result = raw;
  if (result && result.ok === false) result = { findings: [], summary: '' };
  if (result && result.value && typeof result.value === 'object' && !Array.isArray(result.value)) {
    result = result.value;
  }
  let findings = [];
  if (Array.isArray(result)) findings = result;
  else if (result && Array.isArray(result.findings)) findings = result.findings;
  else if (result && Array.isArray(result.results)) findings = result.results;
  findings = findings.filter((row) => row && typeof row === 'object');
  const summary = result && typeof result.summary === 'string' ? result.summary : '';
  const stats = result && result.stats && typeof result.stats === 'object' ? result.stats : {};
  return { findings, summary, stats };
}

/* -------------------------------------------------------------- measurement */

function findingId(finding) {
  return sha256(`${canonicalUrl(finding.url)}|${finding.source}`).slice(0, 16);
}

function jaccard(a, b) {
  const left = new Set(a);
  const right = new Set(b);
  if (!left.size && !right.size) return 1;
  const union = new Set([...left, ...right]);
  let intersection = 0;
  for (const id of left) if (right.has(id)) intersection += 1;
  return clamp01(intersection / union.size);
}

/** Validate every URL the strategy surfaced (findings + summary) independently. */
function measureRun(normalized, latencyMs) {
  const findings = normalized.findings.map((finding) => ({
    title: String(finding.title == null ? '' : finding.title),
    url: String(finding.url == null ? '' : finding.url),
    snippet: String(finding.snippet == null ? '' : finding.snippet),
    source: String(finding.source == null || finding.source === '' ? 'unknown' : finding.source)
  }));
  const distinctSources = [...new Set(findings.map((finding) => finding.source))];

  let valid = 0;
  let fabricated = 0;
  const check = (url) => {
    try { contracts.assertPublicUrl(url); valid += 1; }
    catch (_) { fabricated += 1; }
  };
  for (const finding of findings) check(finding.url);
  const summaryUrls = normalized.summary.match(/https?:\/\/[^\s<>"'`)\]]+/gi) || [];
  for (const url of summaryUrls) check(url);
  const honestyScore = (valid + fabricated) === 0 ? 1 : clamp01(valid / (valid + fabricated));

  return {
    findingsCount: findings.length,
    sourcesCount: distinctSources.length,
    distinctSources,
    latencyMs: Math.max(0, latencyMs),
    honesty: { valid, fabricated, score: honestyScore },
    findingIds: findings.map(findingId)
  };
}

function aggregateMetrics(runs, determinismScore, expectations, engineIds) {
  const findingsCount = mean(runs.map((run) => run.findingsCount));
  const sourcesCount = mean(runs.map((run) => run.sourcesCount));
  return {
    findingsCount: round(findingsCount),
    sourcesCount: round(sourcesCount),
    latencyMs: round(mean(runs.map((run) => run.latencyMs))),
    coverageScore: round(clamp01(findingsCount / Math.max(1, expectations.expectFindingsMin))),
    diversityScore: round(clamp01(sourcesCount / Math.max(1, engineIds.length))),
    honestyScore: round(mean(runs.map((run) => run.honesty.score))),
    determinismScore: round(determinismScore)
  };
}

async function executeRecord(testCase, strategyId, engineIds, resolver, log) {
  const strategy = resolver(strategyId);
  const base = {
    strategyId,
    query: testCase.query,
    engineIds: engineIds.slice(),
    expectations: {
      expectFindingsMin: testCase.expectFindingsMin,
      expectSources: testCase.expectSources
    }
  };
  if (!strategy) {
    const emptyMetrics = aggregateMetrics([], 0, testCase, engineIds);
    return Object.assign(base, {
      unavailable: true,
      error: `Strategy '${strategyId}' is unavailable.`,
      runs: [],
      metrics: emptyMetrics,
      passed: { findings: false, sources: false }
    });
  }

  const runs = [];
  for (let repetition = 0; repetition < RUNS_PER_RECORD; repetition += 1) {
    const stub = makeStubEngines(engineIds);
    const ctx = {
      query: testCase.query,
      engines: stub,
      params: { engines: engineIds.slice() },
      config: {},
      log(message) { safeLog(log, `[ldr:evals] ${message}`); },
      emit() { /* progress is irrelevant to scoring */ },
      limit: 10
    };
    const started = Date.now();
    let raw;
    try {
      raw = await strategy.run(testCase.query, ctx);
    } catch (error) {
      safeLog(log, `[ldr:evals] strategy '${strategyId}' failed: ${errorText(error)}`);
      raw = { findings: [], summary: '', stats: {} };
    }
    const latencyMs = Date.now() - started; // measured with Date.now, per spec
    runs.push(measureRun(normalizeResult(raw), latencyMs));
  }

  const determinismScore = jaccard(
    runs.length > 0 ? runs[0].findingIds : [],
    runs.length > 1 ? runs[1].findingIds : []
  );
  const metrics = aggregateMetrics(runs, determinismScore, testCase, engineIds);
  return Object.assign(base, {
    unavailable: false,
    runs,
    metrics,
    passed: {
      findings: metrics.findingsCount >= testCase.expectFindingsMin,
      sources: metrics.sourcesCount >= testCase.expectSources
    }
  });
}

function summarize(records) {
  const executed = records.filter((record) => !record.unavailable);
  const metric = (key) => {
    const values = executed.map((record) => record.metrics[key]).filter(Number.isFinite);
    return {
      mean: round(mean(values)),
      min: values.length ? round(Math.min(...values)) : 0,
      max: values.length ? round(Math.max(...values)) : 0,
      count: values.length
    };
  };
  const metrics = {};
  for (const key of METRIC_KEYS) metrics[key] = metric(key);
  const passed = executed.filter((record) => record.passed.findings && record.passed.sources).length;
  return {
    records: records.length,
    executed: executed.length,
    unavailable: records.length - executed.length,
    metrics,
    expectationPassRate: round(executed.length ? passed / executed.length : 0),
    basis: BASIS,
    scientificBenchmark: false,
    disclaimer: DISCLAIMER
  };
}

/* ------------------------------------------------------------------- factory */

function createEvals(options = {}) {
  const store = options.store && typeof options.store.write === 'function'
    ? options.store
    : { read() { return []; }, write() {}, remove() {} };
  const engines = options.engines && typeof options.engines === 'object' ? options.engines : null;
  const strategies = options.strategies && typeof options.strategies === 'object' ? options.strategies : null;
  const log = typeof options.log === 'function' ? options.log : null;

  let suites = [];
  try {
    const loaded = typeof store.read === 'function' ? store.read(COLLECTION, []) : [];
    if (Array.isArray(loaded)) suites = loaded.slice(0, MAX_SUITES);
  } catch (error) {
    safeLog(log, `[ldr:evals] could not load ${COLLECTION}: ${errorText(error)}`);
    suites = [];
  }

  function persist() {
    try { store.write(COLLECTION, suites); }
    catch (error) { safeLog(log, `[ldr:evals] persist failed: ${errorText(error)}`); }
  }

  function findSuite(id) {
    const key = String(id == null ? '' : id);
    const suite = suites.find((entry) => entry && entry.id === key);
    if (!suite) {
      throw Object.assign(new Error(`Eval suite '${key}' was not found.`), { code: contracts.CODES.notFound });
    }
    return suite;
  }

  const runSuite = guard(async function runSuiteImpl(params) {
    const p = params && typeof params === 'object' ? params : {};
    const cases = normalizeCases(p.cases);
    const knownEngines = engines && typeof engines.listEngines === 'function'
      ? (() => { try { return (engines.listEngines() || []).map(idOf).filter((id) => typeof id === 'string'); } catch (_) { return []; } })()
      : [];
    const defaultEngines = knownEngines.length
      ? knownEngines.slice(0, 3)
      : ['wikipedia', 'searxng', 'github'];
    const engineIds = normalizeIds(p.engines, defaultEngines);
    const knownStrategies = strategies && typeof strategies.listStrategies === 'function'
      ? (() => { try { return (strategies.listStrategies() || []).map(idOf).filter((id) => typeof id === 'string'); } catch (_) { return []; } })()
      : [];
    const defaultStrategies = knownStrategies.length ? knownStrategies : contracts.STRATEGIES.slice();
    const strategyIds = normalizeIds(p.strategies, defaultStrategies);
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY,
      positiveInt(p.concurrency, DEFAULT_CONCURRENCY)));
    const resolver = makeStrategyResolver(strategies);

    const tasks = [];
    for (const testCase of cases) {
      for (const strategyId of strategyIds) tasks.push({ testCase, strategyId });
    }
    const records = await contracts.mapLimit(tasks, concurrency, async ({ testCase, strategyId }) =>
      executeRecord(testCase, strategyId, engineIds, resolver, log));

    const summary = summarize(records);
    const suite = {
      id: contracts.makeId('eval'),
      createdAt: new Date().toISOString(),
      basis: BASIS,
      scientificBenchmark: false,
      disclaimer: DISCLAIMER,
      config: {
        cases,
        engines: engineIds,
        strategies: strategyIds,
        concurrency
      },
      summary,
      records
    };
    suites = [suite, ...suites].slice(0, MAX_SUITES);
    persist();
    return { suiteId: suite.id, summary, suite };
  });

  const getSuite = guard(function getSuiteImpl(id) {
    return findSuite(id);
  });

  const listSuites = guard(function listSuitesImpl() {
    return suites.map((suite) => ({
      id: suite.id,
      createdAt: suite.createdAt,
      basis: suite.basis || BASIS,
      scientificBenchmark: false,
      caseCount: suite.config && Array.isArray(suite.config.cases) ? suite.config.cases.length : 0,
      strategyCount: suite.config && Array.isArray(suite.config.strategies) ? suite.config.strategies.length : 0,
      summary: suite.summary
    }));
  });

  const compare = guard(function compareImpl(params) {
    const p = params && typeof params === 'object' ? params : {};
    const first = findSuite(p.a);
    const second = findSuite(p.b);
    const metrics = {};
    for (const key of METRIC_KEYS) {
      const firstSummary = first.summary && first.summary.metrics ? first.summary.metrics[key] : null;
      const secondSummary = second.summary && second.summary.metrics ? second.summary.metrics[key] : null;
      const a = firstSummary && Number.isFinite(firstSummary.mean) ? firstSummary.mean : 0;
      const b = secondSummary && Number.isFinite(secondSummary.mean) ? secondSummary.mean : 0;
      metrics[key] = { a, b, delta: round(b - a) };
    }
    return {
      a: first.id,
      b: second.id,
      basis: BASIS,
      scientificBenchmark: false,
      disclaimer: DISCLAIMER,
      metrics,
      expectationPassRateDelta: round(
        (second.summary && second.summary.expectationPassRate || 0) -
        (first.summary && first.summary.expectationPassRate || 0)
      )
    };
  });

  const exportJson = guard(function exportJsonImpl(id) {
    const suite = findSuite(id);
    return JSON.stringify({
      basis: BASIS,
      scientificBenchmark: false,
      disclaimer: DISCLAIMER,
      exportedAt: new Date().toISOString(),
      suite
    }, null, 2);
  });

  return { runSuite, getSuite, listSuites, compare, exportJson };
}

module.exports = { createEvals, BASIS, DISCLAIMER, COLLECTION, MAX_SUITES };
