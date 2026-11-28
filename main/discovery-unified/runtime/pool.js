'use strict';

// Bounded-concurrency item runner. CommonJS, zero dependencies.
// createPool({ concurrency }) -> { run(items, worker, ctx) -> Promise<Array<{item,ok,value,error}>> }
//
// Concurrency discipline:
//   * at most `concurrency` worker invocations are ever in flight;
//   * a rejected/throwing worker is converted into an outcome object, never a
//     leaked worker slot (the loop always advances to the next item);
//   * abort drains every pending slot promptly and aborts each in-flight task's
//     derived AbortSignal, so cooperative workers stop as well;
//   * every task carries a settling handler, so a late rejection after an abort
//     can never surface as an unhandled rejection.

function makeAbortError(reason) {
  if (reason && reason.name === 'AbortError') return reason;
  const err = new Error('Aborted');
  err.name = 'AbortError';
  if (reason !== undefined) err.cause = reason;
  return err;
}

function createPool(options) {
  const opts = options || {};
  let concurrency = Number(opts.concurrency);
  if (!Number.isFinite(concurrency) || concurrency < 1) concurrency = 1;
  concurrency = Math.max(1, Math.floor(concurrency));

  const CANCELLED = Symbol('pool.cancelled');
  const counters = { active: 0, peak: 0, completed: 0, failed: 0, cancelled: 0 };

  function cancelled(item, reason) {
    return { item, ok: false, value: undefined, error: makeAbortError(reason) };
  }

  async function run(items, worker, ctx) {
    if (typeof worker !== 'function') throw new TypeError('worker must be a function');
    const list = Array.isArray(items) ? items : Array.from(items || []);
    const n = list.length;
    const results = new Array(n);
    if (n === 0) return results;

    const context = ctx || {};
    const signal = context.signal && typeof context.signal.addEventListener === 'function'
      ? context.signal
      : null;
    const reason = signal ? signal.reason : undefined;

    if (signal && signal.aborted) {
      for (let i = 0; i < n; i++) {
        results[i] = cancelled(list[i], reason);
        counters.cancelled++;
      }
      return results;
    }

    let aborted = false;
    let nextIndex = 0;
    let resolveAbort;
    const abortPromise = new Promise((resolve) => { resolveAbort = resolve; });
    const activeControllers = new Set();

    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      resolveAbort(CANCELLED);
      // Abort in-flight cooperative work first, then settle every not-yet-handed
      // index immediately. Results are only written when still undefined, so a
      // racing task outcome can never overwrite a cancellation.
      for (const controller of activeControllers) {
        try { controller.abort(reason); } catch (_) { /* defensive */ }
      }
      for (let i = nextIndex; i < n; i++) {
        if (results[i] === undefined) {
          results[i] = cancelled(list[i], reason);
          counters.cancelled++;
        }
      }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const workerCount = Math.min(concurrency, n);
    const loops = [];
    for (let w = 0; w < workerCount; w++) {
      loops.push((async () => {
        for (;;) {
          if (aborted) break;
          const i = nextIndex++;
          if (i >= n) break;

          const controller = new AbortController();
          activeControllers.add(controller);
          let unlinkParent = null;
          if (signal) {
            unlinkParent = () => controller.abort(reason);
            signal.addEventListener('abort', unlinkParent, { once: true });
          }
          const taskContext = Object.assign({}, context, { signal: controller.signal });

          // The task always has a settling handler attached (via .then below),
          // so a late rejection after cancellation can never go unhandled.
          const task = Promise.resolve()
            .then(() => worker(list[i], taskContext))
            .then(
              (value) => ({ ok: true, value, error: undefined }),
              (error) => ({ ok: false, value: undefined, error })
            );
          // Cleanup runs when the task itself settles, not when the race settles:
          // an abandoned in-flight task must not keep a listener alive forever.
          task.then(
            () => {
              activeControllers.delete(controller);
              if (signal) signal.removeEventListener('abort', unlinkParent);
            },
            () => {
              activeControllers.delete(controller);
              if (signal) signal.removeEventListener('abort', unlinkParent);
            }
          );

          counters.active++;
          if (counters.active > counters.peak) counters.peak = counters.active;
          const outcome = await Promise.race([task, abortPromise]);
          counters.active--;

          if (outcome === CANCELLED) {
            if (results[i] === undefined) {
              results[i] = cancelled(list[i], reason);
              counters.cancelled++;
            }
          } else if (results[i] === undefined) {
            results[i] = { item: list[i], ok: outcome.ok, value: outcome.value, error: outcome.error };
            if (outcome.ok) counters.completed++;
            else counters.failed++;
          }
        }
      })());
    }

    try {
      await Promise.all(loops);
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      // No worker can still legitimately be running here. Abort any task that
      // ignored its signal so we do not leave live controllers behind.
      for (const controller of activeControllers) {
        try { controller.abort(reason); } catch (_) { /* defensive */ }
      }
    }
    for (let i = 0; i < n; i++) {
      if (results[i] === undefined) {
        results[i] = cancelled(list[i], reason);
        counters.cancelled++;
      }
    }
    return results;
  }

  function stats() {
    return Object.assign({}, counters, { concurrency });
  }

  return { run, stats };
}

module.exports = { createPool };
