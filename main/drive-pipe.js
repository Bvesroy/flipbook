// A continuous body stream for one remote document.
//
// Why this exists, in numbers measured against Google Drive on this machine
// (`tools/drive-bench.js`, 2026-11-18):
//
//   ranged GET, 1 MiB window      ~1.5-5.5 s before the first byte, 294-413 KB/s
//   ranged GET, 256 KiB window    ~2.7-3.3 s before the first byte, ~90 KB/s
//   full-body GET, no Range       ~1.4 MB/s sustained, first byte in one TTFB
//   aggregate over 12 connections ~1.67 MB/s (a per-file ceiling, not latency)
//
// The old pipeline turned every window into its own request, so the cost of a
// document was `windows x server-latency` and a 3 MB book took 42 s to open its
// first page. Drive's own ceiling is ~1.6 MB/s; the only way to reach it is to
// stop asking for windows and keep one body stream running.
//
// So: one GET, no Range, read the body as fast as it comes, and answer reads out
// of the bytes that have already arrived. Nothing here decides *what* to fetch -
// the reader's demand does. When the stream runs further ahead of demand than
// `aheadBytes`, it simply stops calling `read()`: TCP backpressure holds the
// rest at Drive, no request is cancelled, and no byte is paid for twice.
//
// What this is not: it does not replace range requests. A document opens at
// byte 0 and pdf.js wants the cross-reference table at the end, so jumps still
// go through the range queue. The pipe is the bulk; ranges are the exceptions.

const DEFAULT_BLOCK = 1024 * 1024;          // alignment of the blocks we hold
// How far past demand the stream may run before it stops calling read(). Small
// on purpose: an open that only draws a cover thumbnail must not pull 24 MB off
// the network. A reader raises demand by SWEEP_LOOKAHEAD per read (8 MiB), so a
// document being read keeps roughly 10 MiB of runway - about seven seconds at
// Drive's measured 1.4 MB/s - without ever downloading for a document that was
// merely glanced at.
const DEFAULT_AHEAD = 2 * 1024 * 1024;
const DEFAULT_RETAIN = 64 * 1024 * 1024;    // blocks kept resident behind the cursor

class BodyStream {
  /**
   * @param {Response} res      a live 200 response with a readable body
   * @param {object}   options
   *   length       declared document size, when the headers carried one
   *   blockSize    alignment of resident blocks
   *   aheadBytes   how far ahead of demand the stream is allowed to run
   *   retainBytes  how many bytes behind the cursor stay in memory
   *   onBlock      (start, buffer) => void   called once per completed block
   *   onProgress   ({ received, total, percent }) => void
   *   onEnd        (reason) => void
   */
  constructor(res, {
    length = null,
    base = 0,
    blockSize = DEFAULT_BLOCK,
    aheadBytes = DEFAULT_AHEAD,
    retainBytes = DEFAULT_RETAIN,
    onBlock = null,
    onProgress = null,
    onEnd = null,
    signal = null
  } = {}) {
    this.length = Number.isFinite(length) ? length : null;
    // Where this stream starts in the document. A resume starts at the first
    // byte the cache does not hold, so the bytes already on disk are not paid
    // for a second time. The offset is always block aligned, which keeps the
    // resident-block index identical to the cold case.
    this.base = Number.isFinite(base) ? base : 0;
    this.blockSize = blockSize;
    this.aheadBytes = aheadBytes;
    this.retainBytes = retainBytes;
    this.onBlock = onBlock;
    this.onProgress = onProgress;
    this.onEnd = onEnd;
    this.signal = signal;

    this.cursor = this.base;      // absolute position of the first missing byte
    this.demand = 0;              // furthest byte any reader has asked for
    this.blocks = new Map();      // blockIndex -> Buffer (aligned, complete)
    this.pending = [];            // received but not yet a whole block
    this.pendingBytes = 0;
    this.waiters = [];            // { start, end, resolve }
    this.done = false;            // body finished (cleanly or not)
    this.failed = null;           // Error when the body died
    this.closed = false;
    this._wake = null;            // resolves the backpressure gate
    this._running = null;

    if (signal) {
      const stop = () => this.close();
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    }
  }

  get active() {
    return !this.done && !this.closed && !this.failed;
  }

  /** Ask the stream to keep running at least to `endExclusive`. Never waits. */
  nudge(endExclusive) {
    if (!Number.isFinite(endExclusive)) return;
    if (endExclusive > this.demand) {
      this.demand = endExclusive;
      this._release();
    }
  }

  /** Bytes already received, in order, from the start of the document. */
  get progress() {
    return this.cursor;
  }

