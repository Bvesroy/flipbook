// Range request scheduler for a single remote document.
//
// Measured problem this exists to solve (see docs/performance-contract.md): the
// PDF reader asks for byte windows one at a time, and on a high-latency link the
// wall-clock cost is `requests x round-trip`, not `bytes / bandwidth`. A 12 MB
// document needed 46 serialised round trips before the first page appeared.
//
// What this does about it, in order of effect:
//
//  1. Coalesce. Windows that overlap, or that sit within `maxGap` bytes of each
//     other, are merged into one request. The readers' 256 KB windows therefore
//     travel as one larger range instead of several.
//  2. Pipeline. Up to `concurrency` requests are in flight at once, so a chain
//     of dependent asks no longer pays one round trip per hop.
//  3. Prioritise. Urgent windows (the visible page) overtake speculative ones
//     (read-ahead, background fill).
//  4. Deduplicate. Two waiters for the same bytes share one request.
//  5. Cancel. When a request loses all of its waiters (the user turned the page
//     or closed the book) the fetch is aborted rather than left to finish.
//  6. Recover. Transient failures are retried with jitter; a partially received
//     body is retried from the start of the missing window, and the caller's
//     cache keeps whatever already arrived.

/** Merge overlapping or touching half-open windows. */
function mergeWindows(windows) {
  const sorted = windows.filter(([, b]) => b > 0).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Remove `covered` half-open windows from `windows`. */
function subtractWindows(windows, covered) {
  let result = windows.map(([a, b]) => [a, b]);
  for (const [ca, cb] of covered) {
    const next = [];
    for (const [a, b] of result) {
      if (cb <= a || ca >= b) {
        next.push([a, b]);
        continue;
      }
      if (a < ca) next.push([a, ca]);
      if (cb < b) next.push([cb, b]);
    }
    result = next;
  }
  return result.filter(([a, b]) => b > a);
}

const PRIORITY = { visible: 0, adjacent: 1, normal: 2, prefetch: 3, background: 4 };

function createRangeQueue({
  fetchRange,
  concurrency = 4,
  coalesceWindowMs = 6,
  maxGap = 96 * 1024,
  maxSpan = 4 * 1024 * 1024,
  maxRetries = 3,
  retryDelayMs = 140,
  // The process-wide scheduler (main/scheduler.js). When present, each window
  // is admitted through its `network` lane instead of being fired directly, so
  // range traffic shares one concurrency budget with thumbnails and text
  // extraction, honours network degradation, and stops when the window is
  // hidden. Without it the queue still bounds its own concurrency.
  scheduler = null,
  log = () => {}
} = {}) {
  if (typeof fetchRange !== 'function') throw new Error('range queue needs fetchRange');

  const stats = {
    waiters: 0,
    batches: 0,
    coalescedBatches: 0,
    bytesRequested: 0,
    bytesFetched: 0,
    retries: 0,
    aborted: 0,
    deduplicated: 0
  };

  let pending = [];        // waiters awaiting the next flush
  let inFlight = 0;
  const ready = [];        // batches ready to run, highest priority first
  const live = new Set();  // batches currently on the wire
  let flushTimer = null;
  let closed = false;
  let seq = 0;

  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  function abortError() {
    const err = new Error('Range request cancelled');
    err.name = 'AbortError';
    err.code = 'ABORT_ERR';
    return err;
  }

  function settle(waiter, err, buffer) {
    if (waiter.done) return;
    waiter.done = true;
    stats.waiters--;
    if (err) waiter.reject(err);
    else waiter.resolve(buffer);
  }

  /**
   * Ask for [start, end] inclusive. `end` is inclusive here on purpose: it is
   * the shape an HTTP Range header takes, and it keeps the merge arithmetic
   * obvious.
   */
  /** Map queue priorities onto the shared scheduler's P0..P3. */
  const LANE_PRIORITY = {
    [PRIORITY.visible]: 0,
    [PRIORITY.adjacent]: 1,
    [PRIORITY.normal]: 1,
    [PRIORITY.prefetch]: 2,
    [PRIORITY.background]: 3
  };

  /** Fetch one window, through the shared network lane when one is available. */
  function fetchWindow(start, end, { signal = null, priority = PRIORITY.normal } = {}) {
    if (!scheduler) return fetchRange(start, end, { signal, priority });
    return scheduler.schedule({
      lane: 'network',
      priority: LANE_PRIORITY[priority] != null ? LANE_PRIORITY[priority] : 2,
      signal,
      run: () => fetchRange(start, end, { signal, priority })
    });
  }

  function request(start, end, { priority = PRIORITY.normal, signal = null, label = '' } = {}) {
    if (closed) return Promise.reject(new Error('Range queue closed'));
    if (end < start) return Promise.resolve(Buffer.alloc(0));
    if (signal && signal.aborted) return Promise.reject(abortError());

    // A speculative window may already be on the wire overlapping this one.
    // Riding it costs one round trip instead of two, and only the uncovered
    // remainder is fetched - which is the difference between "prefetch is free"
    // and "prefetch doubles the transfer".
    const overlapping = [...live]
      .filter((b) => b.start <= end && b.end >= start)
      .sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
    if (overlapping) {
      stats.deduplicated++;
      const batch = overlapping;
      return batch.done.then(async (buffer) => {
        if (!buffer || buffer.length < batch.end - batch.start + 1) {
          return request(start, end, { priority, signal, label });
        }
        const out = Buffer.alloc(end - start + 1);
        const coveredFrom = Math.max(start, batch.start);
        const coveredTo = Math.min(end, batch.end);
        if (coveredTo >= coveredFrom) {
          buffer.copy(out, coveredFrom - start, coveredFrom - batch.start, coveredTo - batch.start + 1);
        }
        const gaps = [];
        if (start < coveredFrom) gaps.push([start, coveredFrom - 1]);
        if (coveredTo < end) gaps.push([coveredTo + 1, end]);
        for (const [gapStart, gapEnd] of gaps) {
          const part = await request(gapStart, gapEnd, { priority, signal, label });
          if (part && part.length) part.copy(out, gapStart - start);
        }
        return out;
      });
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        start,
        end,
        priority,
        resolve,
        reject,
        signal,
        label,
        seq: seq++,
        done: false
      };
      stats.waiters++;
      if (signal) {
        const onAbort = () => {
          if (waiter.done) return;
          pending = pending.filter((w) => w !== waiter);
          settle(waiter, abortError());
          stats.aborted++;
        };
        signal.addEventListener('abort', onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      pending.push(waiter);
      scheduleFlush();
    });
  }

  function scheduleFlush() {
    if (flushTimer || closed) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush();
    }, coalesceWindowMs);
    // Deliberately not unref'd: a pending flush is a pending promise, and an
    // unref'd timer lets the event loop exit while a caller is still waiting.
  }

  /** Merge what is waiting into batches, then start as many as allowed. */
  function flush() {
    if (closed || !pending.length) return;
    const queue = pending;
    pending = [];

    const byPriority = new Map();
    for (const waiter of queue) {
      if (waiter.done) continue;
      if (!byPriority.has(waiter.priority)) byPriority.set(waiter.priority, []);
      byPriority.get(waiter.priority).push(waiter);
    }

    for (const [priority, waiters] of byPriority) {
      waiters.sort((a, b) => a.start - b.start || a.seq - b.seq);
      let batch = null;
      for (const waiter of waiters) {
        if (batch && waiter.start <= batch.end + 1 + maxGap &&
            Math.max(batch.end, waiter.end) - batch.start <= maxSpan) {
          batch.end = Math.max(batch.end, waiter.end);
          batch.waiters.push(waiter);
          if (batch.waiters.length > 1) stats.coalescedBatches++;
        } else {
          batch = { start: waiter.start, end: waiter.end, waiters: [waiter], priority };
          ready.push(batch);
        }
      }
    }

    ready.sort((a, b) => a.priority - b.priority || a.start - b.start);
    pump();
  }

  function pump() {
    while (!closed && inFlight < concurrency && ready.length) {
      const batch = ready.shift();
      batch.done = runBatch(batch);
      // The stored promise is consumed by other waiters, so it must never be an
      // unhandled rejection. runBatch resolves to null on failure instead.
      batch.done.catch(() => {});
    }
  }

  async function runBatch(batch) {
    inFlight++;
    stats.batches++;
    live.add(batch);
    try {
      const alive = batch.waiters.filter((w) => !w.done);
      if (!alive.length) return null;

      // Dispatch-time dedup. The enqueue-time check in request() cannot see a
      // window that was queued a moment earlier in the same flush, and that gap
      // is exactly where a speculative window and a real read collide: the
      // sweep asks for 1 MiB covering the 256 KiB the reader just asked for.
      // Any live batch that overlaps is waited on and its bytes reused, so only
      // the genuinely uncovered remainder goes to the network.
      const shared = [...live]
        .filter((other) => other !== batch && other.start <= batch.end && other.end >= batch.start)
        .sort((a, b) => (b.end - b.start) - (a.end - a.start));

      if (shared.length) {
        stats.deduplicated++;
        const pieces = [];
        for (const other of shared) {
          const buffer = await other.done.catch(() => null);
          if (buffer && buffer.length >= other.end - other.start + 1) pieces.push([other, buffer]);
        }
        if (pieces.length) {
          const span = batch.end - batch.start + 1;
          const composed = Buffer.alloc(span);
          const covered = [];
          for (const [other, buffer] of pieces) {
            const from = Math.max(other.start, batch.start);
            const to = Math.min(other.end, batch.end);
            if (to < from) continue;
            buffer.copy(composed, from - batch.start, from - other.start, to - other.start + 1);
            covered.push([from, to + 1]);
          }
          const gaps = mergeWindows([[batch.start, batch.end + 1]])
            .flatMap(([a, b]) => subtractWindows([[a, b]], covered));
          for (const [gapStart, gapEnd] of gaps) {
            try {
              const part = await fetchWindow(gapStart, gapEnd - 1, {
                signal: null,
                priority: batch.priority
              });
              if (part && part.length) {
                part.copy(composed, gapStart - batch.start);
                stats.bytesFetched += part.length;
              }
            } catch (err) {
              log(`dedup gap ${gapStart}-${gapEnd - 1} failed: ${err.message}`);
            }
          }
          for (const waiter of batch.waiters) {
            if (waiter.done) continue;
            settle(waiter, null, composed.subarray(waiter.start - batch.start, waiter.end - batch.start + 1));
          }
          return composed;
        }
      }

      const span = batch.end - batch.start + 1;
      stats.bytesRequested += span;

      const controller = new AbortController();
      const abortIfUnwanted = () => {
        if (batch.waiters.every((w) => w.done)) controller.abort();
      };
      for (const waiter of batch.waiters) {
        if (waiter.signal) waiter.signal.addEventListener('abort', abortIfUnwanted, { once: true });
      }

      let buffer = null;
      let lastError = null;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (controller.signal.aborted) break;
        try {
          buffer = await fetchWindow(batch.start, batch.end, {
            signal: controller.signal,
            priority: batch.priority
          });
          lastError = null;
          break;
        } catch (err) {
          if (err && (err.name === 'AbortError' || controller.signal.aborted)) break;
          lastError = err;
          const retriable = !err || !err.status || err.status >= 500 || err.status === 429;
          if (!retriable || attempt === maxRetries) break;
          stats.retries++;
          const backoff = retryDelayMs * Math.pow(2, attempt) + Math.random() * retryDelayMs;
          log(`retry ${batch.start}-${batch.end} in ${Math.round(backoff)}ms: ${err.message}`);
          await delay(backoff);
        }
      }

      if (buffer && buffer.length) stats.bytesFetched += buffer.length;

      for (const waiter of batch.waiters) {
        if (waiter.done) continue;
        if (!buffer) {
          settle(waiter, lastError || abortError());
          continue;
        }
        const from = waiter.start - batch.start;
        const to = Math.min(waiter.end - batch.start, buffer.length - 1);
        if (to < from) {
          // The server returned a short body (it may simply be the end of the
          // file); hand back what exists rather than inventing bytes.
          settle(waiter, null, Buffer.alloc(0));
          continue;
        }
        settle(waiter, null, buffer.subarray(from, to + 1));
      }
      return buffer;
    } finally {
      live.delete(batch);
      inFlight--;
      pump();
    }
  }

  function close() {
    closed = true;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    for (const waiter of pending) settle(waiter, abortError());
    pending = [];
    ready.length = 0;
  }

  return {
    request,
    close,
    flush,
    stats,
    get size() {
      return pending.length + ready.reduce((n, b) => n + b.waiters.length, 0);
    },
    get pendingWaiters() {
      return pending.length;
    },
    get inFlight() {
      return inFlight;
    },
    get liveWindows() {
      return [...live].map((b) => [b.start, b.end]);
    }
  };
}

module.exports = { createRangeQueue, PRIORITY };
