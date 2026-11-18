#!/usr/bin/env node
// Cloud PDF streaming benchmark.
//
// Measures the reader pipeline the way a user experiences it, not the way a
// microbenchmark would: a real pdf.js (the same version the app ships) asks for
// byte windows over a real HTTP connection to a local server that behaves like
// a cloud host, and we time the phases separately.
//
//   node tools/bench-cloud-stream.js               # full matrix
//   node tools/bench-cloud-stream.js --only=large  # one family
//   node tools/bench-cloud-stream.js --json=out.json
//
// Run it with Electron-as-node to match the app's runtime:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     tools/bench-cloud-stream.js
//
// Phases reported, always separately:
//   open      - resolve the document descriptor (probe / cache metadata)
//   page1     - bytes fetched and time until page 1 can be rasterised
//   allPages  - read every page (what a full download would have cost)
//   reopen    - the same document opened again (cache effectiveness)

const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');

const pdfjs = require(path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.js'));
const { buildPlainPdf, buildLinearizedPdf } = require('./bench/fixtures.js');
const { createRangeServer } = require('./bench/range-server.js');
const { openRemote } = require(path.join(__dirname, '..', 'main', 'stream.js'));
const { createRemoteCache } = require(path.join(__dirname, '..', 'main', 'remote-cache.js'));

const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};

const only = flag('only');
const jsonOut = flag('json');
const quiet = flag('quiet', false);

const RANGE_CHUNK = 262144;

function nowMs() {
  return Number(process.hrtime.bigint() / 1000000n);
}

async function readPage(doc, pageNumber) {
  const page = await doc.getPage(pageNumber);
  await page.getOperatorList();
  page.cleanup();
}

/**
 * Drive a document through the reader's real transport: pdf.js asks for
 * windows, we answer from the stream source.
 */
async function openWithPdfjs(source, { length, fileName, disableAutoFetch = true }) {
  const transport = new pdfjs.PDFDataRangeTransport(length, null, false, fileName);
  transport.requestDataRange = (begin, end) => {
    source.getBytes(begin, end).then(
      (bytes) => transport.onDataRange(begin, bytes),
      () => transport.onDataRange(begin, new Uint8Array(0))
    );
  };
  const task = pdfjs.getDocument({
    range: transport,
    length,
    disableWorker: true,
    disableStream: false,
    disableAutoFetch,
    rangeChunkSize: RANGE_CHUNK,
    verbosity: 0
  });
  const doc = await task.promise;
  return { doc, task, transport };
}

