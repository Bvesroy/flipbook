/* ============================================================================
   Batch 6 — Personal Knowledge service facade.

   One object is constructed in `main/ipc.js` and handed to the IPC bridge. It
   owns no business logic: every method delegates to one of the fourteen engines
   under `engine/`, which in turn reuse the Batches 1–5 services handed in
   through `ctx.services`.

   Two rules matter here and are enforced in code rather than left to review:

   1. An engine that fails to construct is *unavailable*, not fatal. The reader
      is the app; a second-brain panel that cannot start must not stop a PDF
      from opening. Every method therefore goes through `call()`, which turns a
      missing engine into `{ ok:false, code:'unavailable' }`.
   2. Nothing here opens a second database, a second graph or a second RAG
      pipeline. `db` is `store.getDb()` from main/store.js, shared with every
      other feature.
   ========================================================================== */

const contracts = require('./contracts');
const { createPkStore } = require('./store');

/** engine file -> factory export name */
const ENGINE_SPECS = {
  graph: ['./engine/graph', 'createGraphEngine'],
  profile: ['./engine/profile', 'createProfileEngine'],
  ideas: ['./engine/ideas', 'createIdeasEngine'],
  timeline: ['./engine/timeline', 'createTimelineEngine'],
  assistant: ['./engine/assistant', 'createAssistantEngine'],
  recall: ['./engine/recall', 'createRecallEngine'],
  projects: ['./engine/projects', 'createProjectsEngine'],
  evidence: ['./engine/evidence', 'createEvidenceEngine'],
  gaps: ['./engine/gaps', 'createGapsEngine'],
  connections: ['./engine/connections', 'createConnectionsEngine'],
  dashboard: ['./engine/dashboard', 'createDashboardEngine'],
  privacy: ['./engine/privacy', 'createPrivacyEngine'],
  background: ['./engine/background', 'createBackgroundEngine'],
  telemetry: ['./engine/telemetry', 'createTelemetryEngine']
};

/**
 * @param {object} options
 * @param {object} options.store - createStore() from main/store.js
 * @param {import('better-sqlite3').Database} [options.db]
 * @param {object} [options.services] - live Batches 1–5 service instances
 * @param {Function} [options.emit] - `(type, payload) => void` broadcast
 * @param {Function} [options.log]
 */
