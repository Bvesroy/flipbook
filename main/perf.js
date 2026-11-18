/* ============================================================================
   Performance instrumentation.

   One registry for every timing the main process wants to know about. It is
   deliberately cheap: a bounded ring buffer per metric and a mark/measure pair
   that costs two `process.hrtime.bigint()` calls. Nothing is written to disk
   unless someone asks for a snapshot.

   Percentiles are computed on demand from the ring buffer, using the
   nearest-rank method, so p50/p95/p99 mean what they say. When a metric has
   fewer than three samples p95 and p99 are reported as `null` rather than
   invented: a p99 over four samples is a lie and the reports say so.
   ========================================================================== */

const RING_CAPACITY = 2048;
const MIN_SAMPLES_FOR_P99 = 100;
const MIN_SAMPLES_FOR_P95 = 20;

class MetricRing {
  constructor(capacity = RING_CAPACITY) {
    this.capacity = capacity;
    this.samples = [];
    this.head = 0;
    this.count = 0;
    this.total = 0;
    this.max = 0;
    this.min = Infinity;
  }

  push(value) {
    if (!Number.isFinite(value)) return;
    this.total += value;
    this.count += 1;
    if (value > this.max) this.max = value;
    if (value < this.min) this.min = value;
    if (this.samples.length < this.capacity) {
      this.samples.push(value);
    } else {
      this.samples[this.head] = value;
      this.head = (this.head + 1) % this.capacity;
    }
  }

  /** Sorted copy, ascending. Only called when a snapshot is requested. */
  sorted() {
    return this.samples.slice().sort((a, b) => a - b);
  }

  reset() {
    this.samples = [];
    this.head = 0;
    this.count = 0;
    this.total = 0;
    this.max = 0;
    this.min = Infinity;
  }
}

function nearestRank(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[idx];
}