async function runScenario(scenario) {
  const body = scenario.build();
  const server = createRangeServer({
    body,
    latencyMs: scenario.latencyMs || 0,
    noRange: !!scenario.noRange,
    abortAfterBytes: scenario.abortAfterBytes || 0,
    throttleBps: scenario.throttleBps || 0
  });
  const url = await server.listen();
  const result = {
    scenario: scenario.name,
    documentBytes: body.length,
    latencyMs: scenario.latencyMs || 0,
    fields: {}
  };

  const cacheDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flipbook-bench-cache-'));
  const cacheRoot = createRemoteCache({ dir: cacheDir });
  const cache = await cacheRoot.open('bench-book');

  try {
    // ---- cold open -------------------------------------------------------
    server.resetStats();
    const t0 = nowMs();
    const { doc: source } = await openRemote(url, { cache });
    const tOpen = nowMs() - t0;
    const openStats = { ...server.stats };

    const t1 = nowMs();
    const { doc, task } = await openWithPdfjs(source, {
      length: source.length,
      fileName: scenario.name + '.pdf'
    });
    await readPage(doc, 1);
    const tFirstPage = nowMs() - t1;
    const page1Stats = snapshotDelta(server.stats, openStats);

    result.fields.open = {
      ms: tOpen,
      requests: openStats.requests,
      bytes: openStats.bytesServed,
      pages: doc.numPages
    };
    result.fields.page1 = {
      ms: tFirstPage,
      requests: page1Stats.requests,
      bytes: page1Stats.bytesServed,
      shareOfDocument: round(page1Stats.bytesServed / body.length)
    };

    // ---- read the whole document ----------------------------------------
    const beforeAll = { ...server.stats };
    const t2 = nowMs();
    for (let p = 2; p <= doc.numPages; p++) await readPage(doc, p);
    const tAll = nowMs() - t2;
    const allStats = snapshotDelta(server.stats, beforeAll);
    result.fields.allPages = {
      ms: tAll,
      requests: allStats.requests,
      bytes: allStats.bytesServed,
      shareOfDocument: round(allStats.bytesServed / body.length)
    };

    // ---- totality --------------------------------------------------------
    result.fields.total = {
      bytes: server.stats.bytesServed,
      requests: server.stats.requests,
      shareOfDocument: round(server.stats.bytesServed / body.length)
    };

    await doc.destroy();
    await task.destroy?.();
    source.close();

    // ---- reopen ----------------------------------------------------------
    server.resetStats();
    const r0 = nowMs();
    const { doc: source2 } = await openRemote(url, { cache });
    const tReopen = nowMs() - r0;
    const reopenOpenStats = { ...server.stats };

    const r1 = nowMs();
    const reopened = await openWithPdfjs(source2, {
      length: source2.length,
      fileName: scenario.name + '.pdf'
    });
    await readPage(reopened.doc, 1);
    const tReopenPage = nowMs() - r1;
    const reopenStats = snapshotDelta(server.stats, reopenOpenStats);

    result.fields.reopen = {
      openMs: tReopen,
      page1Ms: tReopenPage,
      requests: reopenStats.requests + reopenOpenStats.requests,
      bytes: reopenStats.bytesServed + reopenOpenStats.bytesServed
    };

    await reopened.doc.destroy();
    await reopened.task.destroy?.();
    source2.close();

    // ---- cached reopen ---------------------------------------------------
    // A second session: nothing in memory, only what the segment cache wrote to
    // disk. This is the number that decides whether "instant" is honest.
    server.resetStats();
    const c0 = nowMs();
    const secondRoot = createRemoteCache({ dir: cacheDir });
    const secondCache = await secondRoot.open('bench-book');
    const cachedOpen = await openRemote(url, { cache: secondCache });
    const tCachedOpen = nowMs() - c0;
    const cachedOpenStats = { ...server.stats };

    const c1 = nowMs();
    const cachedReader = await openWithPdfjs(cachedOpen.doc, {
      length: cachedOpen.doc.length,
      fileName: scenario.name + '.pdf'
    });
    await readPage(cachedReader.doc, 1);
    const tCachedPage = nowMs() - c1;
    const cachedPageStats = snapshotDelta(server.stats, cachedOpenStats);

    result.fields.cachedReopen = {
      openMs: tCachedOpen,
      page1Ms: tCachedPage,
      requests: cachedPageStats.requests + cachedOpenStats.requests,
      bytes: cachedPageStats.bytesServed + cachedOpenStats.bytesServed,
      fromCache: !!cachedOpen.cached
    };

    await cachedReader.doc.destroy();
    await cachedReader.task.destroy?.();
    await cachedOpen.doc.close();
    await secondCache.flush();
  } finally {
    await server.close();
  }

  return result;
}

function snapshotDelta(after, before) {
  return {
    requests: after.requests - before.requests,
    bytesServed: after.bytesServed - before.bytesServed,
    rangeRequests: after.rangeRequests - before.rangeRequests,
    fullRequests: after.fullRequests - before.fullRequests,
    notModified: after.notModified - before.notModified
  };
}

const round = (n) => Math.round(n * 1000) / 1000;

