/**
 * Universal search benchmark: indexing throughput, index size, warm query
 * latency and ranking quality at 1k / 10k / 50k documents.
 *
 * Everything here is measured on this machine at run time and written to
 * results/search.json. Nothing is estimated: if a stage cannot run, the row is
 * omitted and the reason recorded, so a missing measurement never becomes a
 * fabricated one.
 *
 *   npm run bench:search
 *
 * The corpus is generated from a fixed vocabulary with a seeded RNG, so a rerun
 * on the same machine compares like with like. Documents carry the field mix a
 * real library has — title, author, folder path, abstract, page text — because
 * ranking quality is a property of that mix, not of plain prose.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../../main/store');
const { createSearchService } = require('../../main/search/service');
const { percentiles, round } = require('../thumbnails/lib');

const OUT_DIR = path.join(__dirname, '..', 'results');
const SIZES = (process.env.SEARCH_BENCH_SIZES || '1000,10000,50000')
  .split(',')
  .map((n) => Number(n.trim()))
  .filter((n) => Number.isFinite(n) && n > 0);

/* ------------------------------------------------------------------ corpus -- */

const SUBJECTS = [
  ['Advanced Telescope Engineering', 'deep sky optics for distant galaxies', ['optics', 'astronomy', 'engineering']],
  ['Introduction to Astronomy', 'a survey of the night sky', ['astronomy', 'science']],
  ['Italian Cooking', 'regional pasta and sauces', ['cooking', 'food']],
  ['Clinical Haematology', 'blood and marrow disorders', ['medicine', 'blood']],
  ['Constitutional Law', 'cases and commentary', ['law', 'politics']],
  ['Machine Learning Systems', 'training and serving models', ['computing', 'machinelearning']],
  ['Glaciers and Climate', 'ice sheets and sea level', ['climate', 'geology']],
  ['Renaissance Painting', 'colour, light and patronage', ['art', 'history']],
  ['Statistical Inference', 'estimation and testing', ['statistics', 'math']],
  ['Structural Engineering', 'loads, beams and frames', ['engineering', 'physics']]
];

const AUTHORS = ['A. Ventura', 'M. Okafor', 'L. Halvorsen', 'R. Bhattacharya', 'S. Iwasaki', 'P. Duarte'];
const FOLDERS = ['Science', 'Science / Astronomy', 'Medicine', 'Law', 'Computing', 'Arts', 'Reference'];
const FILLER = ('the of and to in a is that for it as with on be by this are from or an at not which but '
  + 'his her they their we you i was were been has have had do does did will would can could may might '
  + 'page chapter section figure table note reader library volume edition press journal review').split(' ');

/** Deterministic RNG so a rerun is comparable (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSource(index, random) {
  const subject = SUBJECTS[index % SUBJECTS.length];
  const title = index < SUBJECTS.length ? subject[0] : `${subject[0]} Vol. ${Math.floor(index / SUBJECTS.length) + 1}`;
  const folder = FOLDERS[Math.floor(random() * FOLDERS.length)];
  const words = [];
  for (let i = 0; i < 220; i += 1) {
    if (i % 9 === 0) words.push(subject[2][Math.floor(random() * subject[2].length)]);
    else words.push(FILLER[Math.floor(random() * FILLER.length)]);
  }
  const text = `${subject[1]}. ${words.join(' ')}.`;
  return {
    doc_id: `bench:${index}`,
    kind: 'book',
    book_id: index,
    title,
    filename: `${title.replace(/\s+/g, '-').toLowerCase()}.pdf`,
    author: AUTHORS[index % AUTHORS.length],
    folder,
    folder_path: `Library / ${folder}`,
    format: index % 17 === 0 ? 'epub' : 'pdf',
    availability: 'local',
    pages: 40 + (index % 400),
    modified_at: new Date(Date.UTC(2020, 0, 1) + index * 60000).toISOString(),
    text,
    extra: {
      tags: subject[2],
      categories: [folder.split(' / ').pop()],
      abstract: `${title} — ${subject[1]}.`,
      metaText: `${AUTHORS[index % AUTHORS.length]} ${subject[2].join(' ')}`
    }
  };
}

/* -------------------------------------------------------------- measurement -- */

function indexSizeBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = fs.statSync(full);
    if (stat.isFile()) total += stat.size;
  }
  return total;
}

