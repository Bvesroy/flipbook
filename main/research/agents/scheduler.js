/* ============================================================================
   Deep Research: the task scheduler.

   This is the only place in the module that decides how many things happen at
   once. Every agent, every verification batch and every follow-up round is a
   task here, so the guarantees are in one file instead of repeated per agent:

     - **A real ceiling.** Tasks run through a fixed number of worker slots, so
       "ten agents" means ten enqueued and `concurrency` running. Nothing is
       faked with timers.
     - **Priority with a stable order.** Research runs before verification, and
       within a priority the queue is FIFO. A follow-up task that arrives late
       cannot jump ahead of a round that is already draining.
     - **Timeouts that cancel.** A task that overruns is aborted through its own
       AbortSignal, so a fetch or a model call stops rather than being orphaned.
     - **Retries that give up honestly.** Retryable failures back off
       exponentially with full jitter and stop at `retries`. Terminal failures
       (bad credentials, invalid spec) are not retried.
     - **Per-key pacing.** A token gate spaces calls to the same host or to the
       model, independently of the concurrency ceiling, because eight parallel
       workers is fine for eight different APIs and is a rate-limit ban for one.
     - **Pause, resume, cancel.** Pause stops new work from starting; it does not
       kill running work, because a half-written result is worse than a slow one.
       Cancel does abort, because the operator asked.

   The scheduler holds no policy about *what* a task does. Everything it needs
   arrives on the task object.
   ========================================================================== */

const { FAILURE } = require('./contracts');

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Full-jitter exponential backoff: `random(0, base * 2^attempt)`. */
function backoffDelay(baseMs, attempt, capMs = 30000) {
  const window = Math.min(capMs, baseMs * (2 ** Math.max(0, attempt - 1)));
  return Math.round(Math.random() * window);
}

/**
 * A per-key pacer.
 *
 * Each key remembers the earliest moment its next call may start. Calls for the
 * same key queue in arrival order rather than racing, so a burst of eight agents
 * asking arXiv does not produce eight simultaneous requests.
 */
function createRateGate({ now = Date.now, sleep = realSleep } = {}) {
  const gates = new Map();

  function nextAt(key, minGapMs) {
    const at = now();
    const state = gates.get(key);
    const start = state ? Math.max(at, state.nextAt) : at;
    gates.set(key, { nextAt: start + Math.max(0, minGapMs) });
    return start - at;
  }

  return {
    /** Resolve when a call for `key` is allowed. Returns the wait in ms. */
    async acquire(key, minGapMs, signal = null) {
      const wait = nextAt(String(key), Number(minGapMs) || 0);
      if (wait > 0) await sleepCancellable(sleep, wait, signal);
      return wait;
    },
    /** After a 429, push the next call further out without losing the queue. */
    penalize(key, extraMs) {
      const state = gates.get(String(key));
      const until = now() + Math.max(0, Number(extraMs) || 0);
      gates.set(String(key), { nextAt: state ? Math.max(state.nextAt, until) : until });
    },
    reset() {
      gates.clear();
    },
    snapshot() {
      return [...gates.entries()].map(([key, value]) => ({ key, nextAt: value.nextAt }));
    }
  };
}

/** Sleep that rejects with a cancellation error as soon as the signal aborts. */
function sleepCancellable(sleep, ms, signal) {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    sleep(ms).then(() => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, (err) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
  });
}

function abortError() {
  const err = new Error('Research task cancelled');
  err.name = 'AbortError';
  err.code = FAILURE.CANCELLED;
  err.retryable = false;
  return err;
}

let nextTaskSeq = 1;

/**
 * @param {object} [options]
 * @param {number} [options.concurrency]
 * @param {Function} [options.now]
 * @param {Function} [options.sleep] - injectable for tests
 * @param {Function} [options.onEvent] - (event) => void, called for every state change
 * @param {Function} [options.log]
 */
