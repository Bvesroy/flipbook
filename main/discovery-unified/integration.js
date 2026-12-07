'use strict';

/* ============================================================================
   Additive integration of the Unified Discovery Engine (FDE) into Flipbook.

   This module is the ONLY place that composes the new main-process modules and
   registers their IPC handlers. It is loaded from main/ipc.js with a single
   call, mirroring the LDR additive-registration invariant: three shared files,
   one line each. It never edits or replaces an existing handler or service.

   Required services are injected from main/ipc.js; nothing is constructed from
   Electron APIs inside this module, so it can be unit-tested in plain Node.
   ========================================================================== */

const { createUnifiedStore } = require('./store');
const { createBus } = require('./runtime');
const { createMetrics } = require('./analytics/metrics');
const { createTelemetry } = require('./telemetry');
const { createBudget } = require('./budget');
const { createFederatedSearch } = require('./service');
const { createConnectorRegistry } = require('./connectors/registry');
const { parseQuery, expandQuery } = require('./query');
const ranking = require('./ranking');
const graph = require('./graph');
const semantic = require('./semantic');
const graphRetrieval = require('./graph/retrieval');
const { createRecommendationEngine, matchAcademyCourses } = require('./recommendations');
const { createImportService } = require('./import');
const { createCircuitBreaker, recoverPartial } = require('./resilience');
const { assertExternalUrl } = require('./security');
const ipcContract = require('./ipc-contract');
const { validateParams, sanitizeParams } = ipcContract;

function noop() {}

function asError(err) {
  if (err instanceof Error) return err;
  return new Error(err && err.message ? err.message : String(err));
}

/**
 * @param {object} deps
 * @param {object} deps.db            better-sqlite3 handle (the app's store db)
 * @param {object} [deps.researchSources] existing main/research/sources registry
 * @param {object} [deps.localSearch] main/search service
 * @param {object} [deps.http]        injected HTTP helper (getJson/getText)
 * @param {object} [deps.annasService] Anna's Archive / OpenlibExtended service
 * @param {string} [deps.searxngUrl]  default configured SearXNG instance URL
 * @param {object} [deps.settings]    settings { get, set } lookup helper
 * @param {object} [deps.log]
 */
