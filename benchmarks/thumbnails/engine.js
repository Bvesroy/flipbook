/**
 * Post-engine benchmark.
 *
 * Measures the engine against the targets the feature was specified with:
 *
 *   memory hit      < 100 ms      (target table: cached thumbnail)
 *   disk hit        < 100 ms      (survives a restart)
 *   uncached local  < 300 ms      (one render of page 1)
 *   placeholder     immediate     (a view paints before any image exists)
 *   cloud cached    instant       (revision unchanged: no network at all)
 *
 * Run with the same Electron-as-node binary the tests use:
 *
 *   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
 *     benchmarks/thumbnails/engine.js
 *
 * Writes results/engine.json and prints a markdown table; docs/benchmarks/ is
 * generated from that file by `npm run bench:thumbs:report`.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStore } = require('../../main/store');
const { createThumbnailEngine } = require('../../main/thumb/engine');
const { TIERS } = require('../../main/thumb/scheduler');
const { buildFixtures } = require('./fixtures');
const { percentiles, round, writeJson, fmt, markdownTable } = require('./lib');

const RESULTS_DIR = path.join(__dirname, 'results');
const LIBRARY_SIZE = Number(process.env.FLIPBOOK_BENCH_LIBRARY || 150);
const SCROLL_WINDOWS = Number(process.env.FLIPBOOK_BENCH_SCROLL || 24);
const SCROLL_WINDOW_SIZE = 30;

function makeWorkspace(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `flipbook-bench-${label}-`));
  const userData = path.join(root, 'userData');
  fs.mkdirSync(path.join(userData, 'books'), { recursive: true });
  return { root, userData, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** A corpus whose ordering matters: the first screen is cheap, later pages vary. */
async function buildCorpus(workspace, size) {
  const fx = await buildFixtures();
  const sources = [
    { file: fx.standard, weight: 6 },
    { file: fx.small, weight: 3 },
    { file: fx.imageHeavy, weight: 1 },
    { file: fx.large, weight: 1 }
  ];
  const store = createStore(path.join(workspace.userData, 'flipbook.db'));
  const ids = [];
  for (let i = 0; i < size; i++) {
    let pick = sources[0];
    if (i % 11 === 5) pick = sources[2];
    else if (i % 17 === 9) pick = sources[3];
    else if (i % 4 === 2) pick = sources[1];
    const dest = path.join(workspace.root, `book-${String(i).padStart(3, '0')}.pdf`);
    fs.copyFileSync(pick.file, dest);
    ids.push(store.addBook({
      title: `Book ${i}`,
      path: dest,
      sizeBytes: fs.statSync(dest).size,
      source: 'local'
    }));
  }
  return { store, ids, fx };
}

function summarise(samples, dropped = []) {
  const stats = percentiles(samples);
  return {
    n: samples.length,
    p50: round(stats.p50),
    p95: round(stats.p95),
    p99: round(stats.p99),
    min: round(stats.min),
    max: round(stats.max),
    mean: round(stats.mean),
    failures: dropped.length
  };
}

/** One request, timed end to end. */
async function timed(promise) {
  const t0 = process.hrtime.bigint();
  const value = await promise;
  return { ms: Number(process.hrtime.bigint() - t0) / 1e6, value };
}

async function benchMemoryHits(engine, ids) {
  const samples = [];
  for (const id of ids) await engine.request({ bookId: id, variant: 'grid' });
  for (const id of ids) {
    const { ms, value } = await timed(engine.request({ bookId: id, variant: 'grid' }));
    if (value.ok) samples.push(ms);
  }
  return summarise(samples);
}

async function benchDiskHits(workspace, ids, variant = 'grid') {
  const engine = createThumbnailEngine({ userData: workspace.userData, store: workspace.store });
  const samples = [];
  const failures = [];
  for (const id of ids) {
    const { ms, value } = await timed(engine.request({ bookId: id, variant }));
    if (value.ok) samples.push(ms);
    else failures.push(value.code);
  }
  const result = summarise(samples, failures);
  result.sources = engine.stats().counters;
  engine.close();
  return result;
}

