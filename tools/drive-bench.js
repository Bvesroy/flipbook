#!/usr/bin/env node
// Real Google Drive streaming benchmark.
//
// The local harness (tools/bench-cloud-stream.js) measures the pipeline against
// a server that behaves *like* a cloud host. This one measures the pipeline
// against Google Drive itself, because the constant that matters is Drive's
// per-request latency, which no local fixture reproduces.
//
//   node tools/drive-bench.js --book=1056
//   node tools/drive-bench.js --url='https://drive.google.com/...' --label=my-book
//   node tools/drive-bench.js --book=514 --pages=6 --fresh
//
// --fresh starts from an empty segment cache so the numbers describe a first
// open, not a warm one.

const path = require('node:path');
const fsp = require('node:fs/promises');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const pdfjs = require(path.join(ROOT, 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.js'));
const { openRemote, normalizeShareUrl } = require(path.join(ROOT, 'main', 'stream.js'));
const { createRemoteCache } = require(path.join(ROOT, 'main', 'remote-cache.js'));

const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};

const bookId = flag('book');
const explicitUrl = flag('url');
const label = flag('label') || (bookId ? `book-${bookId}` : 'drive');
const fresh = !!flag('fresh');
const pageLimit = Number(flag('pages', 0)) || 0;
const jsonOut = flag('json');
const csv = !!flag('csv');

const now = () => Number(process.hrtime.bigint() / 1000000n);
const mb = (n) => +(n / 1048576).toFixed(2);
const secs = (ms) => +(ms / 1000).toFixed(2);

function bookUrl(id) {
  const { execFileSync } = require('node:child_process');
  const db = path.join(os.homedir(), 'Library', 'Application Support', 'flipbook', 'flipbook.db');
  const out = execFileSync('sqlite3', [db, `select remote_url from books where id=${Number(id)};`]).toString().trim();
  if (!out) throw new Error(`No remote book with id ${id}`);
  return out;
}

async function openWithPdfjs(source, { fileName, disableAutoFetch = true }) {
  const transport = new pdfjs.PDFDataRangeTransport(source.length, null, false, fileName);
  let requests = 0;
  transport.requestDataRange = (begin, end) => {
    requests++;
    source.getBytes(begin, end).then(
      (bytes) => transport.onDataRange(begin, bytes),
      () => transport.onDataRange(begin, new Uint8Array(0))
    );
  };
  const task = pdfjs.getDocument({
    range: transport,
    length: source.length,
    disableWorker: true,
    disableStream: false,
    disableAutoFetch,
    rangeChunkSize: 262144,
    verbosity: 0
  });
  const doc = await task.promise;
  return { doc, task, transport, get requests() { return requests; } };
}

async function readPage(doc, n) {
  const page = await doc.getPage(n);
  await page.getOperatorList();
  page.cleanup();
}

(async () => {
  const url = explicitUrl || bookUrl(bookId);
  const normalized = normalizeShareUrl(url);
  const cacheDir = fresh ? await fsp.mkdtemp(path.join(os.tmpdir(), 'flipbook-drive-')) : path.join(os.homedir(), 'Library', 'Application Support', 'flipbook', 'remote-cache');
  const cacheRoot = createRemoteCache({ dir: cacheDir });
  const bookKey = `drive-bench-${normalized.remoteId || 'x'}`;
  const cache = await cacheRoot.open(bookKey);
  if (fresh) await cache.clear();

  const timeline = [];
  const mark = (name, ms, extra = {}) => timeline.push({ phase: name, ms, ...extra });

  let doc = null;
  try {
    const t0 = now();
    const opened = await openRemote(normalized.url, { cache });
    doc = opened.doc;
    mark('open', now() - t0, { bytes: doc.length, cached: !!opened.cached });

    const t1 = now();
    const reader = await openWithPdfjs(doc, { fileName: `${label}.pdf` });
    await readPage(reader.doc, 1);
    const page1ms = now() - t1;
    mark('page1', page1ms, { requests: reader.requests, bytesFetched: doc.stats().bytesFetched });

    // Read the rest of the pages. This is what a user flipping through the book
    // experiences; the interesting number is wall clock against a known size.
    const last = pageLimit ? Math.min(pageLimit, reader.doc.numPages) : reader.doc.numPages;
    const t2 = now();
    for (let p = 2; p <= last; p++) await readPage(reader.doc, p);
    const restMs = now() - t2;
    const s = doc.stats();
    mark('restPages', restMs, {
      pages: Math.max(0, last - 1),
      requests: reader.requests,
      bytesFetched: s.bytesFetched,
      cacheBytes: s.cacheBytes
    });

    const totalMs = now() - t0;
    const result = {
      label,
      documentBytes: doc.length,
      documentMiB: mb(doc.length),
      pages: reader.doc.numPages,
      phases: timeline,
      total: {
        ms: totalMs,
        secs: secs(totalMs),
        bytesFetched: s.bytesFetched,
        shareOfDocument: +(s.bytesFetched / doc.length).toFixed(3),
        mbps: +(mb(doc.length) / secs(totalMs)).toFixed(2),
        httpRequests: s.queue ? s.queue.batches : null,
        cacheHits: s.cacheHits,
        cacheMisses: s.cacheMisses
      }
    };

    if (csv) {
      console.log(`phase,ms,detail`);
      for (const p of timeline) console.log(`${p.phase},${p.ms},"${JSON.stringify(p)}"`);
      console.log(`total,${totalMs},"${JSON.stringify(result.total)}"`);
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    if (jsonOut) await fsp.writeFile(jsonOut, JSON.stringify(result, null, 2));

    await reader.doc.destroy();
    await reader.task.destroy?.();
  } finally {
    if (doc) await doc.close().catch(() => {});
    await cache.flush().catch(() => {});
  }
})().catch((err) => {
  console.error('drive-bench failed:', err && err.message ? err.message : err);
  process.exit(1);
});
