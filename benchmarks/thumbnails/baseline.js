/**
 * Baseline benchmark: the thumbnail pipeline as it shipped before this task.
 *
 * Everything here calls the pre-existing public surface
 * (`createThumbnailManager`, `renderThumbnailForLocalFile`) so the numbers are
 * the behaviour a user actually had, not a re-implementation of it.
 *
 * Run: npm run bench:thumbs:baseline
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildFixtures } = require('./fixtures');
const { measure, simulateLibraryPaint, dirBytes, writeJson, percentiles } = require('./lib');
const { createStore } = require('../../main/store');
const legacy = require('./legacy-pipeline');

const RESULTS = path.join(__dirname, 'results', 'baseline.json');
const COPY_BOOKS = 60;

function tmpRoot(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `flipbook-bench-${label}-`));
}

async function main() {
  const fixtures = await buildFixtures({ quiet: true });
  const fixtureList = ['small', 'standard', 'large', 'imageHeavy', 'landscape', 'tall'];

  const root = tmpRoot('baseline');
  const userData = path.join(root, 'userData');
  const booksDir = path.join(userData, 'books');
  fs.mkdirSync(booksDir, { recursive: true });
  const store = createStore(path.join(userData, 'flipbook.db'));
  const manager = legacy.createThumbnailManager({ userData, booksDir, store });

  const report = {
    label: 'baseline',
    capturedAt: new Date().toISOString(),
    node: process.versions.electron ? `electron-node ${process.versions.node}` : process.versions.node,
    platform: `${process.platform}-${process.arch}`,
    cold: {},
    warmDisk: {},
    payload: {},
    libraryPaint: {},
    layoutSwitch: {},
    failures: {}
  };

  // ---- cold render: no cache anywhere, first time a file is ever seen ------
  for (const name of fixtureList) {
    try {
      const res = await measure(() => legacy.renderThumbnailForLocalFile(fixtures[name]), { reps: 5, warmup: 1 });
      report.cold[name] = res.stats;
      report.payload[name] = { bytes: (await legacy.renderThumbnailForLocalFile(fixtures[name])).pngBuf.length, container: 'png' };
    } catch (err) {
      // A document the shipped pipeline cannot render at all. Recorded, not
      // hidden: this is one of the defects the new engine has to fix.
      report.cold[name] = { error: err.message };
      report.payload[name] = { bytes: null, container: 'png' };
    }
  }

  // ---- warm: cache hit through the shipped getThumbnailForBook path --------
  for (const name of fixtureList) {
    if (report.cold[name].error) {
      report.warmDisk[name] = { error: report.cold[name].error };
      continue;
    }
    const bookId = store.addBook({
      title: `bench-${name}`,
      path: fixtures[name],
      pageCount: null,
      sizeBytes: fs.statSync(fixtures[name]).size
    });
    await manager.getThumbnailForBook(bookId); // prime the disk cache
    const res = await measure(() => manager.getThumbnailForBook(bookId), { reps: 8, warmup: 1 });
    report.warmDisk[name] = res.stats;
  }

  // ---- failures: what a corrupt / encrypted / non-PDF file does today ------
  for (const [name, label] of [['corrupted', 'corrupted'], ['encrypted', 'encrypted'], ['junk', 'not-a-pdf']]) {
    const started = Date.now();
    let outcome = 'resolved';
    let detail = null;
    try {
      const r = await legacy.renderThumbnailForLocalFile(fixtures[name]);
      detail = `bytes=${r.pngBuf.length}`;
      if (!r.pngBuf || r.pngBuf.length === 0) outcome = 'empty';
    } catch (err) {
      outcome = 'threw';
      detail = err.message;
    }
    report.failures[label] = { outcome, detail, ms: Date.now() - started };
  }

  // ---- library paint: 60 books, no covers yet, one grid render -------------
  const copyDir = path.join(root, 'library');
  fs.mkdirSync(copyDir, { recursive: true });
  const ids = [];
  for (let i = 0; i < COPY_BOOKS; i++) {
    const dest = path.join(copyDir, `book-${i}.pdf`);
    fs.copyFileSync(i % 3 === 0 ? fixtures.standard : fixtures.small, dest);
    const bookId = store.addBook({
      title: `library-book-${i}`,
      path: dest,
      pageCount: null,
      sizeBytes: fs.statSync(dest).size
    });
    ids.push(bookId);
  }

  report.libraryPaint = await simulateLibraryPaint({
    ids,
    visible: 12,
    request: (id) => manager.getThumbnailForBook(id)
  });

  // A second paint with every cover on disk: this is the cost of a warm app
  // launch, where nothing needs rendering but every cover is read from disk.
  report.libraryPaint.warm = await simulateLibraryPaint({
    ids,
    visible: 12,
    request: (id) => manager.getThumbnailForBook(id)
  });

  // ---- layout switch: re-decode every cover, as a grid -> list switch does -
  const canvas = require('canvas');
  const decodeSamples = [];
  for (const id of ids) {
    const book = store.getBook(id);
    if (!book.cover_path || !fs.existsSync(book.cover_path)) continue;
    const buf = fs.readFileSync(book.cover_path);
    const t0 = process.hrtime.bigint();
    await canvas.loadImage(buf);
    decodeSamples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  report.layoutSwitch = {
    covers: decodeSamples.length,
    decode: percentiles(decodeSamples),
    totalMs: decodeSamples.reduce((a, b) => a + b, 0)
  };

  report.payload.cacheDirBytes = dirBytes(booksDir);
  report.payload.cacheDirBytesThumbnails = dirBytes(path.join(userData, 'thumbnails'));

  writeJson(RESULTS, report);
  process.stdout.write(`baseline written to ${RESULTS}\n`);
  process.stdout.write(JSON.stringify({
    cold: Object.fromEntries(Object.entries(report.cold).map(([k, v]) => [k, v.p50])),
    warmDisk: Object.fromEntries(Object.entries(report.warmDisk).map(([k, v]) => [k, v.p50])),
    libraryPaint: report.libraryPaint,
    layoutSwitch: report.layoutSwitch
  }, null, 2) + '\n');

  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (_) {}
}

main().catch((err) => {
  process.stderr.write(`baseline failed: ${err.stack || err.message}\n`);
  process.exit(1);
});