async function benchColdRenders(workspace, ids) {
  // A cold engine over a corpus it has never seen: every request is a render.
  const cold = makeWorkspace('cold');
  try {
    const store = createStore(path.join(cold.userData, 'flipbook.db'));
    const coldIds = [];
    for (const id of ids) {
      const book = workspace.store.getBook(id);
      coldIds.push(store.addBook({
        title: book.title,
        path: book.path,
        sizeBytes: book.size_bytes,
        source: 'local'
      }));
    }
    const engine = createThumbnailEngine({ userData: cold.userData, store });
    const samples = [];
    const failures = [];
    const byPageCount = {};
    for (const id of coldIds) {
      const book = store.getBook(id);
      const { ms, value } = await timed(engine.request({ bookId: id, variant: 'grid' }));
      if (value.ok) {
        samples.push(ms);
        const bucket = value.pageCount >= 300 ? 'large-pdf' : value.pageCount >= 20 ? 'standard-pdf' : 'short-pdf';
        (byPageCount[bucket] = byPageCount[bucket] || []).push(ms);
      } else {
        failures.push(value.code);
      }
      void book;
    }
    const result = summarise(samples, failures);
    result.byKind = Object.fromEntries(
      Object.entries(byPageCount).map(([k, v]) => [k, summarise(v)])
    );
    engine.close();
    return result;
  } finally {
    cold.cleanup();
  }
}

async function benchViewLatency(workspace, ids, visible = 12) {
  const cold = makeWorkspace('view');
  try {
    const store = createStore(path.join(cold.userData, 'flipbook.db'));
    for (const id of ids) {
      const book = workspace.store.getBook(id);
      store.addBook({ title: book.title, path: book.path, sizeBytes: book.size_bytes, source: 'local' });
    }
    const engine = createThumbnailEngine({ userData: cold.userData, store });
    const list = store.listAll({});
    const t0 = process.hrtime.bigint();
    const elapsed = () => Number(process.hrtime.bigint() - t0) / 1e6;

    let firstThumbnail = null;
    let firstVisible = null;
    let ready = 0;
    const jobs = list.slice(0, 60).map((book, index) =>
      engine.request(
        { bookId: book.id, variant: 'grid' },
        { tier: index < visible ? TIERS.VISIBLE : TIERS.NEAR_VIEWPORT, group: 'view:1' }
      ).then((res) => {
        if (res.ok) {
          ready++;
          if (ready === 1 && firstThumbnail === null) firstThumbnail = elapsed();
          if (ready === visible && firstVisible === null) firstVisible = elapsed();
        }
      })
    );
    await Promise.all(jobs);
    const totalMs = elapsed();
    engine.close();
    return {
      visible,
      firstThumbnailMs: round(firstThumbnail === null ? totalMs : firstThumbnail),
      firstVisibleMs: round(firstVisible === null ? totalMs : firstVisible),
      totalMs: round(totalMs),
      ready
    };
  } finally {
    cold.cleanup();
  }
}

async function benchLayoutSwitch(engine, ids) {
  // Grid, then list, for documents already rendered: no re-decode, no re-render.
  const samples = [];
  for (const id of ids) await engine.request({ bookId: id, variant: 'grid' });
  for (const id of ids) {
    const { ms, value } = await timed(engine.request({ bookId: id, variant: 'list' }));
    if (value.ok) samples.push(ms);
    assertSource(value, 'memory');
  }
  return summarise(samples);
}

function assertSource(value, expected) {
  if (value && value.source !== expected) {
    throw new Error(`expected ${expected} source, got ${value.source}`);
  }
}

