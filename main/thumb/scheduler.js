/**
 * Thumbnail scheduling — an adapter over the process-wide scheduler.
 *
 * The application has one scheduler (`main/scheduler.js`) that everything
 * asynchronous goes through: lanes, adaptive concurrency, memory pressure,
 * dedupe by key, cooperative cancellation. Thumbnails are a client of it, not a
 * second queue with its own opinions.
 *
 * What this adapter adds is the two things thumbnails specifically need:
 *
 *   - **Five-tier priority instead of four.** The UI knows the difference
 *     between "on screen" and "one row away", and that difference is worth an
 *     extra level, so the five tiers map onto the scheduler's P0..P3 with
 *     recent-documents and recent-folders sharing P2.
 *   - **View groups.** A grid, a folder and a search result are separate
 *     views; when one is torn down, every job it started is cancelled by group,
 *     including jobs already running (their result is discarded).
 *
 * Both local renders and cloud renders are ordinary `render` work as far as the
 * scheduler is concerned — a cloud thumbnail that has to fetch is still a page
 * render, and the network lane's own limits already protect the connection.
 */

const { createScheduler, AbortError } = require('../scheduler');

/** UI tiers. */
const TIERS = {
  VISIBLE: 0,
  NEAR_VIEWPORT: 1,
  RECENT: 2,
  RECENT_FOLDER: 3,
  LIBRARY: 4
};

/** UI tier -> shared scheduler priority. */
const PRIORITY_MAP = [0, 1, 2, 2, 3];

class CancelledError extends Error {
  constructor(reason = 'cancelled') {
    super(reason);
    this.name = 'CancelledError';
    this.code = 'cancelled';
  }
}

function toSchedulerPriority(tier) {
  const index = Math.min(TIERS.LIBRARY, Math.max(0, Number.isFinite(tier) ? tier : TIERS.LIBRARY));
  return PRIORITY_MAP[index];
}

function laneFor({ remote = false } = {}) {
  return remote ? 'network' : 'render';
}

/**
 * @param {object} [opts]
 * @param {object} [opts.shared]        an existing main/scheduler instance
 * @param {object} [opts.metrics]       perf registry
 * @param {object} [opts.memory]        memory budget
 * @param {number} [opts.maxQueueDepth] thumbnail work is droppable, so the
 *                                      queue can be deeper than the default
 */
function createThumbnailScheduler({ shared = null, metrics = null, memory = null, maxQueueDepth = 2000, now = () => Date.now() } = {}) {
  const scheduler = shared || createScheduler({
    metrics,
    memory,
    maxQueueDepth,
    lanes: {
      // A thumbnail render is short; three slots keeps a fast machine busy
      // without making the reader's own page render wait behind a grid.
      render: { limit: 3, min: 1, max: 4, slowMs: 220, fastMs: 90 }
    },
    now
  });

  /** group name -> Set<AbortController> */
  const groups = new Map();
  const counters = { submitted: 0, cancelled: 0, deduped: 0, failed: 0, completed: 0 };

  function trackGroup(group, controller) {
    if (!group) return;
    let set = groups.get(group);
    if (!set) {
      set = new Set();
      groups.set(group, set);
    }
    set.add(controller);
  }

  function untrackGroup(group, controller) {
    if (!group) return;
    const set = groups.get(group);
    if (!set) return;
    set.delete(controller);
    if (set.size === 0) groups.delete(group);
  }

  /**
   * Submit thumbnail work.
   *
   * @param {object} job
   * @param {string} job.key       dedupe key
   * @param {number} [job.tier]    one of TIERS
   * @param {string} [job.group]   view group for cancellation
   * @param {boolean} [job.remote]
   * @param {(ctx: {signal: AbortSignal}) => Promise<any>} job.task
   */
  function submit({ key, tier = TIERS.LIBRARY, group = null, remote = false, task }) {
    counters.submitted++;
    const controller = new AbortController();
    trackGroup(group, controller);
    const priority = toSchedulerPriority(tier);

    const promise = scheduler.schedule({
      key,
      priority,
      lane: laneFor({ remote }),
      signal: controller.signal,
      run: (ctx) => task(ctx)
    });

    return promise.then(
      (value) => {
        untrackGroup(group, controller);
        counters.completed++;
        return value;
      },
      (err) => {
        untrackGroup(group, controller);
        if (err instanceof AbortError || err.name === 'AbortError' || err.code === 'ABORT_ERR' || controller.signal.aborted) {
          counters.cancelled++;
          throw new CancelledError('view closed');
        }
        counters.failed++;
        throw err;
      }
    );
  }

  function cancelGroup(group, reason = 'view closed') {
    if (!group) return 0;
    const set = groups.get(group);
    if (!set) return 0;
    let cancelled = 0;
    for (const controller of set) {
      try {
        controller.abort();
        cancelled++;
      } catch (_) {}
    }
    groups.delete(group);
    return cancelled;
  }

  function cancel(key) {
    try {
      return scheduler.cancel(key);
    } catch (_) {
      return false;
    }
  }

  function cancelAll() {
    for (const [group] of groups) cancelGroup(group, 'shutdown');
    try {
      scheduler.cancelAll();
    } catch (_) {}
  }

  function stats() {
    const base = scheduler.stats ? scheduler.stats() : {};
    return {
      ...base,
      groups: groups.size,
      counters: { ...counters, ...(base.counters || {}) }
    };
  }

  function drain() {
    return scheduler.drain ? scheduler.drain() : Promise.resolve();
  }

  function pause() {
    if (scheduler.setPaused) scheduler.setPaused(true);
  }

  function resume() {
    if (scheduler.setPaused) scheduler.setPaused(false);
  }

  /** Subscribe to completion metrics, matching the shared scheduler's hook. */
  function onMetric(handler) {
    if (typeof scheduler.onMetric === 'function') return scheduler.onMetric(handler);
    return () => {};
  }

  return {
    shared: scheduler,
    submit,
    cancel,
    cancelGroup,
    cancelAll,
    stats,
    drain,
    pause,
    resume,
    onMetric,
    TIERS,
    toSchedulerPriority,
    laneFor
  };
}

module.exports = { createThumbnailScheduler, TIERS, PRIORITY_MAP, CancelledError, toSchedulerPriority, laneFor };
