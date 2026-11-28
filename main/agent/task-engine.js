/**
 * main/agent/task-engine.js
 *
 * Long-running work, as an object an agent can watch.
 *
 * Every operation that can take longer than a request gets a task: import a
 * hundred PDFs, index a book's pages, download a paper, organise a library.
 * The task is returned immediately with an id; progress, the current step, the
 * result and any error live on the task and are reported as events, so a client
 * subscribes instead of polling.
 *
 * Two properties matter beyond bookkeeping:
 *
 *  • Cancellation is real. Each task owns an AbortSignal that the operation
 *    checks, and cancelling resolves the task as `cancelled` rather than
 *    leaving it running invisibly.
 *  • Conflicting work is refused. Two tasks that claim the same resource key
 *    (say `library:organize`) cannot run at once, which is the queue-level
 *    version of the transaction rule.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const STATES = Object.freeze({
  QUEUED: 'queued',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
});

const TERMINAL = new Set([STATES.SUCCEEDED, STATES.FAILED, STATES.CANCELLED]);

function newId() {
  return `task_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * @param {object} options
 * @param {object} options.events     event bus
 * @param {string} [options.dir]      directory tasks are persisted to
 * @param {number} [options.concurrency]
 * @param {number} [options.keep]     finished tasks kept in memory
 */
