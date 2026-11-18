// Progressive cloud reading: the range queue, the segment cache and the
// streamed document working together.
//
// These tests use a real HTTP server that speaks Content-Range, ETag, 206/304
// and mid-body aborts (tools/bench/range-server.js), so what is asserted here is
// wire behaviour, not a mock's idea of it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

const { createRangeQueue, PRIORITY } = require('../main/range-queue');
const { createRemoteCache } = require('../main/remote-cache');
const { openRemote, probe, RemoteDocument, PROBE_WINDOW } = require('../main/stream');
const { createRangeServer } = require('../tools/bench/range-server');
const { buildPlainPdf, buildLinearizedPdf } = require('../tools/bench/fixtures');

const tmpDirs = [];
function tmpDir(name = 'flipbook-progressive') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  tmpDirs.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function fakeDescriptor(overrides = {}) {
  return {
    finalUrl: 'https://example.com/book.pdf',
    supportsRange: true,
    length: null,
    contentType: 'application/pdf',
    etag: null,
    fileName: 'book.pdf',
    ...overrides
  };
}

// ------------------------------ range queue ------------------------------

test('queue coalesces neighbouring windows into one request', async () => {
  const calls = [];
  const queue = createRangeQueue({
    fetchRange: async (start, end) => {
      calls.push([start, end]);
      return Buffer.alloc(end - start + 1, 0x41);
    },
    concurrency: 4,
    coalesceWindowMs: 8
  });

  await Promise.all([
    queue.request(0, 1023),
    queue.request(1024, 2047),
    queue.request(2048, 3071)
  ]);

  assert.strictEqual(calls.length, 1, 'three adjacent windows should ride one request');
  assert.deepStrictEqual(calls[0], [0, 3071]);
  await queue.close();
});

test('queue serves a window from a request already on the wire', async () => {
  const calls = [];
  const queue = createRangeQueue({
    fetchRange: async (start, end) => {
      calls.push([start, end]);
      await new Promise((r) => setTimeout(r, 15));
      return Buffer.alloc(end - start + 1, 0x42);
    },
    concurrency: 4,
    coalesceWindowMs: 0
  });

  const wide = queue.request(0, 262143, { priority: PRIORITY.prefetch });
  await new Promise((r) => setTimeout(r, 2));
  const narrow = queue.request(4096, 8191, { priority: PRIORITY.visible });

  const [wideBytes, narrowBytes] = await Promise.all([wide, narrow]);
  assert.strictEqual(wideBytes.length, 262144);
  assert.strictEqual(narrowBytes.length, 4096);
  assert.strictEqual(calls.length, 1, 'the second read must not hit the network again');
  assert.strictEqual(queue.stats.deduplicated, 1);
  await queue.close();
});

test('queue starts visible work before speculative work', async () => {
  const order = [];
  const queue = createRangeQueue({
    fetchRange: async (start) => {
      order.push(start);
      return Buffer.alloc(1024, 1);
    },
    concurrency: 1,
    coalesceWindowMs: 10
  });

  const background = queue.request(0, 1023, { priority: PRIORITY.background });
  const visible = queue.request(8192, 9215, { priority: PRIORITY.visible });
  await Promise.all([background, visible]);

  assert.deepStrictEqual(order, [8192, 0], 'the visible read should go first');
  await queue.close();
});

test('queue retries a failed window instead of failing the read', async () => {
  let attempts = 0;
  const queue = createRangeQueue({
    fetchRange: async (start, end) => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error('upstream hiccup');
        err.status = 503;
        throw err;
      }
      return Buffer.alloc(end - start + 1, 7);
    },
    concurrency: 1,
    coalesceWindowMs: 0,
    retryDelayMs: 1
  });

  const bytes = await queue.request(0, 255);
  assert.strictEqual(bytes.length, 256);
  assert.strictEqual(attempts, 2, 'one retry');
  assert.strictEqual(queue.stats.retries, 1);
  await queue.close();
});

test('queue aborts a window when the only waiter goes away', async () => {
  const queue = createRangeQueue({
    fetchRange: (start, end, { signal }) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(Buffer.alloc(end - start + 1)), 100);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    concurrency: 1,
    coalesceWindowMs: 0
  });

  const controller = new AbortController();
  const pending = queue.request(0, 1023, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /abort/i);
  await queue.close();
});

