/**
 * main/mcp/tool-kit.js
 *
 * The single place a tool is wrapped: capability check, destructive-operation
 * confirmation, operation logging, rollback capture, error shaping.
 *
 * A tool module declares *what* it does; this file guarantees *how* it is
 * allowed to happen and that it is written down. Nothing reaches a Flipbook
 * service without passing through here.
 *
 * The registry is deliberately transport-neutral. The MCP server passes its
 * `McpServer` so each tool is announced on the wire; the REST API, the CLI and
 * the SDK build the same registry with `server: null` and call `invoke()`. A
 * call therefore has one implementation, whatever carried it: a CLI subcommand
 * and an MCP tool call run the identical handler under the identical checks.
 */

'use strict';

const { errResult, okResult, jsonSafe } = require('./envelope');
const { normalizeError, McpError, CODES } = require('./errors');
const { MODES } = require('./permissions');

/**
 * @param {object} options
 * @param {object|null} options.server   McpServer instance, or null for a
 *                                       registry used by REST / CLI / SDK
 * @param {object} options.context      shared tool context (see createContext)
 */
function createToolRegistry({ server, context }) {
  const registered = new Map();

  /**
   * @param {object} spec
   * @param {string} spec.name
   * @param {string} spec.title
   * @param {string} spec.description
   * @param {object} spec.inputSchema   zod raw shape
   * @param {string} spec.capability    from permissions.CAPABILITIES
   * @param {boolean} [spec.destructive]
   * @param {Function} spec.handler     async (args, ctx) => data
   */
  function tool(spec) {
    const { name, title, description, inputSchema, capability, destructive = false, handler } = spec;
    if (!name || typeof handler !== 'function') throw new Error('a tool needs a name and a handler');
    if (!capability) throw new Error(`tool ${name} must declare a capability`);
    if (registered.has(name)) throw new Error(`tool ${name} is already registered`);

    const wrapped = async (args, extra = {}) => {
      const call = {
        name,
        args: args && typeof args === 'object' ? args : {},
        capability,
        destructive,
        // Filled by the request: MCP gives every call a session id, and the
        // server knows the client that initialised it.
        client: clientOf(server, extra)
      };
      const argsForDigest = stripConfirmToken(call.args);
      const captured = [];
      const agent = context.agent || null;
      const sessionId = call.args.session_id || call.args.sessionId || (extra && extra.sessionId) || null;
      const scoped = {
        ...context,
        call,
        sessionId,
        session: agent && agent.sessions && sessionId ? agent.sessions.get(sessionId) : null,
        // MCP progress: a tool that knows its own percentage can report it, and
        // a client that sent a progressToken receives notifications/progress.
        reportProgress: makeProgressReporter(server, extra),
        // Tools push their inverse here; the operation engine writes the list
        // into the audit record so undo_operation can replay it later.
        __captured: captured,
        capture: (rollback) => {
          if (rollback) captured.push(rollback);
          return rollback;
        }
      };

      try {
        context.permissions.require(capability, name);
        requireSessionCapability({ agent, sessionId, capability, name });
        context.permissions.requireConfirmation(name, argsForDigest, call.args.confirm_token);

        if (agent && agent.operations) {
          const outcome = await agent.operations.run({
            tool: name,
            capability,
            destructive,
            args: call.args,
            scoped,
            handler,
            client: call.client,
            sessionId,
            transactional: Boolean(spec.transactional),
            preview: typeof spec.preview === 'function' ? spec.preview : null
          });
          if (!outcome.ok) {
            return errResult(outputFailure(outcome.failure), {
              operationId: null,
              durationMs: 0,
              tool: name,
              capability
            });
          }
          return okResult(jsonSafe(outcome.value === undefined ? null : outcome.value), {
            ...outcome.meta,
            tool: name,
            capability,
            ...(outcome.dryRun ? { dryRun: true } : {})
          });
        }

        // No engine attached (a bare registry in a unit test): the original
        // path still applies every check, just without tasks or idempotency.
        const operation = context.oplog.begin({
          tool: name,
          capability,
          args: sanitizeArgs(argsForDigest),
          client: call.client
        });
        try {
          const value = await handler(call.args, scoped);
          const meta = operation.finish({
            ok: true,
            rollback: captured.length ? { kind: 'inverse', operations: captured } : null
          });
          return okResult(jsonSafe(value === undefined ? null : value), { ...meta, tool: name, capability });
        } catch (err) {
          const normalized = normalizeError(err, { tool: name });
          const meta = operation.finish({ ok: false, error: normalized });
          return errResult(normalized, { ...meta, tool: name, capability });
        }
      } catch (err) {
        const normalized = normalizeError(err, { tool: name });
        if (!context.quiet && normalized.code === CODES.INTERNAL) {
          context.log(`[mcp] ${name} failed: ${normalized.message}`);
        }
        return errResult(normalized, { operationId: null, durationMs: 0, tool: name, capability });
      }
    };

    if (server && typeof server.registerTool === 'function') {
      server.registerTool(
        name,
        {
          title,
          description,
          inputSchema,
          annotations: {
            readOnlyHint: !capability.includes('write') && !capability.includes('delete') && !capability.includes('import') && !capability.includes('move'),
            destructiveHint: destructive,
            idempotentHint: Boolean(spec.idempotent),
            openWorldHint: Boolean(spec.openWorld)
          }
        },
        wrapped
      );
    }

    registered.set(name, {
      name,
      capability,
      destructive,
      title,
      description,
      inputSchema: inputSchema || {},
      annotations: {
        readOnlyHint: !capability.includes('write') && !capability.includes('delete') && !capability.includes('import') && !capability.includes('move'),
        destructiveHint: destructive,
        idempotentHint: Boolean(spec.idempotent)
      },
      invoke: wrapped
    });
    return true;
  }

  /**
   * Register a resource.
   *
   * A resource may be a fixed URI or a template (`flipbook://pdf/{bookId}/metadata`).
   * Both forms are registered in the local registry, so REST and the CLI can read
   * a templated resource without an MCP transport: the variables are taken from
   * `extra.variables` or parsed out of `extra.uri`.
   */
  function resource(spec) {
    const { name, title, uri, description, mimeType = 'application/json', capability, handler, template = null } = spec;
    if (!capability) throw new Error(`resource ${name} must declare a capability`);
    const pattern = template || uri;

    const read = async (extra = {}) => {
      const variables = extra.variables || extractVariables(pattern, extra.uri || uri);
      const effectiveUri = extra.uri || (template ? renderTemplate(template, variables) : uri);
      try {
        context.permissions.require(capability, `resource:${name}`);
        const value = await handler({ ...extra, variables, uri: effectiveUri });
        return {
          contents: [
            {
              uri: effectiveUri,
              mimeType,
              text: JSON.stringify({ ok: true, data: jsonSafe(value) })
            }
          ]
        };
      } catch (err) {
        const normalized = normalizeError(err, { tool: `resource:${name}` });
        return {
          contents: [
            {
              uri: effectiveUri,
              mimeType,
              text: JSON.stringify({ ok: false, error: normalized.toJSON() })
            }
          ],
          isError: true
        };
      }
    };

    if (server && typeof server.registerResource === 'function') {
      if (template) {
        const { ResourceTemplate } = require('@modelcontextprotocol/sdk/server/mcp.js');
        const tmpl = new ResourceTemplate(template, { list: undefined });
        server.registerResource(name, tmpl, { title, description, mimeType }, (resourceUri, variables) => read({ uri: String(resourceUri), variables }));
      } else {
        server.registerResource(name, uri, { title, description, mimeType }, (resourceUri) => read({ uri: String(resourceUri) }));
      }
    }
    registered.set(`resource:${name}`, { name, uri: pattern, template, capability, title, description, mimeType, read });
    return true;
  }

  /** Call a tool by name without an MCP transport. Used by REST, CLI and SDK. */
  async function invoke(name, args = {}, extra = {}) {
    const entry = registered.get(name);
    if (!entry || typeof entry.invoke !== 'function') {
      throw new McpError(CODES.NOT_FOUND, `No operation named ${name}.`, {
        details: { operation: name, available: [...registered.keys()].filter((key) => !key.startsWith('resource:')) },
        hint: 'Call the tool catalog (GET /v1/tools) to list every operation.'
      });
    }
    return entry.invoke(args, extra);
  }

  /** Read a resource by name without an MCP transport. */
  async function readResource(name, extra = {}) {
    const entry = registered.get(`resource:${name}`) || registered.get(name);
    if (!entry || typeof entry.read !== 'function') {
      throw new McpError(CODES.NOT_FOUND, `No resource named ${name}.`, { details: { resource: name } });
    }
    return entry.read(extra);
  }

  return {
    tool,
    resource,
    server,
    context,
    registered,
    list: () => [...registered.values()],
    tools: () => [...registered.values()].filter((entry) => !String(entry.name).startsWith('resource:') && !entry.uri),
    resources: () => [...registered.values()].filter((entry) => Boolean(entry.uri)),
    get: (name) => registered.get(name) || null,
    invoke,
    readResource
  };
}

