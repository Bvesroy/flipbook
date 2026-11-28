/* ============================================================================
   Batch 1 — Knowledge Intelligence Foundation: durable background jobs.

   This engine is the scheduling substrate for every Batch 1 background task:
   incremental extraction, connection rebuilds, gap detection and any future
   indexer work. It keeps job state in `ki_jobs` through the kintel store, runs
   handlers through the central scheduler when one is available, and degrades to
   an explicitly-invoked batch runner when it is not.

   Concurrency discipline:
     - job state is claimed in one synchronous read-modify-write block, so two
       concurrent `runPending()` calls can never claim the same job;
     - a job is owned by exactly one AbortController while active, and that same
       controller is handed to the scheduler as its cancellation signal;
     - explicit cancellation is recorded in a set and never overwritten by a
       late handler resolution;
     - retries wait out a *real* cancellable delay before requeueing, and every
       attempt is capped, so a permanently failing handler cannot spin.
   ========================================================================== */

'use strict';

const CAVEAT = 'Background jobs run on this machine. A failed job keeps its error and attempt count and is retried only up to a bounded limit.';

/** Full-jitter exponential backoff, matching research/agents/scheduler.js. */
function backoffDelay(baseMs, attempt, capMs = 30000, random = Math.random) {
  const window = Math.min(capMs, baseMs * (2 ** Math.max(0, attempt - 1)));
  return Math.round(random() * window);
}

function errorMessage(err) {
  if (err && typeof err.message === 'string' && err.message) return err.message;
  return String(err == null ? 'job failed' : err);
}

/** Resolve early when the signal aborts; a backoff wait is never a dead end. */
function sleepCancellable(ms, signal, sleep) {
  if (!signal || typeof signal.addEventListener !== 'function') return Promise.resolve(sleep(ms));
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', finish);
      resolve();
    };
    signal.addEventListener('abort', finish, { once: true });
    Promise.resolve().then(() => sleep(ms)).then(finish, finish);
  });
}

/** Propagate an external (scheduler) abort into the job's own controller. */
function linkSignal(external, controller) {
  if (!external || typeof external.addEventListener !== 'function') return () => {};
  if (external.aborted) {
    controller.abort();
    return () => {};
  }
  const onAbort = () => controller.abort();
  external.addEventListener('abort', onAbort, { once: true });
  return () => external.removeEventListener('abort', onAbort);
}

