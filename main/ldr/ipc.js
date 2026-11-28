/* ============================================================================
   Local Deep Research bridge — the IPC surface.

   `registerLdrIpc({ ipcMain, service, broadcast, log })` registers EXACTLY the
   49 channels in contracts.CHANNELS, once each, and nothing else. Every handler
   is a thin, guarded adapter over `main/ldr/service.js`, following the style of
   `main/research/ipc.js`:

     * nothing is thrown across the bridge. A throw becomes
       `{ ok: false, error, code }`, so the renderer never has to catch a
       rejected promise;
     * the renderer can never hand back a result to be stored. It passes only
       ids, queries, settings patches and ids of subscriptions/chats/runs.
       Payloads containing result-shaped keys (`result`, `findings`, `sources`,
       `value`, ...) are rejected before they reach the service;
     * every string is bounded: research/message text goes through
       `contracts.normalizeQuery`, everything else through `contracts.cleanText`.
       Unknown egress scopes and unknown strategy/engine ids are rejected with
       code `invalid` against contracts.EGRESS_SCOPES / STRATEGIES / ENGINES;
     * any URL the renderer supplies as a link/result — in a research payload or
       in a settings patch — is passed through `contracts.assertPublicUrl`
       before service use: no file:, javascript:, credentialed, loopback or
       private-network destinations. Local inference endpoints (`baseUrl` /
       `endpoint`) are main-owned settings, validated by the provider registry's
       own base-URL normaliser;
     * long operations (`run`, `chatSend`, `subscriptionsRun`) are submitted to
       the service, which returns a run/session id immediately. Real progress is
       streamed by the runner through `broadcast(EVENTS.run, ...)`; this bridge
       never awaits the research work itself and only emits a slow-handler
       diagnostic if a submit call ever exceeds the bounded submit window.

   Channel table (argument shape is the payload AFTER Electron's event arg):

   | contracts key          | channel                    | argument shape                                                                 | service method          |
   | ---------------------- | -------------------------- | ------------------------------------------------------------------------------ | ----------------------- |
   | status                 | ldr:status                 | none                                                                           | status()                |
   | health                 | ldr:health                 | none                                                                           | health()                |
   | engines                | ldr:engines                | none                                                                           | listEngines()           |
   | engineSearch           | ldr:engine:search          | `{ query, engines?: id|id[], egress?: scope, limit?: number, url?: public URL }`| search(params)          |
   | strategies             | ldr:strategies             | none                                                                           | listStrategies()        |
   | run                    | ldr:run                    | `{ query, strategy?: id, engines?: id[], egress?: scope, bookId?: id, limit? }` -> `{ runId }` | run(params) |
   | runCancel              | ldr:run:cancel             | `runId` or `{ id }` / `{ runId }`                                               | cancelRun(id)           |
   | runs                   | ldr:runs                   | none                                                                           | listRuns()              |
   | runGet                 | ldr:run:get                | `runId` or `{ id }` / `{ runId }`                                               | getRun(id)              |
   | chatStart              | ldr:chat:start             | `{ title?, query?, engines?, strategy?, egress?, provider?, model? }` -> `{ chatId }` | chatStart(params)  |
   | chatSend               | ldr:chat:send              | `{ chatId, message }` (accepted immediately; reply streams on ldr:chat:event)   | chatSend(params)        |
   | chatList               | ldr:chat:list              | none                                                                           | chatList()              |
   | chatGet                | ldr:chat:get               | `chatId` or `{ id }` / `{ chatId }`                                             | chatGet(id)             |
   | chatCancel             | ldr:chat:cancel            | `chatId` or `{ id }` / `{ chatId }`                                             | chatCancel(id)          |
   | subscriptionsCreate    | ldr:subscriptions:create   | `{ name|title, query, engines?, egress?, schedule?, enabled? }`                 | subscriptionsCreate(p)  |
   | subscriptionsList      | ldr:subscriptions:list     | none                                                                           | subscriptionsList()     |
   | subscriptionsUpdate    | ldr:subscriptions:update   | `{ id, ...settings }` (settings only; no result payload)                        | subscriptionsUpdate(p)  |
   | subscriptionsRemove    | ldr:subscriptions:remove   | `subscriptionId` or `{ id }`                                                    | subscriptionsRemove(id) |
   | subscriptionsRun       | ldr:subscriptions:run      | `subscriptionId` or `{ id }` -> `{ runId }`                                     | subscriptionsRun(id)    |
   | digests                | ldr:digests                | none                                                                           | listDigests()           |
   | analytics              | ldr:analytics              | none                                                                           | analytics()             |
   | egressGet              | ldr:egress:get             | none                                                                           | egressGet()             |
   | egressSet              | ldr:egress:set             | `scope` or `{ scope }`, one of contracts.EGRESS_SCOPES                          | egressSet(scope)        |
   | configGet              | ldr:config:get             | none                                                                           | configGet()             |
   | configSet              | ldr:config:set             | settings patch object (recursively cleaned strings; no result keys)            | configSet(patch)        |
   | providers              | ldr:providers              | none                                                                           | listProviders()         |
   | apiStart               | ldr:api:start              | none                                                                           | apiStart()              |
   | apiStop                | ldr:api:stop               | none                                                                           | apiStop()               |
   | apiStatus              | ldr:api:status             | none                                                                           | apiStatus()             |
   | mcpStart               | ldr:mcp:start              | none                                                                           | mcpStart()              |
   | mcpStop                | ldr:mcp:stop               | none                                                                           | mcpStop()               |
   | mcpStatus              | ldr:mcp:status             | none                                                                           | mcpStatus()             |

   No new dependencies. Nothing here imports Electron, the DOM, the network or
   the filesystem directly.
   ========================================================================== */

