/* ============================================================================
   Research Ingest: bounded parallel retrieval.

   The finder already knows how to find one open copy, download it with resume
   and validate the bytes. This file does the only thing that is genuinely new
   at this layer: run that path over a collection of papers with a **real**
   concurrency ceiling, a retry policy, a storage budget, and one log line per
   attempt.

   What it deliberately does not do:

     * it does not resolve a URL itself — it hands the record to the finder, so
       a paper found by an agent and a paper found by a DOI go through the same
       resolvers, the same SSRF policy and the same downloader;
     * it does not decide what a valid PDF is — `verify.js` does, and an item
       only reaches `imported` when the verdict is `verified`;
     * it does not import anything itself — `service.js` owns the library write,
       because a download is not a decision about the reader's library.

   The pool is a fixed set of workers pulling from a queue. "Concurrency 3"
   means three items in flight, never three callbacks that each started ten
   fetches. That is the difference between a ceiling and a hope.
   ========================================================================== */

const { DOC_STATUS, REJECTIONS } = require('./contracts');

/** Reasons that are worth another attempt; anything else is terminal. */
const RETRYABLE = new Set(['network', 'timeout', 'blocked', 'rate-limited', 'server', 'unavailable']);

/** A failed finder resolution that means "nothing is openly available". */
const NO_COPY = new Set(['no-open-copy', 'no-identifier', 'paywalled', 'auth', 'unsupported', 'nopdf', 'challenge']);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Exponential backoff with full jitter, capped. */
function backoffDelay(attempt, { base = 400, max = 8000 } = {}) {
  const ceiling = Math.min(max, base * (2 ** Math.max(0, attempt - 1)));
  return Math.round(ceiling / 2 + Math.random() * (ceiling / 2));
}

/**
 * @param {object} options
 * @param {Function} options.importPaper   - (paper, { signal }) => finder.importDiscovered result
 * @param {object}   options.verify        - { verifyPdfFile }
 * @param {Function} options.findExisting  - (paper) => { book, by } | null   (library dedupe)
 * @param {Function} [options.findBySha]   - (sha256) => document | null      (session dedupe)
 * @param {Function} [options.logAttempt]  - (documentId, attemptRecord) => void
 * @param {Function} [options.onDocument]  - ({ documentId, patch, event }) => void
 * @param {Function} [options.settings]    - () => normalized settings
 * @param {Function} [options.log]
 * @param {Function} [options.now]
 */
