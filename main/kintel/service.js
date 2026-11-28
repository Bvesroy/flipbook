/* ============================================================================
   Batch 1 — Knowledge Intelligence Foundation: service facade.

   Engines are loaded from their own files behind a fixed contract. A missing or
   broken engine degrades to a labelled, honest response instead of taking down
   the app: the rest of Flipbook keeps working exactly as before.

   Engine contract: each module in this directory exports one factory taking
   ({ db, store, contracts, deps }) and returns an object of methods. The names
   below are the interface lock for every implementation agent.
   ========================================================================== */

const { ensureKintelSchema, SCHEMA_VERSION } = require('./schema');
const { createKintelStore } = require('./store');
const contracts = require('./contracts');

const ENGINES = [
  { name: 'search', file: './search-bridge', factory: 'createSearchBridge', methods: ['search', 'interpret', 'suggest', 'explain'] },
  { name: 'extraction', file: './extraction', factory: 'createExtraction', methods: ['extract', 'status', 'review'] },
  { name: 'connections', file: './connections', factory: 'createConnections', methods: ['connected', 'findRelated'] },
  { name: 'gaps', file: './gaps', factory: 'createGapsEngine', methods: ['detect'] },
  { name: 'serendipity', file: './serendipity', factory: 'createSerendipity', methods: ['discover', 'feedback'] },
  { name: 'timeline', file: './timeline', factory: 'createKintelTimeline', methods: ['personal', 'subjectHistory'] },
  { name: 'pathways', file: './pathways', factory: 'createPathways', methods: ['alternatives', 'validate'] },
  { name: 'recommendations', file: './recommendations', factory: 'createExplainableRecommendations', methods: ['recommend'] },
  { name: 'jobs', file: './jobs', factory: 'createKintelJobs', methods: ['enqueue', 'runPending', 'status', 'cancel'] }
];

function unavailable(engine, method) {
  return {
    ok: false,
    reason: 'engine-unavailable',
    engine,
    method,
    caveat: contracts.CAVEATS.base.recommendation,
    items: []
  };
}

function createKintelService(options = {}) {
  const { db, emit = () => {}, log = () => {} } = options;
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('kintel service needs the shared database handle from store.getDb()');
  }

  const version = ensureKintelSchema(db);
  const store = createKintelStore(db);
  const deps = {
    search: options.search || null,
    knowledge: options.knowledge || null,
    intelligence: options.intelligence || null,
    graph: options.graph || null,
    intelligenceService: options.intelligenceService || null,
    scheduler: options.scheduler || null,
    readStore: options.readStore || null,
    emit,
    log
  };

  const loaded = new Map();
  const failures = {};
  const context = { db, store, contracts, deps, emit, log };

  for (const spec of ENGINES) {
    try {
      // eslint-disable-next-line node/no-missing-require
      const module = require(spec.file);
      const factory = module[spec.factory];
      if (typeof factory !== 'function') throw new Error(`missing export ${spec.factory}`);
      const instance = factory(context);
      if (!instance || typeof instance !== 'object') throw new Error('factory returned no instance');
      loaded.set(spec.name, instance);
    } catch (err) {
      failures[spec.name] = err && err.message ? err.message : String(err);
      log(`[kintel] engine ${spec.name} unavailable: ${failures[spec.name]}`);
    }
  }

  // Resume any job interrupted by a restart. This is a no-op on a fresh db.
  try {
    store.resumeJobs();
  } catch (err) {
    log(`[kintel] job recovery skipped: ${err && err.message ? err.message : err}`);
  }

  function status() {
    return {
      ok: true,
      version,
      engines: ENGINES.map((spec) => ({
        name: spec.name,
        loaded: loaded.has(spec.name),
        methods: spec.methods,
        error: failures[spec.name] || null
      })),
      loadedCount: loaded.size,
      totalEngines: ENGINES.length
    };
  }

  /** Call an engine method through one guarded seam so the UI never crashes. */
  function call(engine, method, ...args) {
    const instance = loaded.get(engine);
    if (!instance || typeof instance[method] !== 'function') return unavailable(engine, method);
    try {
      const result = instance[method](...args);
      return result && typeof result.then === 'function'
        ? result.catch((err) => ({ ok: false, reason: 'engine-error', engine, method, error: String(err && err.message || err) }))
        : result;
    } catch (err) {
      return { ok: false, reason: 'engine-error', engine, method, error: String(err && err.message || err) };
    }
  }

  const api = {
    status,
    store,
    contracts,
    db,
    _engines: loaded,
    _failures: failures,

    // Feature 1 + 2 — hybrid search and natural-language understanding
    search: (query, options) => call('search', 'search', query, options),
    interpret: (query, options) => call('search', 'interpret', query, options),
    suggest: (prefix, options) => call('search', 'suggest', prefix, options),
    explain: (result) => call('search', 'explain', result),

    // Feature 4 — concept extraction and review
    extract: (request) => call('extraction', 'extract', request),
    extractionStatus: (bookId) => call('extraction', 'status', bookId),
    reviewConcept: (slug, options) => call('extraction', 'review', slug, options),

    // Feature 5 — cross-book connections
    connected: (ref, options) => call('connections', 'connected', ref, options),
    findRelated: (ref, options) => call('connections', 'findRelated', ref, options),
    addConnection: (record) => ({ ok: store.addUserEdge(record).ok }),
    removeConnection: (id) => store.removeUserEdge(id),
    listConnections: (options) => ({ ok: true, items: store.listEdges(options) }),

    // Feature 6 — knowledge gaps
    detectGaps: (target, options) => call('gaps', 'detect', target, options),
    setMastery: (conceptId, state, evidence) => store.setMastery(conceptId, state, evidence),

    // Feature 7 — serendipity
    discover: (options) => call('serendipity', 'discover', options),
    recordFeedback: (record) => call('serendipity', 'feedback', record),

    // Feature 8 — timelines
    personalTimeline: (options) => call('timeline', 'personal', options),
    subjectHistory: (subject, options) => call('timeline', 'subjectHistory', subject, options),

    // Feature 9 — dependency engine
    alternativePaths: (topic, options) => call('pathways', 'alternatives', topic, options),
    validateDependencies: (options) => call('pathways', 'validate', options),
    addDependency: (record) => ({ ok: store.addUserEdge({ ...record, kind: record.kind || 'prerequisite' }).ok }),

    // Feature 10 — explainable recommendations
    recommend: (options) => call('recommendations', 'recommend', options),

    // History and saved searches
    searchHistory: (limit) => ({ ok: true, items: store.listSearchHistory(limit) }),
    clearSearchHistory: () => ({ ok: store.clearSearchHistory().ok }),
    savedSearches: () => ({ ok: true, items: store.listSavedSearches() }),
    saveSearch: (record) => store.saveSearch(record),
    removeSavedSearch: (id) => store.removeSavedSearch(id),

    // Background jobs
    jobs: {
      enqueue: (record) => call('jobs', 'enqueue', record),
      runPending: (options) => call('jobs', 'runPending', options),
      status: () => call('jobs', 'status'),
      cancel: (key) => call('jobs', 'cancel', key),
      list: () => ({ ok: true, items: store.listJobs() })
    },

    // Concept review state
    concepts: {
      list: (options) => ({ ok: true, items: store.listConcepts(options) }),
      get: (slug) => ({ ok: true, concept: store.getConcept(slug) }),
      review: (slug, options) => call('extraction', 'review', slug, options)
    }
  };

  return api;
}

module.exports = { createKintelService, ENGINES, SCHEMA_VERSION };
