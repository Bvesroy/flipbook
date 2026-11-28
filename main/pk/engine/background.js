/* ============================================================================
   Batch 6 — Personal Knowledge Intelligence: bounded background job engine.

   WHY THIS FILE EXISTS
   --------------------
   Features 51–60 need refresh/evaluation work (profile refresh, gap detection,
   connection rebuilds, recall evaluation, graph stat checks) to happen off the
   interactive path. This engine is a *scheduler over the existing Batches 1–5
   services* — it calls `knowledge.refresh`, `kintel.detectGaps`,
   `graph.clusters`, `intelligence.snapshot` and `graph.stats` through the
   injected facade. It deliberately does NOT build a second extraction pipeline,
   a second index or a second RAG: every handler is a thin delegation and a
   service that is not available degrades honestly instead of crashing a drain.

   FAILURE DISCIPLINE (CONTRACT.md §0 rule 8: no engine throws across IPC)
     - every public method returns `{ ok:true, ... }` or `{ ok:false, code,
       message }`; nothing escapes;
     - repeated handler failures get exponential backoff with FULL jitter and a
       bounded attempt count, after which the row enters a `dead-letter` state;
     - `{ ok:false, reason:'service-unavailable' }` from a sibling is a terminal,
       non-retryable outcome — the drain keeps going and reports it, it never
       spins on a missing dependency;
     - every promise and every timer is observed, so there are no unhandled
       rejections and no tight loop; a drain processes at most a small batch and
       returns, so it can be driven by an explicit IPC call or one short deferred
       timer without ever blocking window paint.

   QUEUE PRESERVATION
   ------------------
   pk_jobs has columns `id, kind, state, payload, result, created_at,
   updated_at` — there is no `attempts` and no `error` column. Retry bookkeeping
   therefore lives in `payload._pkRetry` (a JSON cell the store round-trips),
   and terminal/dead-letter errors live in `result`. `stop()` cancels timers,
   marks `running` rows `interrupted` and flips `retrying` rows back to `queued`
   so no pending work is lost; it is idempotent.
   ========================================================================== */

'use strict';

const CAVEAT = 'Background jobs run locally and are bounded. A failing job is retried with jittered backoff and then dead-lettered; no job starts a new extraction, indexing or RAG pipeline.';

/** The complete set of kinds this engine accepts (enqueue refuses all others). */
const SUPPORTED_KINDS = Object.freeze([
  'profile-refresh',
  'gaps-refresh',
  'connections-refresh',
  'recall-evaluate',
  'graph-index'
]);

/** Backoff / retry policy — bounded, full jitter, never a hot loop. */
const DEFAULT_MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 200;
const BACKOFF_CAP_MS = 5000;
const DEFERRED_DRAIN_MS = 25;

/* ------------------------------------------------------------------ helpers */

function errMessage(err) {
  if (err && typeof err.message === 'string' && err.message) return err.message;
  return String(err == null ? 'background job failed' : err);
}

function clampInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

/** Full-jitter exponential backoff (same discipline as main/kintel/jobs.js). */
function backoffDelay(baseMs, attempt, capMs, random) {
  const window = Math.min(capMs, baseMs * (2 ** Math.max(0, attempt - 1)));
  const source = typeof random === 'function' ? random : Math.random;
  return Math.round(source() * window);
}

function nowIso(timestampFn) {
  if (typeof timestampFn === 'function') {
    try {
      const value = timestampFn();
      if (typeof value === 'string' && value) return value;
    } catch (_) { /* fall through to the clock */ }
  }
  return new Date().toISOString();
}

/**
 * Keep a caller-supplied payload serialisable and small. A cyclic or oversized
 * object becomes a bounded preview rather than an exception across IPC.
 */
function boundedPayload(value, charCap) {
  const cap = positiveInt(charCap, 16000);
  if (value === undefined || value === null) return {};
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    try {
      const json = JSON.stringify(value);
      if (typeof json === 'string' && json.length > cap) {
        return { truncated: true, preview: json.slice(0, cap) };
      }
    } catch (_) {
      return { truncated: true, reason: 'unserializable-payload' };
    }
    return value;
  }
  if (Array.isArray(value)) return value.slice(0, 200);
  try {
    const text = String(value);
    return text.length > cap ? { value: text.slice(0, cap), truncated: true } : { value: text };
  } catch (_) {
    return { value: null, truncated: true };
  }
}

