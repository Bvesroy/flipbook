/* ============================================================================
   Local Deep Research bridge — bounded-concurrency run queue.

   `createRunner({ concurrency, broadcast, log, store })` owns a fixed pool of
   async worker slots. Runs are submitted as `{ id, strategy, params, task }`
   and executed as `task(ctx)` where ctx = `{ signal, emit, runId, log }`.

   Design invariants
   -----------------
   * Real worker slots: exactly `concurrency` long-lived loops pull from a
     ready queue. In-flight work can never exceed the slot count.
   * Stable priority, FIFO within a priority: `priority` is fixed at submit
     (lower number runs first; analysis/research strategies get 0, others 1).
     A monotonic `readySeq` breaks ties in queue-arrival order, so a retry goes
     to the back of its priority band rather than jumping ahead.
   * Cooperative cancellation: one AbortController per run, exposed to the task
     as `ctx.signal`. cancel() aborts, drops queued work, clears retry timers
     and keeps whatever findings the task reported before aborting.
   * One retry only: a retryable failure backs off exponentially with full
     jitter (uniform in [0, cap)) and is re-queued once. A terminal failure or
     a second failure is never retried.
   * Pause stops *new* dispatches; running work is never aborted by pause.
   * Every state transition is broadcast and persisted via store.write('runs')
     as a JSON-safe, newest-first array capped at 30 entries.
   * idle() resolves only when nothing is queued, running or retrying — the
     retry timer keeps a run in `retrying` until it is dispatched again, so a
     backoff gap can never be mistaken for idleness.
   * No simulated progress: only `ctx.emit()` from the task produces progress.

   Nothing here imports Electron, touches the network or reads the filesystem
   directly — all side effects go through the injected `store`/`broadcast`/`log`.
   ========================================================================== */

'use strict';

const { EVENTS, CODES, makeId } = require('./contracts');

/** Run lifecycle. `retrying` is non-terminal and counts toward idle(). */
const STATES = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  RETRYING: 'retrying',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});

const ACTIVE_STATES = new Set([STATES.QUEUED, STATES.RUNNING, STATES.RETRYING]);
const TERMINAL_STATES = new Set([STATES.COMPLETED, STATES.FAILED, STATES.CANCELLED]);

const MAX_RUNS = 30;
const MAX_EVENTS = 200;
const BASE_BACKOFF_MS = 25;
const MAX_BACKOFF_MS = 2000;

/** Analysis-like strategies are dispatched ahead of general work. */
const HIGH_PRIORITY_STRATEGIES = new Set(['document-analysis', 'detailed-research']);

/** Errors that a single retry is allowed to absorb. */
const RETRYABLE_CODES = new Set([CODES.rateLimited, CODES.offline, CODES.unavailable, CODES.blocked]);

/** Runtime-only per-run state, invisible to persistence and snapshots. */
const RUNTIME = Symbol('ldr.run.runtime');

function clone(value) {
  if (value === null || typeof value !== 'object') return value;
  try {
    if (typeof structuredClone === 'function') return structuredClone(value);
  } catch (_) {
    /* fall through to a JSON-safe copy */
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return value;
  }
}

function now() {
  return Date.now();
}

function derivePriority(strategy, params) {
  if (params && Number.isFinite(params.priority)) return params.priority;
  return HIGH_PRIORITY_STRATEGIES.has(String(strategy)) ? 0 : 1;
}

function describeError(error) {
  const message = error && error.message ? error.message : String(error || 'The task failed.');
  const code = (error && error.code) || CODES.error;
  return { message, code };
}

function isRetryable(error) {
  if (!error) return false;
  if (error.retryable === true) return true;
  if (error.retryable === false) return false;
  if (error.name === 'AbortError') return false;
  return RETRYABLE_CODES.has(error.code);
}

/** Exponential cap with full jitter: uniform in [0, min(base*2^(n-1), max)). */
function jitterDelay(retries) {
  const cap = Math.min(BASE_BACKOFF_MS * (2 ** Math.max(0, retries - 1)), MAX_BACKOFF_MS);
  return Math.floor(Math.random() * cap);
}

/**
 * Build a run queue.
 *
 * @param {object}   options
 * @param {number}   [options.concurrency=6]      number of worker slots
 * @param {function} [options.broadcast]          event sink
 * @param {function} [options.log]                diagnostic sink
 * @param {object}   options.store                must expose write(name, value)
 * @returns {object} runner API
 */