function createKintelJobs({
  db,
  store,
  contracts,
  deps,
  emit = () => {},
  log = () => {}
} = {}) {
  const handlers = new Map();
  /** key -> AbortController. One owner per active job, including retry waits. */
  const controllers = new Map();
  /** keys waiting out a backoff; not claimable by another batch. */
  const retryingKeys = new Set();
  /** explicit cancellations; terminal and never overwritten by a late result. */
  const cancelledKeys = new Set();

  const safeEmit = (event) => {
    try {
      if (typeof emit === 'function') emit(event);
    } catch (err) {
      try { log(`[kintel] jobs event handler failed: ${errorMessage(err)}`); } catch (_) { /* logger is best effort */ }
    }
  };
  const safeLog = (message) => {
    try { if (typeof log === 'function') log(message); } catch (_) { /* no logger */ }
  };

  function emitEvent(event) {
    safeEmit({ type: 'jobs:event', key: event.key, kind: event.kind || null, event: event.event, state: event.state, attempt: event.attempt || 0, error: event.error || null, caveat: CAVEAT });
  }
  function emitProgress(key, done, total, detail = {}) {
    // key/done/total are authoritative; a handler cannot overwrite them.
    safeEmit({ type: 'jobs:progress', ...detail, key, done, total });
  }

  function hasStore() {
    return Boolean(store && typeof store.setJob === 'function' && typeof store.listJobs === 'function');
  }
  function batchLimit() {
    const limit = contracts && contracts.LIMITS ? Number(contracts.LIMITS.jobBatch) : 20;
    return Math.max(1, Number.isFinite(limit) ? limit : 20);
  }
  function isCancelled(key) {
    return cancelledKeys.has(key);
  }

  /** Register a real async handler for a job kind. */
  function registerHandler(kind, fn) {
    const name = String(kind || '');
    if (!name) return { ok: false, reason: 'missing-kind' };
    if (typeof fn !== 'function') return { ok: false, reason: 'invalid-handler', kind: name };
    handlers.set(name, fn);
    return { ok: true, kind: name };
  }

  /**
   * Persist a job and, when a scheduler exists, hand it to the cpu/disk lane.
   * With no scheduler this is still a durable pending row: callers can invoke
   * `runPending()` themselves, so nothing throws in degraded mode.
   */
  function enqueue(record = {}) {
    if (!hasStore()) return { ok: false, reason: 'store-unavailable' };
    const key = String(record.key || '');
    if (!key) return { ok: false, reason: 'missing-key' };
    const kind = String(record.kind || 'job');
    const payload = record.payload && typeof record.payload === 'object' ? record.payload : {};

    // Re-enqueueing a key that is already owned is a duplicate request, not a
    // fresh job. Resetting it here would abort a running handler and lose its
    // attempt count; the scheduler's key-based dedupe expects idempotence.
    if (controllers.has(key) || retryingKeys.has(key)) {
      return { ok: true, key, kind, scheduled: true, duplicate: true };
    }

    cancelledKeys.delete(key);
    retryingKeys.delete(key);
    const previous = controllers.get(key);
    if (previous && !previous.signal.aborted) previous.abort(new Error('Job replaced'));
    controllers.delete(key);

    try {
      store.setJob({ key, kind, state: 'pending', attempts: 0, payload, error: null });
    } catch (err) {
      return { ok: false, reason: 'store-error', error: errorMessage(err) };
    }
    emitEvent({ key, kind, event: 'queued', state: 'pending', attempt: 0 });

    const scheduler = deps && deps.scheduler;
    if (!scheduler || typeof scheduler.schedule !== 'function') {
      return { ok: true, key, kind, scheduled: false };
    }

    const controller = new AbortController();
    controllers.set(key, controller);
    const lane = record.lane === 'disk' ? 'disk' : 'cpu';
    const timeoutMs = Math.max(1000, Number(record.timeoutMs) || 60000);
    try {
      const scheduled = scheduler.schedule({
        key: `kintel-job:${key}`,
        lane,
        priority: 3,
        signal: controller.signal,
        timeoutMs,
        // Dedupe is by key in the scheduler; the returned promise is the same
        // one a second enqueue would receive, so it must be observed.
        run: (ctx) => runPending({
          keys: [key],
          signal: ctx && ctx.signal,
          source: 'scheduler',
          timeoutMs
        })
      });
      if (scheduled && typeof scheduled.catch === 'function') {
        scheduled.catch((err) => {
          // An abort is an expected outcome of cancel(); everything else is a
          // scheduling problem that must not become an unhandled rejection.
          if (err && err.name === 'AbortError') return;
          safeLog(`[kintel] job ${key} schedule failed: ${errorMessage(err)}`);
        });
      }
      return { ok: true, key, kind, scheduled: true, lane };
    } catch (err) {
      controllers.delete(key);
      safeLog(`[kintel] job ${key} could not be scheduled: ${errorMessage(err)}`);
      return { ok: true, key, kind, scheduled: false, reason: errorMessage(err) };
    }
  }

  /**
   * Claim up to LIMITS.jobBatch pending jobs atomically, then run each one to a
   * terminal state (including its bounded retries) before the batch resolves.
   */
  function claim(options) {
    const limit = batchLimit();
    const only = options.keys && options.keys.length
      ? new Set(options.keys.map((value) => String(value)))
      : null;
    const jobs = store.listJobs(500);
    const picked = [];
    for (const job of jobs) {
      if (picked.length >= limit) break;
      if (!job || job.state !== 'pending') continue;
      if (only && !only.has(job.key)) continue;
      if (controllers.has(job.key) || retryingKeys.has(job.key) || isCancelled(job.key)) continue;
      picked.push(job);
    }
    // One synchronous block: no await between the read and the writes, so a
    // second runPending() cannot see these rows as pending any more.
    const claimed = [];
    for (const job of picked) {
      const attempts = (Number(job.attempts) || 0) + 1;
      store.setJob({
        key: job.key,
        kind: job.kind,
        state: 'running',
        attempts,
        payload: job.payload,
        error: job.error
      });
      claimed.push({ ...job, attempts });
    }
    return claimed;
  }

  async function processJob(job, options, done, total) {
    const key = job.key;
    const kind = job.kind;
    const payload = job.payload;
    const maxAttempts = Math.max(1, Number(options.maxAttempts) || 3);
    const baseMs = Math.max(0, Number(options.backoffMs) || 100);
    const capMs = Math.max(baseMs, Number(options.capMs) || 2000);
    const sleep = typeof options.sleep === 'function' ? options.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const random = typeof options.random === 'function' ? options.random : Math.random;
    const external = options.signal;

    const controller = controllers.get(key) || new AbortController();
    controllers.set(key, controller);
    const unlink = linkSignal(external, controller);
    let attempt = Number(job.attempts) || 1;

    const detail = { phase: 'handler' };
    const progress = (value) => {
      if (isCancelled(key)) return;
      let patch;
      if (typeof value === 'number') patch = { percent: Math.max(0, Math.min(100, value <= 1 ? value * 100 : value)) };
      else if (value && typeof value === 'object') patch = { ...value };
      else patch = { message: String(value) };
      emitProgress(key, done(), total, { ...detail, ...patch });
    };

    try {
      for (;;) {
        if (isCancelled(key)) return { key, status: 'cancelled', attempts: attempt };
        if (external && external.aborted) {
          const message = 'Job cancelled by its scheduler signal';
          store.setJob({ key, kind, state: 'failed', attempts: attempt, payload, error: message });
          emitEvent({ key, kind, event: 'failed', state: 'failed', attempt, error: message });
          return { key, status: 'failed', attempts: attempt, error: message };
        }

        const handler = handlers.get(kind);
        if (typeof handler !== 'function') {
          const message = `No handler registered for job kind "${kind}"`;
          store.setJob({ key, kind, state: 'failed', attempts: attempt, payload, error: message });
          emitEvent({ key, kind, event: 'failed', state: 'failed', attempt, error: message });
          return { key, status: 'failed', attempts: attempt, error: message, reason: 'no-handler' };
        }

        let result;
        try {
          if (controller.signal.aborted) throw controller.signal.reason || new Error('Job aborted');
          result = await handler({ payload, signal: controller.signal, progress });
        } catch (err) {
          if (isCancelled(key)) return { key, status: 'cancelled', attempts: attempt };
          const message = errorMessage(err);
          const retryable = !(err && err.retryable === false) && !(err && err.name === 'AbortError' && external && external.aborted);

          store.setJob({ key, kind, state: 'failed', attempts: attempt, payload, error: message });
          emitEvent({ key, kind, event: 'failed', state: 'failed', attempt, error: message });

          if (!retryable || attempt >= maxAttempts || (external && external.aborted)) {
            return { key, status: 'failed', attempts: attempt, error: message };
          }

          const delay = backoffDelay(baseMs, attempt, capMs, random);
          emitEvent({ key, kind, event: 'retrying', state: 'failed', attempt, error: message, delay });
          retryingKeys.add(key);
          await sleepCancellable(delay, controller.signal, sleep);
          retryingKeys.delete(key);
          if (isCancelled(key) || (external && external.aborted)) {
            return { key, status: isCancelled(key) ? 'cancelled' : 'failed', attempts: attempt, error: message };
          }

          attempt += 1;
          store.setJob({ key, kind, state: 'running', attempts: attempt, payload, error: null });
          emitEvent({ key, kind, event: 'started', state: 'running', attempt });
          continue;
        }

        if (isCancelled(key)) return { key, status: 'cancelled', attempts: attempt };
        if (external && external.aborted) {
          const message = 'Job cancelled by its scheduler signal';
          store.setJob({ key, kind, state: 'failed', attempts: attempt, payload, error: message });
          emitEvent({ key, kind, event: 'failed', state: 'failed', attempt, error: message });
          return { key, status: 'failed', attempts: attempt, error: message };
        }
        store.setJob({ key, kind, state: 'done', attempts: attempt, payload, error: null });
        emitEvent({ key, kind, event: 'done', state: 'done', attempt, result });
        return { key, status: 'done', attempts: attempt, result };
      }
    } finally {
      unlink();
      retryingKeys.delete(key);
      if (controllers.get(key) === controller) controllers.delete(key);
    }
  }

  async function runPending(options = {}) {
    if (!hasStore()) return { ok: false, reason: 'store-unavailable', items: [] };
    let claimed;
    try {
      claimed = claim(options);
    } catch (err) {
      return { ok: false, reason: 'store-error', error: errorMessage(err), items: [] };
    }

    const total = claimed.length;
    let finished = 0;
    const items = [];
    for (const job of claimed) {
      // Sequential by design: SQLite writes are synchronous and short, and one
      // job at a time keeps progress events strictly ordered.
      // eslint-disable-next-line no-await-in-loop
      items.push(await processJob(job, options, () => finished, total));
      finished += 1;
      emitProgress(job.key, finished, total, { phase: 'batch' });
    }
    return {
      ok: true,
      total,
      processed: finished,
      done: items.filter((item) => item.status === 'done').length,
      failed: items.filter((item) => item.status === 'failed').length,
      cancelled: items.filter((item) => item.status === 'cancelled').length,
      items,
      caveat: CAVEAT
    };
  }

  function status() {
    if (!hasStore()) return { ok: false, reason: 'store-unavailable', summary: null, jobs: [] };
    try {
      const jobs = store.listJobs();
      const summary = { pending: 0, running: 0, done: 0, failed: 0, cancelled: 0 };
      for (const job of jobs) {
        if (Object.prototype.hasOwnProperty.call(summary, job.state)) summary[job.state] += 1;
      }
      return { ok: true, summary, jobs };
    } catch (err) {
      return { ok: false, reason: 'store-error', error: errorMessage(err), summary: null, jobs: [] };
    }
  }

  /** Abort an active job and persist its cancellation. */
  function cancel(key) {
    if (!hasStore()) return { ok: false, reason: 'store-unavailable' };
    const k = String(key || '');
    let job;
    try {
      job = store.getJob(k);
    } catch (err) {
      return { ok: false, reason: 'store-error', error: errorMessage(err) };
    }
    if (!job) return { ok: false, reason: 'not-found', key: k };

    const controller = controllers.get(k);
    const active = job.state === 'running' || job.state === 'pending' || retryingKeys.has(k) || Boolean(controller);
    if (!active) return { ok: false, reason: 'not-active', key: k, state: job.state };

    cancelledKeys.add(k);
    retryingKeys.delete(k);
    if (controller && !controller.signal.aborted) controller.abort(new Error('Job cancelled'));
    // Release ownership so an explicit re-enqueue of this key is a fresh job.
    if (controllers.get(k) === controller) controllers.delete(k);
    try {
      store.setJob({ key: k, kind: job.kind, state: 'cancelled', attempts: job.attempts, payload: job.payload, error: job.error });
    } catch (err) {
      return { ok: false, reason: 'store-error', error: errorMessage(err) };
    }
    emitEvent({ key: k, kind: job.kind, event: 'cancelled', state: 'cancelled', attempt: job.attempts, error: job.error });
    return { ok: true, key: k, state: 'cancelled', aborted: Boolean(controller) };
  }

  return {
    enqueue,
    runPending,
    status,
    cancel,
    registerHandler,
    backoffDelay
  };
}

module.exports = { createKintelJobs };