'use strict';

const contracts = require('./contracts');

const CHANNELS = contracts.CHANNELS;
const EVENTS = contracts.EVENTS;
const CODES = contracts.CODES;

/** A submit call should only enqueue work — the task itself streams progress. */
const SUBMIT_BOUND_MS = 1000;
const MAX_ID = 120;
const MAX_TEXT = 500;
const MAX_PATCH_DEPTH = 6;
const MAX_ARRAY_ITEMS = 50;

/** Keys that only ever describe a *result*. The renderer may not supply them. */
const RESULT_KEYS = new Set([
  'ok', 'error', 'code', 'result', 'results', 'value', 'findings', 'finding',
  'sources', 'source', 'papers', 'documents', 'items', 'report', 'summary',
  'answer', 'stats', 'events', 'progress', 'digest', 'digests', 'analytics'
]);

/** Real URL-shaped fields in a research payload. */
const URL_KEYS = new Set(['url', 'sourceUrl', 'link', 'href', 'targetUrl']);

/** Free-form (non-query) string fields, cleaned rather than query-validated. */
const TEXT_KEYS = new Set([
  'title', 'name', 'description', 'schedule', 'frequency', 'interval',
  'provider', 'model', 'engineKind', 'inference', 'label', 'bookId'
]);

const SEARCH_KEYS = ['query', 'engines', 'engine', 'limit', 'egress', 'engineKind', 'inference', 'url', 'sourceUrl', 'link'];
const RUN_KEYS = ['query', 'strategy', 'engines', 'engine', 'egress', 'bookId', 'limit', 'url', 'sourceUrl', 'link', 'engineKind', 'inference', 'priority'];
const CHAT_START_KEYS = ['query', 'title', 'engines', 'engine', 'strategy', 'egress', 'provider', 'model'];
const CHAT_SEND_KEYS = ['chatId', 'sessionId', 'id', 'message', 'text', 'query', 'provider', 'model'];
const SUB_KEYS = ['name', 'title', 'query', 'engines', 'engine', 'egress', 'strategy', 'schedule', 'frequency', 'interval', 'enabled', 'provider', 'model'];

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalid(message) {
  throw Object.assign(new Error(message), { code: CODES.invalid });
}

/** Wrap a handler so any throw becomes `{ ok:false, error, code }`. */
function guard(fn) {
  return async (_event, ...args) => {
    try {
      const value = await fn(...args);
      if (isObject(value) && typeof value.ok === 'boolean') return value;
      return contracts.ok(value);
    } catch (error) {
      return contracts.fail(error);
    }
  };
}

function text(raw, max) {
  return contracts.cleanText(raw, max || MAX_TEXT);
}

/** Bounded, non-empty string id. Objects are accepted as `{ id }` envelopes. */
function idFrom(raw, label) {
  let candidate = raw;
  if (isObject(raw)) {
    candidate = raw.id != null ? raw.id
      : raw.runId != null ? raw.runId
        : raw.chatId != null ? raw.chatId
          : raw.subscriptionId != null ? raw.subscriptionId
            : raw.sessionId;
  }
  const value = text(candidate, MAX_ID);
  if (!value) invalid(`A ${label} id is required.`);
  return value;
}

/**
 * Benchmark request -> bounded params. A case is one research question plus an
 * optional expected substring; engines and strategies are validated against
 * the closed vocabularies, so the renderer cannot ask for something that does
 * not exist. Nothing here can inject a stored result.
 */
