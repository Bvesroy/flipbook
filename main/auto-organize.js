// Automatic library organization.
//
// One engine, two triggers: the reader asks for it ("Organize now"), or the
// library changes and the reader has left automation on. Both go through the
// same run so Archives shows one history, not two.
//
// What it does, in order:
//   1. Find the books that have no category yet (the only books it touches).
//   2. Ask the configured agent — or the built-in analyzer — for a proposal.
//   3. Apply it, preserving anything the reader already filed by hand.
//   4. Record the run and the folders it created, then tell the window.
//
// Automation is opt-in and stays off until switched on: silently rewriting a
// library's organization is not a default anyone agreed to.

const { startOrganizeSession, applyCategorizationProposal } = require('./agent-runner');

const SETTINGS_KEY = 'ai_auto_organize';
const LAST_RUN_KEY = 'ai_auto_organize_last';

const DEFAULT_SETTINGS = {
  enabled: false,
  agentId: 'builtin',
  allowFallback: true,
  minBooks: 1,
  debounceMs: 8000,
  scope: 'unorganized'
};

function normalizeSettings(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: value.enabled === true,
    agentId: typeof value.agentId === 'string' && value.agentId ? value.agentId : DEFAULT_SETTINGS.agentId,
    allowFallback: value.allowFallback !== false,
    minBooks: Number.isFinite(Number(value.minBooks)) ? Math.max(1, Math.round(Number(value.minBooks))) : DEFAULT_SETTINGS.minBooks,
    debounceMs: Number.isFinite(Number(value.debounceMs))
      ? Math.min(120000, Math.max(250, Math.round(Number(value.debounceMs))))
      : DEFAULT_SETTINGS.debounceMs,
    scope: value.scope === 'all' ? 'all' : 'unorganized'
  };
}

/**
 * @param {object} deps
 * @param {object} deps.store             SQLite store with the organize-run methods
 * @param {string} deps.userDataPath      base directory for session workspaces
 * @param {Function} [deps.onChange]      called after a run changes the library
 * @param {Function} [deps.onStatus]      called whenever running state or settings change
 * @param {Function} [deps.now]           injectable clock, for tests
 */