function createRunner(options = {}) {
  const concurrency = Math.max(1, Math.floor(Number(options.concurrency) || 6));
  const store = options.store && typeof options.store.write === 'function'
    ? options.store
    : { write() {} };
  const broadcastFn = typeof options.broadcast === 'function' ? options.broadcast : null;
  // Two-arg sinks follow service.js's `broadcast(EVENTS.run, payload)` shape;
  // single-arg sinks receive the event object directly.
  const broadcastTakesChannel = broadcastFn ? broadcastFn.length >= 2 : false;
  const logFn = typeof options.log === 'function' ? options.log : null;

  const records = new Map();          // id -> run record (JSON-safe data only)
  const readyQueue = [];              // runs sorted by (priority, readySeq)
  const wakeWaiters = [];             // worker slot waiters
  const idleWaiters = [];             // idle() waiters

  let submitSeq = 0;
  let enqueueSeq = 0;
  let paused = false;
  let disposed = false;
  let inFlight = 0;

  function safeLog(...args) {
    if (!logFn) return;
    try { logFn(...args); } catch (_) { /* logging must never break the queue */ }
  }

  function emitRun(payload) {
    if (!broadcastFn) return;
    const event = { type: 'run', ...payload };
    try {
      if (broadcastTakesChannel) broadcastFn(EVENTS.run, event);
      else broadcastFn(event);
    } catch (error) {
      safeLog('ldr.runner: broadcast failed', describeError(error));
    }
  }

  function counters() {
    const out = { queued: 0, running: 0, retrying: 0, completed: 0, failed: 0, cancelled: 0 };
    for (const run of records.values()) {
      if (Object.prototype.hasOwnProperty.call(out, run.state)) out[run.state] += 1;
    }
    out.total = records.size;
    out.active = out.queued + out.running + out.retrying;
    return out;
  }

  function snapshot(run) {
    const out = {};
    for (const key of Object.keys(run)) {
      const value = run[key];
      if (typeof value === 'function') continue;
      out[key] = clone(value);
    }
    return out;
  }

  /** Atomic, newest-first persistence, capped at MAX_RUNS entries. */
  function persist() {
    const list = [...records.values()]
      .sort((a, b) => b.seq - a.seq)
      .slice(0, MAX_RUNS)
      .map(snapshot);
    try { store.write('runs', list); } catch (error) {
      safeLog('ldr.runner: store.write("runs") failed', describeError(error));
    }
  }

  /** Keep the in-memory map bounded once more than MAX_RUNS runs exist. */
  function prune() {
    if (records.size <= MAX_RUNS) return;
    const oldestFirst = [...records.values()].sort((a, b) => a.seq - b.seq);
    for (const run of oldestFirst) {
      if (records.size <= MAX_RUNS) break;
      if (TERMINAL_STATES.has(run.state)) records.delete(run.id);
    }
  }

  function isIdleNow() {
    if (inFlight > 0 || readyQueue.length > 0) return false;
    for (const run of records.values()) {
      if (ACTIVE_STATES.has(run.state)) return false;
    }
    return true;
  }

  function notifyIdle() {
    if (!isIdleNow()) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  function wakeWorkers() {
    for (const resolve of wakeWaiters.splice(0)) resolve();
  }

  /** Apply a state transition, then persist, broadcast and release waiters. */
  function transition(run, state, stage, extra) {
    run.state = state;
    if (stage) run.stage = stage;
    run.updatedAt = now();
    if (TERMINAL_STATES.has(state)) run.finishedAt = run.updatedAt;
    if (extra) Object.assign(run, extra);

    persist();
    emitRun({ runId: run.id, state, stage: run.stage, counters: counters() });

    if (TERMINAL_STATES.has(state)) {
      const rt = run[RUNTIME];
      if (rt && typeof rt.resolveCompletion === 'function') rt.resolveCompletion(snapshot(run));
    }
    notifyIdle();
  }

  function enqueueReady(run) {
    const rt = run[RUNTIME];
    rt.readySeq = ++enqueueSeq;
    let index = 0;
    while (index < readyQueue.length) {
      const other = readyQueue[index];
      const otherPriority = other.priority;
      if (otherPriority > run.priority ||
          (otherPriority === run.priority && other[RUNTIME].readySeq > rt.readySeq)) break;
      index += 1;
    }
    readyQueue.splice(index, 0, run);
    wakeWorkers();
    notifyIdle();
  }

  function removeFromReady(run) {
    const index = readyQueue.indexOf(run);
    if (index >= 0) readyQueue.splice(index, 1);
  }

  async function acquire() {
    while (!disposed) {
      if (!paused) {
        const run = readyQueue.shift();
        if (run) return run;
      }
      // The push and the check above are synchronous with respect to the event
      // loop, so an enqueue can never slip between them and lose this wakeup.
      await new Promise((resolve) => { wakeWaiters.push(resolve); });
    }
    return null;
  }

  /** Forward only what the task reported — no synthesized progress values. */
  function onTaskEmit(run, type, payload) {
    if (run.state !== STATES.RUNNING) return;
    const data = clone(payload == null ? null : payload);
    if (data && typeof data === 'object') {
      if (Array.isArray(data.findings)) {
        for (const finding of data.findings) run.findings.push(clone(finding));
      } else if (type === 'finding' || type === 'findings') {
        run.findings.push(data);
      }
      if (typeof data.stage === 'string') run.stage = data.stage;
    }
    run.events.push({ type: String(type), payload: data, at: now() });
    if (run.events.length > MAX_EVENTS) run.events.shift();

    emitRun({
      runId: run.id,
      state: run.state,
      stage: run.stage,
      counters: counters(),
      progress: { type: String(type), payload: data }
    });
    // Findings are flushed to disk by the next state transition; cancel(),
    // retry, completion and failure all transition immediately.
  }

  async function runAttempt(run) {
    const rt = run[RUNTIME];
    if (disposed || run.state === STATES.CANCELLED) return;

    run.startedAt = now();
    rt.attempts += 1;
    run.attempts = rt.attempts;
    transition(run, STATES.RUNNING, 'dispatch');

    if (rt.controller.signal.aborted || run.state === STATES.CANCELLED) {
      if (run.state !== STATES.CANCELLED) transition(run, STATES.CANCELLED, 'cancel');
      return;
    }

    const ctx = {
      signal: rt.controller.signal,
      runId: run.id,
      log: safeLog,
      emit(type, payload) { onTaskEmit(run, type, payload); }
    };

    try {
      const result = await rt.task(ctx);
      if (rt.controller.signal.aborted || run.state === STATES.CANCELLED) return;
      run.result = clone(result === undefined ? null : result);
      if (run.result && Array.isArray(run.result.findings) && run.findings.length === 0) {
        run.findings = run.result.findings.map(clone);
      }
      transition(run, STATES.COMPLETED, 'complete');
    } catch (error) {
      if (rt.controller.signal.aborted || run.state === STATES.CANCELLED) return;
      run.error = describeError(error);
      if (rt.retries < 1 && isRetryable(error)) {
        rt.retries += 1;
        run.retries = rt.retries;
        // Stay in `retrying` across the backoff gap so idle() cannot fire.
        transition(run, STATES.RETRYING, 'retry-scheduled');
        rt.timer = setTimeout(() => {
          rt.timer = null;
          if (disposed || run.state === STATES.CANCELLED) return;
          enqueueReady(run);
        }, jitterDelay(rt.retries));
      } else {
        transition(run, STATES.FAILED, 'fail');
      }
    }
  }

  async function execute(run) {
    inFlight += 1;
    try {
      await runAttempt(run);
    } catch (error) {
      // Defensive: a bug in the runner must not kill a worker slot.
      safeLog('ldr.runner: unexpected error', describeError(error));
      if (run.state === STATES.RUNNING) {
        run.error = describeError(error);
        transition(run, STATES.FAILED, 'fail');
      }
    } finally {
      inFlight -= 1;
      notifyIdle();
    }
  }

  async function workerLoop() {
    while (!disposed) {
      const run = await acquire();
      if (!run) return;
      await execute(run);
    }
  }

  const workers = Array.from({ length: concurrency }, () => workerLoop());

  function handleFor(run) {
    const rt = run[RUNTIME];
    if (!rt.completion) {
      rt.completion = new Promise((resolve) => { rt.resolveCompletion = resolve; });
    }
    return {
      id: run.id,
      runId: run.id,
      get state() { return run.state; },
      get promise() { return rt.completion; },
      get() { return get(run.id); },
      cancel() { return cancel(run.id); }
    };
  }

  /** Enqueue a run. Returns a handle with `id`, `promise`, `get` and `cancel`. */
  function submit(spec = {}) {
    if (disposed) throw Object.assign(new Error('Runner has been disposed.'), { code: CODES.unavailable });
    const input = spec || {};
    const strategy = String(input.strategy || 'default');
    if (typeof input.task !== 'function') {
      throw Object.assign(new Error('A task function is required.'), { code: CODES.invalid });
    }
    const id = input.id != null ? String(input.id) : makeId('run');
    if (records.has(id)) {
      throw Object.assign(new Error(`A run with id ${id} already exists.`), { code: CODES.invalid });
    }

    const stamp = now();
    const run = {
      id,
      strategy,
      params: clone(input.params == null ? {} : input.params),
      priority: derivePriority(strategy, input.params),
      seq: ++submitSeq,
      state: STATES.QUEUED,
      stage: 'enqueue',
      attempts: 0,
      retries: 0,
      findings: [],
      events: [],
      result: null,
      error: null,
      createdAt: stamp,
      updatedAt: stamp,
      startedAt: null,
      finishedAt: null
    };
    Object.defineProperty(run, RUNTIME, {
      enumerable: false,
      value: {
        task: input.task,
        controller: new AbortController(),
        attempts: 0,
        retries: 0,
        timer: null,
        readySeq: 0,
        cancelled: false,
        completion: null,
        resolveCompletion: null
      }
    });

    records.set(id, run);
    prune();
    transition(run, STATES.QUEUED, 'enqueue');
    enqueueReady(run);
    return handleFor(run);
  }

  /** Abort a run, preserving the findings it reported before cancellation. */
  function cancel(id) {
    const run = records.get(String(id));
    if (!run || !ACTIVE_STATES.has(run.state)) return false;
    const rt = run[RUNTIME];
    rt.cancelled = true;
    removeFromReady(run);
    if (rt.timer) {
      clearTimeout(rt.timer);
      rt.timer = null;
    }
    try {
      rt.controller.abort(Object.assign(new Error('Run cancelled.'), { code: CODES.cancelled }));
    } catch (_) { /* AbortSignal reason support varies by runtime */ }
    transition(run, STATES.CANCELLED, 'cancel');
    return true;
  }

  /** Stop new dispatches; running tasks are allowed to finish. */
  function pause() {
    if (disposed || paused) return;
    paused = true;
    emitRun({ runId: null, state: 'paused', stage: 'pause', counters: counters() });
    notifyIdle();
  }

  function resume() {
    if (disposed || !paused) return;
    paused = false;
    wakeWorkers();
    emitRun({ runId: null, state: 'resumed', stage: 'resume', counters: counters() });
    notifyIdle();
  }

  function status() {
    return {
      paused,
      disposed,
      concurrency,
      inFlight,
      ready: readyQueue.length,
      counters: counters()
    };
  }

  function get(id) {
    const run = records.get(String(id));
    return run ? snapshot(run) : null;
  }

  function list() {
    return [...records.values()]
      .sort((a, b) => b.seq - a.seq)
      .slice(0, MAX_RUNS)
      .map(snapshot);
  }

  /** Resolve when no run is queued, running or retrying. */
  function idle() {
    if (isIdleNow()) return Promise.resolve();
    return new Promise((resolve) => { idleWaiters.push(resolve); });
  }

  function dispose() {
    if (disposed) return Promise.resolve();
    disposed = true;
    paused = true;
    for (const run of records.values()) {
      if (!ACTIVE_STATES.has(run.state)) continue;
      const rt = run[RUNTIME];
      if (rt.timer) {
        clearTimeout(rt.timer);
        rt.timer = null;
      }
      try {
        if (!rt.controller.signal.aborted) {
          rt.controller.abort(Object.assign(new Error('Runner disposed.'), { code: CODES.cancelled }));
        }
      } catch (_) { /* best-effort cooperative shutdown */ }
      transition(run, STATES.CANCELLED, 'dispose');
    }
    readyQueue.length = 0;
    wakeWorkers();
    notifyIdle();
    return Promise.all(workers).then(() => undefined);
  }

  return {
    submit,
    cancel,
    pause,
    resume,
    status,
    get,
    list,
    idle,
    dispose
  };
}

module.exports = {
  createRunner,
  STATES,
  ACTIVE_STATES,
  TERMINAL_STATES,
  MAX_RUNS
};