function createTaskEngine({ events, dir = null, concurrency = 4, keep = 500, log = () => {}, persist = true, now = () => Date.now() } = {}) {
  const tasks = new Map();
  const queue = [];
  const running = new Set();
  const locks = new Map();
  let pumping = false;
  const file = dir ? path.join(dir, 'tasks.json') : null;

  if (persist && file) load();

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const task of Array.isArray(parsed.tasks) ? parsed.tasks : []) {
        if (!task || !task.taskId) continue;
        // A task that was running when the process died is honestly unknown:
        // report it as interrupted rather than pretend it finished.
        if (!TERMINAL.has(task.status)) {
          task.status = STATES.FAILED;
          task.error = { code: 'INTERRUPTED', message: 'The application stopped before this task finished.' };
          task.finishedAt = task.finishedAt || new Date().toISOString();
        }
        tasks.set(task.taskId, task);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log(`[agent] task history unreadable: ${err.message}`);
    }
  }

  function save() {
    if (!persist || !file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const list = [...tasks.values()].slice(-keep);
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, tasks: list }, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      log(`[agent] could not persist tasks: ${err.message}`);
    }
  }

  function view(task) {
    return {
      taskId: task.taskId,
      type: task.type,
      status: task.status,
      progress: task.progress,
      step: task.step,
      total: task.total,
      done: task.done,
      label: task.label,
      resourceKey: task.resourceKey,
      sessionId: task.sessionId,
      client: task.client,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      durationMs: task.startedAt ? (task.finishedAt ? Date.parse(task.finishedAt) : now()) - Date.parse(task.startedAt) : null,
      result: task.result,
      error: task.error,
      cancellable: !TERMINAL.has(task.status),
      logs: task.logs.slice(-50)
    };
  }

  function update(task, patch) {
    Object.assign(task, patch);
    if (patch.progress != null) {
      task.progress = Math.max(0, Math.min(100, Number(patch.progress)));
    }
    save();
  }

  function report(task, { progress = null, step = null, label = null, done = null, total = null } = {}) {
    if (progress != null) task.progress = Math.max(0, Math.min(100, Number(progress)));
    if (step != null) task.step = String(step).slice(0, 300);
    if (label != null) task.label = String(label).slice(0, 300);
    if (done != null) task.done = Number(done);
    if (total != null) task.total = Number(total);
    if (task.done != null && task.total) task.progress = Math.min(99, Math.round((task.done / task.total) * 100));
    if (task.logs.length > 200) task.logs.splice(0, task.logs.length - 200);
    if (task.step) task.logs.push({ at: new Date().toISOString(), step: task.step });
    save();
    emitProgress(task);
  }

  function emitProgress(task) {
    if (!events) return;
    events.emit('task.progress', { taskId: task.taskId, status: task.status, progress: task.progress, step: task.step, done: task.done, total: task.total }, { taskId: task.taskId, sessionId: task.sessionId, source: 'tasks' });
  }

  /**
   * Create and enqueue a task.
   *
   * @param {object} spec
   * @param {string} spec.type          e.g. 'library.import'
   * @param {string} [spec.resourceKey] mutual-exclusion key
   * @param {Function} spec.run         async (context) => result
   */
  function start(spec, { sessionId = null, client = null } = {}) {
    const task = {
      taskId: spec.taskId || newId(),
      type: spec.type || 'task',
      status: STATES.QUEUED,
      progress: 0,
      step: 'queued',
      label: spec.label || spec.type || 'task',
      resourceKey: spec.resourceKey || null,
      sessionId,
      client,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      result: null,
      error: null,
      logs: [],
      controller: new AbortController()
    };

    if (task.resourceKey) {
      const holder = locks.get(task.resourceKey);
      if (holder && !TERMINAL.has(tasks.get(holder)?.status || STATES.SUCCEEDED)) {
        const conflict = new Error(`Another task (${holder}) is already working on ${task.resourceKey}.`);
        conflict.code = 'CONFLICT';
        conflict.statusCode = 409;
        throw conflict;
      }
      locks.set(task.resourceKey, task.taskId);
    }

    tasks.set(task.taskId, task);
    prune();
    queue.push({ task, run: spec.run });
    if (events) events.emit('task.created', { taskId: task.taskId, type: task.type }, { taskId: task.taskId, sessionId, source: 'tasks' });
    save();
    pump();
    return view(task);
  }

  function prune() {
    if (tasks.size <= keep) return;
    for (const [id, task] of tasks) {
      if (tasks.size <= keep) break;
      if (TERMINAL.has(task.status)) tasks.delete(id);
    }
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (running.size < concurrency && queue.length) {
        const item = queue.shift();
        running.add(item.task.taskId);
        // Intentionally not awaited: the queue advances in parallel.
        runOne(item).finally(() => {
          running.delete(item.task.taskId);
          pumping = false;
          pump();
        });
      }
    } finally {
      pumping = false;
    }
  }

  async function runOne({ task, run }) {
    if (task.controller.signal.aborted) {
      finish(task, STATES.CANCELLED, null, { code: 'CANCELLED', message: 'Cancelled before it started.' });
      return;
    }
    task.status = STATES.RUNNING;
    task.startedAt = new Date().toISOString();
    task.step = 'running';
    save();
    if (events) events.emit('task.started', { taskId: task.taskId, type: task.type }, { taskId: task.taskId, sessionId: task.sessionId, source: 'tasks' });

    const context = {
      taskId: task.taskId,
      signal: task.controller.signal,
      isCancelled: () => task.controller.signal.aborted,
      progress: (patch) => report(task, patch),
      step: (step, extra = {}) => report(task, { step, ...extra })
    };

    try {
      const result = await run(context);
      if (task.controller.signal.aborted) {
        finish(task, STATES.CANCELLED, null, { code: 'CANCELLED', message: 'Cancelled while running.' });
      } else {
        finish(task, STATES.SUCCEEDED, result === undefined ? null : result, null);
      }
    } catch (err) {
      if (task.controller.signal.aborted || (err && err.name === 'AbortError')) {
        finish(task, STATES.CANCELLED, null, { code: 'CANCELLED', message: 'Cancelled while running.' });
      } else {
        finish(task, STATES.FAILED, null, {
          code: (err && err.code) || 'TASK_FAILED',
          message: (err && err.message) || 'The task failed.'
        });
      }
    } finally {
      if (task.resourceKey && locks.get(task.resourceKey) === task.taskId) locks.delete(task.resourceKey);
    }
  }

  function finish(task, status, result, error) {
    task.status = status;
    task.result = result;
    task.error = error;
    task.finishedAt = new Date().toISOString();
    if (status === STATES.SUCCEEDED) task.progress = 100;
    if (status === STATES.FAILED) task.logs.push({ at: task.finishedAt, error });
    save();
    if (events) {
      const type = status === STATES.SUCCEEDED ? 'task.succeeded' : status === STATES.CANCELLED ? 'task.cancelled' : 'task.failed';
      events.emit(type, { taskId: task.taskId, type: task.type, result, error }, { taskId: task.taskId, sessionId: task.sessionId, source: 'tasks' });
    }
  }

  function cancel(taskId, reason = 'requested by client') {
    const task = tasks.get(taskId);
    if (!task) return { cancelled: false, reason: 'unknown-task' };
    if (TERMINAL.has(task.status)) return { cancelled: false, reason: `task already ${task.status}` };
    task.logs.push({ at: new Date().toISOString(), note: `cancel: ${reason}` });
    task.controller.abort();
    if (task.status === STATES.QUEUED) {
      const index = queue.findIndex((item) => item.task.taskId === taskId);
      if (index >= 0) queue.splice(index, 1);
      finish(task, STATES.CANCELLED, null, { code: 'CANCELLED', message: `Cancelled: ${reason}` });
    }
    return { cancelled: true, taskId, status: task.status };
  }

  function get(taskId) {
    const task = tasks.get(taskId);
    return task ? view(task) : null;
  }

  function list({ status = null, type = null, sessionId = null, limit = 50, offset = 0 } = {}) {
    const all = [...tasks.values()]
      .filter((task) => (status ? task.status === status : true))
      .filter((task) => (type ? task.type === type : true))
      .filter((task) => (sessionId ? task.sessionId === sessionId : true))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return {
      tasks: all.slice(offset, offset + limit).map(view),
      total: all.length,
      counts: countByStatus()
    };
  }

  function countByStatus() {
    const counts = { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 };
    for (const task of tasks.values()) counts[task.status] = (counts[task.status] || 0) + 1;
    return counts;
  }

  /** Wait for a task to reach a terminal state. Used by the CLI and by tests. */
  function wait(taskId, { timeoutMs = 10000 } = {}) {
    const immediate = tasks.get(taskId);
    if (!immediate) return Promise.resolve(null);
    if (TERMINAL.has(immediate.status)) return Promise.resolve(view(immediate));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sub.unsubscribe();
        reject(new Error(`timed out waiting for task ${taskId}`));
      }, Math.max(1, timeoutMs));
      if (timer.unref) timer.unref();
      const sub = events
        ? events.subscribe({ taskId }, (event) => {
            if (!/^task\.(succeeded|failed|cancelled)$/.test(event.type)) return;
            clearTimeout(timer);
            sub.unsubscribe();
            resolve(get(taskId));
          })
        : { unsubscribe: () => {} };
      if (!events) {
        clearTimeout(timer);
        resolve(get(taskId));
      }
    });
  }

  function stats() {
    return { total: tasks.size, running: running.size, queued: queue.length, locks: [...locks.entries()], concurrency };
  }

  return { start, cancel, get, list, wait, stats, view, STATES, TERMINAL, _tasks: tasks };
}

module.exports = { createTaskEngine, STATES, TERMINAL };