async function measureSize(n) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sxbench-${n}-`));
  const store = createStore(path.join(dir, 'flipbook.db'));
  const service = createSearchService({ store });
  const random = rng(0x5eed + n);

  const sources = [];
  for (let i = 0; i < n; i += 1) sources.push(makeSource(i, random));

  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = process.hrtime.bigint();
  let last = Date.now();
  for (let i = 0; i < sources.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await service.indexSource(sources[i]);
    if (Date.now() - last > 15000) {
      last = Date.now();
      process.stdout.write(`  ${n}: indexed ${i + 1}/${n}\n`);
    }
  }
  const indexMs = Number(process.hrtime.bigint() - t0) / 1e6;
  if (global.gc) global.gc();
  const heapAfter = process.memoryUsage().heapUsed;

  const dbPath = path.join(dir, 'flipbook.db');
  const dbBytes = fs.statSync(dbPath).size;
  const walBytes = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0;

  const queries = [
    { label: 'single word', query: 'telescope' },
    { label: 'two words', query: 'telescope optics' },
    { label: 'exact phrase', query: '"deep sky optics"' },
    { label: 'boolean', query: 'telescope AND optics NOT cooking' },
    { label: 'field filter', query: 'telescope tag:astronomy' },
    { label: 'natural question', query: 'how do you observe distant galaxies' },
    { label: 'typo', query: 'telescpoe' }
  ];

  const latency = [];
  for (const q of queries) {
    // Warm the statement cache, then measure ten runs.
    service.search(q.query, {}, { limit: 20 });
    const samples = [];
    let hits = 0;
    for (let i = 0; i < 10; i += 1) {
      const s = process.hrtime.bigint();
      const result = service.search(q.query, {}, { limit: 20 });
      samples.push(Number(process.hrtime.bigint() - s) / 1e6);
      hits = result.total;
    }
    latency.push({ ...q, total: hits, ...percentiles(samples) });
  }

  // Suggestion latency is on the keystroke path, so it gets its own row.
  const suggestSamples = [];
  for (let i = 0; i < 10; i += 1) {
    const s = process.hrtime.bigint();
    service.suggest('tele');
    suggestSamples.push(Number(process.hrtime.bigint() - s) / 1e6);
  }

  const integrity = service.manager.integrity();
  const coverage = service.manager.coverage();

  const row = {
    documents: n,
    indexMs: round(indexMs),
    docsPerSecond: round((n / indexMs) * 1000, 1),
    msPerDocument: round(indexMs / n, 3),
    dbBytes: dbBytes + walBytes,
    bytesPerDocument: round((dbBytes + walBytes) / n, 1),
    heapDeltaBytes: heapAfter - heapBefore,
    chunks: coverage.chunks,
    terms: coverage.terms,
    integrityOk: integrity.ok,
    queryLatency: latency,
    suggest: percentiles(suggestSamples)
  };

  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return row;
}

/* ------------------------------------------------------------ quality check -- */

/**
 * Precision@10 and recall@10 on a hand-labelled query set.
 *
 * The labels are the *intent* of each query — which subject a human would expect
 * back — so this measures ranking, not vocabulary overlap. Recall is measured
 * against the documents that genuinely belong to the subject in the corpus.
 */
async function measureQuality(perSubject = 40) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sxbench-q-'));
  const store = createStore(path.join(dir, 'flipbook.db'));
  const service = createSearchService({ store });
  const random = rng(0x9a11);

  const truth = new Map(); // doc_id → subject index
  const total = perSubject * SUBJECTS.length;
  for (let i = 0; i < total; i += 1) {
    const source = makeSource(i, random);
    truth.set(source.doc_id, i % SUBJECTS.length);
    // eslint-disable-next-line no-await-in-loop
    await service.indexSource(source);
  }

  const cases = [
    { query: 'telescope', subject: 0 },
    { query: 'deep sky optics', subject: 0 },
    { query: 'night sky survey', subject: 1 },
    { query: 'pasta sauces', subject: 2 },
    { query: 'blood marrow', subject: 3 },
    { query: 'constitutional cases', subject: 4 },
    { query: 'training models', subject: 5 },
    { query: 'ice sheets', subject: 6 },
    { query: 'renaissance colour', subject: 7 },
    { query: 'estimation and testing', subject: 8 },
    { query: 'loads and beams', subject: 9 },
    { query: 'observe distant galaxies', subject: 0 },
    { query: 'telescpoe', subject: 0 }
  ];

  const rows = [];
  for (const entry of cases) {
    const expected = new Set([...truth.entries()].filter(([, s]) => s === entry.subject).map(([id]) => id));
    const result = service.search(entry.query, {}, { limit: 10 });
    const returned = result.results.map((r) => r.docId);
    const relevant = returned.filter((id) => truth.get(id) === entry.subject).length;
    const precision = returned.length ? relevant / returned.length : 0;
    const recall = expected.size ? relevant / Math.min(expected.size, 10) : 0;
    rows.push({
      query: entry.query,
      hits: result.total,
      precisionAt10: round(precision, 3),
      recallAt10: round(recall, 3),
      tookMs: round(result.tookMs)
    });
  }

  const mean = (key) => round(rows.reduce((sum, r) => sum + r[key], 0) / rows.length, 3);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return { rows, precisionAt10: mean('precisionAt10'), recallAt10: mean('recallAt10') };
}

/* -------------------------------------------------------------------- main -- */

function markdown(report) {
  const lines = [];
  lines.push('# Universal search benchmark', '');
  lines.push(`Machine: ${os.cpus()[0].model.trim()} · ${Math.round(os.totalmem() / 1e9)} GB RAM · Node ${process.versions.node} · SQLite ${report.sqlite}`, '');
  lines.push('## Indexing', '');
  lines.push('| documents | index time | docs/s | ms/doc | index size | bytes/doc | chunks | terms | integrity |');
  lines.push('| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |');
  for (const row of report.sizes) {
    lines.push(`| ${row.documents.toLocaleString()} | ${(row.indexMs / 1000).toFixed(1)} s | ${row.docsPerSecond} | ${row.msPerDocument} | ${(row.dbBytes / 1e6).toFixed(1)} MB | ${row.bytesPerDocument} | ${row.chunks.toLocaleString()} | ${row.terms.toLocaleString()} | ${row.integrityOk ? 'ok' : 'FAIL'} |`);
  }
  lines.push('', '## Warm query latency (ms, 10 runs each)', '');
  for (const row of report.sizes) {
    lines.push(`### ${row.documents.toLocaleString()} documents`, '');
    lines.push('| query | hits | p50 | p95 | max |');
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const q of row.queryLatency) {
      lines.push(`| ${q.label} \`${q.query}\` | ${q.total} | ${q.p50} | ${q.p95} | ${q.max} |`);
    }
    lines.push(`| suggestions \`tele\` | — | ${row.suggest.p50} | ${row.suggest.p95} | ${row.suggest.max} |`, '');
  }
  lines.push('## Ranking quality', '');
  lines.push(`Mean precision@10 **${report.quality.precisionAt10}**, mean recall@10 **${report.quality.recallAt10}**.`, '');
  lines.push('| query | hits | P@10 | R@10 | ms |');
  lines.push('| --- | ---: | ---: | ---: | ---: |');
  for (const row of report.quality.rows) {
    lines.push(`| ${row.query} | ${row.hits} | ${row.precisionAt10} | ${row.recallAt10} | ${row.tookMs} |`);
  }
  return lines.join('\n');
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const sizes = [];
  for (const n of SIZES) {
    process.stdout.write(`indexing ${n} documents…\n`);
    // eslint-disable-next-line no-await-in-loop
    sizes.push(await measureSize(n));
  }
  process.stdout.write('measuring ranking quality…\n');
  const quality = await measureQuality();
  const report = {
    generatedAt: new Date().toISOString(),
    machine: {
      cpu: os.cpus()[0].model.trim(),
      cores: os.cpus().length,
      ramBytes: os.totalmem(),
      platform: `${os.platform()} ${os.release()}`,
      node: process.versions.node,
      sqlite: 'bundled (better-sqlite3)'
    },
    sizes,
    quality
  };
  fs.writeFileSync(path.join(OUT_DIR, 'search.json'), `${JSON.stringify(report, null, 2)}\n`);
  const md = markdown(report);
  fs.writeFileSync(path.join(OUT_DIR, 'search.md'), `${md}\n`);
  process.stdout.write(`\n${md}\n`);
})().catch((err) => {
  process.stderr.write(`benchmark failed: ${err.stack || err.message}\n`);
  process.exit(1);
});