function createAutoOrganizer({ store, userDataPath, onChange = null, onStatus = null, now = () => Date.now() } = {}) {
  if (!store) throw new Error('createAutoOrganizer requires a store');

  let timer = null;
  let running = false;
  let pendingReason = null;
  let lastResult = loadLastResult();

  function loadLastResult() {
    try {
      const raw = store.getState(LAST_RUN_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function readSettings() {
    let raw = null;
    try {
      raw = store.getState(SETTINGS_KEY);
    } catch (_) {
      raw = null;
    }
    if (!raw) return { ...DEFAULT_SETTINGS };
    try {
      return normalizeSettings(JSON.parse(raw));
    } catch (_) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(patch = {}) {
    const next = normalizeSettings({ ...readSettings(), ...patch });
    store.setState(SETTINGS_KEY, JSON.stringify(next));
    // Switching automation off must also cancel a debounce that is already
    // waiting, or the run fires after the reader turned it off.
    if (!next.enabled) cancelPending();
    emitStatus();
    return next;
  }

  function emitStatus() {
    if (typeof onStatus === 'function') {
      try {
        onStatus(status());
      } catch (_) {}
    }
  }

  function countQueue() {
    try {
      return store.countUncategorizedBooks();
    } catch (_) {
      return 0;
    }
  }

  function status() {
    return {
      settings: readSettings(),
      running,
      pending: Boolean(timer),
      pendingReason,
      uncategorized: countQueue(),
      lastResult
    };
  }

  function cancelPending() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pendingReason = null;
  }

  /**
   * Queue a run for after the current burst of changes settles. Repeated calls
   * (a folder import adds books one at a time) collapse into one run.
   */
  function schedule(reason = 'library-change') {
    const cfg = readSettings();
    if (!cfg.enabled) return { scheduled: false, reason: 'disabled' };
    if (running) return { scheduled: false, reason: 'running' };

    cancelPending();
    pendingReason = reason;
    timer = setTimeout(() => {
      timer = null;
      const why = pendingReason;
      pendingReason = null;
      runNow({ reason: why || reason, automatic: true }).catch(() => {});
    }, cfg.debounceMs);
    if (timer.unref) timer.unref();
    emitStatus();
    return { scheduled: true, delayMs: cfg.debounceMs };
  }

  /**
   * Run one organization pass now. Resolves with a summary; never throws for an
   * ordinary "nothing to do" or a failed agent, because both are states the
   * caller renders rather than crashes on.
   */
  async function runNow({ reason = 'manual', automatic = false, bookIds = null } = {}) {
    const cfg = readSettings();

    if (running) return { status: 'busy', reason };
    if (automatic && !cfg.enabled) return { status: 'disabled', reason };

    const queue = bookIds && bookIds.length ? bookIds : store.listUncategorizedBooks().map((b) => b.id);
    if (!bookIds && queue.length === 0) {
      lastResult = {
        status: 'nothing-to-do',
        reason,
        at: new Date(now()).toISOString(),
        documentsAssigned: 0,
        categoriesCreated: 0
      };
      persistLastResult();
      emitStatus();
      return { status: 'nothing-to-do', reason, uncategorized: 0 };
    }
    if (!bookIds && queue.length < cfg.minBooks) {
      return { status: 'below-threshold', reason, uncategorized: queue.length, minBooks: cfg.minBooks };
    }

    cancelPending();
    running = true;
    emitStatus();

    const startedAt = new Date(now()).toISOString();
    const runId = store.beginOrganizeRun({
      agentId: cfg.agentId,
      agentName: null,
      mode: automatic ? 'auto' : 'manual',
      scope: cfg.scope
    });

    try {
      const session = await startOrganizeSession({
        store,
        agentId: cfg.agentId,
        userDataPath,
        bookIds,
        scope: cfg.scope,
        allowFallback: cfg.allowFallback,
        onProgress: null,
        onLog: null
      });

      if (session.emptyScope || !session.proposal || session.proposal.assignments.length === 0) {
        store.finishOrganizeRun(runId, { status: 'empty', fallbackUsed: session.fallbackUsed });
        lastResult = {
          status: 'empty',
          reason,
          runId,
          at: new Date(now()).toISOString(),
          agentName: session.agentName,
          documentsAssigned: 0,
          categoriesCreated: 0
        };
        persistLastResult();
        return { status: 'empty', runId, reason };
      }

      const applied = applyCategorizationProposal(store, session.proposal, {
        preserveExisting: true,
        reindexSearch: true,
        run: { runId, agentId: session.agentId, agentName: session.agentName }
      });

      store.finishOrganizeRun(runId, {
        status: 'completed',
        categoriesCreated: applied.createdCategoriesCount,
        documentsAssigned: applied.assignedDocumentsCount,
        failedCount: session.failedDocuments ? session.failedDocuments.length : 0,
        fallbackUsed: session.fallbackUsed,
        agentName: session.agentName
      });

      lastResult = {
        status: 'completed',
        reason,
        runId,
        at: new Date(now()).toISOString(),
        startedAt,
        agentId: session.agentId,
        agentName: session.agentName,
        builtin: Boolean(session.builtin),
        fallbackUsed: Boolean(session.fallbackUsed),
        categoriesCreated: applied.createdCategoriesCount,
        documentsAssigned: applied.assignedDocumentsCount,
        tagsApplied: applied.appliedTagsCount,
        failed: session.failedDocuments ? session.failedDocuments.length : 0
      };
      persistLastResult();

      if (typeof onChange === 'function') {
        try {
          onChange(lastResult);
        } catch (_) {}
      }

      return { status: 'completed', runId, ...lastResult };
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      store.finishOrganizeRun(runId, { status: 'failed', error: message });
      lastResult = {
        status: 'failed',
        reason,
        runId,
        at: new Date(now()).toISOString(),
        startedAt,
        agentId: cfg.agentId,
        error: message
      };
      persistLastResult();
      return { status: 'failed', runId, error: message };
    } finally {
      running = false;
      emitStatus();
    }
  }

  function persistLastResult() {
    try {
      store.setState(LAST_RUN_KEY, JSON.stringify(lastResult));
    } catch (_) {}
  }

  function dispose() {
    cancelPending();
  }

  return {
    readSettings,
    saveSettings,
    status,
    schedule,
    runNow,
    dispose,
    countQueue
  };
}

module.exports = {
  createAutoOrganizer,
  DEFAULT_SETTINGS,
  normalizeSettings
};