async function benchRapidScroll(workspace, ids) {
  // A cold corpus and a scrolling reader: every window is cancelled while its
  // work is still queued, which is exactly the case that used to thrash.
  const scrollWs = makeWorkspace('scroll');
  const store = createStore(path.join(scrollWs.userData, 'flipbook.db'));
  const coldIds = [];
  for (const id of ids) {
    const book = workspace.store.getBook(id);
    coldIds.push(store.addBook({ title: book.title, path: book.path, sizeBytes: book.size_bytes, source: 'local' }));
  }
  const engine = createThumbnailEngine({ userData: scrollWs.userData, store });

  const windowResults = [];
  const cancelled = [];
  const t0 = process.hrtime.bigint();
  const inflight = [];
  let previous = null;
  for (let w = 0; w < SCROLL_WINDOWS; w++) {
    const start = (w * 7) % Math.max(1, coldIds.length - SCROLL_WINDOW_SIZE);
    const slice = coldIds.slice(start, start + SCROLL_WINDOW_SIZE);
    const group = `scroll:${w}`;
    const jobs = engine.requestMany(
      slice.map((id, index) => ({ bookId: id, variant: 'grid', tier: index < 6 ? TIERS.VISIBLE : TIERS.NEAR_VIEWPORT })),
      { group }
    );
    inflight.push(jobs.then((results) => {
      windowResults.push(...results);
      cancelled.push(...results.filter((r) => r.code === 'cancelled'));
    }));
    // Scrolling does not wait: the window the reader has just left is abandoned
    // the moment the next one arrives, and the engine must stop paying for it.
    if (previous) engine.cancelGroup(previous);
    previous = group;
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
  await Promise.all(inflight);
  const totalMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const ok = windowResults.filter((r) => r.ok);
  const summary = {
    windows: SCROLL_WINDOWS,
    windowSize: SCROLL_WINDOW_SIZE,
    requests: windowResults.length,
    served: ok.length,
    cancelled: cancelled.length,
    totalMs: round(totalMs),
    perWindowMs: round(totalMs / SCROLL_WINDOWS),
    latency: summarise(ok.map((r) => r.ms)),
    engine: engine.stats().counters
  };
  engine.close();
  scrollWs.cleanup();
  return summary;
}

async function benchCloud(workspace, fx) {
  // The large fixture: 300 KB of xref and page tree, of which page 1 needs a
  // small fraction. A tiny document would be fetched in one chunk and prove
  // nothing about range reads.
  const source = fs.existsSync(fx.large) ? fx.large : fx.standard;
  const bytes = fs.readFileSync(source);
  const cloud = makeWorkspace('cloud');
  const fetched = { bytes: 0, ranges: 0 };
  const book = {
    id: 1,
    title: 'cloud-book.pdf',
    path: 'https://example.invalid/cloud-book.pdf',
    source: 'remote',
    provider: 'drive',
    remote_id: 'bench-1',
    remote_etag: 'etag-v1',
    size_bytes: bytes.length,
    page_count: 400
  };
  const store = {
    getBook: () => book,
    listAll: () => [book],
    updateBook: () => {},
    listBooks: () => [book]
  };
  const openRemote = async () => ({
    descriptor: { url: book.path, length: bytes.length, etag: 'etag-v1', provider: 'drive' },
    getBytes: async (start, end) => {
      fetched.ranges++;
      const chunk = bytes.subarray(start, end);
      fetched.bytes += chunk.length;
      return chunk;
    },
    close() {}
  });

  try {
    const engine = createThumbnailEngine({ userData: cloud.userData, store, openRemote });
    const cold = await timed(engine.request({ bookId: 1, variant: 'grid' }));
    const coldFetched = { ...fetched };
    const warm = await timed(engine.request({ bookId: 1, variant: 'grid' }));
    assertSource(warm.value, 'memory');
    const warmFetched = { ...fetched };
    engine.close();

    // Restart: the cloud index vouches for etag-v1, so nothing is fetched.
    const reopened = createThumbnailEngine({ userData: cloud.userData, store, openRemote });
    const afterRestart = await timed(reopened.request({ bookId: 1, variant: 'grid' }));
    const restartFetched = { ...fetched };
    reopened.close();

    return {
      coldMs: round(cold.ms),
      coldOk: Boolean(cold.value.ok),
      coldRanges: coldFetched.ranges,
      coldBytes: coldFetched.bytes,
      documentBytes: bytes.length,
      bytesRatio: round(coldFetched.bytes / Math.max(1, bytes.length)),
      warmMs: round(warm.ms),
      warmRanges: warmFetched.ranges - coldFetched.ranges,
      restartMs: round(afterRestart.ms),
      restartSource: afterRestart.value.source,
      restartRanges: restartFetched.ranges - warmFetched.ranges
    };
  } finally {
    cloud.cleanup();
    void workspace;
  }
}

async function main() {
  const startedAt = new Date();
  const workspace = makeWorkspace('corpus');
  const report = {
    generatedAt: startedAt.toISOString(),
    node: process.versions.electron ? `electron ${process.versions.electron}` : process.version,
    platform: `${process.platform} ${process.arch}`,
    librarySize: LIBRARY_SIZE,
    targets: {
      memoryHitMs: 100,
      diskHitMs: 100,
      uncachedLocalMs: 300
    }
  };

  try {
    const { store, ids, fx } = await buildCorpus(workspace, LIBRARY_SIZE);
    workspace.store = store;

    process.stdout.write(`corpus: ${ids.length} books in ${workspace.root}\n`);

    // Warm one full library pass, which is also the cold-render measurement for
    // the view scenario below.
    const engine = createThumbnailEngine({ userData: workspace.userData, store });
    report.view = await benchViewLatency(workspace, ids.slice(0, 60), 12);
    process.stdout.write(
      `view: first ${fmt(report.view.firstThumbnailMs)}, ${report.view.visible} on screen ${fmt(report.view.firstVisibleMs)}, ` +
      `all 60 ${fmt(report.view.totalMs)}\n`
    );

    // Finish warming L2 for the whole corpus.
    for (const id of ids) await engine.request({ bookId: id, variant: 'grid' });

    report.memoryHit = await benchMemoryHits(engine, ids);
    process.stdout.write(`memory hit p50 ${fmt(report.memoryHit.p50)} p95 ${fmt(report.memoryHit.p95)}\n`);

    report.layoutSwitch = await benchLayoutSwitch(engine, ids.slice(0, 40));
    process.stdout.write(`layout switch p50 ${fmt(report.layoutSwitch.p50)}\n`);

    report.rapidScroll = await benchRapidScroll(workspace, ids.slice(0, 120));
    process.stdout.write(`rapid scroll: ${report.rapidScroll.served}/${report.rapidScroll.requests} served\n`);

    report.cacheSizes = engine.stats();
    engine.close();

    report.diskHit = await benchDiskHits(workspace, ids);
    process.stdout.write(`disk hit p50 ${fmt(report.diskHit.p50)} p95 ${fmt(report.diskHit.p95)}\n`);

    report.coldRender = await benchColdRenders(workspace, ids.slice(0, 40));
    process.stdout.write(`cold render p50 ${fmt(report.coldRender.p50)} p95 ${fmt(report.coldRender.p95)}\n`);

    report.cloud = await benchCloud(workspace, fx);
    process.stdout.write(
      `cloud: cold ${fmt(report.cloud.coldMs)} in ${report.cloud.coldRanges} ranges ` +
      `(${report.cloud.coldBytes} of ${report.cloud.documentBytes} bytes), restart ${fmt(report.cloud.restartMs)} in ` +
      `${report.cloud.restartRanges} ranges\n`
    );

    report.verdict = verdict(report);
    writeJson(path.join(RESULTS_DIR, 'engine.json'), report);

    process.stdout.write(`\n${markdown(report)}\n`);
    process.stdout.write(`\nwrote ${path.join(RESULTS_DIR, 'engine.json')}\n`);
  } finally {
    workspace.cleanup();
  }
}

function verdict(report) {
  const checks = [];
  const add = (name, value, target, ok) => checks.push({ name, value: round(value), target, ok: Boolean(ok) });
  add('memory hit p95', report.memoryHit.p95, report.targets.memoryHitMs, report.memoryHit.p95 < report.targets.memoryHitMs);
  add('disk hit p95', report.diskHit.p95, report.targets.diskHitMs, report.diskHit.p95 < report.targets.diskHitMs);
  add('uncached local p95', report.coldRender.p95, report.targets.uncachedLocalMs, report.coldRender.p95 < report.targets.uncachedLocalMs);
  add('first thumbnail in a cold view', report.view.firstThumbnailMs, report.targets.uncachedLocalMs, report.view.firstThumbnailMs < report.targets.uncachedLocalMs);
  add('layout switch p95', report.layoutSwitch.p95, report.targets.memoryHitMs, report.layoutSwitch.p95 < report.targets.memoryHitMs);
  add('cloud restart reuse', report.cloud.restartMs, report.targets.diskHitMs, report.cloud.restartMs < report.targets.diskHitMs && report.cloud.restartRanges === 0);
  return { checks, allPassed: checks.every((c) => c.ok) };
}

function markdown(report) {
  const rows = [
    `| memory hit | ${fmt(report.memoryHit.p50)} | ${fmt(report.memoryHit.p95)} | ${fmt(report.memoryHit.p99)} | < ${report.targets.memoryHitMs} ms |`,
    `| disk hit (restart) | ${fmt(report.diskHit.p50)} | ${fmt(report.diskHit.p95)} | ${fmt(report.diskHit.p99)} | < ${report.targets.diskHitMs} ms |`,
    `| uncached local render | ${fmt(report.coldRender.p50)} | ${fmt(report.coldRender.p95)} | ${fmt(report.coldRender.p99)} | < ${report.targets.uncachedLocalMs} ms |`,
    `| grid to list switch | ${fmt(report.layoutSwitch.p50)} | ${fmt(report.layoutSwitch.p95)} | ${fmt(report.layoutSwitch.p99)} | no re-render |`
  ];
  const table = markdownTable(rows, ['Scenario', 'p50', 'p95', 'p99', 'Target']);
  const scroll = report.rapidScroll;
  const checks = report.verdict.checks
    .map((c) => `| ${c.name} | ${fmt(c.value)} | ${c.target} ms | ${c.ok ? 'pass' : 'FAIL'} |`)
    .join('\n');
  return [
    `## Engine benchmark (${report.librarySize} books)`,
    '',
    table,
    '',
    '### View and scroll',
    '',
    `- First thumbnail in a cold 60-book view: **${fmt(report.view.firstThumbnailMs)}**`,
    `- All ${report.view.visible} on-screen cards: **${fmt(report.view.firstVisibleMs)}**`,
    `- All 60 cards, ${report.view.visible} of them on screen: **${fmt(report.view.totalMs)}**`,
    `- Rapid scroll: ${scroll.windows} windows x ${scroll.windowSize} cards = ${scroll.requests} requests, ` +
      `${scroll.served} served, ${scroll.cancelled} cancelled, ${fmt(scroll.perWindowMs)} per window`,
    '',
    '### Cloud',
    '',
    `- Cold render: ${fmt(report.cloud.coldMs)} over ${report.cloud.coldRanges} byte ranges ` +
      `(${Math.round(report.cloud.bytesRatio * 100)}% of the ${report.cloud.documentBytes} byte document)`,
    `- Warm request: ${fmt(report.cloud.warmMs)} with ${report.cloud.warmRanges} network ranges`,
    `- After restart: ${fmt(report.cloud.restartMs)} from ${report.cloud.restartSource}, ${report.cloud.restartRanges} network ranges`,
    '',
    '### Target check',
    '',
    markdownTable(checks.split('\n'), ['Target', 'Measured', 'Budget', 'Result'])
  ].join('\n');
}

module.exports = { main, LIBRARY_SIZE };

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`benchmark failed: ${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 1;
  });
}
