/* ============================================================================
   The parallel download queue.

   Why this exists as a module of its own: the app already downloads papers
   (finder batch) and books (Anna's Archive), but both are entered from a single
   record at a time, and a "download these twelve" action used to mean twelve
   clicks. This is the piece that turns a selection into N concurrent jobs with
   one honest progress model.

   Contract:

     - `add(jobs)` never throws for a bad job; the job is recorded as failed with
       a reason, because a batch of twelve should not be lost to one malformed
       row;
     - a job's executor receives `{ signal, report }` and does the actual I/O, so
       this module stays pure and testable (arXiv PDFs, Anna's Archive records and
       plain URLs are three executors, not three copies of a queue);
     - concurrency is global, `perHost` bounds a single mirror, and the two are
       enforced by counting *running* jobs, never by pre-slicing the list, so a
       slow host does not starve the others;
     - retries are jittered and only for failures that a second attempt could
       fix (`retryable !== false`);
     - `speed()` reports bytes per second over a short window, so the UI can show
       a real number during a download instead of a spinner;
     - cancellation is cooperative: the job's `signal` aborts, the item is marked
       `cancelled`, and the worker slot is released immediately.
   ========================================================================== */

const { DOWNLOAD_LIMITS } = require('./constants');

/** Deterministic jitter: a fixed seed per attempt keeps tests reproducible. */
function jitter(attempt, seed) {
  const x = Math.sin((attempt + 1) * 12.9898 + (seed || 0) * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function hostOf(url) {
  const text = String(url || '');
  const match = /^https?:\/\/([^/?#]+)/i.exec(text);
  return match ? match[1].toLowerCase() : 'local';
}

function createDownloadQueue({
  executors = {},
  concurrency = DOWNLOAD_LIMITS.defaultConcurrency,
  perHost = DOWNLOAD_LIMITS.perHost,
  maxAttempts = DOWNLOAD_LIMITS.maxAttempts,
  retryBaseMs = DOWNLOAD_LIMITS.retryBaseMs,
  historySize = DOWNLOAD_LIMITS.historySize,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  onChange = () => {},
  log = () => {}
} = {}) {
  const items = [];
  const running = new Map(); // id -> { controller, host }
  const speedSamples = []; // { at, bytes }
  let seq = 0;
  let paused = false;
  let pumping = false;
  let idleWaiters = [];

  const clampConcurrency = (n) => {
    const numeric = Number(n);
    const value = Number.isFinite(numeric) ? Math.trunc(numeric) : DOWNLOAD_LIMITS.defaultConcurrency;
    return Math.max(DOWNLOAD_LIMITS.minConcurrency, Math.min(DOWNLOAD_LIMITS.maxConcurrency, value));
  };

  let limit = clampConcurrency(concurrency);

  function snapshotItem(item) {
    const elapsed = item.startedAt && item.finishedAt ? item.finishedAt - item.startedAt : item.startedAt ? now() - item.startedAt : 0;
    return {
      id: item.id,
      kind: item.kind,
      label: item.label,
      detail: item.detail || '',
      url: item.url || null,
      host: item.host,
      state: item.state,
      attempts: item.attempts,
      bytes: item.bytes,
      total: item.total,
      percent: item.total > 0 ? Math.min(100, Math.round((item.bytes / item.total) * 100)) : null,
      elapsedMs: elapsed,
      error: item.error || null,
      message: item.message || null,
      result: item.result || null,
      startedAt: item.startedAt || null,
      finishedAt: item.finishedAt || null
    };
  }

  function stats() {
    const all = items;
    const count = (state) => all.filter((i) => i.state === state).length;
    const bytes = all.reduce((sum, i) => sum + (i.bytes || 0), 0);
    return {
      total: all.length,
      queued: count('queued'),
      running: count('running'),
      done: count('done'),
      failed: count('failed'),
      cancelled: count('cancelled'),
      bytes,
      bytesPerSecond: speed(),
      concurrency: limit,
      perHost,
      paused,
      active: running.size
    };
  }

  function speed() {
    const cutoff = now() - 3000;
    while (speedSamples.length && speedSamples[0].at < cutoff) speedSamples.shift();
    if (speedSamples.length < 2) return 0;
    const first = speedSamples[0];
    const last = speedSamples[speedSamples.length - 1];
    const dt = (last.at - first.at) / 1000;
    if (dt <= 0) return 0;
    return Math.max(0, Math.round((last.bytes - first.bytes) / dt));
  }

  function status() {
    return {
      items: items.map(snapshotItem).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0) || a.id.localeCompare(b.id)),
      stats: stats()
    };
  }

  function emit() {
    try {
      onChange(status());
    } catch (err) {
      log(`[discovery] queue listener failed: ${err && err.message}`);
    }
  }

  function trimHistory() {
    const finished = items.filter((i) => i.state === 'done' || i.state === 'failed' || i.state === 'cancelled');
    const excess = finished.length - historySize;
    if (excess <= 0) return;
    const drop = new Set(finished.slice(0, excess).map((i) => i.id));
    for (let i = items.length - 1; i >= 0; i -= 1) if (drop.has(items[i].id)) items.splice(i, 1);
  }

  function add(jobs) {
    const list = Array.isArray(jobs) ? jobs : [jobs];
    const created = [];
    for (const job of list) {
      if (!job || typeof job !== 'object') continue;
      const kind = String(job.kind || '');
      if (!executors[kind]) {
        seq += 1;
        const id = `job-${seq}`;
        items.push({
          id,
          kind: kind || 'unknown',
          label: String(job.label || 'Untitled download'),
          detail: String(job.detail || ''),
          url: null,
          host: 'local',
          payload: null,
          state: 'failed',
          attempts: 0,
          bytes: 0,
          total: 0,
          error: `There is no downloader for “${kind || 'this kind'}”.`,
          startedAt: null,
          finishedAt: now()
        });
        created.push(id);
        continue;
      }
      seq += 1;
      const id = `job-${seq}`;
      const url = /^https?:\/\//i.test(String(job.url || '')) ? String(job.url) : null;
      items.push({
        id,
        kind,
        label: String(job.label || 'Untitled download'),
        detail: String(job.detail || ''),
        url,
        host: job.host ? String(job.host) : hostOf(url),
        payload: job.payload || {},
        state: 'queued',
        attempts: 0,
        bytes: 0,
        total: 0,
        error: null,
        result: null,
        startedAt: null,
        finishedAt: null
      });
      created.push(id);
    }
    trimHistory();
    emit();
    void pump();
    return created;
  }

  function hostBusy(host) {
    let count = 0;
    for (const entry of running.values()) if (entry.host === host) count += 1;
    return count;
  }

  function nextJob() {
    for (const item of items) {
      if (item.state !== 'queued') continue;
      if (hostBusy(item.host) >= perHost) continue;
      return item;
    }
    return null;
  }

  async function run(item) {
    const executor = executors[item.kind];
    const controller = new AbortController();
    item.state = 'running';
    item.attempts += 1;
    item.startedAt = item.startedAt || now();
    item.error = null;
    running.set(item.id, { controller, host: item.host });
    emit();

    const report = (progress = {}) => {
      const bytes = Number(progress.bytes);
      const total = Number(progress.total);
      if (Number.isFinite(bytes) && bytes >= 0) {
        item.bytes = bytes;
        speedSamples.push({ at: now(), bytes: items.reduce((s, i) => s + (i.bytes || 0), 0) });
        if (speedSamples.length > 240) speedSamples.shift();
      }
      if (Number.isFinite(total) && total > 0) item.total = total;
      if (progress.message) item.message = String(progress.message);
      emit();
    };

    try {
      const result = await executor(item.payload || {}, {
        signal: controller.signal,
        report,
        item: snapshotItem(item)
      });
      if (item.state === 'running') {
        item.state = 'done';
        item.result = result == null ? null : result;
        if (result && Number.isFinite(result.bytes)) item.bytes = result.bytes;
        if (result && Number.isFinite(result.total)) item.total = result.total;
        item.finishedAt = now();
      }
    } catch (err) {
      const retryable = !(err && err.retryable === false) && !(err && err.name === 'AbortError');
      if (controller.signal.aborted) {
        item.state = 'cancelled';
        item.finishedAt = now();
        item.message = 'Cancelled';
      } else if (retryable && item.attempts < maxAttempts) {
        item.state = 'queued';
        const delay = Math.round(retryBaseMs * Math.pow(2, item.attempts - 1) * (0.6 + jitter(item.attempts, item.id.length)));
        item.message = `Retrying in ${delay} ms`;
        emit();
        await sleep(delay);
      } else {
        item.state = 'failed';
        item.error = (err && err.message) || 'Download failed';
        item.finishedAt = now();
      }
    } finally {
      running.delete(item.id);
      emit();
      void pump();
    }
  }

  async function pump() {
    if (pumping || paused) {
      if (!pumping && paused) settleIfIdle();
      return;
    }
    pumping = true;
    try {
      while (!paused) {
        while (running.size < limit) {
          const item = nextJob();
          if (!item) break;
          void run(item);
          // `run` marks the item running synchronously before its first await,
          // so the next `nextJob` call sees the updated host counts.
        }
        if (running.size === 0 && !items.some((i) => i.state === 'queued')) break;
        await sleep(10);
        if (running.size === 0 && !items.some((i) => i.state === 'queued')) break;
      }
    } finally {
      pumping = false;
      settleIfIdle();
    }
  }

  function settleIfIdle() {
    const busy = running.size > 0 || items.some((i) => i.state === 'queued');
    if (busy || paused) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve(status());
  }

  function drain() {
    return new Promise((resolve) => {
      idleWaiters.push(resolve);
      void pump();
      // Nothing to do at all is still "idle".
      if (!items.some((i) => i.state === 'queued') && running.size === 0) settleIfIdle();
    });
  }

  function find(id) {
    return items.find((i) => i.id === id) || null;
  }

  function cancel(id) {
    const item = find(id);
    if (!item) return false;
    if (item.state === 'queued') {
      item.state = 'cancelled';
      item.finishedAt = now();
      item.message = 'Cancelled before it started';
      emit();
      settleIfIdle();
      return true;
    }
    const entry = running.get(id);
    if (entry) {
      entry.controller.abort();
      item.state = 'cancelled';
      item.finishedAt = now();
      emit();
      settleIfIdle();
      return true;
    }
    return false;
  }

  function cancelAll() {
    for (const item of items) {
      if (item.state === 'queued' || item.state === 'running') cancel(item.id);
    }
    return status();
  }

  function retryFailed() {
    const ids = [];
    for (const item of items) {
      if (item.state !== 'failed') continue;
      item.state = 'queued';
      item.attempts = 0;
      item.error = null;
      item.finishedAt = null;
      ids.push(item.id);
    }
    if (ids.length) {
      emit();
      void pump();
    }
    return ids;
  }

  function clearFinished() {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const state = items[i].state;
      if (state === 'done' || state === 'failed' || state === 'cancelled') items.splice(i, 1);
    }
    emit();
    return status();
  }

  function pause() {
    paused = true;
    emit();
    return stats();
  }

  function resume() {
    paused = false;
    emit();
    void pump();
    return stats();
  }

  function setConcurrency(n) {
    limit = clampConcurrency(n);
    emit();
    void pump();
    return limit;
  }

  return {
    add,
    status,
    stats,
    drain,
    cancel,
    cancelAll,
    retryFailed,
    clearFinished,
    pause,
    resume,
    setConcurrency,
    concurrency: () => limit,
    dispose() {
      cancelAll();
    }
  };
}

module.exports = { createDownloadQueue, hostOf, jitter, DOWNLOAD_LIMITS };