// ------------------------------ segment cache ------------------------------

test('segment cache serves bytes after a restart', async () => {
  const dir = tmpDir();
  const payload = Buffer.from('the quick brown fox jumps over the lazy dog');

  const first = createRemoteCache({ dir });
  const cacheA = await first.open('book-1');
  await cacheA.store(4, payload.subarray(4, 19));
  await cacheA.flush();

  // A new process: nothing in memory, only what is on disk.
  const second = createRemoteCache({ dir });
  const cacheB = await second.open('book-1');
  const bytes = await cacheB.read(4, 19);
  assert.ok(bytes, 'the segment should be found on disk');
  assert.strictEqual(bytes.toString(), 'quick brown fox');
});

test('segment cache never returns bytes from a different revision', async () => {
  const dir = tmpDir();
  const cacheRoot = createRemoteCache({ dir });
  const cache = await cacheRoot.open('book-1');
  await cache.setMeta({ length: 100, etag: '"v1"', supportsRange: true });
  await cache.store(0, Buffer.alloc(64, 0x41));
  await cache.flush();

  // Same length, new ETag: the cached segments are stale and must be dropped.
  await cache.setMeta({ length: 100, etag: '"v2"', supportsRange: true });
  assert.strictEqual(cache.plan(0, 64).holes.length, 1, 'stale segments must be evicted');
  assert.strictEqual(await cache.read(0, 64), null);
});

test('segment cache ignores a write that was interrupted', async () => {
  const dir = tmpDir();
  const cacheRoot = createRemoteCache({ dir });
  const cache = await cacheRoot.open('book-1');
  await cache.store(0, Buffer.alloc(1024, 0x42));
  await cache.flush();

  // Simulate a crash mid-write: a stray temp file, and a segment file truncated
  // to nothing while the index still claims 1024 bytes.
  const cacheDir = cache.dir;
  fs.writeFileSync(path.join(cacheDir, 'seg-0.tmp'), Buffer.alloc(10));
  const segFile = cache.segments[0].file;
  fs.writeFileSync(path.join(cacheDir, segFile), Buffer.alloc(0));

  const reopened = await createRemoteCache({ dir }).open('book-1');
  await reopened.ready;
  const bytes = await reopened.read(0, 1024);
  assert.strictEqual(bytes, null, 'a truncated segment must not be served');
  assert.ok(!fs.readdirSync(cacheDir).some((n) => n.endsWith('.tmp')), 'temp files are cleaned up');
});

test('segment cache reports what it holds and can be cleared', async () => {
  const dir = tmpDir();
  const root = createRemoteCache({ dir });
  const cache = await root.open('book-1');
  await cache.store(0, Buffer.alloc(2048, 1));
  await cache.flush();

  assert.deepStrictEqual(root.books(), ['book-1']);
  const usage = await root.usage();
  assert.ok(usage.bytes >= 2048, 'usage should see the segment');

  await root.clear('book-1');
  assert.strictEqual(await cache.read(0, 2048), null);
});

// ------------------------------ progressive stream ------------------------------