  /** Largest byte offset the stream can answer without a range request. */
  get covered() {
    return this.cursor;
  }

  /** A block-aligned, resident view of what has arrived. */
  readLocal(start, endExclusive) {
    if (start < this.base) return null;
    if (endExclusive > this.cursor) return null;
    const out = Buffer.allocUnsafe(endExclusive - start);
    let at = start;
    while (at < endExclusive) {
      const index = Math.floor(at / this.blockSize);
      const block = this.blocks.get(index);
      if (!block) return null;
      const blockStart = index * this.blockSize;
      const from = at - blockStart;
      const take = Math.min(block.length - from, endExclusive - at);
      if (take <= 0) return null;
      block.copy(out, at - start, from, from + take);
      at += take;
    }
    return out;
  }

  /** Public read of a range that the stream has already received. */
  read(start, endExclusive) {
    return this.readLocal(start, endExclusive) || this._tail(start, endExclusive);
  }

  /**
   * Wait until [start, endExclusive) has arrived. Resolves with the bytes, or
   * with null when the stream ended or died before reaching them - the caller
   * then falls back to a range request, which is the only honest answer.
   */
  awaitRange(start, endExclusive, { budgetMs = 0 } = {}) {
    if (this.closed) return Promise.resolve(null);
    if (endExclusive <= this.cursor) return Promise.resolve(this.read(start, endExclusive));
    if (endExclusive > this.demand) {
      this.demand = endExclusive;
      this._release();
    }
    const waiter = { start, end: endExclusive, resolve: null, timer: null };
    return new Promise((resolve) => {
      waiter.resolve = resolve;
      if (budgetMs > 0) {
        waiter.timer = setTimeout(() => {
          this._forget(waiter);
          resolve(this.read(start, endExclusive));
        }, budgetMs);
        if (waiter.timer.unref) waiter.timer.unref();
      }
      this.waiters.push(waiter);
    });
  }

  /** Stop the stream where it stands. Bytes already received stay readable. */
  close() {
    if (this.closed) return;
    this.closed = true;
    this._release();
    this._settle(null, false);
  }

  /** Begin reading. Returns a promise that resolves when the body is finished. */
  start() {
    if (this._running) return this._running;
    this._running = this._pump().catch((err) => {
      this.failed = err;
    }).finally(() => {
      this.done = true;
      this._release();
      this._settle(null, false);
      if (this.onEnd) {
        try {
          this.onEnd(this.failed ? 'failed' : 'done');
        } catch (_) { /* a listener cannot stop the stream */ }
      }
    });
    return this._running;
  }

  async _pump() {
    const reader = this.bodyReader();
    if (!reader) {
      this.failed = new Error('This response has no readable body');
      return;
    }
    try {
      while (!this.closed) {
        // Backpressure: do not run further than `aheadBytes` past demand. The
        // unread body stays at the server rather than in RAM.
        if (this.cursor - this.demand > this.aheadBytes) {
          await this._waitForDemand();
          continue;
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) this._accept(Buffer.isBuffer(value) ? value : Buffer.from(value));
      }
      if (!this.closed && this.length != null && this.cursor < this.length) {
        // A short body is a dropped connection, not the end of the document.
        this.failed = new Error(`Stream ended at ${this.cursor} of ${this.length} bytes`);
      }
    } finally {
      try { await reader.cancel(); } catch (_) { /* already closed */ }
    }
  }

  bodyReader() {
    if (!this._res) return null;
    if (this._res.body && typeof this._res.body.getReader === 'function') return this._res.body.getReader();
    return null;
  }

  _accept(chunk) {
    this.pending.push(chunk);
    this.pendingBytes += chunk.length;
    this.cursor += chunk.length;
    this._drainPending();
    if (this.onProgress) {
      const received = this.cursor;
      const total = this.length;
      try {
        this.onProgress({
          received,
          total,
          percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0
        });
      } catch (_) { /* progress is advisory */ }
    }
    this._settle(this.cursor - chunk.length, true);
  }

  _drainPending() {
    while (this.pendingBytes >= this.blockSize) {
      const joined = this.pending.length === 1 ? this.pending[0] : Buffer.concat(this.pending, this.pendingBytes);
      const block = joined.subarray(0, this.blockSize);
      const rest = joined.subarray(this.blockSize);
      const index = Math.floor((this.cursor - this.pendingBytes) / this.blockSize);
      this.blocks.set(index, block);
      if (this.onBlock) {
        try { this.onBlock(index * this.blockSize, block); } catch (_) { /* cache write is best effort */ }
      }
      this.pending = rest.length ? [rest] : [];
      this.pendingBytes = rest.length;
      this._trim();
    }
  }