function scenarios() {
  const small = () => buildPlainPdf({ pages: 8, contentBytes: 300 });
  const large = () => buildPlainPdf({ pages: 120, contentBytes: 100000 });
  const largeLinear = () => buildLinearizedPdf({ pages: 120, contentBytes: 100000 });

  return [
    { name: 'small-plain', group: 'small', build: small, latencyMs: 40 },
    { name: 'large-plain', group: 'large', build: large, latencyMs: 40 },
    { name: 'large-linearized', group: 'linearized', build: largeLinear, latencyMs: 40 },
    { name: 'large-high-latency', group: 'latency', build: large, latencyMs: 150 },
    { name: 'large-throttled-1mbps', group: 'latency', build: large, latencyMs: 40, throttleBps: 1024 * 1024 },
    { name: 'no-range-provider', group: 'no-range', build: small, latencyMs: 40, noRange: true },
    { name: 'interrupted-first-request', group: 'interruption', build: large, latencyMs: 40, abortAfterBytes: 400000 }
  ];
}

function print(results) {
  const pad = (s, n) => String(s).padEnd(n);
  const num = (s, n) => String(s).padStart(n);
  const kb = (b) => `${Math.round(b / 1024)}K`;
  const line = (s) => process.stdout.write(s + '\n');
  const cfg = JSON.stringify({ rangeChunk: RANGE_CHUNK });
  line(`\nCloud PDF streaming benchmark  ${cfg}`);
  line('='.repeat(112));
  line(
    pad('scenario', 26) + pad('doc', 8) + num('open', 8) + num('page1', 8) +
    num('page1 req', 10) + num('page1 xfer', 11) + num('all pages', 10) +
    num('total xfer', 11) + num('reopen', 9) + num('re-page1', 10) + num('cached1', 9)
  );
  line('-'.repeat(112));
  for (const r of results) {
    line(
      pad(r.scenario, 26) +
      pad(kb(r.documentBytes), 8) +
      num(r.fields.open.ms + 'ms', 8) +
      num(r.fields.page1.ms + 'ms', 8) +
      num(r.fields.page1.requests, 10) +
      num(kb(r.fields.page1.bytes), 11) +
      num(r.fields.allPages.ms + 'ms', 10) +
      num(kb(r.fields.total.bytes), 11) +
      num(r.fields.reopen.openMs + 'ms', 9) +
      num(r.fields.reopen.page1Ms + 'ms', 10) +
      num((r.fields.cachedReopen ? r.fields.cachedReopen.page1Ms : 0) + 'ms', 9)
    );
  }
  line('-'.repeat(112));
  for (const r of results) {
    line(
      pad(r.scenario, 26) +
      `page1 = ${Math.round(r.fields.page1.shareOfDocument * 100)}% of document, ` +
      `whole document = ${Math.round(r.fields.total.shareOfDocument * 100)}% transferred`
    );
  }
  line('');
}

(async () => {
  const list = scenarios().filter((s) => !only || s.group === only || s.name.includes(only));
  const results = [];
  for (const scenario of list) {
    if (!quiet) process.stdout.write(`running ${scenario.name}…\n`);
    try {
      results.push(await runScenario(scenario));
    } catch (err) {
      results.push({
        scenario: scenario.name,
        documentBytes: 0,
        error: err.message,
        fields: { open: { ms: 0, requests: 0, bytes: 0 }, page1: { ms: 0, requests: 0, bytes: 0, shareOfDocument: 0 }, allPages: { ms: 0, requests: 0, bytes: 0, shareOfDocument: 0 }, total: { bytes: 0, requests: 0, shareOfDocument: 0 }, reopen: { openMs: 0, page1Ms: 0, requests: 0, bytes: 0 }, cachedReopen: { openMs: 0, page1Ms: 0, requests: 0, bytes: 0, fromCache: false } }
      });
    }
  }
  print(results);
  for (const r of results) if (r.error) process.stdout.write(`  ${r.scenario}: FAILED - ${r.error}\n`);
  if (jsonOut && typeof jsonOut === 'string') {
    fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
    fs.writeFileSync(jsonOut, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
    process.stdout.write(`wrote ${jsonOut}\n`);
  }
})();