function createMetrics({ enabled = true } = {}) {
  const metrics = new Map();
  const counters = new Map();
  const marks = new Map();
  const gauges = new Map();
  const derived = new Map();
  const startedAt = Date.now();
  // Marks are taken on the monotonic clock (hrtime), so their offsets have to be
  // measured from the same clock. Subtracting a Date.now() epoch from an hrtime
  // value produced marks of minus five hundred million milliseconds, which is
  // exactly the kind of number nobody believes but everybody ignores.
  const startedAtMono = Number(process.hrtime.bigint()) / 1e6;

  function ring(name) {
    let r = metrics.get(name);
    if (!r) {
      r = new MetricRing();
      metrics.set(name, r);
    }
    return r;
  }

  function record(name, ms) {
    if (!enabled) return;
    ring(name).push(ms);
  }

  /** Increment a counter and return the new value. */
  function count(name, by = 1) {
    const next = (counters.get(name) || 0) + by;
    counters.set(name, next);
    return next;
  }

  function gauge(name, value) {
    gauges.set(name, value);
  }

  /** Record a value that is derived, e.g. a bytes-per-item figure. */
  function setDerived(name, value) {
    derived.set(name, value);
  }

  /** Human-readable mark, kept for phase-to-phase deltas (startup, open, …). */
  function mark(name) {
    marks.set(name, Number(process.hrtime.bigint()) / 1e6);
    return marks.get(name);
  }

  /**
   * Milliseconds between two marks. Returns null when either mark is absent so
   * a missing phase never silently reads as 0 ms.
   */
  function measure(from, to, name = null) {
    const a = marks.get(from);
    const b = marks.get(to);
    if (a == null || b == null) return null;
    const ms = b - a;
    if (name) record(name, ms);
    return ms;
  }

  /**
   * Time a synchronous function and record it under `name`.
   * Errors are re-thrown after the timing is recorded.
   */
  function timeSync(name, fn) {
    const t0 = process.hrtime.bigint();
    try {
      return fn();
    } finally {
      record(name, Number(process.hrtime.bigint() - t0) / 1e6);
    }
  }

  /** Time an async function (promise) and record it under `name`. */
  async function timeAsync(name, fn) {
    const t0 = process.hrtime.bigint();
    try {
      return await fn();
    } finally {
      record(name, Number(process.hrtime.bigint() - t0) / 1e6);
    }
  }

  /**
   * Wrap an IPC handler so its main-process latency is recorded automatically.
   * Keeps the handler's own return value and error behaviour untouched.
   */
  function instrumentHandler(channel, handler) {
    const name = `ipc:${channel}`;
    const wrapped = typeof handler === 'function'
      ? async (...args) => {
          const t0 = process.hrtime.bigint();
          let ok = true;
          try {
            return await handler(...args);
          } catch (err) {
            ok = false;
            count(`ipc:${channel}:error`);
            throw err;
          } finally {
            record(name, Number(process.hrtime.bigint() - t0) / 1e6);
            count(ok ? `ipc:${channel}:ok` : `ipc:${channel}:fail`);
          }
        }
      : handler;
    return wrapped;
  }

  function snapshotMetric(r, { samples } = {}) {
    const sorted = samples || r.sorted();
    const n = r.count;
    return {
      n,
      min: n ? round3(r.min) : null,
      p50: round3(nearestRank(sorted, 50)),
      p95: n >= MIN_SAMPLES_FOR_P95 ? round3(nearestRank(sorted, 95)) : null,
      p99: n >= MIN_SAMPLES_FOR_P99 ? round3(nearestRank(sorted, 99)) : null,
      max: n ? round3(r.max) : null,
      mean: n ? round3(r.total / n) : null,
      total: round3(r.total)
    };
  }

  function round3(v) {
    if (v == null || !Number.isFinite(v)) return v;
    return Math.round(v * 1000) / 1000;
  }

  /** Full JSON-serialisable view of everything collected so far. */
  function snapshot() {
    const timings = {};
    for (const [name, r] of metrics) timings[name] = snapshotMetric(r);
    const markTimes = {};
    for (const [name, v] of marks) markTimes[name] = round3(v - startedAtMono);
    const gaugeObj = {};
    for (const [k, v] of gauges) gaugeObj[k] = v;
    const derivedObj = {};
    for (const [k, v] of derived) derivedObj[k] = v;
    return {
      uptimeMs: Date.now() - startedAt,
      timings,
      counters: Object.fromEntries(counters),
      marks: markTimes,
      gauges: gaugeObj,
      derived: derivedObj
    };
  }

  /** A few key numbers, cheap enough to send on a timer. */
  function summary() {
    const pick = [
      'library:home',
      'library:listAll',
      'library:search',
      'thumbnails:getForBook',
      'stream:readRange',
      'scheduler:wait',
      'scheduler:run'
    ];
    const out = {};
    for (const name of pick) {
      const r = metrics.get(name);
      if (r && r.count) out[name] = snapshotMetric(r);
    }
    return {
      timings: out,
      counters: Object.fromEntries(counters),
      gauges: Object.fromEntries(gauges),
      uptimeMs: Date.now() - startedAt
    };
  }

  function reset() {
    for (const r of metrics.values()) r.reset();
    counters.clear();
    gauges.clear();
    derived.clear();
  }

  return {
    enabled,
    record,
    count,
    gauge,
    setDerived,
    mark,
    measure,
    timeSync,
    timeAsync,
    instrumentHandler,
    snapshot,
    summary,
    reset,
    get counters() {
      return counters;
    }
  };
}

/** A metrics instance that does nothing, for tests and dry runs. */
function createNullMetrics() {
  return {
    enabled: false,
    record() {},
    count() {},
    gauge() {},
    setDerived() {},
    mark() { return 0; },
    measure() { return null; },
    timeSync(_name, fn) { return fn(); },
    timeAsync(_name, fn) { return fn(); },
    instrumentHandler(_channel, handler) { return handler; },
    snapshot() { return { timings: {}, counters: {}, marks: {}, gauges: {}, derived: {}, uptimeMs: 0 }; },
    summary() { return { timings: {}, counters: {}, gauges: {}, uptimeMs: 0 }; },
    reset() {},
    counters: new Map()
  };
}

module.exports = { createMetrics, createNullMetrics, MetricRing, nearestRank };
