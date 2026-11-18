/* ============================================================================
   Centralised loading scheduler.

   Every unit of background work in Flipbook — a cloud byte range, a PDF page
   render, a thumbnail raster, a metadata read, a prefetch, a cache sweep — goes
   through this one object. It exists so that the application has a single answer
   to three questions that used to be answered in five different places:

     What runs next?          priority queue, P0 to P3
     How much runs at once?   per-lane adaptive limits, scaled by memory pressure
     Is this work still wanted?  dedupe by key, cancellation by key/signal

   Design notes that matter for correctness:

   - Requests are deduplicated by `key`. Two callers asking for the same
     thumbnail get the same promise and one unit of work. The key is removed the
     moment the task settles, so a later request is fresh work.
   - Cancellation is cooperative. The scheduler always rejects the caller's
     promise with an AbortError as soon as the caller aborts, whether or not the
     task has started; the running function also receives an AbortSignal so it
     can stop its own I/O.
   - Backpressure evicts background work rather than growing without bound. When
     the queue is full, a P3 arrival is rejected first, then the oldest queued P3
     is dropped to make room. Interactive work (P0/P1) is never dropped.
   - Memory pressure and network state are inputs, not opinions: a critical
     memory budget shrinks every lane and stops admitting P3 work, and a network
     failure streak halves the network lane.
   ========================================================================== */

const PRIORITY_NAMES = ['P0', 'P1', 'P2', 'P3'];

/** Normalise `0`, `'P0'`, `'p0'` and anything unknown to an index 0..3. */
function normalisePriority(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(3, Math.max(0, Math.round(value)));
  }
  if (typeof value === 'string') {
    const m = /^p?(\d)$/i.exec(value.trim());
    if (m) return Math.min(3, Math.max(0, Number(m[1])));
  }
  return 2;
}

const DEFAULT_LANES = {
  // Interactive work: a document open, the page being read, a visible cover.
  render: { limit: 2, min: 1, max: 3, slowMs: 220, fastMs: 90 },
  // Range requests and other outbound I/O.
  network: { limit: 4, min: 1, max: 6, slowMs: 900, fastMs: 250 },
  // Local file reads, stat scans, cache writes.
  disk: { limit: 4, min: 1, max: 8, slowMs: 260, fastMs: 60 },
  // Decoding, text extraction, anything CPU-bound that is not a page render.
  cpu: { limit: 2, min: 1, max: 4, slowMs: 400, fastMs: 120 },
  // SQLite. better-sqlite3 is synchronous, so one at a time keeps the event
  // loop honest and makes queueing explicit rather than accidental.
  db: { limit: 1, min: 1, max: 2, slowMs: 120, fastMs: 20 }
};

class AbortError extends Error {
  constructor(message = 'Task cancelled') {
    super(message);
    this.name = 'AbortError';
    this.code = 'ABORT_ERR';
  }
}

class BackpressureError extends Error {
  constructor(message = 'Scheduler queue is full') {
    super(message);
    this.name = 'BackpressureError';
    this.code = 'EBACKPRESSURE';
  }
}

class TimeoutError extends Error {
  constructor(message = 'Task timed out') {
    super(message);
    this.name = 'TimeoutError';
    this.code = 'ETIMEDOUT';
  }
}

let nextTaskId = 1;

