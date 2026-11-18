/**
 * Latency bookkeeping shared by the thumbnail engine and its scheduler.
 *
 * A ring buffer per metric: enough samples for an honest P50/P95/P99 without
 * letting a long session grow without bound. Nothing here does I/O or holds a
 * timer, so the cost of recording a sample is a subtraction and an array slot.
 */

const RING_SIZE = 512;

function percentiles(samples) {
  const clean = samples.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (clean.length === 0) return { n: 0, p50: null, p95: null, p99: null, mean: null, max: null };
  const at = (p) => {
    const rank = Math.ceil((p / 100) * clean.length) - 1;
    return clean[Math.min(clean.length - 1, Math.max(0, rank))];
  };
  const sum = clean.reduce((a, b) => a + b, 0);
  return {
    n: clean.length,
    p50: round(at(50)),
    p95: round(at(95)),
    p99: round(at(99)),
    mean: round(sum / clean.length),
    max: round(clean[clean.length - 1])
  };
}

function round(n) {
  return Math.round(n * 100) / 100;
}

class LatencyRecorder {
  constructor({ size = RING_SIZE } = {}) {
    this.size = size;
    this.buckets = new Map();
  }

  record(name, ms) {
    if (!Number.isFinite(ms)) return;
    let bucket = this.buckets.get(name);
    if (!bucket) {
      bucket = { values: new Array(this.size), index: 0, count: 0 };
      this.buckets.set(name, bucket);
    }
    bucket.values[bucket.index] = ms;
    bucket.index = (bucket.index + 1) % this.size;
    bucket.count++;
  }

  samples(name) {
    const bucket = this.buckets.get(name);
    if (!bucket) return [];
    if (bucket.count < this.size) return bucket.values.slice(0, bucket.count);
    return bucket.values.slice();
  }

  summary(name) {
    return percentiles(this.samples(name));
  }

  summaryAll() {
    const out = {};
    for (const name of this.buckets.keys()) out[name] = this.summary(name);
    return out;
  }

  reset() {
    this.buckets.clear();
  }
}

/** Time a promise and record its duration. */
async function timed(recorder, name, fn) {
  const t0 = process.hrtime.bigint();
  try {
    return await fn();
  } finally {
    recorder.record(name, Number(process.hrtime.bigint() - t0) / 1e6);
  }
}

module.exports = { LatencyRecorder, percentiles, timed };
