'use strict';

// Dependency-free counters, gauges and bounded histograms for FDE telemetry.
// Only finite numbers are retained; no strings or Error objects are stored.

const MAX_SAMPLES = 1000;

// Canonical end-to-end counter names required by the unified discovery layer.
// Kept additive: the existing per-status / per-source counters are unchanged.
const COUNTER_NAMES = Object.freeze({
  searches: 'searches',
  cancellations: 'cancellations',
  sourceSuccess: 'source_success',
  sourceFailure: 'source_failure',
  resultsReturned: 'results_returned',
  rankingMs: 'ranking_ms',
  graphNodes: 'graph_nodes',
  importSuccess: 'import_success',
  importFailure: 'import_failure',
});

function finite(value) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function sourceName(source) {
  return String(source == null ? 'unknown' : source)
    .replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64) || 'unknown';
}

function createHistogram(maxSamples) {
  const cap = Math.max(1, Math.min(10000, Number(maxSamples) || MAX_SAMPLES));
  return { count: 0, sum: 0, min: null, max: null, samples: [], cap };
}

function createMetrics(options) {
  const opts = options || {};
  const counters = Object.create(null);
  const gauges = Object.create(null);
  const histograms = Object.create(null);

  function nameOf(name) {
    return String(name == null ? 'unknown' : name).slice(0, 128);
  }

  function hist(name) {
    const key = nameOf(name);
    if (!histograms[key]) histograms[key] = createHistogram(opts.maxSamples);
    return histograms[key];
  }

  function inc(name, amount) {
    const n = Number(amount);
    const delta = Number.isFinite(n) ? n : 1;
    const key = nameOf(name);
    counters[key] = (counters[key] || 0) + delta;
    return counters[key];
  }

  function dec(name, amount) {
    return inc(name, -Math.abs(Number(amount) || 1));
  }

  function set(name, value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    gauges[nameOf(name)] = n;
    return n;
  }

  function observe(name, value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    const h = hist(name);
    h.count++;
    h.sum += n;
    h.min = h.min === null ? n : Math.min(h.min, n);
    h.max = h.max === null ? n : Math.max(h.max, n);
    h.samples.push(n);
    if (h.samples.length > h.cap) h.samples.shift();
    return n;
  }

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    if (sorted.length === 1) return round(sorted[0]);
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return round(sorted[lo]);
    return round(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
  }

  function round(n) {
    return Math.round(n * 10000) / 10000;
  }

  function histogramSnapshot(h) {
    const sorted = h.samples.slice().sort((a, b) => a - b);
    return {
      count: h.count,
      sum: round(h.sum),
      min: h.min === null ? null : round(h.min),
      max: h.max === null ? null : round(h.max),
      avg: h.count ? round(h.sum / h.count) : null,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      p99: percentile(sorted, 0.99),
    };
  }

  function rate(numerator, denominator) {
    if (!denominator) return null; // null means "no data", not 0
    return round(numerator / denominator);
  }

  function counter(name) {
    return counters[nameOf(name)] || 0;
  }

  function snapshot() {
    const out = {
      generatedAt: new Date().toISOString(),
      counters: {},
      gauges: {},
      histograms: {},
      sources: {},
      derived: {},
    };
    for (const key of Object.keys(counters)) out.counters[key] = round(counters[key]);
    for (const key of Object.keys(gauges)) out.gauges[key] = round(gauges[key]);
    for (const key of Object.keys(histograms)) out.histograms[key] = histogramSnapshot(histograms[key]);

    const sourceNames = new Set();
    for (const key of Object.keys(counters)) {
      const m = /^source\.([^.]+)\.total$/.exec(key);
      if (m) sourceNames.add(m[1]);
    }
    for (const key of Object.keys(histograms)) {
      const m = /^source\.latency\.([^.]+)$/.exec(key);
      if (m) sourceNames.add(m[1]);
    }
    for (const source of sourceNames) {
      const latency = out.histograms['source.latency.' + source] || null;
      out.sources[source] = {
        attempts: counter('source.' + source + '.total'),
        ok: counter('source.' + source + '.ok'),
        successRate: rate(counter('source.' + source + '.ok'), counter('source.' + source + '.total')),
        latency: latency ? { count: latency.count, avg: latency.avg, p50: latency.p50, p95: latency.p95, p99: latency.p99 } : null,
      };
    }

    const legOk = counter('leg.ok');
    const legFailed = counter('leg.failed');
    const cacheHit = counter('cache.hit');
    const cacheMiss = counter('cache.miss');
    const dedupeRemoved = counter('dedupe.removed');
    const rankCount = counter('rank.count');
    const importOk = counter('import.ok');
    const importFailed = counter('import.failed');
    out.derived = {
      searchStarted: counter('search.started'),
      searchCompleted: counter('search.completed'),
      legTotal: counter('leg.total'),
      legOk,
      legFailed,
      legSuccessRate: rate(legOk, legOk + legFailed),
      sourceLatency: out.histograms['source.latency'] || null,
      rankingTime: out.histograms['ranking.duration'] || null,
      rankCount,
      cacheHits: cacheHit,
      cacheMisses: cacheMiss,
      cacheHitRate: rate(cacheHit, cacheHit + cacheMiss),
      graphNodes: out.histograms['graph.nodes'] || null,
      graphEdges: out.histograms['graph.edges'] || null,
      dedupeRemoved,
      dedupeRatio: out.histograms['dedupe.ratio'] || null,
      importTotal: counter('import.total'),
      importSuccessRate: rate(importOk, importOk + importFailed),
      sinkErrors: counter('telemetry.sink.error'),
    };
    return out;
  }

  function reset() {
    for (const key of Object.keys(counters)) delete counters[key];
    for (const key of Object.keys(gauges)) delete gauges[key];
    for (const key of Object.keys(histograms)) delete histograms[key];
  }

  return { inc, dec, set, observe, counter, snapshot, reset };
}

module.exports = { createMetrics };
