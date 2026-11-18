/* ============================================================================
   Shared benchmark harness.

   Everything here is dependency-free and deterministic so a run on the same
   machine can be compared with another run. No measurement in the reports is
   invented: every number comes from a call this file timed.
   ========================================================================== */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Sorted-copy percentile (nearest-rank). Returns null for an empty sample. */
function percentile(samples, p) {
  if (!samples || samples.length === 0) return null;
  const sorted = samples.slice().sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[idx];
}

function stats(samples) {
  if (!samples || samples.length === 0) {
    return { n: 0, min: null, p50: null, p95: null, p99: null, max: null, mean: null, total: 0 };
  }
  const sum = samples.reduce((a, b) => a + b, 0);
  return {
    n: samples.length,
    min: Math.min(...samples),
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    p99: percentile(samples, 99),
    max: Math.max(...samples),
    mean: sum / samples.length,
    total: sum
  };
}

/** Round every numeric field to 3 decimals so reports stay readable. */
function round(value) {
  if (value == null || Number.isNaN(value)) return value;
  return Math.round(value * 1000) / 1000;
}

function roundStats(s) {
  const out = {};
  for (const [k, v] of Object.entries(s)) out[k] = typeof v === 'number' ? round(v) : v;
  return out;
}

/** Time a synchronous fn `iterations` times and return per-iteration ms. */
function timeSync(fn, { iterations = 10, warmup = 2 } = {}) {
  for (let i = 0; i < warmup; i += 1) fn();
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = process.hrtime.bigint();
    fn();
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  return samples;
}

/** Time an async fn `iterations` times and return per-iteration ms. */
async function timeAsync(fn, { iterations = 10, warmup = 2 } = {}) {
  for (let i = 0; i < warmup; i += 1) await fn();
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = process.hrtime.bigint();
    await fn();
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  return samples;
}

function tempDir(prefix = 'flipbook-bench-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rssMb() {
  return Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
}

function heapMb() {
  return Math.round((process.memoryUsage().heapUsed / (1024 * 1024)) * 10) / 10;
}

/**
 * Build a deterministic synthetic library.
 *
 * The rows are deliberately padded with realistic text so the payload size of
 * a query result matches a real library rather than a table of empty strings.
 */
const SUBJECTS = ['Fiction', 'History', 'Science', 'Design', 'Engineering', 'Poetry', 'Law', 'Medicine'];
const WORDS = ['atlas', 'river', 'signal', 'garden', 'machine', 'harbour', 'orbit', 'ledger', 'field', 'archive'];

function seedLibrary(store, count) {
  const insertMany = () => {
    for (let i = 0; i < count; i += 1) {
      const subject = SUBJECTS[i % SUBJECTS.length];
      const word = WORDS[i % WORDS.length];
      const book = store.addBook({
        title: `The ${word} of ${subject} Volume ${i}`,
        author: `Author ${i % 97}`,
        path: `/library/${subject.toLowerCase()}/${word}-${i}.pdf`,
        pageCount: 100 + (i % 300),
        sizeBytes: 1024 * (500 + (i % 4000)),
        format: 'pdf',
        subject,
        category: subject,
        subcategory: i % 3 === 0 ? 'Collected' : null
      });
      if (i % 7 === 0) store.toggleFavorite(book);
      if (i % 5 === 0) store.saveProgress(book, 10 + (i % 50));
      if (i % 11 === 0) store.addBookmark(book, 5, 'Chapter one');
      if (i % 13 === 0) store.setBookTags(book, ['read-later', subject.toLowerCase()]);
    }
  };
  insertMany();
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  return file;
}

function formatTable(rows, headers) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length)));
  const line = (cells) => cells.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ');
  const out = [line(headers), widths.map((w) => '-'.repeat(w)).join('  ')];
  for (const r of rows) out.push(line(r));
  return out.join('\n');
}

module.exports = {
  percentile,
  stats,
  round,
  roundStats,
  timeSync,
  timeAsync,
  tempDir,
  rssMb,
  heapMb,
  seedLibrary,
  writeJson,
  formatTable
};
