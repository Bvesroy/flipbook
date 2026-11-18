#!/usr/bin/env node
/* ============================================================================
   Core benchmark: SQLite reads, home snapshot, search, per-book metadata.

   Run with the same runtime the app uses for tests (better-sqlite3 is built for
   the Electron ABI):

     ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       benchmarks/bench-core.js [--sizes=500,2000,10000] [--label=before]

   Two home-screen implementations are measured side by side on the same data:
     legacy  — what library:home used to do (fetch all, then slice)
     current — main/library-query.js (bounded SQL)
   Both return the same payload shape, so the comparison is like for like.
   ========================================================================== */
const fs = require('node:fs');
const path = require('node:path');
const { createStore } = require('../main/store');
const { homeSnapshot } = require('../main/library-query');
const h = require('./lib/harness');

function parseArgs(argv) {
  const out = { label: 'run', sizes: [500, 2000, 10000], out: null };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--sizes=')) {
      out.sizes = arg.slice(8).split(',').map((n) => Number(n.trim())).filter((n) => n > 0);
    } else if (arg.startsWith('--label=')) {
      out.label = arg.slice(8);
    } else if (arg.startsWith('--out=')) {
      out.out = arg.slice(6);
    }
  }
  if (!out.out) {
    out.out = path.join(__dirname, 'results', `${out.label}.json`);
  }
  return out;
}

/** The pre-optimisation home query, kept as the baseline arm of the benchmark. */
function legacyHomeSnapshot(store, opts = {}) {
  const sort = opts.sort || 'created_at';
  const order = opts.order;
  const inProgress = store.listInProgress(12);
  const recent = store.getRecent(12);
  const favorites = store.listFavorites({ sort, order });
  const added = store.listAll({ sort, order }).slice(0, 12);
  return {
    inProgress,
    recent,
    favorites: favorites.slice(0, 12),
    favoriteCount: favorites.length,
    added,
    collections: store.listFoldersWithCounts(),
    totals: store.totals()
  };
}

async function measureSize(size) {
  const dir = h.tempDir(`flipbook-bench-core-${size}-`);
  const dbPath = path.join(dir, 'library.db');

  const openStart = process.hrtime.bigint();
  const store = createStore(dbPath);
  h.seedLibrary(store, size);
  const seedMs = Number(process.hrtime.bigint() - openStart) / 1e6;

  const reopenStart = process.hrtime.bigint();
  store.close();
  const store2 = createStore(dbPath);
  const reopenMs = Number(process.hrtime.bigint() - reopenStart) / 1e6;

  const payload = { home: {}, browse: {}, search: {}, metadata: {}, memory: {} };

  // --- home screen: legacy vs current ---
  payload.home.legacy = h.roundStats(h.stats(h.timeSync(() => legacyHomeSnapshot(store2), { iterations: 12 })));
  payload.home.current = h.roundStats(h.stats(h.timeSync(() => homeSnapshot(store2), { iterations: 12 })));
  const legacyBytes = Buffer.byteLength(JSON.stringify(legacyHomeSnapshot(store2)));
  const currentBytes = Buffer.byteLength(JSON.stringify(homeSnapshot(store2)));
  payload.home.legacyPayloadBytes = legacyBytes;
  payload.home.currentPayloadBytes = currentBytes;

  // --- browse all books ---
  payload.browse.listAll = h.roundStats(h.stats(h.timeSync(() => store2.listAll({ sort: 'title' }), { iterations: 8 })));
  payload.browse.listAllBytes = Buffer.byteLength(JSON.stringify(store2.listAll({ sort: 'title' })));

  // --- search ---
  payload.search.fts = h.roundStats(h.stats(h.timeSync(() => store2.search('signal'), { iterations: 8 })));

  // --- per-book metadata (inspector opening) ---
  const ids = store2.listAll({ sort: 'created_at', limit: 200 }).map((b) => b.id);
  payload.metadata.inspector = h.roundStats(h.stats(h.timeSync(() => {
    for (const id of ids) {
      store2.getBook(id);
      store2.listBookTags(id);
      store2.getBookCategories(id);
      store2.listBookmarks(id);
    }
  }, { iterations: 6 })));

  payload.metadata.getBook = h.roundStats(h.stats(h.timeSync(() => {
    for (const id of ids) store2.getBook(id);
  }, { iterations: 6 })));

  // --- collections sidebar ---
  payload.browse.folderCounts = h.roundStats(h.stats(h.timeSync(() => store2.listFoldersWithCounts(), { iterations: 10 })));

  payload.memory.afterRun = { rssMb: h.rssMb(), heapMb: h.heapMb() };
  payload.seedMs = h.round(seedMs);
  payload.reopenMs = h.round(reopenMs);
  payload.size = size;

  store2.close();
  fs.rmSync(dir, { recursive: true, force: true });
  return payload;
}

async function main() {
  const args = parseArgs(process.argv);
  const report = {
    label: args.label,
    generatedAt: new Date().toISOString(),
    node: process.versions.node,
    electron: process.versions.electron || null,
    platform: `${process.platform} ${process.arch}`,
    sizes: {}
  };

  for (const size of args.sizes) {
    process.stderr.write(`[bench-core] size=${size} …\n`);
    report.sizes[size] = await measureSize(size);
  }

  h.writeJson(args.out, report);

  for (const size of args.sizes) {
    const r = report.sizes[size];
    const rows = [
      ['home (legacy)', r.home.legacy.p50, r.home.legacy.p95, r.home.legacy.p99, `${r.home.legacyPayloadBytes} B`],
      ['home (current)', r.home.current.p50, r.home.current.p95, r.home.current.p99, `${r.home.currentPayloadBytes} B`],
      ['listAll', r.browse.listAll.p50, r.browse.listAll.p95, r.browse.listAll.p99, `${r.browse.listAllBytes} B`],
      ['folderCounts', r.browse.folderCounts.p50, r.browse.folderCounts.p95, r.browse.folderCounts.p99, ''],
      ['search fts', r.search.fts.p50, r.search.fts.p95, r.search.fts.p99, ''],
      ['inspector x200', r.metadata.inspector.p50, r.metadata.inspector.p95, r.metadata.inspector.p99, ''],
      ['getBook x200', r.metadata.getBook.p50, r.metadata.getBook.p95, r.metadata.getBook.p99, '']
    ];
    console.log(`\n== ${size} books (seed ${r.seedMs} ms, reopen ${r.reopenMs} ms) ==`);
    console.log(h.formatTable(rows, ['query', 'p50 ms', 'p95 ms', 'p99 ms', 'payload']));
  }
  console.log(`\nwrote ${args.out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