function createPkService(options = {}) {
  const { store, log = () => {}, emit = () => {} } = options;
  const db = options.db || (store && typeof store.getDb === 'function' ? store.getDb() : null);
  if (!db || typeof db.exec !== 'function') {
    throw new Error('createPkService needs the shared database handle from store.getDb()');
  }

  const pkStore = createPkStore({ db });
  const ctx = {
    db,
    store: pkStore,
    library: store,
    contracts,
    log,
    emit,
    services: options.services || {},
    settings: {
      get: (key, fallback) => pkStore.getState(key, fallback),
      set: (key, value) => pkStore.setState(key, value)
    }
  };

  const engines = Object.create(null);
  const failures = Object.create(null);
  for (const [name, [filePath, factoryName]] of Object.entries(ENGINE_SPECS)) {
    try {
      // Lazy so a constructor that needs a partially-initialised sibling does
      // not turn one unavailable feature into fourteen.
      const module = require(filePath);
      if (typeof module[factoryName] !== 'function') {
        throw new Error(`${filePath} does not export ${factoryName}`);
      }
      engines[name] = module[factoryName](ctx);
    } catch (err) {
      engines[name] = null;
      failures[name] = err && err.message ? err.message : String(err);
      log(`[pk] ${name} engine unavailable: ${failures[name]}`);
    }
  }

  /** Uniform, non-throwing dispatch to one engine method. */
  function call(engineName, method, params) {
    const engine = engines[engineName];
    if (!engine || typeof engine[method] !== 'function') {
      return {
        ok: false,
        code: 'unavailable',
        message: `The ${engineName} feature is not available in this build.`
      };
    }
    try {
      const value = engine[method](params || {});
      if (value && typeof value === 'object' && typeof value.ok === 'boolean') return value;
      return { ok: true, data: value === undefined ? null : value };
    } catch (err) {
      return {
        ok: false,
        code: 'internal',
        message: err && err.message ? err.message : 'The personal knowledge request failed.'
      };
    }
  }

  function status() {
    const counts = {};
    for (const table of [
      'pk_ideas', 'pk_claims', 'pk_projects', 'pk_recall', 'pk_signals',
      'pk_timeline_events', 'pk_connections', 'pk_gaps', 'pk_jobs'
    ]) {
      try {
        counts[table] = pkStore.count(table);
      } catch (_) {
        counts[table] = 0;
      }
    }
    const available = Object.fromEntries(Object.entries(engines).map(([name, engine]) => [name, Boolean(engine)]));
    return {
      ok: true,
      version: 6,
      namespace: 'pk',
      localFirst: true,
      features: available,
      failures,
      counts,
      caveats: contracts.CAVEATS,
      limits: contracts.LIMITS
    };
  }

  const methods = {
    status,
    dashboard: (params) => call('dashboard', 'get', params),

    graphSnapshot: (params) => call('graph', 'snapshot', params),
    graphExpand: (params) => call('graph', 'expand', params),
    graphInspect: (params) => call('graph', 'inspect', params),
    graphSearch: (params) => call('graph', 'search', params),
    graphLink: (params) => call('graph', 'link', params),
    graphSuggest: (params) => call('graph', 'suggest', params),
    graphConfirm: (params) => call('graph', 'confirm', params),
    graphUnlink: (params) => call('graph', 'unlink', params),
    graphHistory: (params) => call('graph', 'history', params),
    graphClusters: (params) => call('graph', 'clusters', params),
    graphLayout: (params) => call('graph', 'layouts', params),
    graphLayoutSave: (params) => call('graph', 'saveLayout', params),

    profileGet: (params) => call('profile', 'get', params),
    profileRefresh: (params) => call('profile', 'refresh', params),
    profileEdit: (params) => call('profile', 'edit', params),
    profileExclude: (params) => call('profile', 'exclude', params),
    profileSignals: (params) => call('profile', 'signals', params),

    ideasList: (params) => call('ideas', 'list', params),
    ideasGet: (params) => call('ideas', 'get', params),
    ideasSave: (params) => call('ideas', 'save', params),
    ideasRemove: (params) => call('ideas', 'remove', params),
    ideasConnect: (params) => call('ideas', 'connect', params),
    ideasSuggest: (params) => call('ideas', 'suggest', params),

    timelineGet: (params) => call('timeline', 'get', params),
    timelinePoint: (params) => call('timeline', 'point', params),

    assistantAsk: (params) => call('assistant', 'ask', params),
    assistantHistory: (params) => call('assistant', 'history', params),
    assistantConversations: (params) => call('assistant', 'conversations', params),
    assistantClear: (params) => call('assistant', 'clear', params),

    recallList: (params) => call('recall', 'list', params),
    recallDismiss: (params) => call('recall', 'dismiss', params),
    recallSnooze: (params) => call('recall', 'snooze', params),
    recallSave: (params) => call('recall', 'save', params),
    recallSettings: (params) => call('recall', 'settings', params),

    projectsList: (params) => call('projects', 'list', params),
    projectsGet: (params) => call('projects', 'get', params),
    projectsSave: (params) => call('projects', 'save', params),
    projectsRemove: (params) => call('projects', 'remove', params),
    projectsLink: (params) => call('projects', 'link', params),
    projectsReport: (params) => call('projects', 'report', params),

    evidenceRecord: (params) => call('evidence', 'record', params),
    evidenceClaims: (params) => call('evidence', 'claims', params),
    evidenceTrace: (params) => call('evidence', 'trace', params),
    evidenceVerify: (params) => call('evidence', 'verify', params),

    gapsList: (params) => call('gaps', 'list', params),
    gapsRefresh: (params) => call('gaps', 'refresh', params),

    connectionsList: (params) => call('connections', 'list', params),
    connectionsRefresh: (params) => call('connections', 'refresh', params),
    connectionsExplain: (params) => call('connections', 'explain', params),

    privacySettings: (params) => call('privacy', 'settings', params),
    privacyUpdate: (params) => call('privacy', 'update', params),
    privacyExport: (params) => call('privacy', 'export', params),
    privacyClear: (params) => call('privacy', 'clear', params),
    privacyAudit: (params) => call('privacy', 'audit', params),

    jobsStatus: (params) => call('background', 'status', params)
  };

  function dispose() {
    try {
      if (engines.background && typeof engines.background.stop === 'function') engines.background.stop();
    } catch (err) {
      log(`[pk] background stop failed: ${err && err.message}`);
    }
  }

  return {
    ...methods,
    dispose,
    ctx,
    _store: pkStore,
    _engines: engines,
    _failures: failures
  };
}

module.exports = { createPkService, ENGINE_SPECS };
