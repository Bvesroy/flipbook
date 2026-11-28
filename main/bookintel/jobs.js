'use strict';

const C = require('./contracts');

// Persistent, cancellable, resumable job queue. Feature handlers register by
// type; the queue owns scheduling, retries, progress and broadcasts.
function createJobQueue({ store, broadcast = () => {}, concurrency = 2, logger = null } = {}) {
  if (!store) throw new Error('createJobQueue needs a store');
  const db = store.db;
  const handlers = new Map();
  const cancelled = new Set();
  const running = new Set();
  let active = 0;
  let timer = null;
  let stopped = true;
  const MAX_RETRIES = 3;

  function rowToJob(row) {
    if (!row) return null;
    return {
      id: Number(row.id), type: row.type, documentId: row.document_id,
      status: row.status, progress: Number(row.progress) || 0, total: Number(row.total) || 1,
      message: row.message || '', payload: C.json(row.payload_json, {}),
      result: C.json(row.result_json, null), error: row.error || null,
      retryCount: Number(row.retry_count) || 0, idempotencyKey: row.idempotency_key || null,
      createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  function emit(type, payload) {
    try { broadcast(C.EVENTS.JOB, { type, ...payload }); } catch (_) { /* broadcast must never break a job */ }
  }

  function get(id) {
    return rowToJob(db.prepare('SELECT * FROM bi_jobs WHERE id = ?').get(Number(id)));
  }

  function list({ status, type, limit = 200 } = {}) {
    const clauses = [];
    const args = [];
    if (status) { clauses.push('status = ?'); args.push(String(status)); }
    if (type) { clauses.push('type = ?'); args.push(String(type)); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    args.push(Number(limit) || 200);
    return db.prepare(`SELECT * FROM bi_jobs ${where} ORDER BY id DESC LIMIT ?`).all(...args).map(rowToJob);
  }

  function stats() {
    const rows = db.prepare('SELECT status, COUNT(*) AS n FROM bi_jobs GROUP BY status').all();
    return rows.reduce((acc, r) => { acc[r.status] = Number(r.n); return acc; }, {});
  }

  async function enqueue(type, input = {}) {
    if (!handlers.has(type)) throw new Error(`no job handler registered for "${type}"`);
    const key = input.idempotencyKey || C.stableId(type, input.documentId || '', JSON.stringify(input.payload || {}));
    const existing = db.prepare('SELECT * FROM bi_jobs WHERE idempotency_key = ?').get(String(key));
    if (existing) {
      const job = rowToJob(existing);
      if (['queued', 'running', 'paused'].includes(job.status)) return job;
      if (job.status === 'done') return job; // duplicate processing prevention
    }
    const info = db.prepare(`INSERT INTO bi_jobs
      (type, document_id, status, progress, total, message, payload_json, idempotency_key, created_at, updated_at)
      VALUES (?, ?, 'queued', 0, 1, ?, ?, ?, ?, ?)`).run(
      String(type), input.documentId == null ? null : Number(input.documentId),
      'Queued', JSON.stringify(input.payload || {}), String(key), C.nowIso(), C.nowIso()
    );
    const job = get(Number(info.lastInsertRowid));
    emit('queued', { job });
    schedule();
    return job;
  }

  function setStatus(id, status, extra = {}) {
    db.prepare(`UPDATE bi_jobs SET status = ?, progress = COALESCE(?, progress),
      total = COALESCE(?, total), message = COALESCE(?, message), error = ?,
      result_json = ?, retry_count = COALESCE(?, retry_count), updated_at = ? WHERE id = ?`).run(
      String(status),
      extra.progress == null ? null : Math.max(0, Math.min(extra.total || 1, Number(extra.progress) || 0)),
      extra.total == null ? null : Math.max(1, Number(extra.total) || 1),
      extra.message == null ? null : String(extra.message),
      extra.error == null ? null : String(extra.error),
      extra.result === undefined ? null : JSON.stringify(extra.result),
      extra.retryCount == null ? null : Number(extra.retryCount),
      C.nowIso(), Number(id)
    );
  }

  async function pause(id) {
    const job = get(id);
    if (!job || !['queued', 'running'].includes(job.status)) return get(id);
    setStatus(id, 'paused', { message: 'Paused' });
    emit('paused', { job: get(id) });
    return get(id);
  }

  async function resume(id) {
    const job = get(id);
    if (!job || job.status !== 'paused') return job;
    setStatus(id, 'queued', { message: 'Resumed' });
    emit('resumed', { job: get(id) });
    schedule();
    return get(id);
  }

  async function cancel(id) {
    cancelled.add(Number(id));
    const job = get(id);
    if (job && !['done', 'failed', 'cancelled'].includes(job.status)) {
      setStatus(id, 'cancelled', { message: 'Cancelled' });
      emit('cancelled', { job: get(id) });
    }
    return get(id);
  }

  async function retry(id) {
    const job = get(id);
    if (!job || !['failed', 'cancelled'].includes(job.status)) return job;
    cancelled.delete(Number(id));
    setStatus(id, 'queued', { error: null, message: 'Retrying', retryCount: 0 });
    schedule();
    return get(id);
  }

  function register(type, handler) {
    if (typeof handler !== 'function') throw new Error('job handler must be a function');
    handlers.set(String(type), handler);
  }

  function context(job) {
    const id = Number(job.id);
    let lastEmit = 0;
    return {
      jobId: id,
      documentId: job.documentId,
      payload: job.payload,
      total: job.total,
      shouldCancel: () => cancelled.has(id) || get(id)?.status === 'cancelled' || get(id)?.status === 'paused',
      progress: (done, total, message) => {
        const now = Date.now();
        if (now - lastEmit < 80 && done < (total || job.total)) return; // throttle DB/UI writes
        lastEmit = now;
        const t = Math.max(1, Number(total) || job.total || 1);
        setStatus(id, get(id)?.status === 'paused' ? 'paused' : 'running', {
          progress: Math.min(t, Number(done) || 0), total: t, message
        });
        emit('progress', { job: get(id) });
      },
      signal: { aborted: false }
    };
  }

  async function pump() {
    if (stopped) return;
    if (active >= concurrency) return;
    const next = db.prepare("SELECT * FROM bi_jobs WHERE status = 'queued' ORDER BY id ASC LIMIT 1").get();
    if (!next) return;
    if (cancelled.has(Number(next.id))) {
      setStatus(Number(next.id), 'cancelled', { message: 'Cancelled before start' });
      return;
    }
    const handler = handlers.get(next.type);
    if (!handler) {
      setStatus(Number(next.id), 'failed', { error: `no handler for ${next.type}` });
      return;
    }
    active += 1;
    running.add(Number(next.id));
    const job = rowToJob(next);
    const ctx = context(job);
    setStatus(Number(next.id), 'running', { message: 'Running' });
    emit('started', { job: get(Number(next.id)) });
    try {
      const result = await handler(ctx);
      if (ctx.shouldCancel()) {
        setStatus(Number(next.id), 'cancelled', { message: 'Cancelled' });
        emit('cancelled', { job: get(Number(next.id)) });
      } else {
        setStatus(Number(next.id), 'done', { progress: ctx.total, total: ctx.total, message: 'Done', result: result || null });
        emit('done', { job: get(Number(next.id)) });
      }
    } catch (err) {
      const jobNow = get(Number(next.id));
      const attempt = (jobNow?.retryCount || 0) + 1;
      if (attempt < MAX_RETRIES && !cancelled.has(Number(next.id))) {
        setStatus(Number(next.id), 'queued', {
          error: err && err.message ? err.message : String(err), retryCount: attempt, message: `Retry ${attempt}/${MAX_RETRIES - 1}`
        });
        if (logger && logger.warn) logger.warn(`bookintel job ${next.id} retry ${attempt}: ${err.message}`);
      } else {
        setStatus(Number(next.id), 'failed', {
          error: err && err.message ? err.message : String(err), retryCount: attempt, message: 'Failed'
        });
        emit('failed', { job: get(Number(next.id)) });
      }
    } finally {
      active -= 1;
      running.delete(Number(next.id));
      schedule();
    }
  }

  function schedule() {
    if (stopped) return;
    setImmediate(() => { pump().catch(() => {}); });
  }

  function start() {
    if (!stopped) return;
    stopped = false;
    // Resume jobs that were running when the app last exited.
    db.prepare("UPDATE bi_jobs SET status = 'queued', message = 'Resumed after restart' WHERE status = 'running'").run();
    timer = setInterval(() => { pump().catch(() => {}); }, 250);
    if (timer.unref) timer.unref();
    schedule();
  }

  function stop() {
    stopped = true;
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { register, enqueue, get, list, stats, pause, resume, cancel, retry, start, stop };
}

module.exports = { createJobQueue };
