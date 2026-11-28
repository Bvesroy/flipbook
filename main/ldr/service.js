/* ============================================================================
   Local Deep Research bridge — service facade.

   This is the single object the IPC layer (and, through preload, the renderer)
   talks to. Every public method returns the canonical envelope from
   contracts.ok()/contracts.fail(); nothing throws across the bridge.

   Optional modules (engines, strategies, chat, subscriptions, analytics, the
   REST/MCP servers) are required lazily inside try/catch: a module that is
   still being written must degrade to an honest "unavailable" envelope, never
   take app boot down. This is the same pattern main/ipc.js uses for features
   whose require itself is the hazard.

   No Electron import, no new dependencies, no credentials in any result.
   ========================================================================== */

'use strict';

const os = require('node:os');
const contracts = require('./contracts');

const CODES = contracts.CODES;
const EVENTS = contracts.EVENTS;
const KNOWN_CODES = new Set(Object.values(CODES));

const STATIC_ENGINE_IDS = Array.from(contracts.ENGINES);
const STATIC_STRATEGY_IDS = Array.from(contracts.STRATEGIES);
const STATIC_PROVIDER_IDS = [
  'ollama', 'lmstudio', 'llamacpp', 'openai-compatible',
  'anthropic-compatible', 'deterministic'
];

/** Keys whose values are never copied into a renderer-facing result. */
const SENSITIVE_KEY = /(?:api[-_ ]?key|apikey|token|secret|password|passwd|credential|authorization|bearer|private[-_ ]?key)/i;
/** Obvious secret shapes in free text (errors, snippets, log lines). */
const SECRET_TEXT = /(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|(?:api[_-]?key|token|secret|password)=[A-Za-z0-9._-]{8,})/gi;

const NOT_FOUND = Symbol('ldr.service.not-found');

/* ------------------------------------------------------------------ helpers */

function redactText(raw) {
  return String(raw == null ? '' : raw).replace(SECRET_TEXT, '[redacted]');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Deep JSON-safe copy with secret keys and secret-shaped strings removed. */
function sanitize(value, seen, depth) {
  const visited = seen || new WeakSet();
  const level = depth || 0;
  if (value === null || typeof value !== 'object') {
    return typeof value === 'string' ? redactText(value) : value;
  }
  if (level > 8) return '[depth-limit]';
  if (visited.has(value)) return '[circular]';
  visited.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 500).map((item) => sanitize(item, visited, level + 1));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (SENSITIVE_KEY.test(key)) {
      out[key] = '[redacted]';
      continue;
    }
    if (typeof value[key] === 'function') continue;
    out[key] = sanitize(value[key], visited, level + 1);
  }
  return out;
}

function clampLimit(raw, fallback) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(50, Math.floor(value)));
}

/** Wrap a thrown/rejected value in a descriptive, code-bearing fail envelope. */
function contextualFail(name, error, fallbackCode) {
  const message = error && error.message ? error.message : String(error || 'The request failed.');
  const code = error && KNOWN_CODES.has(error.code) ? error.code : (fallbackCode || CODES.error);
  const wrapped = new Error(redactText(`${name}: ${message}`));
  wrapped.code = code;
  return contracts.fail(wrapped, code);
}

function normalizeDescriptor(raw) {
  if (typeof raw === 'string') return { id: raw, label: raw };
  if (!isPlainObject(raw)) return null;
  const out = sanitize(raw);
  if (typeof out.id !== 'string' || !out.id) return null;
  return out;
}

function normalizeStore(candidate, dir, logger) {
  if (candidate && typeof candidate.read === 'function' && typeof candidate.write === 'function') {
    return candidate;
  }
  // Prefer the real on-disk store when a caller forgot to inject one.
  try {
    const mod = require('./store');
    if (mod && typeof mod.createLdrStore === 'function') return mod.createLdrStore({ dir });
  } catch (_) { /* fall through to the in-memory fallback */ }
  try { logger('ldr.service: no store supplied — using in-memory collections'); } catch (_) { /* noop */ }
  const map = new Map();
  return {
    dir,
    read(name, fallback) {
      const key = String(name);
      return map.has(key) ? map.get(key) : fallback;
    },
    write(name, value) {
      map.set(String(name), value);
      return value;
    },
    remove(name) { return map.delete(String(name)); },
    status() { return { dir, collections: Array.from(map.keys()), bytes: 0 }; }
  };
}

function unavailable(name) {
  return Object.assign(new Error(`${name} is unavailable.`), { code: CODES.unavailable });
}

/* ------------------------------------------------------------------ factory */

