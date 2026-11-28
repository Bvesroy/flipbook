/**
 * main/agent/gateway.js
 *
 * The Universal Agent Gateway.
 *
 * Everything an agent can reach goes through this object, whichever door it came
 * in by:
 *
 *   MCP (stdio / Streamable HTTP) ─┐
 *   REST (/v1/*)                  ─┼─►  tool registry  ─►  Flipbook services
 *   CLI (flipbook …)              ─┤        │
 *   SDK (FlipbookClient)          ─┘        ├─► operation engine (transactions,
 *                                           │   previews, idempotency, undo)
 *                                           ├─► task engine (long work)
 *                                           ├─► event bus (subscriptions)
 *                                           ├─► session manager (workspaces)
 *                                           ├─► query engine (search)
 *                                           └─► filesystem service (scoped I/O)
 *
 * There is exactly one implementation of each operation. The registry is built
 * once without a transport, so `invoke('move_book', …)` from the CLI and a
 * `tools/call` over MCP run the same handler under the same permission checks,
 * the same confirmation gate and the same audit record.
 *
 * The gateway is also what turns a capability interaction into a *state* an
 * agent can inspect: `/v1/health` answers with permission mode, tool counts,
 * task counts, event position and index coverage, so an agent can tell whether
 * it is allowed to do the thing it is about to try.
 */

'use strict';

const path = require('node:path');
const fs = require('node:fs');

const { createEventBus } = require('./event-bus');
const { createTaskEngine } = require('./task-engine');
const { createSessionManager } = require('./sessions');
const { createOperationEngine } = require('./operation-engine');
const { createQueryEngine } = require('./query-engine');
const { createFilesystemService } = require('./fs-service');
const { createLibraryIndexer } = require('./indexer');
const { agentDir } = require('./host');

const { createToolRegistry } = require('../mcp/tool-kit');
const { jsonSafe } = require('../mcp/envelope');
const { normalizeError } = require('../mcp/errors');

/**
 * @param {object} options
 * @param {object} options.services     application services (store required)
 * @param {string} options.userData
 * @param {object} options.config       MCP config (permissions live here)
 * @param {object} options.permissions  path + capability policy
 * @param {object} options.oplog        operation log
 * @param {object} options.context      shared tool context
 */