/**
 * Normalise a service return into the engine envelope. Canonical `{ok:false}`
 * envelopes stay failures; a bare value is data; unavailability (either through
 * `reason`/`code` or through a message) is mapped to the one reason the drain
 * knows how to degrade on.
 */
function normaliseServiceResult(result, service, method) {
  const meta = { service, method };
  if (result && typeof result === 'object') {
    if (result.ok === false) {
      const reason = String(result.reason === undefined ? (result.code === undefined ? '' : result.code) : result.reason);
      const message = String(result.message === undefined ? (result.reason || result.code || 'service call failed') : result.message);
      const unavailable = reason === 'service-unavailable' || reason === 'unavailable'
        || /unavailable|not configured|not available/i.test(message);
      if (unavailable) {
        return { ok: false, reason: 'service-unavailable', code: 'service-unavailable', message, ...meta };
      }
      return { ok: false, code: String(result.code || 'service-error'), message, ...meta };
    }
    return { ok: true, data: result, ...meta };
  }
  return { ok: true, data: result === undefined ? null : result, ...meta };
}

/* ---------------------------------------------------------------- factory -- */

function createBackgroundEngine(ctx = {}) {
  const store = ctx.store || {};
  const services = ctx.services || {};
  const settings = ctx.settings || {};
  const contracts = ctx.contracts || {};
  const limits = contracts.LIMITS && typeof contracts.LIMITS === 'object' ? contracts.LIMITS : {};
  const emit = typeof ctx.emit === 'function' ? ctx.emit : () => {};
  const log = typeof ctx.log === 'function' ? ctx.log : () => {};
  const timestampFn = typeof contracts.timestamp === 'function' ? contracts.timestamp : null;

  const MAX_JOBS = positiveInt(limits.jobs, 2000);
  const MAX_BATCH = Math.min(positiveInt(limits.requests, 200), 20);
  const DEFAULT_BATCH = Math.min(5, MAX_BATCH);
  const MAX_ATTEMPTS = DEFAULT_MAX_ATTEMPTS;

  /** Every scheduled timer handle, so stop() can cancel all of them. */
  const timers = new Set();
  /** Active job ids; a stop() mid-handler prevents a late terminal write. */
  const interruptedIds = new Set();
  let stopped = false;
  let lastRun = null;

  /* Persist lastRun through the injected settings facade when it exists; a
     failure here is diagnostic only and must never break a drain. */
  try {
    if (settings && typeof settings.get === 'function') {
      const stored = settings.get('pk.background.lastRun', null);
      if (stored && typeof stored === 'object') lastRun = stored;
    }
  } catch (_) { /* no persisted last run */ }

  /* --------------------------------------------------------- safe side effects */

  function safeLog(message) {
    try { if (typeof log === 'function') log(message); } catch (_) { /* best effort */ }
  }

  function safeEmit(type, payload) {
    try { emit(type, payload); } catch (err) {
      safeLog(`[pk] background ${type} emit failed: ${errMessage(err)}`);
    }
  }

  function recordLastRun(summary) {
    lastRun = { at: nowIso(timestampFn), ...summary };
    try {
      if (settings && typeof settings.set === 'function') settings.set('pk.background.lastRun', lastRun);
    } catch (err) {
      safeLog(`[pk] background lastRun could not be persisted: ${errMessage(err)}`);
    }
  }

  /* -------------------------------------------------------------- job store */

  function hasJobs() {
    return Boolean(store && store.jobs
      && typeof store.jobs.enqueue === 'function'
      && typeof store.jobs.next === 'function'
      && typeof store.jobs.complete === 'function'
      && typeof store.jobs.fail === 'function'
      && typeof store.jobs.status === 'function');
  }

  function storeFailure(prefix) {
    return { ok: false, code: 'store-unavailable', message: `${prefix} is unavailable (jobs store not ready)` };
  }

  /** Call an injected service defensively; fall back to another candidate. */
  async function callService(candidates, args) {
    const list = Array.isArray(candidates) ? candidates : [candidates];
    for (const candidate of list) {
      if (!candidate || typeof candidate !== 'object') continue;
      const svc = services[candidate.service];
      const methods = Array.isArray(candidate.methods) ? candidate.methods : [candidate.methods];
      if (!svc) continue;
      for (const method of methods) {
        if (typeof method !== 'string' || typeof svc[method] !== 'function') continue;
        try {
          // The result may be a value or a promise; both are normalised below.
          // eslint-disable-next-line no-await-in-loop
          const result = await svc[method](args);
          return normaliseServiceResult(result, candidate.service, method);
        } catch (err) {
          return {
            ok: false,
            code: 'service-error',
            message: errMessage(err),
            service: candidate.service,
            method
          };
        }
      }
    }
    return {
      ok: false,
      reason: 'service-unavailable',
      code: 'service-unavailable',
      message: `Required service is not available for ${String(list.map((item) => item && item.service).filter(Boolean).join(' or ') || 'job')}`,
      service: null,
      method: null
    };
  }

  /* --------------------------------------------------------------- handlers */

  /* Each handler delegates to an existing Batches 1–5 service only. The
     candidate lists are ordered by preference; a missing method degrades to
     the next one, and a missing service degrades to `service-unavailable`. */
  const handlers = Object.freeze({
    'profile-refresh': (payload) => callService([
      { service: 'knowledge', methods: ['refresh'] },
      { service: 'intelligence', methods: ['snapshot'] }
    ], { reason: 'pk-background:profile-refresh', ...(payload || {}) }),

    'gaps-refresh': (payload) => callService([
      { service: 'knowledge', methods: ['gaps'] },
      { service: 'kintel', methods: ['detectGaps'] }
    ], payload || {}),

    'connections-refresh': (payload) => callService([
      { service: 'graph', methods: ['clusters'] },
      { service: 'kintel', methods: ['findRelated', 'connected'] }
    ], payload && payload.ref !== undefined ? payload : { scope: 'all' }),

    'recall-evaluate': (payload) => callService([
      { service: 'intelligence', methods: ['snapshot', 'timeline'] }
    ], payload || {}),

    'graph-index': () => callService([
      { service: 'graph', methods: ['stats', 'state'] }
    ], {})
  });

  /* ------------------------------------------------------------ retry timers */

  function scheduleDrain() {
    if (stopped) return;
    const handle = setTimeout(() => {
      timers.delete(handle);
      if (stopped) return;
      Promise.resolve()
        .then(() => drain({ limit: DEFAULT_BATCH }))
        .catch((err) => safeLog(`[pk] background deferred drain failed: ${errMessage(err)}`));
    }, DEFERRED_DRAIN_MS);
    timers.add(handle);
  }

  /** Requeue a retryable job after a full-jitter delay, then nudge one drain. */
  function scheduleRetry(id, delayMs) {
    if (stopped) {
      try { store.jobs.fail(id, { message: 'Stopped before retry', reason: 'interrupted' }); } catch (_) { /* keep the row */ }
      return;
    }
    const handle = setTimeout(() => {
      timers.delete(handle);
      if (stopped) return;
      try {
        const patched = store.update('pk_jobs', String(id), { state: 'queued' });
        if (patched && patched.ok === false) {
          safeLog(`[pk] background retry could not requeue ${String(id)}: ${patched.message || patched.code}`);
          return;
        }
        scheduleDrain();
      } catch (err) {
        safeLog(`[pk] background retry requeue failed for ${String(id)}: ${errMessage(err)}`);
      }
    }, clampInt(delayMs, BACKOFF_BASE_MS, 1, BACKOFF_CAP_MS));
    timers.add(handle);
  }

  /* ----------------------------------------------------------- one job step */

  async function processJob(job) {
    const id = job.id;
    const kind = String(job.kind || '');
    const payload = job.payload && typeof job.payload === 'object' && !Array.isArray(job.payload) ? job.payload : {};
    const prior = payload._pkRetry && typeof payload._pkRetry === 'object' ? payload._pkRetry : {};
    const attempts = clampInt(prior.attempts, 0, 0, 1000) + 1;

    let outcome;
    try {
      const handler = Object.prototype.hasOwnProperty.call(handlers, kind) ? handlers[kind] : null;
      if (typeof handler !== 'function') {
        outcome = { ok: false, code: 'unsupported-kind', message: `No handler registered for kind "${kind}"` };
      } else {
        // Promise.resolve().then() observes both synchronous throws and a
        // rejected promise, so no handler can create an unhandled rejection.
        outcome = await Promise.resolve()
          .then(() => handler(payload))
          .catch((err) => ({ ok: false, code: 'handler-error', message: errMessage(err) }));
      }
    } catch (err) {
      outcome = { ok: false, code: 'handler-error', message: errMessage(err) };
    }

    /* A stop() during the handler wins: leave the row as `interrupted`. */
    if (interruptedIds.has(String(id))) {
      return { id, kind, status: 'interrupted', attempts };
    }

    if (outcome && outcome.ok === true) {
      const result = {
        kind,
        data: outcome.data === undefined ? null : outcome.data,
        service: outcome.service === undefined ? null : outcome.service,
        method: outcome.method === undefined ? null : outcome.method,
        attempts
      };
      try {
        const saved = store.jobs.complete(id, result);
        if (saved && saved.ok === false) {
          safeLog(`[pk] background complete failed for ${String(id)}: ${saved.message || saved.code}`);
        }
      } catch (err) {
        safeLog(`[pk] background complete threw for ${String(id)}: ${errMessage(err)}`);
      }
      safeEmit('pk:event', { type: 'job:done', channel: 'pk:event', id, kind, result, attempts, caveat: CAVEAT });
      return { id, kind, status: 'done', attempts, result };
    }

    /* Failure path: a missing service is terminal and degrades the drain; it
       is never retried in a tight loop against a dependency that is absent. */
    const reason = outcome && (outcome.reason || outcome.code) ? String(outcome.reason || outcome.code) : 'handler-error';
    const message = outcome && outcome.message ? String(outcome.message) : 'background job failed';
    const error = {
      reason,
      code: outcome && outcome.code ? String(outcome.code) : reason,
      message,
      attempts,
      service: outcome && outcome.service ? outcome.service : null,
      method: outcome && outcome.method ? outcome.method : null
    };

    if (reason === 'service-unavailable') {
      try {
        const saved = store.jobs.fail(id, { ...error, reason: 'service-unavailable' });
        if (saved && saved.ok === false) safeLog(`[pk] background fail failed for ${String(id)}: ${saved.message || saved.code}`);
      } catch (err) {
        safeLog(`[pk] background fail threw for ${String(id)}: ${errMessage(err)}`);
      }
      safeEmit('pk:event', { type: 'job:failed', channel: 'pk:event', id, kind, error, attempts, reason, deadLetter: false, caveat: CAVEAT });
      return { id, kind, status: 'failed', attempts, reason, error };
    }

    if (attempts >= MAX_ATTEMPTS) {
      const deadLetter = { ...error, deadLetter: true, attempts, state: 'dead-letter' };
      try {
        const saved = store.update('pk_jobs', String(id), { state: 'dead-letter', result: deadLetter });
        if (saved && saved.ok === false) {
          // Fall back to a plain failure rather than leaving the row `running`.
          store.jobs.fail(id, deadLetter);
        }
      } catch (err) {
        safeLog(`[pk] background dead-letter failed for ${String(id)}: ${errMessage(err)}`);
        try { store.jobs.fail(id, deadLetter); } catch (_) { /* keep the row */ }
      }
      safeEmit('pk:event', { type: 'job:failed', channel: 'pk:event', id, kind, error, attempts, reason, deadLetter: true, caveat: CAVEAT });
      return { id, kind, status: 'dead-letter', attempts, reason, error };
    }

    /* Retryable: record the attempt in the payload and park the row so no
       other drainer can claim it while the jittered delay runs. */
    const delay = backoffDelay(BACKOFF_BASE_MS, attempts, BACKOFF_CAP_MS);
    const nextPayload = {
      ...payload,
      _pkRetry: { attempts, nextRunAt: Date.now() + delay, lastError: message }
    };
    try {
      const parked = store.update('pk_jobs', String(id), { state: 'retrying', payload: nextPayload });
      if (parked && parked.ok === false) {
        safeLog(`[pk] background retry park failed for ${String(id)}: ${parked.message || parked.code}`);
        store.jobs.fail(id, { ...error, attempts });
        safeEmit('pk:event', { type: 'job:failed', channel: 'pk:event', id, kind, error, attempts, reason, deadLetter: false, caveat: CAVEAT });
        return { id, kind, status: 'failed', attempts, reason, error };
      }
      scheduleRetry(id, delay);
    } catch (err) {
      safeLog(`[pk] background retry failed for ${String(id)}: ${errMessage(err)}`);
      try { store.jobs.fail(id, { ...error, attempts }); } catch (_) { /* keep the row */ }
      safeEmit('pk:event', { type: 'job:failed', channel: 'pk:event', id, kind, error, attempts, reason, deadLetter: false, caveat: CAVEAT });
      return { id, kind, status: 'failed', attempts, reason, error };
    }
    return { id, kind, status: 'retrying', attempts, delay, error };
  }

  /* ---------------------------------------------------------------- API ---- */

  /** Store a bounded, queued job. Unsupported kinds are refused up front. */
  function enqueue(params) {
    try {
      const opt = params && typeof params === 'object' ? params : {};
      const kind = String((params && typeof params === 'string') ? params : (opt.kind || opt.type || ''));
      if (!Object.prototype.hasOwnProperty.call(handlers, kind)) {
        return { ok: false, code: 'unsupported-kind', message: `Unsupported background job kind: ${kind || '(empty)'}` };
      }
      if (!hasJobs()) return storeFailure('enqueue');

      const statusResult = store.jobs.status();
      if (statusResult && statusResult.ok === false) {
        return { ok: false, code: statusResult.code || 'store-error', message: statusResult.message || 'could not read job queue' };
      }
      const counts = statusResult && statusResult.counts && typeof statusResult.counts === 'object' ? statusResult.counts : {};
      const total = Object.keys(counts).reduce((sum, key) => sum + (Number(counts[key]) || 0), 0);
      if (total >= MAX_JOBS) {
        return { ok: false, code: 'queue-full', message: `Background job queue is full (${total}/${MAX_JOBS})` };
      }

      const supplied = opt.payload !== undefined ? opt.payload : (opt.data !== undefined ? opt.data : {});
      const payload = boundedPayload(supplied, limits.maxJsonChars);
      const record = { kind, state: 'queued', payload };
      const saved = store.jobs.enqueue(record);
      if (!saved || saved.ok === false) {
        return { ok: false, code: (saved && saved.code) || 'store-error', message: (saved && saved.message) || 'could not enqueue job' };
      }
      if (saved.id !== undefined) interruptedIds.delete(String(saved.id));
      return { ok: true, id: saved.id, kind, state: 'queued', queued: true, job: saved.job || null };
    } catch (err) {
      return { ok: false, code: 'internal', message: errMessage(err) };
    }
  }

  /** Claim and process at most `limit` jobs, then return. Never a tight loop. */
  async function drain(params) {
    try {
      const raw = typeof params === 'number' ? { limit: params } : (params && typeof params === 'object' ? params : {});
      const requested = raw.limit !== undefined ? raw.limit : (raw.maxJobs !== undefined ? raw.maxJobs : (raw.batch !== undefined ? raw.batch : DEFAULT_BATCH));
      const limit = clampInt(requested, DEFAULT_BATCH, 1, MAX_BATCH);
      const kindFilter = typeof raw.kind === 'string' && raw.kind ? raw.kind : null;
      if (kindFilter && !Object.prototype.hasOwnProperty.call(handlers, kindFilter)) {
        return { ok: false, code: 'unsupported-kind', message: `Unsupported background job kind: ${kindFilter}`, processed: 0, items: [] };
      }
      if (!hasJobs()) {
        return { ok: false, ...storeFailure('drain'), processed: 0, items: [], lastRun };
      }

      /* jobs.next() claims inside one SQLite transaction, so two drainers can
         never receive the same row. Each claim is one bounded step. */
      const claimed = [];
      for (let index = 0; index < limit; index += 1) {
        let job;
        try {
          // eslint-disable-next-line no-await-in-loop
          job = store.jobs.next(kindFilter || undefined);
        } catch (err) {
          safeLog(`[pk] background claim failed: ${errMessage(err)}`);
          break;
        }
        if (!job || job.ok === false) break;
        claimed.push(job);
      }

      const items = [];
      for (const job of claimed) {
        // Sequential on purpose: SQLite writes are short and progress stays
        // ordered; one slow handler cannot starve window paint beyond this step.
        // eslint-disable-next-line no-await-in-loop
        items.push(await processJob(job));
      }

      const summary = {
        processed: items.length,
        done: items.filter((item) => item.status === 'done').length,
        failed: items.filter((item) => item.status === 'failed').length,
        deadLettered: items.filter((item) => item.status === 'dead-letter').length,
        retrying: items.filter((item) => item.status === 'retrying').length,
        interrupted: items.filter((item) => item.status === 'interrupted').length,
        items,
        caveat: CAVEAT
      };
      recordLastRun({ processed: summary.processed, done: summary.done, failed: summary.failed, deadLettered: summary.deadLettered, retrying: summary.retrying, interrupted: summary.interrupted });
      return { ok: true, ...summary, lastRun };
    } catch (err) {
      return { ok: false, code: 'internal', message: errMessage(err), processed: 0, items: [], lastRun };
    }
  }

  /** Bounded status snapshot: counts from jobs.status(), rows from pk_jobs. */
  function status(params) {
    try {
      const opt = params && typeof params === 'object' ? params : {};
      const fallbackLimit = positiveInt(limits.listItems, 50);
      const limit = clampInt(opt.limit, fallbackLimit, 1, Math.min(MAX_JOBS, 200));
      if (!hasJobs()) return { ok: false, ...storeFailure('status'), jobs: [], counts: {}, lastRun };

      const result = store.jobs.status();
      if (!result || result.ok === false) {
        return {
          ok: false,
          code: (result && result.code) || 'store-error',
          message: (result && result.message) || 'could not read job status',
          jobs: [],
          counts: {},
          lastRun
        };
      }
      let jobs = [];
      try {
        const listed = store.list('pk_jobs', { limit, order: 'created_at DESC' });
        if (Array.isArray(listed)) jobs = listed;
      } catch (err) {
        safeLog(`[pk] background status list failed: ${errMessage(err)}`);
      }
      const counts = result.counts && typeof result.counts === 'object' ? result.counts : {};
      const total = Number.isFinite(Number(result.total)) ? Number(result.total)
        : Object.keys(counts).reduce((sum, key) => sum + (Number(counts[key]) || 0), 0);
      return { ok: true, jobs, counts, total, lastRun, caveat: CAVEAT };
    } catch (err) {
      return { ok: false, code: 'internal', message: errMessage(err), jobs: [], counts: {}, lastRun };
    }
  }

  /**
   * Cancel timers and preserve the queue. `running` rows become `interrupted`;
   * `retrying` rows return to `queued` with their attempt count intact. Safe to
   * call more than once and never throws.
   */
  function stop() {
    try {
      let timersCancelled = 0;
      for (const handle of Array.from(timers)) {
        try {
          clearTimeout(handle);
          timersCancelled += 1;
        } catch (_) { /* already fired */ }
      }
      timers.clear();

      let interrupted = 0;
      let requeued = 0;
      try {
        const rows = store.list('pk_jobs', { where: { state: ['running', 'retrying'] }, limit: MAX_JOBS });
        if (Array.isArray(rows)) {
          for (const row of rows) {
            if (!row || !row.id) continue;
            const id = String(row.id);
            if (row.state === 'retrying') {
              const saved = store.update('pk_jobs', id, { state: 'queued' });
              if (saved && saved.ok !== false) requeued += 1;
            } else if (!interruptedIds.has(id)) {
              const saved = store.update('pk_jobs', id, { state: 'interrupted' });
              if (saved && saved.ok !== false) {
                interruptedIds.add(id);
                interrupted += 1;
              }
            }
          }
        }
      } catch (err) {
        safeLog(`[pk] background stop sweep failed: ${errMessage(err)}`);
      }

      const alreadyStopped = stopped;
      stopped = true;
      return { ok: true, stopped: true, alreadyStopped, timersCancelled, interrupted, requeued };
    } catch (err) {
      return { ok: false, code: 'internal', message: errMessage(err) };
    }
  }

  return { enqueue, drain, status, stop };
}

module.exports = { createBackgroundEngine, SUPPORTED_KINDS };