function createLdrService(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const broadcast = typeof opts.broadcast === 'function' ? opts.broadcast : () => {};
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : undefined;
  // The private library belongs to the main process, so the service never
  // reaches for it itself: the host injects one search function and every
  // private-corpus strategy (document-analysis) and engine (local-docs) uses it.
  const librarySearch = typeof opts.librarySearch === 'function' ? opts.librarySearch : null;

  function safeLog(...args) {
    try { log(...args); } catch (_) { /* logging must never break a request */ }
  }

  function safeBroadcast(type, payload) {
    try {
      if (type === EVENTS.run) {
        const event = Object.assign({ type: EVENTS.run }, payload || {});
        if (broadcast.length >= 2) broadcast(EVENTS.run, event);
        else broadcast(event);
        return;
      }
      broadcast(type, payload);
    } catch (error) {
      safeLog('ldr.service: broadcast failed', redactText(error && error.message ? error.message : String(error)));
    }
  }

  const dir = String(opts.dir || (opts.store && opts.store.dir) || os.tmpdir());
  const store = normalizeStore(opts.store, dir, safeLog);

  // Cache module resolution so a missing optional module is logged once, not
  // once per request. `require` failures are the normal case during a swarm
  // build and must be non-fatal.
  const modules = new Map();
  function tryRequire(id, label) {
    if (modules.has(id)) return modules.get(id);
    let mod = null;
    try {
      mod = require(id);
    } catch (error) {
      safeLog(`ldr.service: optional module ${label || id} unavailable (${error && error.message ? error.message : 'not found'})`);
    }
    modules.set(id, mod);
    return mod;
  }

  function readCollection(name, fallback) {
    try {
      const value = store.read(name, fallback);
      return value === undefined ? fallback : value;
    } catch (error) {
      safeLog(`ldr.service: read(${name}) failed`, redactText(error && error.message ? error.message : String(error)));
      return fallback;
    }
  }

  function writeCollection(name, value) {
    try {
      return store.write(name, sanitize(value));
    } catch (error) {
      safeLog(`ldr.service: write(${name}) failed`, redactText(error && error.message ? error.message : String(error)));
      return null;
    }
  }

  function listFrom(value) {
    return Array.isArray(value) ? value : [];
  }

  /* -- config adapter: lets real modules read collection values by key path */

  const config = {
    get(key, fallback) {
      const name = String(key == null ? '' : key);
      if (!name) return fallback;
      try {
        const direct = store.read(name, undefined);
        if (direct !== undefined && direct !== null && direct !== '') return direct;
        const parts = name.split('.');
        let node = store.read(parts[0], undefined);
        for (let index = 1; index < parts.length && isPlainObject(node); index += 1) {
          node = node[parts[index]];
        }
        return node === undefined || node === null || node === '' ? fallback : node;
      } catch (_) {
        return fallback;
      }
    }
  };

  /* -- egress guard: use the real module, but keep a faithful local fallback */

  function fallbackEgress() {
    function get() {
      const raw = readCollection('egress', contracts.DEFAULT_EGRESS);
      const candidate = isPlainObject(raw) ? raw.scope : raw;
      return contracts.EGRESS_SCOPES.includes(candidate) ? candidate : contracts.DEFAULT_EGRESS;
    }
    return {
      get,
      set(scope) {
        const value = contracts.EGRESS_SCOPES.includes(scope) ? scope : contracts.DEFAULT_EGRESS;
        writeCollection('egress', value);
        return value;
      },
      authorize(params) {
        const p = isPlainObject(params) ? params : {};
        const engine = Array.isArray(p.engines) ? p.engines[0] : p.engine;
        const kind = engine === 'local-docs' ? 'local' : (p.engineKind === 'local' ? 'local' : 'web');
        const descriptor = contracts.resolveEgress(get(), engine, kind);
        const allowed = descriptor.allowWeb || kind === 'local';
        return {
          allowed,
          reason: allowed ? `Allowed under ${descriptor.effective} egress.` : `Blocked under ${descriptor.effective} egress.`,
          descriptor,
          scope: get(),
          code: allowed ? undefined : CODES.blocked
        };
      }
    };
  }

  const egressMod = tryRequire('./egress', 'egress');
  const egressGuard = egressMod && typeof egressMod.createEgressGuard === 'function'
    ? egressMod.createEgressGuard({ store })
    : fallbackEgress();

  function egressFor(params) {
    const p = isPlainObject(params) ? params : {};
    const engine = (typeof p.engine === 'string' && p.engine) ||
      (Array.isArray(p.engines) && typeof p.engines[0] === 'string' ? p.engines[0] : undefined);
    const kind = engine === 'local-docs' ? 'local' : (p.engineKind === 'local' ? 'local' : 'web');
    let decision;
    try {
      decision = egressGuard.authorize({ engine, engineKind: kind, inference: p.inference || 'none' });
    } catch (error) {
      decision = { allowed: false, reason: redactText(error && error.message ? error.message : String(error)), code: CODES.blocked };
    }
    return isPlainObject(decision) ? decision : { allowed: false, reason: 'Egress authorisation failed.', code: CODES.blocked };
  }

  /* -- HTTP, rate limiter, LLM and runner are constructed at most once */

  let httpClient = null;
  function ensureHttp() {
    if (httpClient) return httpClient;
    const mod = tryRequire('./http', 'http');
    if (mod && typeof mod.createHttpClient === 'function') {
      try {
        httpClient = mod.createHttpClient({ fetchImpl, log: safeLog });
      } catch (error) {
        safeLog(`ldr.service: http client unavailable (${error && error.message ? error.message : error})`);
      }
    }
    return httpClient;
  }

  let rateLimiter = null;
  function ensureRateLimiter() {
    if (rateLimiter) return rateLimiter;
    const mod = tryRequire('./ratelimit', 'ratelimit');
    if (mod && typeof mod.createRateLimiter === 'function') {
      try {
        rateLimiter = mod.createRateLimiter({ log: safeLog });
      } catch (error) {
        safeLog(`ldr.service: rate limiter unavailable (${error && error.message ? error.message : error})`);
      }
    }
    return rateLimiter;
  }

  let providerRegistry = null;
  function ensureProviders() {
    if (providerRegistry) return providerRegistry;
    const mod = tryRequire('./providers', 'providers');
    if (mod && typeof mod.createProviderRegistry === 'function') {
      try {
        providerRegistry = mod.createProviderRegistry({ config, fetchImpl, log: safeLog });
      } catch (error) {
        safeLog(`ldr.service: provider registry unavailable (${error && error.message ? error.message : error})`);
      }
    }
    return providerRegistry;
  }

  function makeLlm() {
    const registry = ensureProviders();
    return {
      async complete(params) {
        if (!registry || typeof registry.complete !== 'function') {
          return contracts.fail(new Error('No LLM provider is available.'), CODES.unavailable);
        }
        return registry.complete(params);
      }
    };
  }

  function serviceDeps() {
    return {
      store, dir, config, fetchImpl,
      log: safeLog,
      broadcast: safeBroadcast,
      egress: egressGuard,
      http: ensureHttp(),
      llm: makeLlm(),
      // Optional modules that need to read finished runs (the exporter) get a
      // live handle on the public API. The getter defers the read until the
      // module is instantiated on first use, well after `api` exists.
      get service() { return api; }
    };
  }

  let runner = null;
  try {
    const runnerMod = tryRequire('./runner', 'runner');
    if (runnerMod && typeof runnerMod.createRunner === 'function') {
      runner = runnerMod.createRunner({
        concurrency: 6,
        broadcast: safeBroadcast,
        log: safeLog,
        store
      });
    }
  } catch (error) {
    safeLog(`ldr.service: runner unavailable (${error && error.message ? error.message : error})`);
  }

  function persistRuns() {
    if (!runner) return;
    writeCollection('runs', runner.list());
  }

  /** Instantiate an optional module through a known factory, or use its exports. */
  function instantiate(mod, factoryNames) {
    if (!isPlainObject(mod) && typeof mod !== 'function') return null;
    for (const name of factoryNames) {
      if (typeof mod[name] !== 'function') continue;
      try {
        const instance = mod[name](serviceDeps());
        if (instance && typeof instance === 'object') return instance;
      } catch (error) {
        safeLog(`ldr.service: ${name}() failed (${error && error.message ? error.message : error})`);
      }
    }
    return mod; // the module may expose plain functions
  }

  function callFirst(service, names, args) {
    for (const name of names) {
      if (service && typeof service[name] === 'function') {
        try {
          return service[name](...args);
        } catch (error) {
          safeLog(`ldr.service: ${name}() failed (${error && error.message ? error.message : error})`);
          return NOT_FOUND;
        }
      }
    }
    return NOT_FOUND;
  }

  async function callFirstAsync(service, names, args) {
    const result = callFirst(service, names, args);
    if (result === NOT_FOUND) return NOT_FOUND;
    return result;
  }

  async function persistServiceCollections(service, names, collection) {
    if (!service) return;
    let value = callFirst(service, names, []);
    if (value === NOT_FOUND) return;
    try {
      value = await value;
      if (isPlainObject(value) && Object.prototype.hasOwnProperty.call(value, 'value')) value = value.value;
      writeCollection(collection, value);
    } catch (error) {
      safeLog(`ldr.service: persisting ${collection} failed (${error && error.message ? error.message : error})`);
    }
  }

  /* -- optional services --------------------------------------------------- */

  const optional = new Map();
  function optionalService(key, modulePath, factoryNames) {
    if (optional.has(key)) return optional.get(key);
    const mod = tryRequire(modulePath, modulePath);
    const service = mod ? instantiate(mod, factoryNames) : null;
    optional.set(key, service);
    return service;
  }

  /* -- optional REST / MCP servers ---------------------------------------- */

  function serverInstance(kind) {
    const key = `${kind}Server`;
    if (optional.has(key)) return optional.get(key);
    const modulePath = kind === 'api' ? './api/server' : './mcp/server';
    const factories = kind === 'api'
      ? ['createApiServer', 'createServer', 'create']
      : ['createMcpServer', 'createServer', 'create'];
    const mod = tryRequire(modulePath, modulePath);
    const service = mod ? instantiate(mod, factories) : null;
    optional.set(key, service);
    return service;
  }

  function serverUnavailable(kind) {
    return {
      available: false,
      running: false,
      detail: `${kind.toUpperCase()} server module is not installed.`
    };
  }

  async function normalizeServerState(service, raw, assumedRunning) {
    let state = raw;
    if (state && typeof state.then === 'function') {
      try { state = await state; } catch (_) { state = null; }
    }
    const base = isPlainObject(state) ? sanitize(state) : {};
    return Object.assign(base, {
      available: service ? base.available !== false : false,
      running: typeof base.running === 'boolean' ? base.running : !!assumedRunning
    });
  }

  async function serverStatus(kind) {
    const service = serverInstance(kind);
    if (!service) return serverUnavailable(kind);
    const status = callFirst(service, ['status', 'getStatus', 'isRunning'], []);
    if (status === NOT_FOUND) {
      return { available: true, running: service.running === true, detail: 'Server has no status method.' };
    }
    return normalizeServerState(service, status, service.running === true);
  }

  async function serverStart(kind) {
    const service = serverInstance(kind);
    if (!service) return contracts.fail(unavailable(`${kind.toUpperCase()} server module`), CODES.unavailable);
    const started = callFirst(service, ['start', 'listen', 'run'], []);
    if (started === NOT_FOUND) return contracts.fail(unavailable(`${kind.toUpperCase()} server start()`), CODES.unavailable);
    return contracts.ok(await normalizeServerState(service, started, true));
  }

  async function serverStop(kind) {
    const service = serverInstance(kind);
    if (!service) return contracts.ok(serverUnavailable(kind));
    const stopped = callFirst(service, ['stop', 'close', 'shutdown'], []);
    if (stopped === NOT_FOUND) return contracts.ok({ available: true, running: false, detail: 'Server has no stop method.' });
    return contracts.ok(await normalizeServerState(service, stopped, false));
  }

  /* -- registry readers ---------------------------------------------------- */

  function engineRegistry() { return tryRequire('./engines', 'engines'); }

  function engineList(registry) {
    if (!registry) return null;
    let list = null;
    for (const name of ['listEngines', 'list', 'describeEngines']) {
      if (typeof registry[name] !== 'function') continue;
      try { list = registry[name](); } catch (_) { /* try the next shape */ }
      if (Array.isArray(list)) break;
    }
    if (!Array.isArray(list) && Array.isArray(registry.ENGINES)) list = registry.ENGINES;
    if (!Array.isArray(list)) return null;
    return list.map(normalizeDescriptor).filter(Boolean);
  }

  function engineImpl(registry, id) {
    if (!registry) return null;
    if (typeof registry.getEngine !== 'function' && typeof registry.resolve !== 'function') return null;
    try {
      const impl = typeof registry.getEngine === 'function'
        ? registry.getEngine(id)
        : registry.resolve(id);
      return impl && typeof impl.search === 'function' ? impl : null;
    } catch (_) {
      return null;
    }
  }

  function strategyRegistry() { return tryRequire('./strategies', 'strategies'); }

  function strategyList(registry) {
    if (!registry) return null;
    let list = null;
    for (const name of ['listStrategies', 'list', 'describeStrategies']) {
      if (typeof registry[name] !== 'function') continue;
      try { list = registry[name](); } catch (_) { /* try the next shape */ }
      if (Array.isArray(list)) break;
    }
    if (!Array.isArray(list) && Array.isArray(registry.STRATEGIES)) list = registry.STRATEGIES;
    if (!Array.isArray(list)) return null;
    return list.map(normalizeDescriptor).filter(Boolean);
  }

  function strategyImpl(registry, id) {
    if (!registry) return null;
    if (typeof registry.getStrategy !== 'function' && typeof registry.resolve !== 'function') return null;
    try {
      const impl = typeof registry.getStrategy === 'function'
        ? registry.getStrategy(id)
        : registry.resolve(id);
      return impl && typeof impl.run === 'function' ? impl : null;
    } catch (_) {
      return null;
    }
  }

  function staticDescriptors(ids, kind) {
    return ids.map((id) => ({
      id,
      label: id,
      kind,
      available: false,
      detail: `${kind} module is not installed.`
    }));
  }

  /* -- synchronous status / health ---------------------------------------- */

  function engineIds() {
    const list = engineList(engineRegistry());
    if (list) return list.map((item) => item.id);
    return STATIC_ENGINE_IDS.slice();
  }

  function strategyIds() {
    const list = strategyList(strategyRegistry());
    if (list) return list.map((item) => item.id);
    return STATIC_STRATEGY_IDS.slice();
  }

  function providerIds() {
    const registry = ensureProviders();
    if (registry && typeof registry.list === 'function') {
      try {
        const list = registry.list();
        if (Array.isArray(list)) {
          return list.map((item) => (typeof item === 'string' ? item : item && item.id)).filter(Boolean);
        }
      } catch (_) { /* fall through to the static list */ }
    }
    return STATIC_PROVIDER_IDS.slice();
  }

  function statusImpl() {
    const apiSvc = serverInstance('api');
    const mcpSvc = serverInstance('mcp');
    return {
      available: true,
      version: statusImpl.version,
      engines: engineIds(),
      strategies: strategyIds(),
      providers: providerIds(),
      egress: egressGuard.get(),
      api: {
        available: !!apiSvc,
        running: !!(apiSvc && (apiSvc.running === true || apiSvc.isRunning === true))
      },
      mcp: {
        available: !!mcpSvc,
        running: !!(mcpSvc && (mcpSvc.running === true || mcpSvc.isRunning === true))
      },
      dir
    };
  }
  try {
    statusImpl.version = String(require('../../package.json').version || 'unknown');
  } catch (_) {
    statusImpl.version = 'unknown';
  }

  function healthImpl() {
    const checks = [];
    function add(name, ok, detail, optionalCheck) {
      checks.push({ name, ok: !!ok, detail, optional: optionalCheck === true });
    }

    let storeOk = false;
    let storeDetail = 'Store is not usable.';
    try {
      const probe = { __ldr_health__: true };
      store.write('__ldr_health__', probe);
      store.remove('__ldr_health__');
      storeOk = true;
      storeDetail = 'Collections are readable and writable.';
    } catch (error) {
      storeDetail = `Store check failed: ${error && error.message ? error.message : String(error)}`;
    }
    add('store', storeOk, storeDetail);

    add('egress', typeof egressGuard.authorize === 'function', 'Egress policy rail is active.');
    add('runner', !!runner, runner ? 'Run queue is active.' : 'Run queue module is not installed.');
    add('http', !!ensureHttp(), ensureHttp() ? 'HTTP client is ready.' : 'HTTP client module is not installed.', true);
    add('rateLimiter', !!ensureRateLimiter(), ensureRateLimiter() ? 'Rate limiter is ready.' : 'Rate limiter module is not installed.', true);
    add('engines', !!engineRegistry(), engineRegistry() ? 'Engine registry is loaded.' : 'Engine registry is not installed.', true);
    add('strategies', !!strategyRegistry(), strategyRegistry() ? 'Strategy registry is loaded.' : 'Strategy registry is not installed.', true);
    add('providers', !!ensureProviders(), ensureProviders() ? 'Provider registry is loaded.' : 'Provider registry is not installed.', true);
    add('chat', !!optionalService('chat', './chat', ['createChatService', 'createService', 'create']), 'Chat module is optional.', true);
    add('subscriptions', !!optionalService('subscriptions', './subscriptions', ['createSubscriptionService', 'createService', 'create']), 'Subscriptions module is optional.', true);
    add('api', !!serverInstance('api'), 'REST API server is optional.', true);
    add('mcp', !!serverInstance('mcp'), 'MCP server is optional.', true);

    const required = checks.filter((check) => !check.optional);
    return {
      ok: required.every((check) => check.ok),
      checks,
      checkedAt: new Date().toISOString()
    };
  }

  /* -- list methods -------------------------------------------------------- */

  function listEnginesImpl() {
    const list = engineList(engineRegistry());
    return contracts.ok(list || staticDescriptors(STATIC_ENGINE_IDS, 'engine'));
  }

  function listStrategiesImpl() {
    const list = strategyList(strategyRegistry());
    return contracts.ok(list || staticDescriptors(STATIC_STRATEGY_IDS, 'strategy'));
  }

  function listProvidersImpl() {
    const registry = ensureProviders();
    if (registry && typeof registry.list === 'function') {
      try {
        const list = registry.list();
        if (Array.isArray(list)) return contracts.ok(sanitize(list));
      } catch (error) {
        safeLog(`ldr.service: provider list failed (${error && error.message ? error.message : error})`);
      }
    }
    return contracts.ok(staticDescriptors(STATIC_PROVIDER_IDS, 'provider'));
  }

  /* -- search -------------------------------------------------------------- */

  function searchContext(decision, limit, scope) {
    return {
      http: ensureHttp(),
      rateLimiter: ensureRateLimiter(),
      config,
      log: safeLog,
      limit,
      egress: decision.descriptor,
      scope,
      signal: null,
      ...(librarySearch ? { librarySearch } : {})
    };
  }

  function degradedSearch(engine, reason, decision, scope) {
    return contracts.ok({
      results: [],
      engine,
      degraded: true,
      reason: redactText(reason),
      egress: decision && decision.descriptor ? decision.descriptor : null,
      requestedScope: scope || null
    });
  }

  function searchOutput(raw, engine, scope) {
    let results = [];
    let degraded = false;
    let reason = null;
    if (Array.isArray(raw)) {
      results = raw;
    } else if (isPlainObject(raw)) {
      results = listFrom(raw.results || raw.findings);
      degraded = raw.degraded === true;
      reason = raw.reason || raw.error || null;
    }
    return contracts.ok({
      results: sanitize(results),
      engine,
      degraded,
      ...(degraded && reason ? { reason: redactText(reason) } : {}),
      requestedScope: scope || null
    });
  }

  function searchImpl(params) {
    const p = isPlainObject(params) ? params : {};
    const query = contracts.normalizeQuery(p.query != null ? p.query : p.question);
    const engine = typeof p.engine === 'string' && p.engine ? p.engine : 'meta';
    const limit = clampLimit(p.limit, 10);
    const scope = p.scope;

    // Constructed once and reused for every search for the life of the service.
    ensureHttp();
    ensureRateLimiter();

    const decision = egressFor({ engine, engineKind: p.engineKind, inference: 'none' });
    if (!decision.allowed) {
      return degradedSearch(engine, decision.reason || 'Egress policy blocked this engine.', decision, scope);
    }

    const registry = engineRegistry();
    const ctx = searchContext(decision, limit, scope);

    if (engine === 'meta' && registry && typeof registry.searchMany === 'function') {
      try {
        const out = registry.searchMany({
          query,
          engines: Array.isArray(p.engines) ? p.engines : undefined,
          limit,
          ctx
        });
        if (out && typeof out.then === 'function') {
          return out.then(
            (value) => searchOutput(value, engine, scope),
            (error) => degradedSearch(engine, error && error.message ? error.message : String(error), decision, scope)
          );
        }
        return searchOutput(out, engine, scope);
      } catch (error) {
        return degradedSearch(engine, error && error.message ? error.message : String(error), decision, scope);
      }
    }

    const impl = engineImpl(registry, engine);
    if (!impl) {
      const reason = !registry
        ? 'Engine registry is not installed.'
        : `Engine "${engine}" is not available.`;
      return degradedSearch(engine, reason, decision, scope);
    }

    try {
      const out = impl.search(query, ctx);
      if (out && typeof out.then === 'function') {
        return out.then(
          (results) => searchOutput(results, engine, scope),
          (error) => degradedSearch(engine, error && error.message ? error.message : String(error), decision, scope)
        );
      }
      return searchOutput(out, engine, scope);
    } catch (error) {
      return degradedSearch(engine, error && error.message ? error.message : String(error), decision, scope);
    }
  }

  /* -- runs ---------------------------------------------------------------- */

  async function executeStrategy(query, strategy, params, runCtx) {
    const registry = strategyRegistry();
    const impl = strategyImpl(registry, strategy);
    if (!impl) throw unavailable(`Strategy "${strategy}"`);

    const engines = Array.isArray(params.engines) ? params.engines : [];
    const decision = egressFor({
      engine: params.engine || engines[0],
      engines,
      engineKind: params.engineKind,
      inference: params.inference
    });
    if (!decision.allowed) {
      throw Object.assign(new Error(redactText(decision.reason || 'Egress policy blocked this run.')), { code: CODES.blocked });
    }

    // Strategies receive `engines` as an id array (so the renderer never sends
    // a callable over IPC). Give them a real `search` function bound to the
    // engine registry, plus the optional prompt/egress helpers, so a run
    // actually searches instead of degrading to an empty result.
    const engineReg = engineRegistry();
    const runSearchContext = searchContext(decision, clampLimit(params.limit, 10), params.scope);
    const search = engineReg && typeof engineReg.searchMany === 'function'
      ? (q, opts = {}) => engineReg.searchMany({
        query: q,
        engines: Array.isArray(opts.engines) && opts.engines.length ? opts.engines : engines,
        limit: opts.limit || runSearchContext.limit,
        ctx: Object.assign({}, runSearchContext, { signal: opts.signal || runCtx.signal })
      })
      : null;
    const prompts = optionalService('prompts', './prompts', ['createPromptLibrary']);
    const promptGuard = optionalService('promptGuard', './prompt-guard', ['createPromptGuard']);

    const strategyCtx = {
      query,
      book: params.book == null ? null : sanitize(params.book),
      engines,
      http: ensureHttp(),
      llm: makeLlm(),
      search,
      prompts,
      promptGuard,
      guard: egressGuard,
      emit: (type, payload) => runCtx.emit(type, payload),
      egress: decision.descriptor,
      config,
      log: safeLog,
      signal: runCtx.signal,
      limit: clampLimit(params.limit, 10),
      runId: runCtx.runId,
      // Document Analysis and local-docs search the real library when the host
      // supplied one; without it they degrade to an honest empty result.
      librarySearch: librarySearch || undefined
    };

    const result = await impl.run(query, strategyCtx);
    return sanitize(result == null ? null : result);
  }

  async function runImpl(params) {
    const p = isPlainObject(params) ? params : {};
    const query = contracts.normalizeQuery(p.query != null ? p.query : (typeof params === 'string' ? params : p.question));
    const strategy = typeof p.strategy === 'string' && p.strategy ? p.strategy : 'quick-summary';
    if (!runner) throw unavailable('Run queue');
    if (!strategyImpl(strategyRegistry(), strategy)) throw unavailable(`Strategy "${strategy}"`);

    const decision = egressFor({
      engine: p.engine || (Array.isArray(p.engines) ? p.engines[0] : undefined),
      engines: p.engines,
      engineKind: p.engineKind,
      inference: p.inference
    });
    if (!decision.allowed) {
      throw Object.assign(new Error(redactText(decision.reason || 'Egress policy blocked this run.')), { code: CODES.blocked });
    }

    const safeParams = sanitize(p);
    const handle = runner.submit({
      strategy,
      params: safeParams,
      task: (runCtx) => executeStrategy(query, strategy, safeParams, runCtx)
    });
    persistRuns();
    return sanitize(handle.get());
  }

  function cancelRunImpl(id) {
    if (!runner) throw unavailable('Run queue');
    const cancelled = runner.cancel(String(id));
    persistRuns();
    return { id: String(id), cancelled: !!cancelled };
  }

  function listRunsImpl() {
    if (runner) {
      const runs = runner.list();
      return sanitize(runs);
    }
    return sanitize(listFrom(readCollection('runs', [])));
  }

  function getRunImpl(id) {
    const key = String(id);
    if (runner) {
      const run = runner.get(key);
      if (!run) throw Object.assign(new Error(`Run ${key} was not found.`), { code: CODES.notFound });
      return sanitize(run);
    }
    const runs = listFrom(readCollection('runs', []));
    const found = runs.find((run) => run && String(run.id) === key);
    if (!found) throw Object.assign(new Error(`Run ${key} was not found.`), { code: CODES.notFound });
    return sanitize(found);
  }

  /* -- chat ---------------------------------------------------------------- */

  function chatService() {
    return optionalService('chat', './chat', ['createChatService', 'createService', 'createChat', 'create']);
  }

  function chatParams(params) {
    if (typeof params === 'string') return { query: params };
    return isPlainObject(params) ? sanitize(params) : {};
  }

  async function chatStartImpl(params) {
    const service = chatService();
    if (!service) throw unavailable('Chat module');
    const result = callFirst(service, ['start', 'create', 'createChat', 'begin'], [chatParams(params)]);
    if (result === NOT_FOUND) throw unavailable('Chat start()');
    await persistServiceCollections(service, ['list', 'listChats', 'getChats'], 'chats');
    return sanitize(await result);
  }

  async function chatSendImpl(params) {
    const service = chatService();
    if (!service) throw unavailable('Chat module');
    const result = callFirst(service, ['send', 'chat', 'append', 'message'], [chatParams(params)]);
    if (result === NOT_FOUND) throw unavailable('Chat send()');
    await persistServiceCollections(service, ['list', 'listChats', 'getChats'], 'chats');
    return sanitize(await result);
  }

  async function chatListImpl() {
    const service = chatService();
    if (service) {
      const result = callFirst(service, ['list', 'listChats', 'getChats'], []);
      if (result !== NOT_FOUND) {
        const value = await result;
        return sanitize(isPlainObject(value) && 'value' in value ? value.value : value);
      }
    }
    return sanitize(listFrom(readCollection('chats', [])));
  }

  async function chatGetImpl(id) {
    const key = String(id);
    const service = chatService();
    if (service) {
      const result = callFirst(service, ['get', 'getChat', 'byId'], [key]);
      if (result !== NOT_FOUND) {
        const value = await result;
        if (value != null && value !== NOT_FOUND) {
          return sanitize(isPlainObject(value) && 'value' in value ? value.value : value);
        }
      }
    }
    const chats = listFrom(readCollection('chats', []));
    const found = chats.find((chat) => chat && String(chat.id) === key);
    if (!found) throw Object.assign(new Error(`Chat ${key} was not found.`), { code: CODES.notFound });
    return sanitize(found);
  }

  async function chatCancelImpl(id) {
    const service = chatService();
    if (!service) throw unavailable('Chat module');
    const result = callFirst(service, ['cancel', 'stop', 'abort'], [String(id)]);
    if (result === NOT_FOUND) throw unavailable('Chat cancel()');
    await persistServiceCollections(service, ['list', 'listChats', 'getChats'], 'chats');
    return sanitize(await result);
  }

  /* -- subscriptions / digests -------------------------------------------- */

  function subscriptionService() {
    return optionalService('subscriptions', './subscriptions', [
      'createSubscriptionService', 'createService', 'createSubscriptions', 'create'
    ]);
  }

  function subscriptionParams(params) {
    if (typeof params === 'string') return { query: params };
    return isPlainObject(params) ? sanitize(params) : {};
  }

  async function persistSubscriptions(service) {
    await persistServiceCollections(service, ['list', 'listSubscriptions', 'getSubscriptions'], 'subscriptions');
    await persistServiceCollections(service, ['listDigests', 'digests', 'getDigests'], 'digests');
  }

  async function subscriptionsCreateImpl(params) {
    const service = subscriptionService();
    if (!service) throw unavailable('Subscriptions module');
    const result = callFirst(service, ['create', 'createSubscription', 'add'], [subscriptionParams(params)]);
    if (result === NOT_FOUND) throw unavailable('Subscriptions create()');
    const value = sanitize(await result);
    await persistSubscriptions(service);
    return value;
  }

  async function subscriptionsListImpl() {
    const service = subscriptionService();
    if (service) {
      const result = callFirst(service, ['list', 'listSubscriptions', 'getSubscriptions'], []);
      if (result !== NOT_FOUND) {
        const value = await result;
        return sanitize(isPlainObject(value) && 'value' in value ? value.value : value);
      }
    }
    return sanitize(listFrom(readCollection('subscriptions', [])));
  }

  async function subscriptionsUpdateImpl(params) {
    const service = subscriptionService();
    if (!service) throw unavailable('Subscriptions module');
    const result = callFirst(service, ['update', 'edit', 'patch'], [subscriptionParams(params)]);
    if (result === NOT_FOUND) throw unavailable('Subscriptions update()');
    const value = sanitize(await result);
    await persistSubscriptions(service);
    return value;
  }

  async function subscriptionsRemoveImpl(id) {
    const service = subscriptionService();
    if (!service) throw unavailable('Subscriptions module');
    const result = callFirst(service, ['remove', 'delete', 'unsubscribe'], [String(id)]);
    if (result === NOT_FOUND) throw unavailable('Subscriptions remove()');
    const value = sanitize(await result);
    await persistSubscriptions(service);
    return value;
  }

  async function subscriptionsRunImpl(params) {
    const service = subscriptionService();
    if (!service) throw unavailable('Subscriptions module');
    const p = isPlainObject(params) ? sanitize(params) : (params == null ? {} : { id: String(params) });
    const result = callFirst(service, ['run', 'runAll', 'runDue', 'tick'], [p]);
    if (result === NOT_FOUND) throw unavailable('Subscriptions run()');
    const value = sanitize(await result);
    await persistSubscriptions(service);
    return value;
  }

  function listDigestsImpl() {
    const service = subscriptionService();
    if (service) {
      const result = callFirst(service, ['listDigests', 'digests', 'getDigests'], []);
      if (result !== NOT_FOUND && result && typeof result.then !== 'function') {
        return sanitize(isPlainObject(result) && 'value' in result ? result.value : result);
      }
    }
    return sanitize(listFrom(readCollection('digests', [])));
  }

  /* -- analytics ----------------------------------------------------------- */

  function computeAnalytics() {
    const runs = listFrom(readCollection('runs', []));
    const stored = readCollection('analytics', null);
    const byState = {};
    const byStrategy = {};
    let findings = 0;
    let duration = 0;
    let timed = 0;
    for (const run of runs) {
      if (!isPlainObject(run)) continue;
      byState[run.state || 'unknown'] = (byState[run.state || 'unknown'] || 0) + 1;
      byStrategy[run.strategy || 'unknown'] = (byStrategy[run.strategy || 'unknown'] || 0) + 1;
      findings += Array.isArray(run.findings) ? run.findings.length : 0;
      if (Number.isFinite(run.startedAt) && Number.isFinite(run.finishedAt)) {
        duration += Math.max(0, run.finishedAt - run.startedAt);
        timed += 1;
      }
    }
    return {
      totalRuns: runs.length,
      byState,
      byStrategy,
      findings,
      averageDurationMs: timed ? Math.round(duration / timed) : 0,
      recent: runs.slice(0, 10).map((run) => ({
        id: run.id,
        state: run.state,
        strategy: run.strategy,
        createdAt: run.createdAt,
        finishedAt: run.finishedAt
      })),
      source: isPlainObject(stored) ? 'stored+computed' : 'computed',
      computedAt: new Date().toISOString()
    };
  }

  async function analyticsImpl() {
    const service = optionalService('analytics', './analytics', [
      'createAnalyticsService', 'createService', 'createAnalytics', 'create'
    ]);
    if (service) {
      const result = callFirst(service, ['get', 'compute', 'analytics', 'summary', 'run'], []);
      if (result !== NOT_FOUND) {
        const value = await result;
        return sanitize(isPlainObject(value) && 'value' in value ? value.value : value);
      }
    }
    const value = computeAnalytics();
    writeCollection('analytics', value);
    return value;
  }

  /* -- egress / config ----------------------------------------------------- */

  function egressGetImpl() { return egressGuard.get(); }

  function egressSetImpl(scope) {
    if (!contracts.EGRESS_SCOPES.includes(scope)) {
      throw Object.assign(new Error(`Unknown egress scope: ${String(scope)}`), { code: CODES.invalid });
    }
    return egressGuard.set(scope);
  }

  function configGetImpl() {
    const raw = readCollection('config', {});
    return sanitize(isPlainObject(raw) ? raw : {});
  }

  function configSetImpl(patch) {
    if (!isPlainObject(patch)) {
      throw Object.assign(new Error('Config patch must be a plain object.'), { code: CODES.invalid });
    }
    const currentRaw = readCollection('config', {});
    const current = isPlainObject(currentRaw) ? currentRaw : {};
    const merged = Object.assign({}, current, sanitize(patch));
    try {
      store.write('config', merged);
    } catch (error) {
      throw Object.assign(new Error(`Could not save config: ${error && error.message ? error.message : String(error)}`), { code: CODES.error });
    }
    return sanitize(merged);
  }

  /* -- guard + public API -------------------------------------------------- */

  function guard(name, fallbackCode, fn) {
    return function guarded(...args) {
      try {
        const value = fn.apply(null, args);
        if (value && typeof value.then === 'function') {
          return Promise.resolve(value).catch((error) => contextualFail(name, error, fallbackCode));
        }
        return value;
      } catch (error) {
        return contextualFail(name, error, fallbackCode);
      }
    };
  }

  /* -- v2 capabilities: vector, journal quality, history, export, adaptive rate */

  function v2Service(key, modulePath, factoryName) {
    return optionalService(`v2:${key}`, modulePath, [factoryName]);
  }

  function vectorImpl() { return v2Service('vector', './vector', 'createVectorStore'); }
  function journalQualityImpl() { return v2Service('journalQuality', './journal-quality', 'createJournalQuality'); }
  function historyImpl() { return v2Service('history', './history', 'createHistory'); }
  function exporterImpl() { return v2Service('export', './export', 'createExporter'); }
  function adaptiveLimiterImpl() { return v2Service('adaptiveLimiter', './ratelimit/adaptive', 'createAdaptiveLimiter'); }

  // Benchmarking is stateful (suites persist), so the service holds one
  // instance for its lifetime instead of rebuilding it per call.
  let benchmark = null;
  function benchmarkImpl() {
    if (benchmark) return benchmark;
    // The evals module is stateful, so it is built here with the live engine and
    // strategy registries rather than through optionalService (which would
    // instantiate it with no registries and no way to resolve either).
    const mod = tryRequire('./evals', 'evals');
    const factory = mod && typeof mod.createEvals === 'function' ? mod.createEvals : null;
    if (!factory) return null;
    try {
      benchmark = factory({
        store,
        engines: engineRegistry(),
        strategies: strategyRegistry(),
        log: safeLog
      });
    } catch (error) {
      safeLog(`ldr.service: benchmarking unavailable (${error && error.message ? error.message : 'not found'})`);
      benchmark = null;
    }
    return benchmark;
  }

  const v2Api = {
    vectorUpsert: guard('vectorUpsert', CODES.unavailable, async (params) => {
      const p = isPlainObject(params) ? params : {};
      const store = vectorImpl();
      if (!store || typeof store.upsert !== 'function') throw unavailable('Vector store');
      return store.upsert(String(p.collection || 'default'), listFrom(p.docs));
    }),
    vectorQuery: guard('vectorQuery', CODES.unavailable, async (params) => {
      const p = isPlainObject(params) ? params : {};
      const store = vectorImpl();
      if (!store || typeof store.query !== 'function') throw unavailable('Vector store');
      return store.query(String(p.collection || 'default'), contracts.normalizeQuery(p.query), Number(p.topK) || 5);
    }),
    vectorStats: guard('vectorStats', CODES.unavailable, () => {
      const store = vectorImpl();
      return store && typeof store.stats === 'function' ? store.stats() : { collections: [] };
    }),
    journalScore: guard('journalScore', CODES.unavailable, (params) => {
      const svc = journalQualityImpl();
      if (!svc || typeof svc.score !== 'function') throw unavailable('Journal quality');
      return svc.score(isPlainObject(params) ? params : {});
    }),
    journalSources: guard('journalSources', CODES.unavailable, () => {
      const svc = journalQualityImpl();
      return svc && typeof svc.sources === 'function' ? svc.sources() : [];
    }),
    journalDashboard: guard('journalDashboard', CODES.unavailable, () => {
      const svc = journalQualityImpl();
      return svc && typeof svc.dashboard === 'function' ? svc.dashboard() : {};
    }),
    historyList: guard('historyList', CODES.unavailable, () => {
      const h = historyImpl();
      return h && typeof h.list === 'function' ? h.list() : [];
    }),
    historySearch: guard('historySearch', CODES.unavailable, (params) => {
      const h = historyImpl();
      if (!h || typeof h.search !== 'function') throw unavailable('Research history');
      const p = isPlainObject(params) ? params : {};
      return h.search(String(p.query || ''), p);
    }),
    historyStats: guard('historyStats', CODES.unavailable, () => {
      const h = historyImpl();
      return h && typeof h.stats === 'function' ? h.stats() : {};
    }),
    exportMarkdown: guard('exportMarkdown', CODES.unavailable, async (params) => {
      const e = exporterImpl();
      if (!e || typeof e.markdown !== 'function') throw unavailable('Exporter');
      const id = (params && params.id) || (typeof params === 'string' ? params : '');
      if (!id) throw Object.assign(new Error('A run id is required.'), { code: CODES.invalid });
      return e.markdown(String(id));
    }),
    exportPdf: guard('exportPdf', CODES.unavailable, async (params) => {
      const e = exporterImpl();
      if (!e || typeof e.pdf !== 'function') throw unavailable('PDF exporter');
      const id = (params && params.id) || (typeof params === 'string' ? params : '');
      if (!id) throw Object.assign(new Error('A run id is required.'), { code: CODES.invalid });
      return e.pdf(String(id));
    }),
    exportSave: guard('exportSave', CODES.unavailable, async (params) => {
      const e = exporterImpl();
      if (!e || typeof e.save !== 'function') throw unavailable('Exporter');
      const p = isPlainObject(params) ? params : { id: params };
      const id = p.id != null ? p.id : p.runId;
      if (id == null || id === '') {
        throw Object.assign(new Error('A run id is required.'), { code: CODES.invalid });
      }
      const format = String(p.format == null ? 'markdown' : p.format).toLowerCase();
      if (p.format != null && !['markdown', 'md', 'pdf'].includes(format)) {
        throw Object.assign(new Error(`Unsupported export format: ${format}`), { code: CODES.invalid });
      }
      // Directory choice is main-owned: the renderer names a format, never a path.
      const target = p.dir ? String(p.dir) : opts.exportDir;
      return e.save(String(id), format, target);
    }),
    rateLimitStats: guard('rateLimitStats', CODES.unavailable, () => {
      const l = adaptiveLimiterImpl();
      return l && typeof l.stats === 'function' ? l.stats() : {};
    }),

    /* -- benchmarking: test and compare one configuration against another --- */

    evalsRun: guard('evalsRun', CODES.unavailable, async (params) => {
      const e = benchmarkImpl();
      if (!e || typeof e.runSuite !== 'function') throw unavailable('Benchmarking');
      return e.runSuite(isPlainObject(params) ? params : {});
    }),
    evalsList: guard('evalsList', CODES.unavailable, () => {
      const e = benchmarkImpl();
      if (!e || typeof e.listSuites !== 'function') throw unavailable('Benchmarking');
      return e.listSuites();
    }),
    evalsGet: guard('evalsGet', CODES.unavailable, (id) => {
      const e = benchmarkImpl();
      if (!e || typeof e.getSuite !== 'function') throw unavailable('Benchmarking');
      const key = typeof id === 'string' ? id : (id && (id.id || id.suiteId));
      if (!key) throw Object.assign(new Error('A suite id is required.'), { code: CODES.invalid });
      return e.getSuite(String(key));
    }),
    evalsCompare: guard('evalsCompare', CODES.unavailable, (params) => {
      const e = benchmarkImpl();
      if (!e || typeof e.compare !== 'function') throw unavailable('Benchmarking');
      const p = isPlainObject(params) ? params : {};
      if (!p.a || !p.b) throw Object.assign(new Error('Two suite ids are required.'), { code: CODES.invalid });
      return e.compare({ a: String(p.a), b: String(p.b) });
    })
  };

  const api = Object.assign({
    status: guard('status', CODES.error, statusImpl),
    health: guard('health', CODES.error, healthImpl),

    listEngines: guard('listEngines', CODES.unavailable, listEnginesImpl),
    search: guard('search', CODES.error, searchImpl),
    listStrategies: guard('listStrategies', CODES.unavailable, listStrategiesImpl),
    run: guard('run', CODES.error, runImpl),
    cancelRun: guard('cancelRun', CODES.unavailable, cancelRunImpl),
    listRuns: guard('listRuns', CODES.unavailable, listRunsImpl),
    getRun: guard('getRun', CODES.notFound, getRunImpl),

    chatStart: guard('chatStart', CODES.unavailable, chatStartImpl),
    chatSend: guard('chatSend', CODES.unavailable, chatSendImpl),
    chatList: guard('chatList', CODES.unavailable, chatListImpl),
    chatGet: guard('chatGet', CODES.notFound, chatGetImpl),
    chatCancel: guard('chatCancel', CODES.unavailable, chatCancelImpl),

    subscriptionsCreate: guard('subscriptionsCreate', CODES.unavailable, subscriptionsCreateImpl),
    subscriptionsList: guard('subscriptionsList', CODES.unavailable, subscriptionsListImpl),
    subscriptionsUpdate: guard('subscriptionsUpdate', CODES.unavailable, subscriptionsUpdateImpl),
    subscriptionsRemove: guard('subscriptionsRemove', CODES.unavailable, subscriptionsRemoveImpl),
    subscriptionsRun: guard('subscriptionsRun', CODES.unavailable, subscriptionsRunImpl),
    listDigests: guard('listDigests', CODES.unavailable, listDigestsImpl),

    analytics: guard('analytics', CODES.error, analyticsImpl),

    egressGet: guard('egressGet', CODES.error, egressGetImpl),
    egressSet: guard('egressSet', CODES.invalid, egressSetImpl),
    configGet: guard('configGet', CODES.error, configGetImpl),
    configSet: guard('configSet', CODES.invalid, configSetImpl),

    listProviders: guard('listProviders', CODES.unavailable, listProvidersImpl),

    apiStart: guard('apiStart', CODES.unavailable, () => serverStart('api')),
    apiStop: guard('apiStop', CODES.unavailable, () => serverStop('api')),
    apiStatus: guard('apiStatus', CODES.error, () => serverStatus('api')),
    mcpStart: guard('mcpStart', CODES.unavailable, () => serverStart('mcp')),
    mcpStop: guard('mcpStop', CODES.unavailable, () => serverStop('mcp')),
    mcpStatus: guard('mcpStatus', CODES.error, () => serverStatus('mcp')),

    dispose: guard('dispose', CODES.error, async () => {
      const stopped = { api: false, mcp: false, runner: false, http: false };
      for (const kind of ['api', 'mcp']) {
        const service = kind === 'api' ? apiServer() : mcpServer();
        if (!service) continue;
        try {
          const result = await callFirstAsync(service, ['stop', 'close', 'shutdown'], []);
          stopped[kind] = result !== NOT_FOUND;
        } catch (error) {
          safeLog(`ldr.service: stopping ${kind} failed (${error && error.message ? error.message : error})`);
        }
      }
      if (runner) {
        try {
          await runner.dispose();
          stopped.runner = true;
        } catch (error) {
          safeLog(`ldr.service: runner.dispose failed (${error && error.message ? error.message : error})`);
        }
      }
      if (httpClient && typeof httpClient.close === 'function') {
        try {
          httpClient.close();
          stopped.http = true;
        } catch (error) {
          safeLog(`ldr.service: http.close failed (${error && error.message ? error.message : error})`);
        }
      }
      return stopped;
    })
  }, v2Api);

  function apiServer() { return optional.get('apiServer') || null; }
  function mcpServer() { return optional.get('mcpServer') || null; }

  return api;
}

module.exports = { createLdrService };