  /** Drop blocks far enough behind the cursor that disk is a better home. */
  _trim() {
    const keepFrom = this.cursor - this.retainBytes;
    if (keepFrom <= 0) return;
    for (const index of this.blocks.keys()) {
      if (index * this.blockSize + this.blockSize < keepFrom) this.blocks.delete(index);
    }
  }

  /** Tail of a partially received block, for readers close to the cursor. */
  _tail(start, endExclusive) {
    if (!this.pendingBytes) return null;
    const tailStart = this.cursor - this.pendingBytes;
    if (start < tailStart || endExclusive > this.cursor) return null;
    const joined = Buffer.concat(this.pending, this.pendingBytes);
    return Buffer.from(joined.subarray(start - tailStart, endExclusive - tailStart));
  }

  _settle(_arrivedAt, canRead) {
    if (!this.waiters.length) return;
    const ready = [];
    this.waiters = this.waiters.filter((w) => {
      if (w.end <= this.cursor) {
        ready.push(w);
        return false;
      }
      if (this.done || this.closed) {
        ready.push(w);
        return false;
      }
      return true;
    });
    for (const w of ready) {
      if (w.timer) clearTimeout(w.timer);
      let bytes = null;
      if (w.end <= this.cursor) {
        bytes = this.read(w.start, w.end);
      }
      w.resolve(bytes);
    }
  }

  _forget(waiter) {
    const at = this.waiters.indexOf(waiter);
    if (at !== -1) this.waiters.splice(at, 1);
  }

  _waitForDemand() {
    if (this.demand > this.cursor - this.aheadBytes) return Promise.resolve();
    return new Promise((resolve) => {
      this._wake = () => {
        this._wake = null;
        resolve();
      };
    });
  }

  _release() {
    if (this._wake) this._wake();
  }

  attach(res) {
    this._res = res;
    return this;
  }
}

/**
 * Open a continuous body stream for `url`.
 *
 * `startByte` is aligned down to a block boundary and requested as a suffix
 * range, so a resume begins exactly where the cache stopped instead of
 * re-downloading what is already on disk.
 *
 * Returns `{ stream, response, descriptor }`. The descriptor comes from the
 * response headers alone, which is the point: the open costs one request and
 * that same request is already delivering bytes by the time it resolves.
 */
async function openBodyStream(url, {
  signal = null,
  headers = {},
  startByte = 0,
  onBlock = null,
  onProgress = null,
  onEnd = null,
  aheadBytes = DEFAULT_AHEAD,
  retainBytes = DEFAULT_RETAIN,
  blockSize = DEFAULT_BLOCK,
  fetchImpl = fetch
} = {}) {
  const alignedStart = Math.max(0, Math.floor(startByte / blockSize) * blockSize);
  const res = await fetchImpl(url, {
    redirect: 'follow',
    signal,
    headers: {
      // Byte offsets must mean what they say, and a PDF is already compressed.
      'Accept-Encoding': 'identity',
      ...(alignedStart > 0 ? { Range: `bytes=${alignedStart}-` } : {}),
      ...headers
    }
  });
  const rangeHeader = res.headers.get('content-range');
  const range = rangeHeader ? /bytes\s+(\d+)-(\d+)\/(\d+)/.exec(rangeHeader) : null;
  const lengthHeader = res.headers.get('content-length');
  const total = range ? Number(range[3]) : (lengthHeader ? Number(lengthHeader) : null);
  const offset = range ? Number(range[1]) : (res.status === 206 ? alignedStart : 0);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  // Drive answers a plain GET with 200 and still advertises range support; the
  // header is the honest signal, and the status is the one that proves it.
  const acceptRanges = (res.headers.get('accept-ranges') || '').toLowerCase();
  const supportsRange = (res.status === 206 && !!range) || acceptRanges.includes('bytes');
  const stream = new BodyStream(res, {
    length: total,
    base: offset,
    blockSize,
    aheadBytes,
    retainBytes,
    onBlock,
    onProgress,
    onEnd,
    signal
  }).attach(res);
  stream.start();
  return {
    stream,
    response: res,
    descriptor: {
      finalUrl: res.url || url,
      status: res.status,
      length: total,
      base: offset,
      contentType,
      etag: res.headers.get('etag'),
      lastModified: res.headers.get('last-modified'),
      supportsRange
    }
  };
}

module.exports = {
  BodyStream,
  openBodyStream,
  DEFAULT_BLOCK,
  DEFAULT_AHEAD,
  DEFAULT_RETAIN
};