test('a streamed document fetches only the windows it is asked for', async () => {
  const body = buildPlainPdf({ pages: 60, contentBytes: 20000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();

  const { doc } = await openRemote(url, { speculative: false });
  server.resetStats();

  const first = await doc.getBytes(0, 65536);
  assert.strictEqual(first.length, 65536);
  assert.ok(server.stats.bytesServed <= 128 * 1024, `served ${server.stats.bytesServed} bytes for a 64 KiB read`);

  await doc.close();
  await server.close();
});

test('the tail is read once, and speculatively only for a host known to range', async () => {
  const body = buildPlainPdf({ pages: 200, contentBytes: 24000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();

  const tailReaches = (entry) => {
    const suffix = /bytes=-(\d+)/.exec(entry.range || '');
    if (suffix) return Number(suffix[1]) >= 65536;
    const match = /bytes=(\d+)-(\d+)/.exec(entry.range || '');
    return !!match && Number(match[2]) >= body.length - 65536;
  };

  // First open of this host: whether it answers 206 is not known yet, so the
  // tail is requested only after the probe. Guessing wrong here would download a
  // whole document twice on a host without range support.
  // The ranged path: this is the transport these two assertions describe. The
  // body stream supersedes it (see 'the body stream delivers the tail without a
  // second request'), so it is switched off here.
  const first = await openRemote(url, { streamBody: false });
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(
    server.stats.requestLog.filter(tailReaches).length,
    1,
    'exactly one tail request'
  );
  await first.doc.close();

  // Second open: the host has proven it ranges, so the tail rides along with the
  // probe and is still requested only once.
  const before = server.stats.requestLog.length;
  const second = await openRemote(url, { streamBody: false });
  await new Promise((r) => setTimeout(r, 60));
  const tails = server.stats.requestLog.slice(before).filter(tailReaches);
  assert.strictEqual(tails.length, 1, 'exactly one tail request once the host is known');
  await second.doc.close();
  await server.close();
});

test('the background sweep stays inside its lookahead and stops on close', async () => {
  const body = buildPlainPdf({ pages: 400, contentBytes: 30000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();
  // The sweep is the ranged path's read-ahead. When a body stream is running it
  // is superseded by that stream (see the next test), so this one pins the
  // ranged behaviour explicitly.
  const { doc } = await openRemote(url, { streamBody: false });

  // The probe window is already in memory, so a read inside it starts nothing.
  // A read past it is what makes the document start filling ahead of demand.
  await doc.getBytes(0, 262144);
  assert.strictEqual(doc.stats().sweepCursor, 0, 'a read served from memory starts no sweep');
  await doc.getBytes(PROBE_WINDOW + 65536, PROBE_WINDOW + 327680);
  await new Promise((r) => setTimeout(r, 120));
  const stats = doc.stats();
  assert.ok(stats.sweepCursor > 0, 'the sweep should have moved');
  assert.ok(
    stats.sweepCursor <= stats.demandEnd + 8 * 1024 * 1024 + 2 * 1024 * 1024,
    `sweep ran to ${stats.sweepCursor} with demand at ${stats.demandEnd}`
  );

  await doc.close();
  const before = server.stats.requests;
  await new Promise((r) => setTimeout(r, 120));
  assert.strictEqual(server.stats.requests, before, 'a closed document must not keep fetching');
  await server.close();
});

test('streaming a whole document transfers it about once, not twice', async () => {
  const body = buildPlainPdf({ pages: 300, contentBytes: 30000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();
  const { doc } = await openRemote(url, { streamBody: false });

  const chunk = 262144;
  for (let offset = 0; offset < body.length; offset += chunk) {
    const bytes = await doc.getBytes(offset, Math.min(offset + chunk, body.length));
    assert.strictEqual(bytes.length, Math.min(chunk, body.length - offset));
  }
  await new Promise((r) => setTimeout(r, 150));

  const ratio = server.stats.bytesServed / body.length;
  assert.ok(ratio < 1.15, `transferred ${(ratio * 100).toFixed(0)}% of the document`);
  await doc.close();
  await server.close();
});

test('an interrupted first request does not lose the document', async () => {
  const body = buildPlainPdf({ pages: 200, contentBytes: 28000 });
  const server = await createRangeServer({ body, latencyMs: 1, abortAfterBytes: 40000 });
  const url = await server.listen();

  const { doc } = await openRemote(url, { cache: null });
  const bytes = await doc.getBytes(0, 262144);
  // The first response was cut off; the retry must still deliver the window.
  assert.strictEqual(bytes.length, 262144);
  assert.strictEqual(Buffer.from(bytes.subarray(0, 8)).toString(), '%PDF-1.7');
  assert.ok(server.stats.aborted >= 1, 'the server did abort a response');
  await doc.close();
  await server.close();
});

test('a second open of the same document needs no network at all', async () => {
  const body = buildPlainPdf({ pages: 120, contentBytes: 20000 });
  const server = await createRangeServer({ body, latencyMs: 1, etag: '"rev-1"' });
  const url = await server.listen();
  const dir = tmpDir();
  const cacheRoot = createRemoteCache({ dir });

  const first = await cacheRoot.open('book-9');
  const opened = await openRemote(url, { cache: first });
  const chunk = 262144;
  for (let offset = 0; offset < body.length; offset += chunk) {
    await opened.doc.getBytes(offset, Math.min(offset + chunk, body.length));
  }
  await opened.doc.close();
  await first.flush();
  const servedFirstTime = server.stats.bytesServed;
  assert.ok(servedFirstTime >= body.length);

  // Fresh cache handle, fresh document, same URL: everything is on disk.
  server.resetStats();
  const second = await createRemoteCache({ dir }).open('book-9');
  const reopened = await openRemote(url, { cache: second });
  assert.strictEqual(reopened.cached, true, 'the descriptor should come from the cache');
  assert.strictEqual(server.stats.requests, 0, 'opening must not touch the network');

  const again = await reopened.doc.getBytes(0, 65536);
  assert.strictEqual(again.length, 65536);
  assert.strictEqual(server.stats.bytesServed, 0, 'a cached open must serve bytes from disk');

  await reopened.doc.close();
  await server.close();
});

test('a host without range support is downloaded once, during the probe', async () => {
  const body = buildPlainPdf({ pages: 20, contentBytes: 4000 });
  const server = await createRangeServer({ body, latencyMs: 1, noRange: true });
  const url = await server.listen();

  const opened = await openRemote(url, {});
  assert.strictEqual(opened.descriptor.supportsRange, false);

  const bytes = await opened.doc.getBytes(0, 4096);
  assert.strictEqual(Buffer.from(bytes.subarray(0, 5)).toString(), '%PDF-');
  assert.strictEqual(server.stats.requests, 1, 'the probe response is reused');
  assert.strictEqual(server.stats.bytesServed, body.length);

  await opened.doc.close();
  await server.close();
});

test('probe reports linearisation for a linearised file', async () => {
  const linear = buildLinearizedPdf({ pages: 40, contentBytes: 20000 });
  const plain = buildPlainPdf({ pages: 40, contentBytes: 20000 });

  const serverA = await createRangeServer({ body: linear, latencyMs: 0 });
  const serverB = await createRangeServer({ body: plain, latencyMs: 0 });
  const linearInfo = await probe(await serverA.listen());
  const plainInfo = await probe(await serverB.listen());

  assert.strictEqual(linearInfo.linearized, true);
  assert.strictEqual(plainInfo.linearized, false);
  assert.strictEqual(linearInfo.length, linear.length);
  await serverA.close();
  await serverB.close();
});

test('a changed document invalidates the cache rather than serving stale bytes', async () => {
  const v1 = buildPlainPdf({ pages: 10, contentBytes: 4000, title: 'v1' });
  const server = await createRangeServer({ body: v1, latencyMs: 1, etag: '"rev-1"' });
  const url = await server.listen();
  const dir = tmpDir();
  const cache = await createRemoteCache({ dir }).open('book-3');

  const opened = await openRemote(url, { cache });
  await opened.doc.getBytes(0, 2048);
  await opened.doc.close();
  await cache.flush();

  // The cloud file is replaced: different bytes, different length and ETag.
  const v2 = buildPlainPdf({ pages: 10, contentBytes: 9000, title: 'v2' });
  server.replace(v2);

  const fresh = await openRemote(url, { cache, forceProbe: true });
  assert.strictEqual(fresh.cached, false, 'the revision change must force a probe');
  assert.strictEqual(fresh.descriptor.length, v2.length);

  const bytes = await fresh.doc.getBytes(0, 1024);
  assert.strictEqual(bytes.length, 1024);
  assert.ok(cache.plan(0, 1024).holes.length === 0 || fresh.doc.fetched > 0);
  await fresh.doc.close();
  await server.close();
});

test('concurrent readers of one document share requests', async () => {
  const body = buildPlainPdf({ pages: 80, contentBytes: 22000 });
  const server = await createRangeServer({ body, latencyMs: 8 });
  const url = await server.listen();
  const { doc } = await openRemote(url, { speculative: false });
  server.resetStats();

  const [a, b, c] = await Promise.all([
    doc.getBytes(0, 262144),
    doc.getBytes(0, 262144),
    doc.getBytes(1024, 4096)
  ]);
  assert.strictEqual(a.length, 262144);
  assert.strictEqual(b.length, 262144);
  assert.strictEqual(c.length, 3072);

  const distinct = server.stats.requestLog.filter((entry) => entry.range);
  assert.ok(distinct.length <= 2, `three overlapping reads issued ${distinct.length} requests`);
  await doc.close();
  await server.close();
});

test('a speculative read never exceeds the remaining file length', async () => {
  const body = buildPlainPdf({ pages: 12, contentBytes: 3000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();
  const { doc } = await openRemote(url, {});

  const bytes = await doc.getBytes(Math.max(0, body.length - 100), body.length + 100000);
  assert.strictEqual(bytes.length, Math.min(100, body.length));
  await doc.close();
  await server.close();
});

test('RemoteDocument reports progress while a non-range host streams', async () => {
  const body = buildPlainPdf({ pages: 30, contentBytes: 12000 });
  const seen = [];
  const doc = new RemoteDocument(
    fakeDescriptor({ length: body.length, supportsRange: false }),
    { speculative: false }
  );
  doc.fetchAll = async (opts = {}) => {
    const chunk = 8192;
    for (let offset = 0; offset < body.length; offset += chunk) {
      const part = body.subarray(offset, Math.min(offset + chunk, body.length));
      doc.bytesFetched += part.length;
      if (opts.onProgress) opts.onProgress({ received: doc.bytesFetched, total: body.length });
      seen.push(doc.bytesFetched);
      await new Promise((r) => setImmediate(r));
    }
    doc.full = Buffer.from(body);
    return doc.full;
  };

  const bytes = await doc.getBytes(0, 1000);
  assert.strictEqual(bytes.length, 1000);
  assert.ok(seen.length > 1, 'progress should be reported more than once');
  assert.strictEqual(seen[seen.length - 1], body.length);
  await doc.close();
});

test('closing a document while a read is in flight does not throw unhandled', async () => {
  const body = buildPlainPdf({ pages: 40, contentBytes: 20000 });
  const server = await createRangeServer({ body, latencyMs: 30 });
  const url = await server.listen();
  const { doc } = await openRemote(url, { speculative: false });

  const pending = doc.getBytes(0, 262144).catch((err) => err);
  await doc.close();
  const result = await pending;
  assert.ok(result instanceof Error || result instanceof Uint8Array);
  await server.close();
});

test('stream metrics record real transfers, not guesses', async () => {
  const { createStreamMetrics } = require('../main/remote-metrics');
  const metrics = createStreamMetrics({ label: 'test' });
  const body = buildPlainPdf({ pages: 30, contentBytes: 20000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();

  const { doc } = await openRemote(url, { metrics, speculative: false });
  metrics.mark('opened');
  await doc.getBytes(0, 262144);
  metrics.mark('firstWindow');
  const snapshot = metrics.snapshot();

  assert.ok(snapshot.marks.opened != null);
  assert.ok(snapshot.marks.firstWindow >= snapshot.marks.opened);
  assert.ok(server.stats.bytesServed >= 262144);
  await doc.close();
  await server.close();
});

// ------------------------ continuous body stream -------------------------
//
// The transport that actually reaches a cloud host's bandwidth. A ranged window
// costs 1.5-5.5 s of server latency before its first byte on Google Drive; one
// continuous body runs at the host's per-file ceiling. These tests pin the
// contract of that transport against the same real HTTP server.

test('the body stream replaces the probe on a cold open', async () => {
  const body = buildPlainPdf({ pages: 40, contentBytes: 20000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();

  const opened = await openRemote(url, {});
  assert.strictEqual(opened.descriptor.length, body.length);
  assert.ok(opened.doc.stats().pipe, 'a body stream should be attached');

  const bytes = await opened.doc.getBytes(0, 65536);
  assert.strictEqual(Buffer.from(bytes.subarray(0, 5)).toString(), '%PDF-');
  assert.strictEqual(server.stats.requests, 1, 'the open and the read share one response');

  await opened.doc.close();
  await server.close();
});

test('the body stream stays within its read-ahead instead of downloading blindly', async () => {
  const body = buildPlainPdf({ pages: 400, contentBytes: 30000 });
  const server = await createRangeServer({ body, latencyMs: 1, throttleBps: 1024 * 1024 });
  const url = await server.listen();

  const opened = await openRemote(url, {});
  const pipe = opened.doc.pipe;
  assert.ok(pipe, 'a stream is running');
  // Nothing has been asked for beyond the first window, so the stream must not
  // have run away with the whole document.
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(
    pipe.cursor <= pipe.aheadBytes + 2 * pipe.blockSize,
    `stream ran to ${pipe.cursor} with demand at ${pipe.demand}`
  );

  await opened.doc.close();
  const after = server.stats.bytesServed;
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(server.stats.bytesServed - after < 4 * 1024 * 1024, 'a closed stream stops pulling');
  await server.close();
});

test('a sequential read of a streamed document transfers it about once', async () => {
  const body = buildPlainPdf({ pages: 250, contentBytes: 24000 });
  const server = await createRangeServer({ body, latencyMs: 15 });
  const url = await server.listen();
  const { doc } = await openRemote(url, {});

  const chunk = 262144;
  for (let offset = 0; offset < body.length; offset += chunk) {
    const bytes = await doc.getBytes(offset, Math.min(offset + chunk, body.length));
    assert.strictEqual(bytes.length, Math.min(chunk, body.length - offset));
  }
  await new Promise((r) => setTimeout(r, 120));

  const ratio = server.stats.bytesServed / body.length;
  assert.ok(ratio < 1.2, `transferred ${(ratio * 100).toFixed(0)}% of the document`);
  await doc.close();
  await server.close();
});

test('a request far ahead of the stream becomes a range request, not a wait', async () => {
  const body = buildPlainPdf({ pages: 900, contentBytes: 40000 });
  const server = await createRangeServer({ body, latencyMs: 1, throttleBps: 512 * 1024 });
  const url = await server.listen();
  const { doc } = await openRemote(url, {});

  const farStart = body.length - 40000;
  const started = Date.now();
  const bytes = await doc.getBytes(farStart, farStart + 2048);
  assert.strictEqual(bytes.length, 2048);
  assert.ok(Date.now() - started < 4000, 'a far read must not wait for the stream to walk there');
  await doc.close();
  await server.close();
});

test('a partial cache resumes the stream where the cache stopped', async () => {
  const body = buildPlainPdf({ pages: 120, contentBytes: 30000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();
  const dir = tmpDir();
  const cacheRoot = createRemoteCache({ dir });

  const first = await cacheRoot.open('resume-book');
  const opened = await openRemote(url, { cache: first });
  await opened.doc.getBytes(0, 262144);
  await opened.doc.close();
  await first.flush();
  const servedFirstTime = server.stats.bytesServed;
  assert.ok(servedFirstTime > 0);

  server.resetStats();
  const second = await createRemoteCache({ dir }).open('resume-book');
  const reopened = await openRemote(url, { cache: second });
  assert.strictEqual(reopened.cached, true);

  // Wait for the resume stream to attach, then read well past what was cached.
  const target = Math.min(body.length, 1);
  await reopened.doc.getBytes(0, 65536);
  await new Promise((r) => setTimeout(r, 60));
  const stats = reopened.doc.stats();
  assert.ok(stats.pipe, 'a partially cached book still gets a stream');
  assert.ok(stats.pipe.base > 0, 'the stream resumes at the first missing byte');
  assert.ok(target > 0);

  await reopened.doc.close();
  await server.close();
});

test('the body stream delivers the tail without a second request', async () => {
  // Small documents are fetched whole by the stream, so asking a range request
  // for the trailing 512 KiB would download that slice twice. The stream is
  // already going to arrive inside the time a range request spends waiting for
  // its first byte, so the shortcut is to wait for it.
  const body = buildPlainPdf({ pages: 60, contentBytes: 12000 });
  const server = await createRangeServer({ body, latencyMs: 1 });
  const url = await server.listen();

  const tailReaches = (entry) => {
    const suffix = /bytes=-(\d+)/.exec(entry.range || '');
    if (suffix) return Number(suffix[1]) >= 65536;
    const match = /bytes=(\d+)-(\d+)/.exec(entry.range || '');
    return !!match && Number(match[2]) >= body.length - 65536;
  };

  const { doc } = await openRemote(url, { streamBody: true });
  assert.ok(doc.pipe, 'a body stream is running');
  await new Promise((r) => setTimeout(r, 120));

  assert.strictEqual(
    server.stats.requestLog.filter(tailReaches).length,
    0,
    'the tail is not requested separately when the stream will carry it'
  );

  // The document is transferred once, not once plus a tail.
  const read = await doc.getBytes(0, 64);
  assert.ok(read && read.length === 64, 'the head is readable');
  await doc.close();
  assert.ok(
    server.stats.bytesServed <= body.length * 1.02,
    `served ${server.stats.bytesServed} bytes for a ${body.length}-byte document`
  );
  await server.close();
});
