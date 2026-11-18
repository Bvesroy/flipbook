/* ============================================================================
   PDF Finder: the batch.

   The batch manager owns everything that is *shared* between items: the worker
   pool, the pause flag, the abort controller, the retry budget, and the
   history record. A single item never knows it is part of a batch, and a batch
   never knows how an item resolves — it calls `pipeline.resolve()` and `save()`
   and records what came back.

   Rules it holds to, because these are what make a 50-item run usable:

     - `concurrency` workers, not 50 promises. The number is the setting's, and
       the domain limiter underneath it keeps two items on the same publisher
       from arriving together;
     - no invented progress. Bytes are reported only when the server said how
       many there are; a batch never shows "63%" of an unknown size;
     - pausing stops new work but lets in-flight items finish, because aborting
       a 40 MB transfer to pause is worse for the server and the disk;
     - cancelling does abort, and a cancelled item is not a failure — it is
       reported as cancelled and retryable;
     - only transient reasons are retried automatically. A paywall is not a
       transient, and retrying it is how a reader gets rate limited.
   ========================================================================== */

const {
  REASONS,
  TRANSIENT_REASONS,
  PERMANENT_REASONS,
  AUTH_REASONS,
  LIMITS,
  HISTORY_KEY
} = require('./constants');
const { FinderError, describeReason } = require('./errors');

const HISTORY_LIMIT = 500;
const PROGRESS_THROTTLE_MS = 120;

let batchCounter = 0;

function newBatchId(now) {
  batchCounter += 1;
  return `batch-${now()}-${batchCounter}`;
}

function clampConcurrency(value, mode) {
  const base = Number.isFinite(value) ? Math.round(value) : 3;
  const adjusted = mode === 'ultra' ? base + 3 : base;
  return Math.max(LIMITS.concurrency.min, Math.min(LIMITS.concurrency.max, mode === 'full' ? Math.min(adjusted, 3) : adjusted));
}

/** Exponential backoff with jitter, bounded so a batch cannot stall on it. */
function backoffMs(attempt) {
  const base = Math.min(1000 * 2 ** Math.max(0, attempt - 1), 20000);
  return base + Math.floor(Math.random() * 400);
}

/**
 * @param {object} options
 * @param {object} options.pipeline
 * @param {object} options.downloader
 * @param {Function} options.settings   - async () => settings
 * @param {Function} options.save       - async (book, resolution, download) => library row
 * @param {object} [options.history]    - { load, save } for persistence
 * @param {Function} [options.getBook]  - async (bookId) => book row
 * @param {Function} [options.getPaper] - async (book) => paper_meta row
 * @param {Function} [options.onChange] - (summary) => void, throttled
 * @param {Function} [options.log]
 * @param {Function} [options.now]
 */