function createScheduler(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const sleep = typeof options.sleep === 'function' ? options.sleep : realSleep;
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const rateGate = createRateGate({ now, sleep });

  let concurrency = Math.max(1, Number(options.concurrency) || 4);
  let started = false;
  let paused = false;
  let stopped = false;
  let draining = false;

  /** Tasks not yet started, sorted by priority desc then seq asc. */
  const queue = [];
  /** Live task records by id, including finished ones (bounded by the caller). */
  const tasks = new Map();
  const running = new Map(); // id -> { task, controller, timer }
  const idleWaiters = new Set();
  let seq = 0;
  // A retry waiting out its backoff is neither queued nor running, but the
  // scheduler is still busy. `idle()` has to wait for it, or a caller would see
  // "finished" between an attempt and its retry.
  let pendingRetries = 0;

  function emit(type, task, extra = {}) {
    try {
      onEvent({ type, at: now(), taskId: task.id, agentId: task.agentId, ...extra });
    } catch (err) {
      log(`scheduler event handler failed: ${err && err.message}`);
    }
  }

  function isAborted(task) {
    return Boolean(task.cancelled || stopped);
  }

  /**
   * Add a task.
   *
   * @param {object} spec
   * @param {string} spec.id
   * @param {string} [spec.agentId]
   * @param {number} [spec.priority] - higher runs first
   * @param {Function} spec.run - (signal, context) => Promise<any>
   * @param {number} [spec.timeoutMs]
   * @param {number} [spec.retries] - additional attempts after the first
   * @param {number} [spec.backoffMs]
   * @param {string} [spec.rateKey]
   * @param {number} [spec.minGapMs]
   */
  function enqueue(spec = {}) {
    const id = String(spec.id || `task-${nextTaskSeq}`);
    if (tasks.has(id) && !tasks.get(id).settled) {
      throw new Error(`A task with id "${id}" is already queued or running`);
    }
    seq += 1;
    const task = {
      id,
      agentId: spec.agentId ? String(spec.agentId) : null,
      label: String(spec.label || id).slice(0, 120),
      priority: Number(spec.priority) || 0,
      run: spec.run,
      timeoutMs: Math.max(1000, Number(spec.timeoutMs) || 60000),
      retries: Math.max(0, Math.min(5, Number(spec.retries) || 0)),
      backoffMs: Math.max(50, Number(spec.backoffMs) || 500),
      rateKey: spec.rateKey ? String(spec.rateKey) : null,
      minGapMs: Math.max(0, Number(spec.minGapMs) || 0),
      seq: seq + nextTaskSeq * 1000,
      attempts: 0,
      state: 'queued',
      queuedAt: now(),
      startedAt: null,
      endedAt: null,
      error: null,
      result: undefined,
      cancelled: false,
      settled: false,
      waits: []
    };
    if (typeof task.run !== 'function') throw new TypeError('A scheduled task needs a run function');
    tasks.set(id, task);
    queue.push(task);
    queue.sort((a, b) => (b.priority - a.priority) || (a.seq - b.seq));
    emit('queued', task);
    drain();
    return task;
  }

  /** Start accepting work. Enqueueing before start is allowed and is the norm. */
  function start() {
    started = true;
    drain();
  }

  function pause() {
    paused = true;
    for (const task of queue) {
      task.state = 'paused';
      emit('paused', task);
    }
    emit('scheduler', { agentId: null }, { paused: true });
  }

  function resume() {
    paused = false;
    for (const task of queue) {
      if (task.state === 'paused') {
        task.state = 'queued';
        emit('resumed', task);
      }
    }
    emit('scheduler', { agentId: null }, { paused: false });
    drain();
  }

  /** Abort one task by id, whether queued or running. */
  function cancel(id, reason = 'cancelled') {
    const task = tasks.get(String(id));
    if (!task || task.settled) return false;
    task.cancelled = true;
    task.state = 'cancelled';
    task.error = reason;
    const live = running.get(String(id));
    if (live) {
      try {
        live.controller.abort(new Error(reason));
      } catch (err) {
        /* already aborted */
      }
    } else {
      const index = queue.indexOf(task);
      if (index >= 0) queue.splice(index, 1);
      settle(task, null, { code: FAILURE.CANCELLED, message: reason, retryable: false });
    }
    emit('cancelled', task, { reason });
    return true;
  }

  /** Abort every queued and running task. */
  function cancelAll(reason = 'research cancelled') {
    stopped = true;
    for (const task of [...tasks.values()]) {
      if (!task.settled) cancel(task.id, reason);
    }
    queue.length = 0;
    emit('scheduler', { agentId: null }, { stopped: true });
    return tasks.size;
  }

  function setConcurrency(next) {
    const value = Math.max(1, Math.min(32, Number(next) || concurrency));
    if (value === concurrency) return concurrency;
    concurrency = value;
    emit('scheduler', { agentId: null }, { concurrency });
    drain();
    return concurrency;
  }

  /** Resolve when nothing is queued or running. */
  function idle() {
    if (!queue.length && !running.size && !pendingRetries) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.add(resolve));
  }

  function settle(task, err, value) {
    if (task.settled) return;
    task.settled = true;
    task.endedAt = now();
    task.state = 'done';
    if (err) {
      task.state = 'failed';
      task.error = err.code || err.message || 'failed';
      emit('failed', task, { code: task.error, message: err.message || String(err) });
    } else {
      task.result = value;
      emit('succeeded', task, { ms: task.endedAt - (task.startedAt || task.queuedAt) });
    }
    const index = queue.indexOf(task);
    if (index >= 0) queue.splice(index, 1);
    notifyIdle();
    drain();
  }

  function notifyIdle() {
    if (queue.length || running.size || pendingRetries) return;
    for (const resolve of idleWaiters) {
      try {
        resolve();
      } catch (err) {
        /* a waiter cannot break the scheduler */
      }
    }
    idleWaiters.clear();
  }

  function drain() {
    if (!started || paused || stopped || draining) return;
    draining = true;
    try {
      while (running.size < concurrency) {
        const index = queue.findIndex((task) => !task.cancelled && !task.settled);
        if (index < 0) break;
        const [task] = queue.splice(index, 1);
        launch(task);
      }
    } finally {
      draining = false;
    }
    if (!queue.length && !running.size) notifyIdle();
  }

  function launch(task) {
    const controller = new AbortController();
    task.attempts += 1;
    task.state = 'running';
    task.startedAt = task.startedAt || now();
    const timer = setTimeout(() => {
      const err = new Error(`Task "${task.id}" exceeded ${task.timeoutMs} ms`);
      err.code = FAILURE.TIMEOUT;
      err.retryable = true;
      try {
        controller.abort(err);
      } catch (_) {
        /* already aborted */
      }
    }, task.timeoutMs);
    // The timeout keeps the loop alive on purpose: it is the only timer bounding
    // a task that never settles, and an unreferenced timer would let the process
    // idle out from under a hung worker.
    running.set(task.id, { task, controller, timer });
    emit('started', task, { attempt: task.attempts });

    const context = {
      attempt: task.attempts,
      signal: controller.signal,
      now,
      sleep,
      paced: task.rateKey ? (gap) => rateGate.acquire(task.rateKey, gap == null ? task.minGapMs : gap, controller.signal) : null
    };

    Promise.resolve()
      .then(() => context.paced && task.minGapMs > 0 ? context.paced() : undefined)
      .then(() => (controller.signal.aborted ? Promise.reject(controller.signal.reason || abortError()) : task.run(controller.signal, context)))
      .then((value) => {
        clearTimeout(timer);
        running.delete(task.id);
        if (controller.signal.aborted && !task.cancelled) {
          // A timeout aborted a task that had already produced nothing usable.
          failOrRetry(task, normalizeError(controller.signal.reason || abortError()));
        } else if (task.cancelled) {
          settle(task, { code: FAILURE.CANCELLED, message: 'cancelled', retryable: false });
        } else {
          settle(task, null, value);
        }
      }, (err) => {
        clearTimeout(timer);
        running.delete(task.id);
        failOrRetry(task, normalizeError(err));
      });
  }

  function normalizeError(err) {
    const code = err && err.code ? String(err.code) : FAILURE.INTERNAL;
    const retryable = err && typeof err.retryable === 'boolean' ? err.retryable : isRetryableCode(code);
    return { code, message: (err && err.message) || String(err || 'task failed'), retryable };
  }

  function isRetryableCode(code) {
    return [FAILURE.TIMEOUT, FAILURE.RATE_LIMITED, FAILURE.PROVIDER, FAILURE.NETWORK, FAILURE.INVALID_OUTPUT, 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'AI_PROVIDER_RATE_LIMIT', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_UNREACHABLE'].includes(code);
  }

  function failOrRetry(task, error) {
    if (task.cancelled || stopped) {
      settle(task, { code: FAILURE.CANCELLED, message: 'cancelled', retryable: false });
      return;
    }
    const canRetry = error.retryable && task.attempts <= task.retries;
    if (!canRetry) {
      settle(task, error);
      return;
    }
    const delay = backoffDelay(task.backoffMs, task.attempts);
    if (task.rateKey) rateGate.penalize(task.rateKey, delay);
    task.state = 'queued';
    task.error = error.code;
    task.waits.push({ attempt: task.attempts, delay, code: error.code });
    emit('retrying', task, { attempt: task.attempts, delay, code: error.code, message: error.message });
    // The delay is a real wait. The slot is released for another task, the retry
    // re-enters the normal queue afterwards, and `idle()` will not resolve while
    // a retry is still waiting out its backoff.
    pendingRetries += 1;
    sleep(delay).then(() => {
      pendingRetries -= 1;
      if (task.cancelled || stopped) {
        settle(task, { code: FAILURE.CANCELLED, message: 'cancelled', retryable: false });
        return;
      }
      task.state = paused ? 'paused' : 'queued';
      queue.push(task);
      queue.sort((a, b) => (b.priority - a.priority) || (a.seq - b.seq));
      drain();
      notifyIdle();
    }, () => {
      pendingRetries -= 1;
      notifyIdle();
    });
  }

  function stats() {
    const counts = { queued: 0, running: 0, done: 0, failed: 0, cancelled: 0, paused: 0 };
    for (const task of tasks.values()) {
      if (task.state === 'done') counts.done += 1;
      else if (task.state === 'failed') counts.failed += 1;
      else if (task.state === 'cancelled') counts.cancelled += 1;
      else if (task.state === 'paused') counts.paused += 1;
      else if (task.state === 'running') counts.running += 1;
      else counts.queued += 1;
    }
    return { ...counts, concurrency, paused, started, inFlight: running.size, pending: queue.length, pendingRetries };
  }

  return {
    enqueue,
    start,
    pause,
    resume,
    cancel,
    cancelAll,
    setConcurrency,
    idle,
    stats,
    isPaused: () => paused,
    isStopped: () => stopped,
    rateGate,
    task: (id) => tasks.get(String(id)) || null,
    tasks: () => [...tasks.values()]
  };
}

module.exports = { createScheduler, createRateGate, backoffDelay };