function createAgentGateway({ services, userData, config, permissions, oplog, context, log = () => {}, events: injectedEvents = null, registerTools = null } = {}) {
  if (!services || !services.store) throw new Error('createAgentGateway needs the application services');
  if (!config || !permissions || !oplog) throw new Error('createAgentGateway needs config, permissions and the operation log');

  const dir = agentDir(userData);
  fs.mkdirSync(dir, { recursive: true });

  const events =
    injectedEvents ||
    createEventBus({
      dir,
      maxHistory: Number(config.get().log.maxHistory) || 5000,
      log
    });

  const mode = () => config.get().permissions.mode;

  const sessions = createSessionManager({ dir, mode, events, log });

  const tasks = createTaskEngine({
    events,
    dir,
    concurrency: Number(config.get().tasks && config.get().tasks.concurrency) || 4,
    keep: 500,
    log
  });

  const operations = createOperationEngine({
    store: services.store,
    oplog,
    events,
    sessions,
    log,
    maxBatch: Number(config.get().limits.maxBatch) || 500
  });

  const indexer = createLibraryIndexer({ services, events, log });

  const query = createQueryEngine({ services, events, log });

  const files = createFilesystemService({
    services,
    permissions,
    events,
    indexer,
    log,
    maxTextBytes: Number(config.get().limits.maxTextBytes) || 262144
  });

  // The registry REST, CLI and the SDK call. `server: null` means nothing is
  // announced to an MCP client — the handlers are identical either way.
  const registry = createToolRegistry({ server: null, context });

  // Tools read their engines from the context, so both this registry and the
  // per-request MCP registry see the same objects. `context.registry` is set
  // here as well as in buildServer, because system status reports the catalog
  // size from it and the gateway is the only registry a headless caller has.
  context.agent = { events, tasks, sessions, operations, query, files, indexer, registry: () => registry, config };
  context.registry = registry;
  context.events = events;

  if (typeof registerTools !== 'function') {
    throw new Error('createAgentGateway needs registerTools(registry, context)');
  }
  registerTools(registry, context);

  function listTools() {
    return registry.tools().map((entry) => ({
      name: entry.name,
      title: entry.title,
      description: entry.description,
      capability: entry.capability,
      destructive: Boolean(entry.destructive),
      annotations: entry.annotations,
      inputSchema: schemaOf(entry.inputSchema)
    }));
  }

  function listResources() {
    return registry.resources().map((entry) => ({
      name: entry.name,
      uri: entry.uri,
      title: entry.title,
      description: entry.description,
      mimeType: entry.mimeType,
      capability: entry.capability
    }));
  }

  /** Invoke one operation. Returns the MCP-shaped result, transport-neutral. */
  async function invoke(name, args = {}, { sessionId = null, clientName = 'gateway', clientVersion = null } = {}) {
    const session = sessionId || args.session_id || args.sessionId || null;
    if (session) {
      const admission = sessions.admit(session);
      if (!admission.ok) {
        return {
          ok: false,
          error: {
            code: admission.reason === 'rate-limited' ? 'LIMIT_EXCEEDED' : 'PERMISSION_DENIED',
            message:
              admission.reason === 'rate-limited'
                ? `Session ${session} exceeded its rate limit of ${admission.limit} operations per minute.`
                : `Session ${session} cannot be used: ${admission.reason}.`,
            details: admission,
            hint: admission.reason === 'rate-limited' ? 'Wait a minute, or raise the session limit with update_session.' : null
          },
          meta: { tool: name, durationMs: 0, operationId: null }
        };
      }
      sessions.touch(session);
    }
    const result = await registry.invoke(name, { ...args, ...(session ? { session_id: session } : {}) }, { sessionId: session, clientName, clientVersion }).catch((err) => {
      // A thrown error is still an answer: normalize it to the same envelope a
      // tool-level failure produces, so REST, CLI and MCP all branch on `code`.
      const normalized = normalizeError(err, { tool: name });
      return { isError: true, structuredContent: { ok: false, error: normalized.toJSON(), meta: { tool: name, durationMs: 0, operationId: null } } };
    });
    return unpack(result);
  }

  /** Run a batch through the same path. */
  // Tools that fan out (run_batch) go back through the gateway envelope rather
  // than calling a sibling handler directly, so a step gets the same permission
  // check, operation record and error shape as a top-level call.
  context.agent.invoke = invoke;

  async function invokeBatch(steps, options = {}) {
    return operations.batch({
      steps,
      sessionId: options.sessionId || null,
      client: { name: options.clientName || 'gateway' },
      stopOnError: options.stopOnError !== false,
      atomic: options.atomic !== false,
      invoke: async (operation, args, extra) => invoke(operation, args, { sessionId: extra.sessionId, clientName: extra.client && extra.client.name })
    });
  }

  function readResource(name) {
    return registry.readResource(name);
  }

  /** Everything a client needs to decide what it may do next. */
  function status() {
    const current = config.get();
    const store = services.store;
    let library = null;
    try {
      const totals = store.totals ? store.totals() : null;
      library = { books: Number(totals && totals.books) || 0, pages: Number(totals && totals.pages) || 0, bytes: Number(totals && totals.bytes) || 0 };
    } catch (_) {
      library = null;
    }
    return {
      service: 'flipbook-agent-gateway',
      version: GATEWAY_VERSION,
      userData,
      mode: services.mode || 'app',
      permissions: { mode: current.permissions.mode, granted: [...permissions.granted()].sort() },
      tools: listTools().length,
      resources: listResources().length,
      library,
      operations: oplog.summary(),
      tasks: tasks.stats(),
      events: events.stats(),
      sessions: sessions.stats(),
      index: indexer.coverage(),
      services: {
        store: Boolean(services.store),
        courses: Boolean(services.learn),
        journals: Boolean(services.journal),
        settings: Boolean(services.settings),
        discovery: Boolean(services.discovery || services.arxiv || services.annas),
        text: Boolean(services.text)
      },
      limits: current.limits
    };
  }

  function close() {
    try {
      events.close();
    } catch (_) {}
  }

  return {
    events,
    tasks,
    sessions,
    operations,
    query,
    files,
    indexer,
    registry: () => registry,
    invoke,
    invokeBatch,
    readResource,
    listTools,
    listResources,
    status,
    close,
    dir
  };
}