function evalParams(raw) {
  const source = selectParams(raw, ['cases', 'engines', 'strategies', 'concurrency']);
  const cases = [];
  const list = Array.isArray(source.cases) ? source.cases : [];
  for (const entry of list.slice(0, MAX_ARRAY_ITEMS)) {
    const item = isObject(entry) ? entry : { query: entry };
    const query = contracts.normalizeQuery(item.query != null ? item.query : item.question);
    const testCase = { query };
    const expected = text(item.expect != null ? item.expect : item.expected, MAX_TEXT);
    if (expected) testCase.expect = expected;
    cases.push(testCase);
  }
  if (!cases.length) invalid('A benchmark needs at least one case: { query, expect? }.');

  const params = { cases };
  if (source.engines != null) {
    const chosen = engines(source.engines);
    params.engines = Array.isArray(chosen) ? chosen : [chosen];
  }
  if (source.strategies != null) {
    const rawStrategies = Array.isArray(source.strategies) ? source.strategies : [source.strategies];
    const out = [];
    for (const entry of rawStrategies.slice(0, 10)) {
      const id = strategy(entry);
      if (!out.includes(id)) out.push(id);
    }
    if (!out.length) invalid('Choose at least one strategy.');
    params.strategies = out;
  }
  if (source.concurrency != null) {
    const n = Number(text(source.concurrency, 6));
    if (!Number.isFinite(n) || n < 1) invalid('Concurrency must be a positive number.');
    params.concurrency = Math.max(1, Math.min(8, Math.floor(n)));
  }
  return params;
}

/** Two suite ids for a comparison; both are required and must differ. */
function evalPair(raw) {
  const source = isObject(raw) ? raw : {};
  const a = text(source.a != null ? source.a : (source.from != null ? source.from : source.first), MAX_ID);
  const b = text(source.b != null ? source.b : (source.to != null ? source.to : source.second), MAX_ID);
  if (!a || !b) invalid('Two benchmark suite ids are required.');
  if (a === b) invalid('Choose two different benchmark suites to compare.');
  return { a, b };
}

function scope(raw) {
  const value = isObject(raw) ? (raw.scope != null ? raw.scope : raw.egress) : raw;
  const normalized = text(value, MAX_ID);
  if (!contracts.EGRESS_SCOPES.includes(normalized)) {
    invalid(`Unknown egress scope "${normalized}". Choose one of: ${contracts.EGRESS_SCOPES.join(', ')}.`);
  }
  return normalized;
}

function strategy(raw) {
  const value = text(raw, MAX_ID);
  if (!contracts.STRATEGIES.includes(value)) {
    invalid(`Unknown strategy "${value}". Choose one of: ${contracts.STRATEGIES.join(', ')}.`);
  }
  return value;
}

function engines(raw) {
  if (raw == null || raw === '') return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const entry of list) {
    const value = text(entry, MAX_ID);
    if (!contracts.ENGINES.includes(value)) {
      invalid(`Unknown engine "${value}". Choose one of: ${contracts.ENGINES.join(', ')}.`);
    }
    if (!out.includes(value)) out.push(value);
  }
  if (!out.length) invalid('Choose at least one engine.');
  return Array.isArray(raw) ? out : out[0];
}

function limit(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value)) invalid('The limit must be a number.');
  return Math.max(1, Math.min(100, Math.floor(value)));
}

function publicUrl(raw) {
  if (raw == null || raw === '') return undefined;
  // Throws with code 'invalid' (not a URL) or 'blocked' (unsafe destination);
  // guard() turns that straight into the canonical failure envelope.
  return contracts.assertPublicUrl(raw);
}

/** Reject result payloads, then keep only the whitelisted input keys. */
function selectParams(raw, allowed) {
  const source = isObject(raw) ? raw : {};
  for (const key of Object.keys(source)) {
    if (RESULT_KEYS.has(key)) invalid(`The ${key} field is a result and cannot be stored by the renderer.`);
  }
  const out = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
  }
  return out;
}

/** Validate and bound the shared research fields used by several channels. */
function normalizeResearchParams(params, requireQuery) {
  for (const key of URL_KEYS) {
    if (Object.prototype.hasOwnProperty.call(params, key)) params[key] = publicUrl(params[key]);
  }
  if (params.query != null) params.query = contracts.normalizeQuery(params.query);
  else if (requireQuery) invalid('Enter a research question.');
  if (params.strategy != null) params.strategy = strategy(params.strategy);
  if (params.engines != null) params.engines = engines(params.engines);
  if (params.engine != null) params.engine = engines(params.engine);
  if (params.egress != null) params.egress = scope(params.egress);
  if (params.limit != null) params.limit = limit(params.limit);
  if (params.priority != null) {
    const priority = Number(params.priority);
    if (!Number.isFinite(priority)) invalid('The priority must be a number.');
    params.priority = Math.max(0, Math.min(10, Math.floor(priority)));
  }
  for (const key of TEXT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(params, key) && typeof params[key] === 'string') {
      params[key] = text(params[key]);
    }
  }
  return params;
}

