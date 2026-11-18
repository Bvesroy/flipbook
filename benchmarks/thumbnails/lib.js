/**
 * Shared measurement helpers for the thumbnail benchmarks.
 *
 * Both `baseline.js` (the pipeline as it shipped) and `engine.js` (the
 * pipeline built in this task) call through here, so the two runs measure
 * identical things and the comparison is honest.
 */

const fs = require('node:fs');
const path = require('node:path');

function round(n, digits = 2) {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

/** Nearest-rank percentiles over raw millisecond samples. */
function percentiles(samples) {
  const clean = samples.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (clean.length === 0) return { n: 0, p50: null, p95: null, p99: null, min: null, max: null, mean: null };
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
    min: round(clean[0]),
    max: round(clean[clean.length - 1]),
    mean: round(sum / clean.length)
  };
}

async function timeIt(fn) {
  const t0 = process.hrtime.bigint();
  const value = await fn();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { ms, value };
}

/** Repeat a measurement, discarding the first run when asked, and collect ms. */
async function measure(fn, { reps = 5, warmup = 1 } = {}) {
  const samples = [];
  for (let i = 0; i < warmup; i++) await fn();
  for (let i = 0; i < reps; i++) {
    const r = await timeIt(fn);
    samples.push(r.ms);
  }
  return { samples, stats: percentiles(samples) };
}

/**
 * Model one library render: `count` cards ask for a thumbnail at the same
 * moment, exactly as the renderer does when it paints a grid. Returns the
 * wall-clock time at which the first `visible` thumbnails were ready and the
 * time the whole batch finished.
 */
async function simulateLibraryPaint({ ids, request, visible = 12 }) {
  const t0 = process.hrtime.bigint();
  const elapsed = () => Number(process.hrtime.bigint() - t0) / 1e6;
  let firstVisible = null;
  let ready = 0;
  let failed = 0;

  const jobs = ids.map((id) =>
    Promise.resolve()
      .then(() => request(id))
      .then((res) => {
        if (res && res.path) {
          ready++;
          if (res.ok === false) failed++;
          if (ready === visible && firstVisible === null) firstVisible = elapsed();
        } else {
          failed++;
        }
      })
      .catch(() => {
        failed++;
      })
  );

  await Promise.all(jobs);
  return {
    firstVisibleMs: firstVisible === null ? round(elapsed()) : round(firstVisible),
    totalMs: round(elapsed()),
    ready,
    failed
  };
}

/** Total bytes of every file a directory holds (the payload a UI must move). */
function dirBytes(dir) {
  let total = 0;
  let files = 0;
  if (!fs.existsSync(dir)) return { total: 0, files: 0 };
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    total += fs.statSync(path.join(dir, entry.name)).size;
    files++;
  }
  return { total, files };
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

function fmt(ms) {
  if (ms === null || ms === undefined) return '—';
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

/** Markdown table from a row list, used by both the report script and tests. */
function markdownTable(rows, headers) {
  const head = `| ${headers.join(' | ')} |\n|${headers.map(() => '---:').join('|')}|\n`;
  return head + rows.join('\n');
}

module.exports = { percentiles, timeIt, measure, simulateLibraryPaint, dirBytes, writeJson, fmt, markdownTable, round };