function stripConfirmToken(args) {
  if (!args || typeof args !== 'object') return args;
  const { confirm_token: _ignored, ...rest } = args;
  return rest;
}

const SECRET_KEY = /(token|key|secret|password|authorization|credential)/i;
// Credential-shaped substrings, matched anywhere a string appears. Anchoring
// these to the whole value would let `token=sk-…` through in a search query.
const SECRET_INLINE = [
  /\bsk-[A-Za-z0-9_-]{12,}/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
  /\b[A-Za-z0-9_-]{48,}\b/,
  /\b[A-Za-z0-9+/]{40,}={0,2}\b/
];

/** Never write a credential into the operation log, even if a client sends one. */
function sanitizeArgs(value, depth = 0) {
  if (depth > 6 || value == null) return value;
  if (typeof value === 'string') {
    if (value.length > 4000) return `${value.slice(0, 4000)}…`;
    return SECRET_INLINE.some((pattern) => pattern.test(value)) ? '[redacted]' : value;
  }
  if (Array.isArray(value)) return value.slice(0, 200).map((entry) => sanitizeArgs(entry, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? '[redacted]' : sanitizeArgs(entry, depth + 1);
    }
    return out;
  }
  return value;
}

function clientOf(server, extra) {
  let info = null;
  try {
    info = server && typeof server.getClientVersion === 'function' ? server.getClientVersion() : null;
  } catch (_) {
    info = null;
  }
  return {
    name: (extra && extra.clientName) || (info && info.name ? info.name : 'unknown-client'),
    version: (extra && extra.clientVersion) || (info && info.version ? info.version : null),
    sessionId: (extra && extra.sessionId) || null
  };
}