const GATEWAY_VERSION = '1.0.0';

/**
 * The MCP envelope wraps the payload twice (text + structuredContent). REST and
 * the CLI want the payload itself, so this flattens it once and keeps the meta.
 */
function unpack(result) {
  if (!result) return { ok: false, error: { code: 'INTERNAL', message: 'The operation returned nothing.' }, meta: {} };
  const payload = result.structuredContent || (result.content && result.content[0] ? safeParse(result.content[0].text) : null);
  if (!payload) {
    return { ok: !result.isError, data: null, meta: {}, isError: Boolean(result.isError) };
  }
  if (payload.ok) return { ok: true, data: jsonSafe(payload.data), meta: payload.meta || {} };
  return { ok: false, error: payload.error || { code: 'INTERNAL', message: 'The operation failed.' }, meta: payload.meta || {} };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

/**
 * Render a zod raw shape as JSON Schema for the tool catalog and OpenAPI.
 * Uses the zod instance's own conversion when it is available, so the published
 * schema cannot drift from the schema the server validates against.
 */
function schemaOf(shape) {
  if (!shape || typeof shape !== 'object' || !Object.keys(shape).length) {
    return { type: 'object', properties: {}, additionalProperties: false };
  }
  try {
    const { z } = require('zod');
    const object = z.object(shape);
    const json = typeof object.toJSONSchema === 'function' ? object.toJSONSchema() : null;
    if (json) return stripMeta(json);
  } catch (_) {
    /* fall through to the hand-rolled projection */
  }
  const properties = {};
  const required = [];
  for (const [key, value] of Object.entries(shape)) {
    properties[key] = describeZod(value);
    if (value && value._def && value._def.typeName !== 'ZodOptional' && value.isOptional && !value.isOptional()) required.push(key);
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

function stripMeta(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(stripMeta);
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema' || key === 'additionalProperties') continue;
    out[key] = stripMeta(value);
  }
  return out;
}

/** Last-resort description of a zod type when no converter is available. */
function describeZod(value) {
  const def = value && value._def ? value._def : null;
  const type = def ? def.typeName : null;
  switch (type) {
    case 'ZodString':
      return { type: 'string' };
    case 'ZodNumber':
      return { type: 'number' };
    case 'ZodBoolean':
      return { type: 'boolean' };
    case 'ZodEnum':
      return { type: 'string', enum: def.values || [] };
    case 'ZodArray':
      return { type: 'array', items: describeZod(def.type) };
    case 'ZodOptional':
    case 'ZodNullable':
      return describeZod(def.innerType);
    case 'ZodDefault':
      return describeZod(def.innerType);
    case 'ZodObject': {
      const properties = {};
      for (const [key, entry] of Object.entries(def.shape() || {})) properties[key] = describeZod(entry);
      return { type: 'object', properties };
    }
    case 'ZodRecord':
      return { type: 'object', additionalProperties: true };
    default:
      return { description: def && def.description ? String(def.description) : undefined };
  }
}

module.exports = { createAgentGateway, GATEWAY_VERSION, unpack, schemaOf };