function createDownloadManager(options = {}) {
  const importPaper = options.importPaper;
  const verify = options.verify || require('./verify');
  const findExisting = typeof options.findExisting === 'function' ? options.findExisting : () => null;
  const findBySha = typeof options.findBySha === 'function' ? options.findBySha : () => null;
  const logAttempt = typeof options.logAttempt === 'function' ? options.logAttempt : () => {};
  const onDocument = typeof options.onDocument === 'function' ? options.onDocument : () => {};
  const getSettings = typeof options.settings === 'function' ? options.settings : () => ({});
  const log = typeof options.log === 'function' ? options.log : () => {};
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  if (typeof importPaper !== 'function') throw new Error('createDownloadManager needs an importPaper function');

  const state = {
    paused: false,
    cancelled: false,
    active: 0,
    startedAt: 0,
    bytesDownloaded: 0,
    completed: 0,
    failed: 0
  };

  function report(documentId, status, detail = null) {
    try {
      onDocument({
        documentId,
        patch: { status, detail: detail || null },
        event: { kind: 'document', documentId, status, detail, at: new Date(now()).toISOString() }
      });
    } catch (err) {
      log(`[ingest] progress callback failed: ${err && err.message}`);
    }
  }

  function record(documentId, attempt, entry) {
    try {
      logAttempt(documentId, { attempt, ...entry });
    } catch (err) {
      log(`[ingest] attempt log failed: ${err && err.message}`);
    }
  }

  /** Outcome for a paper whose best available copy is its record. */
  function metadataOutcome(reason, detail, extra = {}) {
    return {
      ok: false,
      status: DOC_STATUS.METADATA_ONLY,
      acquisition: 'metadata',
      reason: reason || 'metadata-only',
      detail: detail || REJECTIONS['metadata-only'],
      ...extra
    };
  }

  async function waitWhilePaused(signal) {
    while (state.paused && !state.cancelled) {
      if (signal && signal.aborted) return false;
      await sleep(120);
    }
    return !state.cancelled;
  }

  /**
   * Retrieve one document.
   *
   * @returns {Promise<object>} a result with `status` already mapped into
   *          DOC_STATUS, never a throw.
   */
  async function retrieveOne(item, context) {
    const settings = getSettings() || {};
    const limits = context.limits || {};
    const attempts = Math.max(1, firstNumber(limits.attempts, settings.maxAttemptsPerDocument, 2));
    const maxBytes = firstNumber(limits.maxFileBytes, settings.maxFileBytes, 200 * 1024 * 1024);
    const paper = item.paper || {};
    const documentId = item.documentId;

    // ---- dedupe before spending a byte ------------------------------------
    if (settings.dedupe !== false) {
      const existing = findExisting(paper);
      if (existing && existing.book) {
        const local = existing.book;
        record(documentId, 0, {
          source: existing.by,
          outcome: 'duplicate',
          reason: 'duplicate',
          detail: `Already in the library (${existing.by})`
        });
        report(documentId, DOC_STATUS.DUPLICATE, `Already in the library (${existing.by})`);
        return {
          ok: true,
          status: DOC_STATUS.DUPLICATE,
          duplicate: true,
          bookId: local.id,
          book: local,
          acquisition: 'full-text',
          reason: 'duplicate',
          detail: `Already in the library (${existing.by})`,
          filePath: local.path || null
        };
      }
      if (paper.sha256) {
        const sameFile = findBySha(paper.sha256);
        if (sameFile && sameFile.id !== documentId) {
          report(documentId, DOC_STATUS.DUPLICATE, 'The same file is already in this session');
          return { ok: true, status: DOC_STATUS.DUPLICATE, duplicate: true, reason: 'duplicate', detail: 'The same file is already in this session' };
        }
      }
    }

    // ---- storage budget ---------------------------------------------------
    const used = Number(context.usedBytes()) || 0;
    const budget = firstNumber(limits.storageLimitBytes, settings.storageLimitBytes, Infinity);
    if (used >= budget) {
      record(documentId, 0, { outcome: 'skipped', reason: 'storage-limit' });
      report(documentId, DOC_STATUS.SKIPPED, REJECTIONS['storage-limit']);
      return { ok: false, status: DOC_STATUS.SKIPPED, reason: 'storage-limit', detail: REJECTIONS['storage-limit'] };
    }

    let lastFailure = null;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (state.cancelled || (context.signal && context.signal.aborted)) {
        return { ok: false, status: DOC_STATUS.SKIPPED, reason: 'cancelled', detail: REJECTIONS.cancelled };
      }
      if (attempt > 1) {
        const delay = backoffDelay(attempt);
        report(documentId, DOC_STATUS.PENDING, `Retrying in ${Math.round(delay / 1000)}s`);
        await sleep(delay);
      }

      report(documentId, DOC_STATUS.RESOLVING, attempt > 1 ? `Attempt ${attempt} of ${attempts}` : null);

      let imported;
      try {
        imported = await importPaper(paper, { signal: context.signal || null, attempt });
      } catch (err) {
        imported = {
          ok: false,
          reason: (err && err.reason) || (err && err.code) || 'unknown',
          message: (err && err.message) || 'The retrieval failed.'
        };
      }

      if (!imported || imported.ok !== true) {
        const reason = (imported && imported.reason) || 'unknown';
        const detail = (imported && (imported.message || imported.detail)) || REJECTIONS.unknown;
        lastFailure = { reason, detail };
        record(documentId, attempt, { outcome: 'failed', reason, detail });

        if (NO_COPY.has(reason)) {
          return metadataOutcome(reason, detail);
        }
        if (!RETRYABLE.has(reason) || attempt >= attempts) {
          break;
        }
        continue;
      }

      // ---- the finder reports success, but the bytes still have to pass ----
      const bookId = imported.book && imported.book.id != null ? imported.book.id : imported.bookId;
      const filePath = imported.path || (imported.book && imported.book.path) || null;
      if (!filePath) {
        record(documentId, attempt, { outcome: 'failed', reason: 'invalid', detail: 'The finder reported no file path.' });
        lastFailure = { reason: 'invalid', detail: 'The finder reported no file path.' };
        break;
      }

      report(documentId, DOC_STATUS.VERIFYING, null);
      const verdict = await verify.verifyPdfFile(filePath, {
        expectedSha256: imported.sha256 || null,
        expectedBytes: imported.bytes == null ? null : Number(imported.bytes),
        maxBytes,
        fileName: filePath
      });

      if (!verdict.ok) {
        record(documentId, attempt, {
          outcome: 'failed',
          reason: verdict.reason || 'invalid',
          bytes: verdict.bytes,
          detail: verdict.detail
        });
        lastFailure = { reason: verdict.reason || 'invalid', detail: verdict.detail || REJECTIONS['invalid-file'] };
        if (verdict.status === 'mismatch' || verdict.status === 'truncated' || verdict.status === 'not-pdf') {
          // The file is on disk and wrong: another attempt is justified once the
          // downloader's dedupe check has cleared the bad copy, but not forever.
          if (attempt < attempts) continue;
        }
        break;
      }

      const bytes = Number(verdict.bytes) || 0;
      state.bytesDownloaded += bytes;
      context.addUsedBytes(bytes);

      record(documentId, attempt, {
        outcome: 'verified',
        source: imported.provider || imported.source || null,
        url: imported.url || null,
        method: imported.method || null,
        bytes,
        detail: verdict.detail
      });

      return {
        ok: true,
        status: DOC_STATUS.IMPORTED,
        acquisition: 'full-text',
        bookId: bookId == null ? null : Number(bookId),
        book: imported.book || null,
        filePath,
        sha256: verdict.sha256,
        bytes,
        mime: verdict.mime,
        pageCount: verdict.pageCount,
        encrypted: verdict.encrypted,
        verification: verdict,
        source: imported.provider || imported.source || null,
        sourceLabel: imported.sourceLabel || null,
        sourceUrl: imported.url || null,
        method: imported.method || null,
        duplicate: imported.duplicate === true,
        attempts: attempt,
        detail: imported.message || 'Downloaded and verified.'
      };
    }

    const reason = (lastFailure && lastFailure.reason) || 'unknown';
    report(documentId, DOC_STATUS.FAILED, (lastFailure && lastFailure.detail) || REJECTIONS[reason] || REJECTIONS.unknown);
    return {
      ok: false,
      status: DOC_STATUS.FAILED,
      reason,
      detail: (lastFailure && lastFailure.detail) || REJECTIONS[reason] || REJECTIONS.unknown
    };
  }

  /**
   * Run a batch with a fixed number of workers.
   *
   * Items are processed in the order given; a slow item holds one worker, not
   * the batch. Every item resolves to a result, so the caller can write the
   * documents table once at the end without racing.
   */
  async function run(items, options = {}) {
    const list = (Array.isArray(items) ? items : []).filter((item) => item && item.documentId && item.paper);
    const settings = getSettings() || {};
    const concurrency = Math.max(1, Math.min(
      firstNumber(options.concurrency, settings.maxConcurrentDownloads, 3),
      6
    ));

    state.paused = false;
    state.cancelled = false;
    state.active = 0;
    state.bytesDownloaded = 0;
    state.completed = 0;
    state.failed = 0;
    state.startedAt = now();

    let usedBytes = Math.max(0, Number(options.usedBytes) || 0);
    const context = {
      limits: options.limits || {},
      signal: options.signal || null,
      usedBytes: () => usedBytes,
      addUsedBytes: (bytes) => { usedBytes += Math.max(0, Number(bytes) || 0); }
    };

    const queue = list.slice();
    const results = new Map();
    let index = 0;

    async function worker() {
      for (;;) {
        const myIndex = index;
        index += 1;
        if (myIndex >= queue.length) return;
        const item = queue[myIndex];

        if (!(await waitWhilePaused(context.signal))) {
          results.set(item.documentId, { ok: false, status: DOC_STATUS.SKIPPED, reason: 'cancelled', detail: REJECTIONS.cancelled });
          continue;
        }

        state.active += 1;
        try {
          report(item.documentId, DOC_STATUS.LOCATING, null);
          const result = await retrieveOne(item, context);
          results.set(item.documentId, result);
          if (result.ok) state.completed += 1;
          else state.failed += 1;
          if (typeof options.onResult === 'function') {
            try { options.onResult(item, result); } catch (err) { log(`[ingest] result callback failed: ${err && err.message}`); }
          }
        } catch (err) {
          const detail = (err && err.message) || 'The retrieval failed.';
          report(item.documentId, DOC_STATUS.FAILED, detail);
          results.set(item.documentId, { ok: false, status: DOC_STATUS.FAILED, reason: 'unknown', detail });
          state.failed += 1;
        } finally {
          state.active -= 1;
        }
      }
    }

    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, queue.length)) }, () => worker());
    await Promise.all(workers);

    return {
      results,
      concurrency,
      requested: list.length,
      completed: state.completed,
      failed: state.failed,
      cancelled: state.cancelled,
      bytesDownloaded: state.bytesDownloaded,
      usedBytes,
      elapsedMs: Math.max(0, now() - state.startedAt)
    };
  }

  return {
    run,
    retrieveOne,
    backoffDelay,
    pause() { state.paused = true; return { paused: true }; },
    resume() { state.paused = false; return { paused: false }; },
    cancel() { state.cancelled = true; return { cancelled: true }; },
    status() {
      return {
        paused: state.paused,
        cancelled: state.cancelled,
        active: state.active,
        completed: state.completed,
        failed: state.failed,
        bytesDownloaded: state.bytesDownloaded
      };
    }
  };
}

/** First finite number in the list, rounded and floored at 1. */
function firstNumber(...values) {
  for (const value of values) {
    const number = Number(value);
    if (Number.isFinite(number)) return Math.max(1, Math.round(number));
  }
  return 1;
}

module.exports = { createDownloadManager, backoffDelay, RETRYABLE, NO_COPY };
