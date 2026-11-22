/* ============================================================================
   The sync engine.

   One account at a time, one run row per attempt, and a hard budget so a
   large Drive cannot own the main process. The engine's job is small and
   precise:

     fetch token -> adapter.listChanges -> indexer.applyPage -> persist cursor
                 -> record the run -> reconcile copies -> dedupe

   Decisions worth stating, because each has a failure mode behind it:

   * **A cursor advances only when the listing finished.** A run stopped by its
     time or page budget has not seen the whole delta; saving the cursor there
     would skip everything it did not see. The next run repeats from the last
     good cursor. For a first full listing that means repeating the listing,
     which is correct and merely costs a second scan.
   * **A failed run writes a row.** `cloud_sync_runs` is the answer to "when did
     this last work", so a failure is recorded with its code, not swallowed.
   * **An auth failure stops automatic sync for that account** and marks it
     `expired`. Retrying a dead refresh token every few minutes is how a user
     gets logged out at the provider for abuse.
   * **Deletions never delete books.** The indexer keeps the row, marks it
     unavailable and opens a conflict. Nothing here calls a provider delete.
   * **Dedupe runs after a page that added documents**, not on a timer over the
     whole library, and it only hashes size-colliding candidates.
   ========================================================================== */

const { CloudError } = require('./errors');
const {
  ERROR_CODES, SYNC_LIMITS, SYNC_STATUS, SYNC_PHASE, STOP_REASONS,
  ACCOUNT_STATUS, CONFLICT_KINDS, AVAILABILITY, CAPABILITIES
} = require('./constants');

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const MIN_MANUAL_INTERVAL_MS = 15 * 1000;
const DEDUPE_COOLDOWN_MS = 30 * 1000;

/**
 * @param {object} options
 * @param {object} options.store
 * @param {object} options.repo
 * @param {object} options.oauth
 * @param {object} options.transport
 * @param {Function} options.adapterFor
 * @param {object} options.indexer
 * @param {object} options.deduper
 * @param {Function} [options.emit]
 * @param {Function} [options.log]
 */