/**
 * A session may narrow the operator's permission mode, never widen it.
 *
 * The global mode already passed `permissions.require`; this second gate makes
 * "this agent is read-only" true even while the app is in read-write.
 */
function requireSessionCapability({ agent, sessionId, capability, name }) {
  if (!agent || !agent.sessions || !sessionId) return true;
  const profile = agent.sessions.effectiveProfile(sessionId);
  const allowed = MODES[profile] || MODES['read-only'];
  if (allowed.includes(capability)) return true;
  throw new McpError(CODES.PERMISSION_DENIED, `Session ${sessionId} runs with the "${profile}" profile and cannot run ${name}.`, {
    details: { tool: name, capability, profile },
    hint: 'Create a session with a wider profile, or ask the operator to widen the app permission mode.'
  });
}

/** Shape an operation-engine failure back into the McpError vocabulary. */
function outputFailure(failure) {
  if (!failure) return new McpError(CODES.INTERNAL, 'The operation failed.');
  return new McpError(failure.code || CODES.INTERNAL, failure.message || 'The operation failed.', {
    details: failure.details || null,
    hint: failure.hint || null
  });
}

/**
 * A reporting function bound to one MCP request.
 *
 * Returns a no-op when the client sent no progressToken, so a tool can call it
 * unconditionally and nothing is emitted to a client that did not ask.
 */
function makeProgressReporter(server, extra) {
  const token = extra && extra._meta ? extra._meta.progressToken : null;
  if (token == null || !server || !server.server || typeof server.server.notification !== 'function') {
    return () => {};
  }
  let last = 0;
  return (progress, total = 100, message = null) => {
    const now = Date.now();
    // Throttle: a progress notification per row is noise on the wire.
    if (now - last < 250) return;
    last = now;
    Promise.resolve(
      server.server.notification({
        method: 'notifications/progress',
        params: { progressToken: token, progress: Number(progress) || 0, total: Number(total) || 100, ...(message ? { message: String(message) } : {}) }
      })
    ).catch(() => {});
  };
}

/** Pull the `{var}` values out of a URI that matches a resource template. */
function extractVariables(template, uri) {
  if (!template || !uri || !template.includes('{')) return {};
  const templateParts = String(template).split('/');
  const uriParts = String(uri).split('?')[0].split('/');
  const out = {};
  for (let i = 0; i < templateParts.length; i += 1) {
    const token = /^\{(.+)\}$/.exec(templateParts[i]);
    if (token && uriParts[i] !== undefined) out[token[1]] = decodeURIComponent(uriParts[i]);
  }
  return out;
}

function renderTemplate(template, variables = {}) {
  return String(template).replace(/\{(.+?)\}/g, (match, name) => (variables[name] === undefined ? match : encodeURIComponent(String(variables[name]))));
}

/** Helper for a tool that needs a required service to exist. */
function requireService(services, key, tool) {
  const value = services[key];
  if (!value) {
    throw new McpError(CODES.UNAVAILABLE, `The ${key} service is not available in this build.`, {
      details: { tool, service: key },
      hint: 'That subsystem failed to start; the rest of the MCP surface still works.'
    });
  }
  return value;
}

module.exports = { createToolRegistry, sanitizeArgs, requireService, extractVariables, renderTemplate };