function createScheduler({
  metrics = null,
  memory = null,
  lanes = {},
  maxQueueDepth = 512,
  agingMs = 2500,
  adaptEvery = 8,
  now = () => Date.now()
} = {}) {
  const laneConfig = {};
  for (const [name, cfg] of Object.entries(DEFAULT_LANES)) {
    laneConfig[name] = { ...cfg, ...(lanes[name] || {}) };
  }
  // Any lane a caller invents still works, with conservative defaults.
  for (const [name, cfg] of Object.entries(lanes)) {
    if (!laneConfig[name]) laneConfig[name] = { limit: 2, min: 1, max: 4, slowMs: 400, fastMs: 120, ...cfg };
  }

  const laneState = new Map();
  for (const name of Object.keys(laneConfig)) {
    laneState.set(name, { active: 0, limit: laneConfig[name].limit, durations: [], sinceAdapt: 0 });
  }

  const queues = [[], [], [], []];
  const inFlight = new Map(); // key -> entry
  const running = new Set(); // entry
  const network = { online: true, degraded: false, failures: 0, successes: 0, lastErrorAt: 0 };

  let paused = false; // set when the window is hidden: P2/P3 stop starting
  let idleWaiters = [];
  let seq = 0;

  const counters = {
    admitted: 0,
    started: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    dropped: 0,
    deduped: 0,
    timeouts: 0
  };

  function laneOf(name) {
    let st = laneState.get(name);
    if (!st) {
      laneConfig[name] = { limit: 2, min: 1, max: 4, slowMs: 400, fastMs: 120, ...(lanes[name] || {}) };
      st = { active: 0, limit: laneConfig[name].limit, durations: [], sinceAdapt: 0 };
      laneState.set(name, st);
    }
    return st;
  }

  /** Effective limit for a lane, after memory pressure and network state. */
  function effectiveLimit(name) {
    const cfg = laneConfig[name];
    const st = laneOf(name);
    let limit = st.limit;
    const factor = memory ? memory.concurrencyFactor() : 1;
    if (factor !== 1) limit = Math.max(cfg.min, Math.round(limit * factor));
    if (name === 'network') {
      if (!network.online) return 0;
      if (network.degraded) limit = Math.max(1, Math.floor(limit / 2));
    }
    return Math.max(0, limit);
  }

  function queueDepth() {
    return queues[0].length + queues[1].length + queues[2].length + queues[3].length;
  }

  function queuePush(entry) {
    entry.queuedAt = now();
    entry.seq = seq;
    seq += 1;
    queues[entry.priority].push(entry);
  }

  function removeFromQueue(entry) {
    const q = queues[entry.priority];
    const idx = q.indexOf(entry);
    if (idx >= 0) q.splice(idx, 1);
  }

  /** Lanes that currently have no free slot. */
  function saturatedLanes() {
    const full = new Set();
    for (const [name, st] of laneState) {
      if (st.active >= effectiveLimit(name)) full.add(name);
    }
    return full;
  }

  /**
   * Pick the next runnable entry.
   *
   * Priority first, then arrival order. A task that has waited long enough is
   * promoted one level per `agingMs`, so a P3 sweep cannot starve behind a
   * continuous stream of interaction. Saturated lanes are skipped rather than
   * blocked on, so spare capacity in one lane is used while another is busy —
   * strict priority across *runnable* work, not across work that cannot start.
   */
  function pickBest(full) {
    const t = now();
    let best = null;
    let bestEff = Infinity;
    let bestSeq = Infinity;
    for (let p = 0; p < 4; p += 1) {
      const q = queues[p];
      const scanTo = Math.min(q.length, 64);
      for (let i = 0; i < scanTo; i += 1) {
        const entry = q[i];
        if (entry.settled) continue;
        if (full.has(entry.lane)) continue;
        if (paused && entry.priority >= 2) continue;
        if (memory && entry.priority === 3 && memory.shouldDeferBackground()) continue;
        const wait = t - entry.queuedAt;
        const promotion = Math.min(2, Math.floor(wait / agingMs));
        const eff = Math.max(0, entry.priority - promotion);
        if (eff < bestEff || (eff === bestEff && entry.seq < bestSeq)) {
          bestEff = eff;
          bestSeq = entry.seq;
          best = entry;
        }
      }
    }
    if (best) removeFromQueue(best);
    return best;
  }

  function pruneQueues() {
    for (let p = 0; p < 4; p += 1) {
      const q = queues[p];
      if (q.length < 64) continue;
      let settled = 0;
      for (const entry of q) if (entry.settled) settled += 1;
      if (settled > q.length / 2) queues[p] = q.filter((entry) => !entry.settled);
    }
  }

  function pump() {
    pruneQueues();
    let started = 0;
    for (;;) {
      const full = saturatedLanes();
      const entry = pickBest(full);
      if (!entry) break;
      start(entry);
      started += 1;
      // Guard against a pathological lane set where nothing is ever runnable.
      if (started > 10000) break;
    }
    if (started === 0 && queueDepth() === 0) notifyIdle();
    return started;
  }

  function notifyIdle() {
    if (running.size > 0) return;
    if (queueDepth() > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const fn of waiters) fn();
  }

  function start(entry) {
    const st = laneOf(entry.lane);
    st.active += 1;
    entry.startedAt = now();
    running.add(entry);
    counters.started += 1;
    if (metrics) {
      metrics.record('scheduler:wait', entry.startedAt - entry.queuedAt);
      metrics.count(`scheduler:started:${PRIORITY_NAMES[entry.priority]}`);
    }

    // Give the task a signal that fires if the caller aborts or we time out.
    const controller = new AbortController();
    entry.controller = controller;
    const onCallerAbort = () => controller.abort();
    if (entry.signal) {
      if (entry.signal.aborted) controller.abort();
      else entry.signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    let timeoutHandle = null;
    if (entry.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        entry.timedOut = true;
        controller.abort();
        settle(entry, new TimeoutError(`Task ${entry.id} timed out after ${entry.timeoutMs}ms`));
      }, entry.timeoutMs);
      if (typeof timeoutHandle.unref === 'function') timeoutHandle.unref();
    }

    entry.cleanup = () => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (entry.signal) entry.signal.removeEventListener('abort', onCallerAbort);
    };

    const ctx = {
      signal: controller.signal,
      priority: entry.priority,
      lane: entry.lane,
      key: entry.key,
      id: entry.id
    };

    Promise.resolve()
      .then(() => entry.run(ctx))
      .then(
        (value) => settle(entry, null, value),
        (err) => settle(entry, err || new Error('Task failed'))
      );
  }

  function settle(entry, err, value) {
    if (entry.settled) return;
    entry.settled = true;

    const st = laneOf(entry.lane);
    if (running.delete(entry)) st.active = Math.max(0, st.active - 1);
    if (entry.cleanup) entry.cleanup();
    if (entry.releaseCallerAbort) entry.releaseCallerAbort();
    if (entry.key && inFlight.get(entry.key) === entry) inFlight.delete(entry.key);

    const duration = now() - (entry.startedAt || entry.queuedAt);

    if (err) {
      if (err instanceof TimeoutError || entry.timedOut) counters.timeouts += 1;
      if (err.name === 'AbortError' || err.code === 'ABORT_ERR' || (entry.controller && entry.controller.signal.aborted)) {
        counters.cancelled += 1;
      } else {
        counters.failed += 1;
      }
      if (metrics) {
        metrics.count(err.name === 'AbortError' ? 'scheduler:cancelled' : 'scheduler:failed');
      }
      entry.reject(err);
      // A failure on the network lane is a signal, not a special case.
      if (entry.lane === 'network' && err.name !== 'AbortError') noteNetworkFailure();
    } else {
      counters.completed += 1;
      if (metrics) {
        metrics.record('scheduler:run', duration);
        metrics.count(`scheduler:completed:${PRIORITY_NAMES[entry.priority]}`);
      }
      capacityFeedback(entry.lane, duration);
      if (entry.lane === 'network') noteNetworkSuccess();
      entry.resolve(value);
    }

    pump();
    if (queueDepth() === 0 && running.size === 0) notifyIdle();
  }

  /**
   * Adaptive concurrency: a lane whose tasks are consistently slow gives up a
   * slot; a lane that has been consistently quick takes one back. Evaluated
   * every `adaptEvery` completions so it cannot oscillate on one outlier.
   */
  function capacityFeedback(lane, duration) {
    const st = laneOf(lane);
    const cfg = laneConfig[lane];
    st.durations.push(duration);
    if (st.durations.length > 16) st.durations.shift();
    st.sinceAdapt += 1;
    if (st.sinceAdapt < adaptEvery) return;
    st.sinceAdapt = 0;
    const avg = st.durations.reduce((a, b) => a + b, 0) / Math.max(1, st.durations.length);
    if (avg > cfg.slowMs && st.limit > cfg.min) st.limit -= 1;
    else if (avg < cfg.fastMs && st.limit < cfg.max) st.limit += 1;
    if (metrics) metrics.gauge(`scheduler:limit:${lane}`, st.limit);
  }

  function noteNetworkFailure() {
    network.failures += 1;
    network.lastErrorAt = now();
    if (network.failures >= 3 && !network.degraded) {
      network.degraded = true;
      if (metrics) metrics.gauge('scheduler:networkDegraded', 1);
    }
    network.successes = 0;
  }

  function noteNetworkSuccess() {
    network.successes += 1;
    network.failures = 0;
    if (network.degraded && network.successes >= 2) {
      network.degraded = false;
      if (metrics) metrics.gauge('scheduler:networkDegraded', 0);
    }
  }

  /**
   * Admit a task.
   *
   * @returns {Promise<any>} settles with the task's value, or rejects with
   *   AbortError / BackpressureError / TimeoutError / the task's own error.
   */
  function schedule({
    key = null,
    priority = 2,
    lane = 'render',
    run,
    signal = null,
    timeoutMs = 0
  } = {}) {
    if (typeof run !== 'function') {
      return Promise.reject(new TypeError('schedule() requires a run function'));
    }
    const prio = normalisePriority(priority);

    // Dedupe: identical key, still queued or running.
    if (key && inFlight.has(key)) {
      counters.deduped += 1;
      if (metrics) metrics.count('scheduler:deduped');
      return inFlight.get(key).promise;
    }
    if (signal && signal.aborted) {
      counters.cancelled += 1;
      return Promise.reject(new AbortError());
    }

    // Backpressure.
    if (queueDepth() >= maxQueueDepth) {
      if (prio >= 2) {
        counters.dropped += 1;
        if (metrics) metrics.count('scheduler:backpressure');
        return Promise.reject(new BackpressureError());
      }
      dropOldestBackground();
      if (queueDepth() >= maxQueueDepth) {
        counters.dropped += 1;
        return Promise.reject(new BackpressureError());
      }
    }

    const entry = {
      id: nextTaskId++,
      key,
      priority: prio,
      lane,
      run,
      signal,
      timeoutMs,
      settled: false,
      resolve: null,
      reject: null
    };

    const promise = new Promise((resolve, reject) => {
      entry.resolve = resolve;
      entry.reject = reject;
    });
    entry.promise = promise;
    counters.admitted += 1;

    if (key) inFlight.set(key, entry);

    // Caller cancellation, whether the task is still queued or already running.
    if (signal) {
      const onAbort = () => {
        if (entry.settled) return;
        cancelEntry(entry, new AbortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      entry.releaseCallerAbort = () => signal.removeEventListener('abort', onAbort);
    }

    queuePush(entry);
    pump();
    return promise;
  }

  function dropOldestBackground() {
    for (let p = 3; p >= 2; p -= 1) {
      const q = queues[p];
      while (q.length) {
        const entry = q.shift();
        if (entry.settled) continue;
        entry.settled = true;
        counters.dropped += 1;
        if (entry.key && inFlight.get(entry.key) === entry) inFlight.delete(entry.key);
        entry.reject(new BackpressureError('Dropped to make room for interactive work'));
        return true;
      }
    }
    return false;
  }

  /** Cancel every queued or running task whose key matches. */
  function cancel(key) {
    const entry = inFlight.get(key);
    if (!entry) return false;
    return cancelEntry(entry, new AbortError()) ;
  }

  function cancelEntry(entry, err) {
    if (entry.settled) return false;
    if (entry.startedAt != null) {
      if (entry.controller) entry.controller.abort();
      settle(entry, err);
      return true;
    }
    // Queued: the entry has to leave the queue as well as settle, or it keeps
    // the depth (and `drain()`) non-zero for work nobody is waiting for.
    removeFromQueue(entry);
    entry.settled = true;
    counters.cancelled += 1;
    if (entry.releaseCallerAbort) entry.releaseCallerAbort();
    if (entry.key && inFlight.get(entry.key) === entry) inFlight.delete(entry.key);
    entry.reject(err);
    pump();
    if (queueDepth() === 0 && running.size === 0) notifyIdle();
    return true;
  }

  /** Cancel everything at or below a priority (`3` cancels P3 only). */
  function cancelPriority(minPriority) {
    const threshold = normalisePriority(minPriority);
    let n = 0;
    for (let p = threshold; p < 4; p += 1) {
      const q = queues[p];
      for (let i = 0; i < q.length; i += 1) {
        const entry = q[i];
        if (entry.settled) continue;
        entry.settled = true;
        counters.cancelled += 1;
        if (entry.key && inFlight.get(entry.key) === entry) inFlight.delete(entry.key);
        entry.reject(new AbortError('Cancelled by priority sweep'));
        n += 1;
      }
      queues[p] = [];
    }
    for (const entry of [...running]) {
      if (entry.priority >= threshold && cancelEntry(entry, new AbortError('Cancelled by priority sweep'))) n += 1;
    }
    return n;
  }

  function cancelAll() {
    return cancelPriority(0);
  }

  /** Pause P2/P3 intake — used when the window is hidden or the app is asleep. */
  function setPaused(value) {
    paused = Boolean(value);
    if (!paused) pump();
  }

  function setNetworkState(patch = {}) {
    if (typeof patch.online === 'boolean') network.online = patch.online;
    if (typeof patch.degraded === 'boolean') network.degraded = patch.degraded;
    if (patch.failures === 0) network.failures = 0;
    if (!network.online) {
      if (metrics) metrics.gauge('scheduler:networkOnline', 0);
    } else if (metrics) {
      metrics.gauge('scheduler:networkOnline', 1);
    }
    pump();
    return { ...network };
  }

  function drain() {
    if (queueDepth() === 0 && running.size === 0) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.push(resolve));
  }

  function stats() {
    const laneStats = {};
    for (const [name, st] of laneState) {
      laneStats[name] = {
        active: st.active,
        limit: st.limit,
        effectiveLimit: effectiveLimit(name),
        avgMs: st.durations.length
          ? Math.round((st.durations.reduce((a, b) => a + b, 0) / st.durations.length) * 10) / 10
          : null
      };
    }
    const byPriority = {};
    for (let p = 0; p < 4; p += 1) byPriority[PRIORITY_NAMES[p]] = queues[p].length;
    return {
      queued: queueDepth(),
      active: running.size,
      paused,
      network: { ...network },
      memoryLevel: memory ? memory.level : null,
      lanes: laneStats,
      byPriority,
      counters: { ...counters },
      maxQueueDepth
    };
  }

  return {
    schedule,
    cancel,
    cancelPriority,
    cancelAll,
    setPaused,
    setNetworkState,
    drain,
    stats,
    pump,
    get queueDepth() {
      return queueDepth();
    },
    get activeCount() {
      return running.size;
    },
    get paused() {
      return paused;
    },
    PRIORITY: { P0: 0, P1: 1, P2: 2, P3: 3 }
  };
}

module.exports = {
  createScheduler,
  normalisePriority,
  AbortError,
  BackpressureError,
  TimeoutError,
  DEFAULT_LANES,
  PRIORITY_NAMES
};