function createUnifiedDiscovery(deps) {
  const options = deps || {};
  const log = typeof options.log === 'function' ? options.log : noop;
  const bus = createBus();
  const metrics = createMetrics();
  const telemetry = createTelemetry({ sink: (event) => { bus.emit('unified:event', event); metrics.ingest(event); } });
  const budget = createBudget({ limits: options.budgetLimits });
  const breaker = createCircuitBreaker({ failures: 3, cooldownMs: 30000 });

  let store = null;
  try {
    if (options.db) store = createUnifiedStore({ db: options.db });
    if (store && typeof store.applySchema === 'function') store.applySchema();
  } catch (err) {
    log('unified discovery store unavailable: ' + asError(err).message);
    store = null;
  }

  const registryConfig = Object.assign({}, options.config || {}, {
    fetch: options.fetch || null,
    enabledOverrides: options.enabledSources || null,
    annasService: options.annasService || (options.config && options.config.annasService) || null,
    searxngUrl: options.searxngUrl || (options.config && options.config.searxngUrl) || null
  });

  const registry = createConnectorRegistry({
    existingRegistry: options.researchSources || null,
    connectors: options.connectors || [],
    config: registryConfig
  });

  // Federation expects `localSearch(query, ctx)` -> documents. The real search
  // service exposes `.search(rawQuery, filters, options)` returning an envelope.
  // Adapt instead of dropping it, so scope 'library'/'all' search local text.
  const localService = options.localSearch || null;
  const localSearch = typeof localService === 'function'
    ? localService
    : (localService && typeof localService.search === 'function'
      ? function (q, ctx) {
        const filters = Object.assign({}, q.filters || {});
        if (q.sources && q.sources.length) filters.sources = q.sources;
        const result = localService.search(String((q && q.text) || ''), filters, {
          limit: Math.min(50, Number((q && q.limit) || 20)),
          scope: 'all'
        });
        return Promise.resolve(result).then(function (envelope) {
          const rows = envelope && Array.isArray(envelope.results) ? envelope.results : [];
          return rows.map(function (row, index) {
            return {
              id: 'library:' + (row.docId || row.id || index),
              kind: 'book',
              source: 'library',
              title: row.title || row.filename || 'Local document',
              authors: row.author ? [{ name: row.author }] : [],
              abstract: row.snippet || '',
              year: null,
              sourceUrl: row.path || null,
              availability: row.availability || 'licensed',
              openAccess: false,
              keywords: row.concepts || [],
              raw: row
            };
          });
        });
      }
      : null);
  const queryModule = { parseQuery, expandQuery };
  const config = Object.assign({
    concurrency: 6,
    timeoutMs: 9000,
    defaultScope: 'all'
  }, options.searchConfig || {});

  const federated = createFederatedSearch({
    contracts: require('./contracts'),
    runtime: require('./runtime'),
    query: queryModule,
    ranking,
    registry,
    localSearch,
    telemetry,
    config,
    budget,
    breaker
  });

  const recommendations = createRecommendationEngine({
    store,
    profile: options.profile || null,
    embed: options.embed || null,
    config: options.recommendationConfig || {}
  });

  const importService = createImportService({
    store,
    http: options.http || null,
    extract: options.extract || null,
    indexer: options.indexer || null,
    config: options.importConfig || {}
  });

  function readSearxngUrl() {
    if (options.settings && typeof options.settings.get === 'function') {
      try {
        const value = options.settings.get('ldr.searxng.url');
        if (typeof value === 'string' && value.trim()) return value.trim();
      } catch (_) { /* best-effort, non-fatal */ }
    }
    return registryConfig.searxngUrl || null;
  }

  const functions = {
    /** List sources and their honest availability. */
    sources(params) {
      const searxngUrl = readSearxngUrl();
      const all = (typeof registry.list === 'function' ? registry.list() : []).map((s) => {
        const entry = Object.assign({}, s, {
          id: s.id,
          name: s.name || s.id,
          category: s.category || 'additional',
          enabled: Boolean(s.enabled),
          availabilityNote: s.availabilityNote || '',
          requiresAuth: Boolean(s.requiresAuth)
        });
        if (entry.id === 'searxng' && !entry.enabled && searxngUrl) {
          const disabled = Array.isArray(registryConfig.disabledSources) ? registryConfig.disabledSources : [];
          const whitelist = Array.isArray(registryConfig.enabledSources) ? registryConfig.enabledSources : [];
          if (disabled.indexOf('searxng') === -1 && (!whitelist.length || whitelist.indexOf('searxng') !== -1)) {
            const connector = typeof registry.get === 'function' ? registry.get('searxng') : null;
            if (connector && typeof connector.isEnabled === 'function') {
              try {
                entry.enabled = Boolean(connector.isEnabled({
                  searxngUrl,
                  'ldr.searxng.url': searxngUrl,
                  settings: { 'ldr.searxng.url': searxngUrl }
                }));
              } catch (_) { /* keep registry value */ }
            } else {
              entry.enabled = true;
            }
          }
        }
        return entry;
      });
      const category = params && params.category && params.category !== 'all' ? params.category : null;
      return { ok: true, data: category ? all.filter((s) => s.category === category) : all };
    },

    /** Stream federated results as `{ok:true, data:<SearchEvent>}` chunks. */
    async *search(params, ctx) {
      const checked = validateParams(ipcContract.CHANNELS.search, params || {});
      if (!checked.ok) {
        yield { ok: false, channel: ipcContract.CHANNELS.search, error: { code: 'invalid_params', message: checked.errors.map((e) => e.message || e.path).join('; ') }, warnings: [] };
        return;
      }
      const q = sanitizeParams(ipcContract.CHANNELS.search, params || {});
      const urlCheck = q.filters && q.filters.site ? assertExternalUrl(q.filters.site) : null;
      if (urlCheck && urlCheck.ok === false) {
        yield { ok: false, channel: ipcContract.CHANNELS.search, error: { code: 'unsafe_url', message: urlCheck.reason }, warnings: [] };
        return;
      }
      const query = queryModule.expandQuery(queryModule.parseQuery(String(q.text || '')), q);

      /* Live semantic + graph retrieval. Federation supports injected score
         maps/functions via context.signals; hybridRank reads them through its
         documented `signals.semantic` / `signals.graph` aliases. Scores are
         computed lazily over the documents actually collected for THIS query,
         never over a fabricated corpus, and are capped by the budget. */
      const collectedDocs = [];
      let semanticScores = Object.create(null);
      let graphScores = Object.create(null);
      let semanticReady = false;
      let graphReady = false;
      const signals = {
        semantic(doc) {
          if (!semanticReady) {
            semanticReady = true;
            try {
              semanticScores = semantic.semanticRank(query.text || '', collectedDocs, { minScore: 0 });
            } catch (err) { log('semantic ranking unavailable: ' + asError(err).message); }
          }
          return doc && doc.id != null ? (semanticScores[doc.id] || 0) : 0;
        },
        graph(doc) {
          if (!graphReady) {
            graphReady = true;
            try {
              const built = graph.buildGraph(collectedDocs, { evidenceRequired: true });
              const seeds = (query.expanded || []).slice(0, 25);
              graphScores = graphRetrieval.neighborhoodScores(seeds, built, { maxNodes: 200, maxDepth: 2 });
            } catch (err) { log('graph ranking unavailable: ' + asError(err).message); }
          }
          return doc && doc.id != null ? (graphScores[doc.id] || 0) : 0;
        }
      };
      const searchSettings = {};
      if (registryConfig.searxngUrl) searchSettings['ldr.searxng.url'] = registryConfig.searxngUrl;
      if (options.settings && typeof options.settings.get === 'function') {
        try {
          const searxUrl = options.settings.get('ldr.searxng.url');
          if (typeof searxUrl === 'string' && searxUrl.trim()) {
            searchSettings['ldr.searxng.url'] = searxUrl.trim();
          } else if (searxUrl && typeof searxUrl === 'object') {
            Object.assign(searchSettings, searxUrl);
          }
        } catch (_) { /* best-effort, non-fatal if missing */ }
      } else if (options.settings && typeof options.settings === 'object') {
        Object.assign(searchSettings, options.settings);
      }
      if (ctx && ctx.settings && typeof ctx.settings === 'object') {
        Object.assign(searchSettings, ctx.settings);
      }
      try {
        for await (const event of federated.search(query, {
          signal: ctx && ctx.signal,
          scope: q.scope,
          sources: q.sources,
          limit: q.limit,
          offset: q.offset,
          signals,
          settings: searchSettings
        })) {
          if (event && event.type === 'results' && Array.isArray(event.documents)) {
            collectedDocs.push(...event.documents);
            semanticReady = false;
            graphReady = false;
          }
          yield { ok: true, channel: ipcContract.CHANNELS.search, data: event, warnings: [] };
        }
      } catch (err) {
        yield { ok: false, channel: ipcContract.CHANNELS.search, error: { code: 'internal', message: asError(err).message }, warnings: [] };
      }
    },

    cancel(params) {
      const id = params && params.searchId;
      const result = id ? federated.cancel(id) : { cancelled: false };
      return { ok: true, channel: ipcContract.CHANNELS.cancel, data: result };
    },

    status(params) {
      return { ok: true, channel: ipcContract.CHANNELS.status, data: Object.assign({}, federated.status(), metrics.snapshot(), { scope: params && params.scope }) };
    },

    async graphBuild(params) {
      const ids = params && Array.isArray(params.documentIds) ? params.documentIds : [];
      const documents = [];
      for (const id of ids) {
        if (typeof options.getDocument === 'function') {
          try {
            const doc = await options.getDocument(id);
            if (doc) documents.push(doc);
          } catch (_) { /* a missing document is skipped, never fabricated */ }
        }
      }
      if (!documents.length && params && Array.isArray(params.documents)) documents.push(...params.documents);
      const built = graph.buildGraph(documents, options.evidencePolicy || {});
      if (store && store.graphCache && typeof store.graphCache.save === 'function') {
        try { store.graphCache.save({ id: params && params.searchId || 'adhoc', graph: built }); } catch (_) { /* cache optional */ }
      }
      return { ok: true, channel: ipcContract.CHANNELS.graphBuild, data: built };
    },

    async graphExpand(params) {
      if (!params || !params.nodeId || !params.graph) {
        return { ok: false, channel: ipcContract.CHANNELS.graphExpand, error: { code: 'invalid_params', message: 'nodeId and graph are required' }, warnings: [] };
      }
      try {
        const result = await graph.expandNode(params.graph, params.nodeId, {
          signal: params.signal,
          depth: params.depth || 1,
          expand: options.expandNode
        });
        return { ok: true, channel: ipcContract.CHANNELS.graphExpand, data: result };
      } catch (err) {
        return { ok: false, channel: ipcContract.CHANNELS.graphExpand, error: { code: 'internal', message: asError(err).message }, warnings: [] };
      }
    },

    graphFilter(params) {
      if (!params || !params.graph) {
        return { ok: false, channel: ipcContract.CHANNELS.graphFilter, error: { code: 'invalid_params', message: 'graph is required' }, warnings: [] };
      }
      return { ok: true, channel: ipcContract.CHANNELS.graphFilter, data: graph.filterGraph(params.graph, params.filters || {}) };
    },

    async recommendations(params) {
      try {
        const seed = params && (params.documentId || params.userId);
        const result = await recommendations.recommend(
          seed,
          params && params.limit ? {
            limit: params.limit,
            strategy: params.strategy,
            excludeIds: params.excludeIds || []
          } : undefined
        );
        let data = result;
        if (params && (params.query || params.keywords || params.subject || params.paper)) {
          const academyMatches = matchAcademyCourses({
            db: options.db || null,
            query: params.query || '',
            keywords: params.keywords || [],
            subject: params.subject || '',
            paper: params.paper || null,
            limit: params.academyLimit || params.limit || 6
          });
          data = Object.assign({}, result, { academyMatches });
        }
        return { ok: true, channel: ipcContract.CHANNELS.recommendations, data };
      } catch (err) {
        return { ok: false, channel: ipcContract.CHANNELS.recommendations, error: { code: 'internal', message: asError(err).message }, warnings: [] };
      }
    },

    academyCourses(params) {
      try {
        const p = params || {};
        const matches = matchAcademyCourses({
          db: options.db || null,
          query: p.query || '',
          keywords: p.keywords || [],
          subject: p.subject || '',
          paper: p.paper || null,
          limit: p.limit || 6
        });
        return { ok: true, channel: ipcContract.CHANNELS.recommendations, data: matches };
      } catch (err) {
        return { ok: false, channel: ipcContract.CHANNELS.recommendations, error: { code: 'internal', message: asError(err).message }, warnings: [] };
      }
    },

    feedback(params) {
      try {
        const result = recommendations.feedback(params || {});
        if (store && store.feedback && typeof store.feedback.record === 'function') {
          try { store.feedback.record(params); } catch (_) { /* non-fatal */ }
        }
        return { ok: true, channel: ipcContract.CHANNELS.feedback, data: result };
      } catch (err) {
        return { ok: false, channel: ipcContract.CHANNELS.feedback, error: { code: 'internal', message: asError(err).message }, warnings: [] };
      }
    },

    async import(params) {
      if (!params || !params.id || !params.source) {
        return { ok: false, channel: ipcContract.CHANNELS.import, error: { code: 'invalid_params', message: 'id and source are required' }, warnings: [] };
      }
      try {
        const doc = typeof options.getDocument === 'function' ? await options.getDocument(params.id) : null;
        if (!doc) {
          return { ok: false, channel: ipcContract.CHANNELS.import, error: { code: 'not_found', message: 'document not available' }, warnings: [] };
        }
        const result = await importService.importOne(doc, { signal: params.signal, format: params.format });
        return { ok: true, channel: ipcContract.CHANNELS.import, data: result, warnings: result && result.warnings || [] };
      } catch (err) {
        const code = err && err.code === 'LICENSE_RESTRICTED' ? 'license_restricted' : 'internal';
        return { ok: false, channel: ipcContract.CHANNELS.import, error: { code, message: asError(err).message }, warnings: [] };
      }
    },

    history(params) {
      if (!store || !store.searchHistory) return { ok: true, channel: ipcContract.CHANNELS.history, data: [] };
      const limit = params && params.limit ? Math.min(100, params.limit) : 20;
      return { ok: true, channel: ipcContract.CHANNELS.history, data: store.searchHistory.recent(limit) };
    },

    settingsGet(params) {
      const key = params && params.key;
      const settings = options.settings || {};
      if (typeof settings.get === 'function') {
        try { return { ok: true, channel: ipcContract.CHANNELS.settingsGet, data: settings.get(key) }; }
        catch (err) { return { ok: false, channel: ipcContract.CHANNELS.settingsGet, error: { code: 'internal', message: asError(err).message }, warnings: [] }; }
      }
      return { ok: true, channel: ipcContract.CHANNELS.settingsGet, data: null };
    },

    settingsSet(params) {
      const settings = options.settings || {};
      if (typeof settings.set === 'function') {
        try {
          settings.set(params && params.key, params && params.value);
          return { ok: true, channel: ipcContract.CHANNELS.settingsSet, data: { saved: true } };
        } catch (err) {
          return { ok: false, channel: ipcContract.CHANNELS.settingsSet, error: { code: 'internal', message: asError(err).message }, warnings: [] };
        }
      }
      return { ok: true, channel: ipcContract.CHANNELS.settingsSet, data: { saved: false } };
    }
  };

  return {
    functions,
    bus,
    metrics,
    store,
    registry,
    federated,
    recommendations,
    importService,
    destroy() { bus.clear(); }
  };
}