function createSyncEngine(options = {}) {
  const { store, repo, oauth, adapterFor, indexer, deduper } = options;
  if (!store || !repo || !oauth || !adapterFor || !indexer) {
    throw new CloudError(ERROR_CODES.INTERNAL, 'The sync engine is missing a dependency.');
  }
  const emit = typeof options.emit === 'function' ? options.emit : () => {};
  const log = typeof options.log === 'function' ? options.log : () => {};

  /** accountId -> Promise (single flight) */
  const inflight = new Map();
  /** accountId -> { controller, runId, startedAt, phase } */
  const active = new Map();
  /** accountId -> last finished timestamp, to rate-limit repeated manual syncs. */
  const lastFinished = new Map();
  let lastDedupeAt = 0;
  let timer = null;
  let sweeping = false;

  function status() {
    return {
      running: active.size > 0,
      accounts: Array.from(active.entries()).map(([accountId, entry]) => ({
        accountId: Number(accountId),
        runId: entry.runId,
        phase: entry.phase,
        startedAt: new Date(entry.startedAt).toISOString()
      })),
      lastDedupeAt: lastDedupeAt ? new Date(lastDedupeAt).toISOString() : null
    };
  }

  function setPhase(accountId, phase, extra = {}) {
    const entry = active.get(accountId);
    if (entry) entry.phase = phase;
    emit('cloud:sync', { accountId, phase, ...extra });
  }

  /**
   * Sync one account.
   *
   * @param {object|number} accountOrId
   * @param {object} [request]
   * @param {'auto'|'manual'|'full'} [request.kind]
   * @param {AbortSignal} [request.signal]
   */
  async function syncAccount(accountOrId, request = {}) {
    const account = typeof accountOrId === 'object' ? accountOrId : repo.accounts.get(accountOrId);
    if (!account) throw new CloudError(ERROR_CODES.NOT_FOUND, 'That account is not connected.');
    if (inflight.has(account.id)) return inflight.get(account.id);

    const last = lastFinished.get(account.id) || 0;
    const kind = request.kind || 'auto';
    if (kind === 'manual' && Date.now() - last < MIN_MANUAL_INTERVAL_MS) {
      throw new CloudError(ERROR_CODES.RATE_LIMITED, 'That account synced a moment ago. Try again shortly.', {
        details: { retryAfterMs: MIN_MANUAL_INTERVAL_MS - (Date.now() - last) }
      });
    }
    if (account.status === ACCOUNT_STATUS.EXPIRED && kind === 'auto') {
      return { skipped: true, reason: 'account-expired' };
    }

    const promise = syncAccountInner(account, { ...request, kind });
    inflight.set(account.id, promise);
    try {
      return await promise;
    } finally {
      inflight.delete(account.id);
      lastFinished.set(account.id, Date.now());
    }
  }

  async function syncAccountInner(account, request) {
    const adapter = adapterFor(account.provider);
    const controller = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, controller.signal])
      : controller.signal;
    const startedAt = Date.now();
    const deadline = startedAt + SYNC_LIMITS.RUN_TIME_BUDGET_MS;
    const full = request.kind === 'full' || adapter.delta === false || !account.cursor;
    const cursorBefore = account.cursor;
    const runId = repo.runs.start({
      accountId: account.id,
      kind: full ? 'full' : 'incremental',
      phase: SYNC_PHASE.AUTHENTICATING,
      cursorBefore
    });
    active.set(account.id, { controller, runId, startedAt, phase: SYNC_PHASE.AUTHENTICATING });
    setPhase(account.id, SYNC_PHASE.AUTHENTICATING, { runId, startedAt: new Date(startedAt).toISOString() });

    const counts = { scanned: 0, added: 0, updated: 0, removed: 0, unchanged: 0, skipped: 0 };
    let stopReason = STOP_REASONS.COMPLETE;
    let cursorAfter = cursorBefore;
    let status = SYNC_STATUS.OK;
    let errorMessage = null;

    try {
      const token = await oauth.accessToken(adapter, account.id);
      setPhase(account.id, SYNC_PHASE.LISTING, { runId });

      const ctx = {
        account,
        accessToken: token,
        transport: options.transport,
        signal,
        deadline,
        pageSize: SYNC_LIMITS.PAGE_SIZE,
        maxPages: SYNC_LIMITS.MAX_PAGES_PER_RUN,
        maxItems: SYNC_LIMITS.MAX_ITEMS_PER_RUN,
        cursor: full ? null : account.cursor,
        log,
        onPage: async (items, meta = {}) => {
          if (!Array.isArray(items) || items.length === 0) return;
          counts.scanned += items.length;
          if (counts.scanned > SYNC_LIMITS.MAX_ITEMS_PER_RUN) {
            stopReason = STOP_REASONS.PAGE_LIMIT;
            throw new CloudError(ERROR_CODES.QUOTA, 'This account has more items than one sync run may process.', {
              details: { limit: SYNC_LIMITS.MAX_ITEMS_PER_RUN }
            });
          }
          setPhase(account.id, SYNC_PHASE.APPLYING, { runId, scanned: counts.scanned, page: meta.page });
          const page = indexer.applyPage(items, account, { runId });
          for (const key of Object.keys(page)) counts[key] = (counts[key] || 0) + page[key];
          emit('cloud:sync-page', {
            accountId: account.id,
            runId,
            page: meta.page || 0,
            scanned: counts.scanned,
            added: counts.added,
            updated: counts.updated,
            removed: counts.removed
          });
        }
      };

      const result = await adapter.listChanges(ctx);
      stopReason = result.stopReason || STOP_REASONS.COMPLETE;

      if (stopReason === STOP_REASONS.COMPLETE) {
        // A partial run does not move the cursor; the next run repeats from the
        // last good point rather than skipping the unseen remainder.
        if (result.cursor && result.cursor !== account.cursor) {
          repo.accounts.setCursor(account.id, result.cursor);
          cursorAfter = result.cursor;
        }
        status = SYNC_STATUS.OK;
      } else {
        status = SYNC_STATUS.PARTIAL;
        cursorAfter = cursorBefore;
      }

      setPhase(account.id, SYNC_PHASE.INDEXING, { runId });
      reconcileCopies(account);

      if (counts.added > 0 && deduper && Date.now() - lastDedupeAt > DEDUPE_COOLDOWN_MS) {
        lastDedupeAt = Date.now();
        setPhase(account.id, SYNC_PHASE.DEDUPING, { runId });
        try {
          await deduper.scan({ limit: 400 });
        } catch (err) {
          // Dedupe is an optimisation; failing it must not fail the sync.
          log(`cloud: duplicate scan after sync failed: ${err && err.message}`);
        }
      }

      repo.accounts.setSyncResult(account.id, {
        status,
        error: status === SYNC_STATUS.PARTIAL ? 'The run reached its time limit; it will continue next time.' : null
      });
      if (account.status !== ACCOUNT_STATUS.CONNECTED) {
        repo.accounts.setStatus(account.id, ACCOUNT_STATUS.CONNECTED, null);
      }
      const finished = repo.runs.finish(runId, {
        status,
        phase: SYNC_PHASE.DONE,
        ...counts,
        stopReason,
        cursorAfter
      });
      emit('cloud:sync-complete', { accountId: account.id, runId, status, counts, stopReason });
      log(`cloud: sync ${account.provider} account ${account.id} ${status} in ${Date.now() - startedAt}ms (${counts.scanned} scanned, ${counts.added} added)`);
      return { run: finished, counts, stopReason, status };
    } catch (err) {
      const failure = err instanceof CloudError ? err : CloudError.from(err);
      if (failure.code === ERROR_CODES.CANCELLED) {
        stopReason = STOP_REASONS.USER;
        status = SYNC_STATUS.CANCELLED;
      } else if (failure.code === ERROR_CODES.AUTH_REQUIRED || failure.code === ERROR_CODES.TOKEN_REFRESH_FAILED) {
        stopReason = STOP_REASONS.AUTH;
        status = SYNC_STATUS.FAILED;
        repo.accounts.setStatus(account.id, ACCOUNT_STATUS.EXPIRED, failure.message);
      } else if (failure.code === ERROR_CODES.NETWORK) {
        stopReason = STOP_REASONS.NETWORK;
        status = SYNC_STATUS.FAILED;
      } else {
        stopReason = STOP_REASONS.PROVIDER;
        status = SYNC_STATUS.FAILED;
      }
      errorMessage = failure.message;
      repo.accounts.setSyncResult(account.id, { status, error: failure.message });
      const finished = repo.runs.finish(runId, {
        status,
        phase: SYNC_PHASE.FAILED,
        ...counts,
        error: failure.message,
        stopReason,
        cursorAfter: cursorBefore
      });
      emit('cloud:sync-error', { accountId: account.id, runId, error: failure.toWire() });
      // A cancel is the user's choice, not an error to shout about.
      if (status === SYNC_STATUS.CANCELLED) {
        log(`cloud: sync cancelled for account ${account.id}`);
        return { run: finished, counts, stopReason, status, cancelled: true };
      }
      log(`cloud: sync failed for account ${account.id}: ${failure.code} ${failure.message}`);
      throw failure;
    } finally {
      active.delete(account.id);
    }
  }

  /**
   * Compare each downloaded copy with the provider's current revision.
   *
   * This does not resolve anything; it records a conflict row so the UI can
   * ask. A copy whose item revision moved is the only case a reader could
   * otherwise be silently reading stale bytes.
   */
  function reconcileCopies(account) {
    const books = repo.listCloudBooks({ accountId: account.id, limit: 100000 });
    for (const book of books) {
      if (!book.offline_copy_path || !book.offline_validator) continue;
      const item = repo.items.get(book.cloud_item_id);
      if (!item) continue;
      if (item.revision && item.revision !== book.offline_validator) {
        const downloadedAt = book.offline_copy_at || '';
        const remoteChangedAt = item.modifiedAt || '';
        const kind = downloadedAt && remoteChangedAt && remoteChangedAt > downloadedAt
          ? CONFLICT_KINDS.REMOTE_MODIFIED
          : CONFLICT_KINDS.REMOTE_MODIFIED;
        repo.conflicts.add({
          accountId: account.id,
          itemId: item.id,
          bookId: book.id,
          kind,
          localValue: { revision: book.offline_validator, downloadedAt: book.offline_copy_at },
          remoteValue: { revision: item.revision, modifiedAt: item.modifiedAt }
        });
      }
    }
  }

  /** Sync every connected account, sequentially. */
  async function syncAll(request = {}) {
    const accounts = repo.accounts.list().filter((account) => account.status !== ACCOUNT_STATUS.REVOKED);
    const results = [];
    for (const account of accounts) {
      if (request.signal && request.signal.aborted) break;
      try {
        results.push({ accountId: account.id, ...(await syncAccount(account, { ...request, kind: request.kind || 'auto' })) });
      } catch (err) {
        results.push({ accountId: account.id, error: err instanceof CloudError ? err.toWire() : { message: String(err) } });
      }
    }
    return results;
  }

  /** Cancel a run. Nothing is corrupted: the cursor was never advanced. */
  function cancel(accountId) {
    const entry = active.get(accountId);
    if (!entry) return false;
    entry.controller.abort();
    return true;
  }

  /**
   * Background sync. Deliberately lazy: the first sweep waits, each account is
   * skipped while a run is in flight, and a failure backs off through the
   * account's own status rather than a global timer.
   */
  function startScheduler({ intervalMs = DEFAULT_INTERVAL_MS } = {}) {
    stopScheduler();
    let cancelled = false;
    const tick = async () => {
      if (cancelled || sweeping) return;
      sweeping = true;
      try {
        const accounts = repo.accounts.list().filter((account) => account.status === ACCOUNT_STATUS.CONNECTED);
        for (const account of accounts) {
          if (cancelled) break;
          if (inflight.has(account.id)) continue;
          const staleAfter = intervalMs - 60 * 1000;
          const lastSync = account.lastSyncAt ? Date.parse(account.lastSyncAt) : 0;
          if (Date.now() - lastSync < staleAfter) continue;
          try {
            await syncAccount(account, { kind: 'auto' });
          } catch (_) {
            // The run row and the account status already recorded why.
          }
        }
      } finally {
        sweeping = false;
      }
    };
    timer = setInterval(tick, Math.max(60000, intervalMs));
    if (timer.unref) timer.unref();
    const initial = setTimeout(tick, 15000);
    if (initial.unref) initial.unref();
    return () => {
      cancelled = true;
      stopScheduler();
    };
  }

  function stopScheduler() {
    if (timer) clearInterval(timer);
    timer = null;
    sweeping = false;
  }

  /** Cancel every in-flight run. Used on app quit. */
  function cancelAll() {
    for (const [accountId, entry] of active) {
      entry.controller.abort();
      emit('cloud:sync-cancelled', { accountId });
    }
  }

  return {
    syncAccount,
    syncAll,
    cancel,
    cancelAll,
    status,
    startScheduler,
    stopScheduler,
    reconcileCopies,
    activeCount: () => active.size
  };
}

module.exports = { createSyncEngine, DEFAULT_INTERVAL_MS };