function createBatchManager(options = {}) {
  const pipeline = options.pipeline;
  const downloader = options.downloader;
  const getSettings = options.settings;
  const save = options.save;
  const history = options.history || null;
  const getBook = options.getBook;
  const getPaper = options.getPaper;
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = options.now || (() => Date.now());

  if (!pipeline || !downloader || typeof getSettings !== 'function') {
    throw new Error('createBatchManager needs a pipeline, a downloader and a settings provider');
  }

  /** The running batch, or null. One at a time by design. */
  let batch = null;
  // `start()` has to await the settings before it can build a batch, so a Pause
  // click that lands in that window would otherwise be dropped and the batch
  // would run to completion. The request is remembered and applied on creation.
  let pauseRequested = false;
  let lastEmit = 0;
  let emitTimer = null;

  function itemView(item) {
    return {
      bookId: item.bookId,
      title: item.title,
      state: item.state,
      reason: item.reason || '',
      message: item.reason ? describeReason(item.reason) : '',
      provider: item.provider || '',
      sourceLabel: item.sourceLabel || '',
      url: item.url || '',
      path: item.path || '',
      bytes: item.bytes || 0,
      received: item.received || 0,
      total: item.total || 0,
      sha256: item.sha256 || '',
      method: item.method || '',
      // The library row that actually holds the file. It is not always the row
      // the batch started from: identical bytes in the library are reused, and
      // the reader needs to know which book was updated.
      libraryBookId: item.libraryBookId || null,
      attempts: item.attempts || 0,
      attemptLog: Array.isArray(item.attemptLog) ? item.attemptLog : [],
      durationMs: item.durationMs || 0,
      queuedAt: item.queuedAt,
      finishedAt: item.finishedAt || null
    };
  }

  function summarize() {
    if (!batch) {
      return { id: null, state: 'idle', mode: 'fast', totals: emptyTotals(), items: [], startedAt: null, finishedAt: null };
    }
    const totals = emptyTotals();
    const items = [];
    for (const item of batch.items.values()) {
      totals[item.state] = (totals[item.state] || 0) + 1;
      if (item.state === 'ok') {
        totals.ok += 0;
        totals.bytes += item.bytes || 0;
      }
      if (item.reason) totals.byReason[item.reason] = (totals.byReason[item.reason] || 0) + 1;
      items.push(itemView(item));
    }
    totals.total = batch.items.size;
    totals.bytes = items.reduce((sum, entry) => sum + (entry.state === 'ok' ? entry.bytes : 0), 0);
    totals.knownSize = items.filter((entry) => entry.state === 'running' && entry.total > 0).length;
    return {
      id: batch.id,
      state: batch.state,
      mode: batch.mode,
      concurrency: batch.concurrency,
      totals,
      items,
      startedAt: batch.startedAt,
      finishedAt: batch.finishedAt
    };
  }

  function emptyTotals() {
    return { total: 0, queued: 0, running: 0, ok: 0, failed: 0, skipped: 0, cancelled: 0, bytes: 0, knownSize: 0, byReason: {} };
  }

  function emit(force = false) {
    const elapsed = now() - lastEmit;
    if (!force && elapsed < PROGRESS_THROTTLE_MS) {
      if (!emitTimer) {
        emitTimer = setTimeout(() => {
          emitTimer = null;
          lastEmit = now();
          try { onChange(summarize()); } catch (_) { /* listener must not break the batch */ }
        }, PROGRESS_THROTTLE_MS - elapsed);
        if (emitTimer.unref) emitTimer.unref();
      }
      return;
    }
    lastEmit = now();
    try { onChange(summarize()); } catch (err) { log(`[finder] onChange failed: ${err && err.message}`); }
  }

  // ------------------------------ history ---------------------------------

  async function loadHistory() {
    if (!history || typeof history.load !== 'function') return [];
    try {
      const rows = await history.load();
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      log(`[finder] history could not be read: ${err && err.message}`);
      return [];
    }
  }

  async function appendHistory(summary) {
    if (!history || typeof history.save !== 'function') return;
    const finished = summary.items.filter((item) => item.state !== 'queued' && item.state !== 'running');
    if (!finished.length) return;
    const record = {
      id: summary.id,
      startedAt: summary.startedAt,
      finishedAt: summary.finishedAt || now(),
      mode: summary.mode,
      totals: { ...summary.totals, byReason: { ...summary.totals.byReason } },
      items: finished.map((item) => ({
        bookId: item.bookId,
        title: item.title,
        state: item.state,
        reason: item.reason,
        message: item.message,
        provider: item.provider,
        sourceLabel: item.sourceLabel,
        url: item.url,
        bytes: item.bytes,
        method: item.method,
        durationMs: item.durationMs,
        finishedAt: item.finishedAt
      }))
    };
    try {
      const existing = await loadHistory();
      const next = [record, ...existing].slice(0, HISTORY_LIMIT);
      await history.save(next);
    } catch (err) {
      log(`[finder] history could not be saved: ${err && err.message}`);
    }
  }

  // ------------------------------ one item --------------------------------

  async function runItem(item, settings, controller) {
    item.state = 'running';
    item.startedAt = now();
    emit();
    const started = now();

    for (let attempt = 1; attempt <= Math.max(1, (settings.retries || 0) + 1); attempt += 1) {
      item.attempts = attempt;
      try {
        const book = getBook ? await getBook(item.bookId) : item.book;
        if (!book) throw new FinderError('That book is no longer in the library', { reason: 'not-registered' });
        const paper = getPaper ? await getPaper(book) : null;

        const resolution = await pipeline.resolve(book, { paper, mode: batch.mode, signal: controller.signal });
        if (!resolution.ok) {
          const reason = resolution.reason || 'nopdf';
          const retryable = TRANSIENT_REASONS.has(reason) && attempt <= (settings.retries || 0);
          item.reason = reason;
          item.attemptLog = (resolution.attempts || []).slice(-6);
          if (retryable) {
            const wait = backoffMs(attempt);
            item.state = 'queued';
            emit();
            await sleep(wait, controller.signal);
            item.state = 'running';
            continue;
          }
          item.state = PERMANENT_REASONS.has(reason) ? 'skipped' : 'failed';
          item.durationMs = now() - started;
          item.finishedAt = now();
          emit(true);
          return;
        }

        item.attemptLog = (resolution.attempts || []).slice(-6);
        item.url = resolution.result.finalPdfUrl;
        item.provider = resolution.result.sourceId;
        item.sourceLabel = resolution.result.label;
        item.method = resolution.result.method;
        item.reason = '';

        const download = await downloader.download({
          url: resolution.result.finalPdfUrl,
          headers: resolution.result.headers || {},
          allowPrivateHost: resolution.result.allowPrivateHost || '',
          destDir: settings.downloadDir,
          title: book.title || item.title,
          maxBytes: settings.maxDownloadBytes,
          signal: controller.signal,
          onProgress: (progress) => {
            item.received = progress.received;
            item.total = progress.total || 0;
            emit();
          }
        });

        const row = save ? await save(book, resolution, download) : null;
        item.path = download.path;
        item.bytes = download.bytes;
        item.sha256 = download.sha256;
        item.duplicate = Boolean(download.duplicate);
        item.libraryBookId = row && row.id ? row.id : item.bookId;
        item.state = 'ok';
        item.durationMs = now() - started;
        item.finishedAt = now();
        emit(true);
        return;
      } catch (err) {
        const cancelled = err && (err.name === 'AbortError' || err.reason === 'cancelled');
        if (cancelled) {
          item.state = 'cancelled';
          item.reason = 'cancelled';
          item.durationMs = now() - started;
          item.finishedAt = now();
          emit(true);
          return;
        }
        const reason = err && err.reason ? err.reason : 'network';
        item.reason = reason;
        item.error = err && err.message ? err.message : String(err);
        const retryable = TRANSIENT_REASONS.has(reason) && attempt <= (settings.retries || 0);
        if (retryable) {
          const wait = backoffMs(attempt);
          item.state = 'queued';
          emit();
          try {
            await sleep(wait, controller.signal);
          } catch (_) {
            item.state = 'cancelled';
            item.reason = 'cancelled';
            item.finishedAt = now();
            emit(true);
            return;
          }
          item.state = 'running';
          continue;
        }
        item.state = PERMANENT_REASONS.has(reason) ? 'skipped' : 'failed';
        item.durationMs = now() - started;
        item.finishedAt = now();
        emit(true);
        return;
      }
    }
  }

  // ------------------------------ the pool --------------------------------

  async function runPool(settings, controller) {
    const queue = [...batch.items.values()].filter((item) => item.state === 'queued');
    let cursor = 0;

    const worker = async () => {
      for (;;) {
        if (batch.state === 'cancelled') return;
        while (batch.state === 'paused') {
          await sleep(150, null);
          if (batch.state === 'cancelled') return;
        }
        const index = cursor;
        cursor += 1;
        if (index >= queue.length) return;
        const item = queue[index];
        if (item.state !== 'queued') continue;
        await runItem(item, settings, controller);
      }
    };

    const workers = [];
    for (let i = 0; i < batch.concurrency; i += 1) workers.push(worker());
    await Promise.all(workers);
  }

  // ------------------------------ public API ------------------------------

  /**
   * @param {Array<{bookId: number, title?: string, book?: object}>} items
   * @param {object} [startOptions] - { mode: 'fast'|'ultra'|'full', reason?: 'retry'|'auth' }
   */
  async function start(items, startOptions = {}) {
    if (batch && batch.state === 'running') {
      throw new FinderError('A batch is already running', { reason: 'unsupported' });
    }
    const settings = await getSettings();
    const mode = startOptions.mode || (settings.ultraFast ? 'ultra' : settings.fastMode ? 'fast' : 'full');
    const controller = new AbortController();
    const map = new Map();
    const queuedAt = now();
    for (const entry of items || []) {
      const bookId = Number(entry.bookId != null ? entry.bookId : entry.id);
      if (!Number.isFinite(bookId)) continue;
      map.set(bookId, {
        bookId,
        book: entry.book || null,
        title: entry.title || (entry.book && entry.book.title) || `Book ${bookId}`,
        state: 'queued',
        reason: '',
        attempts: 0,
        bytes: 0,
        received: 0,
        total: 0,
        queuedAt
      });
    }
    if (!map.size) throw new FinderError('Nothing to download', { reason: 'unsupported' });

    batch = {
      id: newBatchId(now),
      state: 'running',
      mode,
      concurrency: clampConcurrency(settings.concurrency, mode),
      items: map,
      controller,
      startedAt: now(),
      finishedAt: null,
      origin: startOptions.reason || 'start'
    };
    if (pauseRequested) {
      pauseRequested = false;
      batch.state = 'paused';
    }
    log(`[finder] batch ${batch.id}: ${map.size} item(s), mode ${mode}, concurrency ${batch.concurrency}`);
    emit(true);

    try {
      await runPool(settings, controller);
    } finally {
      if (batch.state === 'running' || batch.state === 'paused') batch.state = 'done';
      if (batch.state === 'cancelled') {
        for (const item of batch.items.values()) {
          if (item.state === 'queued') {
            item.state = 'cancelled';
            item.reason = 'cancelled';
            item.finishedAt = now();
          }
        }
      }
      batch.finishedAt = now();
      batch.controller = null;
      emit(true);
      const summary = summarize();
      await appendHistory(summary);
      log(`[finder] batch ${summary.id} finished: ${summary.totals.ok} ok, ${summary.totals.failed} failed, ${summary.totals.skipped} skipped`);
    }
    return summarize();
  }

  function pause() {
    if (!batch) {
      pauseRequested = true;
      return summarize();
    }
    if (batch.state !== 'running') return summarize();
    batch.state = 'paused';
    emit(true);
    return summarize();
  }

  function resume() {
    pauseRequested = false;
    if (!batch || batch.state !== 'paused') return summarize();
    batch.state = 'running';
    emit(true);
    return summarize();
  }

  function cancel() {
    if (!batch || (batch.state !== 'running' && batch.state !== 'paused')) return summarize();
    batch.state = 'cancelled';
    if (batch.controller) batch.controller.abort();
    emit(true);
    return summarize();
  }

  /** Retry the items that failed for a transient or rate-limit reason. */
  async function retryFailed(startOptions = {}) {
    if (!batch) throw new FinderError('There is no batch to retry', { reason: 'unsupported' });
    const settings = await getSettings();
    const retryable = [];
    for (const item of batch.items.values()) {
      if (item.state !== 'failed' && item.state !== 'cancelled' && item.state !== 'skipped') continue;
      if (item.reason && AUTH_REASONS.has(item.reason) && !startOptions.afterAuth) continue;
      if (item.reason && PERMANENT_REASONS.has(item.reason)) continue;
      item.state = 'queued';
      item.reason = '';
      item.error = '';
      item.attempts = 0;
      retryable.push({ bookId: item.bookId, title: item.title });
    }
    if (!retryable.length) return summarize();
    const controller = new AbortController();
    batch.state = 'running';
    batch.controller = controller;
    batch.finishedAt = null;
    batch.mode = startOptions.mode || batch.mode;
    batch.concurrency = clampConcurrency(settings.concurrency, batch.mode);
    emit(true);
    try {
      await runPool(settings, controller);
    } finally {
      if (batch.state === 'running' || batch.state === 'paused') batch.state = 'done';
      batch.finishedAt = now();
      batch.controller = null;
      emit(true);
      await appendHistory(summarize());
    }
    return summarize();
  }

  /** Retry the items that need the reader to sign in first. */
  async function retryAfterAuth(startOptions = {}) {
    if (!batch) throw new FinderError('There is no batch to retry', { reason: 'unsupported' });
    pipeline.resetSession();
    return retryFailed({ ...startOptions, afterAuth: true });
  }

  /** Resolve one book without a batch, for the single-document Find button. */
  async function findOne(book, findOptions = {}) {
    const settings = await getSettings();
    const paper = getPaper ? await getPaper(book) : null;
    const resolution = await pipeline.resolve(book, {
      paper,
      mode: findOptions.mode || (settings.ultraFast ? 'ultra' : settings.fastMode ? 'fast' : 'full'),
      signal: findOptions.signal || null
    });
    return {
      ...resolution,
      message: describeReason(resolution.reason),
      title: book && book.title ? book.title : ''
    };
  }

  function status() {
    return summarize();
  }

  async function historyList() {
    return loadHistory();
  }

  async function clearHistory() {
    if (history && typeof history.save === 'function') await history.save([]);
    return [];
  }

  return {
    start,
    pause,
    resume,
    cancel,
    retryFailed,
    retryAfterAuth,
    findOne,
    status,
    history: historyList,
    clearHistory,
    isRunning: () => Boolean(batch && (batch.state === 'running' || batch.state === 'paused')),
    reasonText: (reason) => REASONS[reason] || describeReason(reason),
    HISTORY_KEY
  };
}

/**
 * An awaited delay. It is deliberately *not* unref'd: a timer that does not keep
 * the event loop alive can leave an awaited promise permanently pending when
 * nothing else is scheduled, which is exactly what a backoff between two
 * attempts is. Fire-and-forget timers (the progress throttle) are the ones that
 * may be unref'd.
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    function onAbort() {
      clearTimeout(timer);
      reject(Object.assign(new Error('Cancelled'), { name: 'AbortError', cancelled: true }));
    }
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

module.exports = { createBatchManager, clampConcurrency, backoffMs, HISTORY_LIMIT };