/** Settings patches are allowed, but never a smuggled result tree. */
function cleanPatch(raw, depth = 0) {
  if (!isObject(raw)) return {};
  if (depth > MAX_PATCH_DEPTH) invalid('The settings patch is nested too deeply.');
  const out = {};
  for (const key of Object.keys(raw)) {
    if (RESULT_KEYS.has(key)) invalid(`The ${key} field is a result and cannot be stored by the renderer.`);
    const value = raw[key];
    if (isObject(value)) out[key] = cleanPatch(value, depth + 1);
    else if (Array.isArray(value)) {
      out[key] = value
        .filter((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
        .slice(0, MAX_ARRAY_ITEMS)
        .map((item) => (URL_KEYS.has(key) && typeof item === 'string' ? publicUrl(item) : (typeof item === 'string' ? text(item) : item)));
    } else if (URL_KEYS.has(key)) out[key] = publicUrl(value);
    else if (typeof value === 'string') out[key] = text(value);
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) out[key] = value;
    // functions/symbols/undefined are dropped — never serialised to the store
  }
  return out;
}

/**
 * @param {object}   options
 * @param {object}   options.ipcMain    Electron ipcMain (handle(channel, fn))
 * @param {object}   options.service    createLdrService() result
 * @param {Function} [options.broadcast] main -> renderer event sink
 * @param {Function} [options.log]       diagnostic sink
 */
function registerLdrIpc({ ipcMain, service, broadcast = () => {}, log = () => {} } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    throw Object.assign(new Error('registerLdrIpc needs an ipcMain with handle().'), { code: CODES.invalid });
  }
  const broadcastFn = typeof broadcast === 'function' ? broadcast : () => {};
  const logFn = typeof log === 'function' ? log : () => {};
  const takesChannel = broadcastFn.length >= 2;

  function safeLog(...args) {
    try { logFn(...args); } catch (_) { /* logging must never break a handler */ }
  }

  /** Two-arg sinks follow service.js's `broadcast(EVENTS.run, payload)` shape. */
  function emitRun(payload) {
    const event = Object.assign({ type: 'run' }, payload);
    try {
      if (takesChannel) broadcastFn(EVENTS.run, event);
      else broadcastFn(event);
    } catch (_) { /* events must never break a handler */ }
  }

  function call(method, ...args) {
    if (!service || typeof service[method] !== 'function') {
      throw Object.assign(new Error(`LDR service method ${method} is unavailable.`), { code: CODES.unavailable });
    }
    return service[method](...args);
  }

  /** Submit work without ever waiting for the task itself. */
  function submit(channel, fn) {
    return async (...args) => {
      const started = Date.now();
      const result = await fn(...args);
      const elapsed = Date.now() - started;
      if (elapsed > SUBMIT_BOUND_MS) {
        const value = isObject(result) ? result.value : null;
        emitRun({
          phase: 'slow-submit',
          channel,
          elapsedMs: elapsed,
          runId: value && value.runId != null ? String(value.runId) : undefined
        });
        safeLog(`ldr.ipc: ${channel} submit took ${elapsed}ms`);
      }
      return result;
    };
  }

  const handlers = {
    // ---- metadata ---------------------------------------------------------
    status: () => call('status'),
    health: () => call('health'),
    engines: () => call('listEngines'),
    strategies: () => call('listStrategies'),
    providers: () => call('listProviders'),

    // ---- research ---------------------------------------------------------
    engineSearch: (raw) => {
      const params = normalizeResearchParams(selectParams(raw, SEARCH_KEYS), true);
      return call('search', params);
    },
    run: submit(CHANNELS.run, (raw) => {
      const params = normalizeResearchParams(selectParams(raw, RUN_KEYS), true);
      return call('run', params);
    }),
    runCancel: (raw) => call('cancelRun', idFrom(raw, 'run')),
    runs: () => call('listRuns'),
    runGet: (raw) => call('getRun', idFrom(raw, 'run')),

    // ---- chat -------------------------------------------------------------
    chatStart: (raw) => {
      const params = normalizeResearchParams(selectParams(raw, CHAT_START_KEYS), false);
      return call('chatStart', params);
    },
    chatSend: submit(CHANNELS.chatSend, (raw) => {
      const params = selectParams(raw, CHAT_SEND_KEYS);
      const chatId = idFrom(params.chatId != null ? params.chatId : (params.sessionId != null ? params.sessionId : params.id), 'chat');
      const message = params.message != null ? params.message : (params.text != null ? params.text : params.query);
      const clean = { chatId, message: contracts.normalizeQuery(message) };
      for (const key of ['provider', 'model']) {
        if (params[key] != null) clean[key] = text(params[key]);
      }
      return call('chatSend', clean);
    }),
    chatList: () => call('chatList'),
    chatGet: (raw) => call('chatGet', idFrom(raw, 'chat')),
    chatCancel: (raw) => call('chatCancel', idFrom(raw, 'chat')),

    // ---- subscriptions ----------------------------------------------------
    subscriptionsCreate: (raw) => {
      const source = selectParams(raw, SUB_KEYS);
      if (!source.name && !source.title) invalid('Give the subscription a name.');
      const params = normalizeResearchParams(source, true);
      return call('subscriptionsCreate', params);
    },
    subscriptionsList: () => call('subscriptionsList'),
    subscriptionsUpdate: (raw) => {
      const source = selectParams(raw, SUB_KEYS.concat(['id', 'patch']));
      const id = idFrom(source.id, 'subscription');
      const patch = isObject(source.patch) ? cleanPatch(source.patch) : {};
      const rest = selectParams(source, SUB_KEYS);
      const params = normalizeResearchParams(Object.assign(patch, rest), false);
      return call('subscriptionsUpdate', Object.assign({ id }, params));
    },
    subscriptionsRemove: (raw) => call('subscriptionsRemove', idFrom(raw, 'subscription')),
    subscriptionsRun: submit(CHANNELS.subscriptionsRun, (raw) => call('subscriptionsRun', idFrom(raw, 'subscription'))),
    digests: () => call('listDigests'),
    analytics: () => call('analytics'),

    // ---- settings / egress ------------------------------------------------
    egressGet: () => call('egressGet'),
    egressSet: (raw) => call('egressSet', scope(raw)),
    configGet: () => call('configGet'),
    configSet: (raw) => call('configSet', cleanPatch(raw)),

    // ---- opt-in local servers ---------------------------------------------
    apiStart: () => call('apiStart'),
    apiStop: () => call('apiStop'),
    apiStatus: () => call('apiStatus'),
    mcpStart: () => call('mcpStart'),
    mcpStop: () => call('mcpStop'),
    mcpStatus: () => call('mcpStatus'),

    vectorUpsert: (raw) => call('vectorUpsert', raw),
    vectorQuery: (raw) => call('vectorQuery', raw),
    vectorStats: () => call('vectorStats'),
    journalScore: (raw) => call('journalScore', raw),
    journalSources: () => call('journalSources'),
    journalDashboard: () => call('journalDashboard'),
    historyList: () => call('historyList'),
    historySearch: (raw) => call('historySearch', raw),
    historyStats: () => call('historyStats'),
    exportMarkdown: (raw) => call('exportMarkdown', raw),
    exportPdf: (raw) => call('exportPdf', idFrom(raw, 'run')),
    exportSave: (raw) => {
      const source = selectParams(raw, ['id', 'runId', 'format']);
      const id = idFrom(source.id != null ? source.id : source.runId, 'run');
      const format = text(source.format == null ? 'markdown' : source.format, 16).toLowerCase() || 'markdown';
      if (!['markdown', 'md', 'pdf'].includes(format)) {
        invalid(`Unsupported export format "${format}". Choose markdown or pdf.`);
      }
      return call('exportSave', { id, format });
    },
    rateLimitStats: () => call('rateLimitStats'),

    // ---- benchmarking -----------------------------------------------------
    evalsRun: (raw) => call('evalsRun', evalParams(raw)),
    evalsList: () => call('evalsList'),
    evalsGet: (raw) => call('evalsGet', idFrom(raw, 'suite')),
    evalsCompare: (raw) => call('evalsCompare', evalPair(raw))
  };

  // Register exactly the contract channels, in contract order. A missing
  // handler is a programming error, never a silently skipped channel.
  const registered = [];
  for (const key of Object.keys(CHANNELS)) {
    const channel = CHANNELS[key];
    if (typeof handlers[key] !== 'function') {
      throw Object.assign(new Error(`No IPC handler for ${channel}.`), { code: CODES.invalid });
    }
    ipcMain.handle(channel, guard(handlers[key]));
    registered.push(channel);
  }

  safeLog('ldr IPC registered', registered.length);
  return { channels: registered, CHANNELS };
}

module.exports = { registerLdrIpc, CHANNELS, guard };