/**
 * Register all unified handlers on an ipcMain instance. Uses the frozen channel
 * names from ipc-contract.js; no existing channel name is reused.
 */
function registerUnifiedIpc(ipcMain, service, options) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return { registered: [] };
  const opts = options || {};
  const registered = [];
  for (const [name, channel] of Object.entries(ipcContract.CHANNELS)) {
    if (channel === ipcContract.EVENTS.channel) continue;
    const handler = service.functions[name];
    if (typeof handler !== 'function') continue;
    ipcMain.handle(channel, (event, params) => {
      const sender = event && event.sender ? event.sender : null;
      const controller = new AbortController();
      if (sender && typeof sender.once === 'function') {
        sender.once('destroyed', () => controller.abort());
      }
      const ctx = { signal: controller.signal, sender };
      let result;
      try {
        result = handler(params, ctx);
      } catch (err) {
        return { ok: false, channel, error: { code: 'internal', message: asError(err).message }, warnings: [] };
      }

      // Streaming channels cannot return an async generator over Electron IPC:
      // the handler must return a cloneable envelope immediately and forward
      // each progressive event to the invoking renderer over a push channel.
      if (result && typeof result[Symbol.asyncIterator] === 'function') {
        void (async () => {
          try {
            for await (const chunk of result) {
              if (sender && typeof sender.isDestroyed === 'function' && sender.isDestroyed()) break;
              if (sender && typeof sender.send === 'function') sender.send(ipcContract.EVENTS.channel, chunk);
            }
          } catch (err) {
            if (sender && typeof sender.send === 'function' && !sender.isDestroyed()) {
              sender.send(ipcContract.EVENTS.channel, {
                ok: false,
                channel,
                error: { code: 'internal', message: asError(err).message },
                warnings: []
              });
            }
          }
        })();
        return {
          ok: true,
          channel,
          data: { streaming: true, eventChannel: ipcContract.EVENTS.channel },
          warnings: []
        };
      }
      return result;
    });
    registered.push(channel);
  }
  return { registered };
}

module.exports = {
  createUnifiedDiscovery,
  registerUnifiedIpc,
  ipcContract
};
