/**
 * main/mcp/service.js
 *
 * Owns the MCP surface's lifetime: configuration, permissions, the operation
 * log, the bearer token, the HTTP transport, and the connection files an agent
 * reads to find all of it.
 *
 * Nothing here opens a book, renders a page or touches a window. The service is
 * a thin membrane over services that already exist, which is why the same tool
 * call produces the same result whether it arrives over HTTP, over the stdio
 * bridge, or from a test through an in-memory transport.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { createConfig } = require('./config');
const { Permissions, CAPABILITIES } = require('./permissions');
const { createOperationLog } = require('./oplog');
const { createAuth } = require('./auth');
const { buildMcpServer, registerAllTools, SERVER_INFO } = require('./server');
const { startHttpTransport } = require('./http');
const { createAgentGateway } = require('../agent/gateway');
const { createRestApi } = require('../api/rest');

/** The context every tool module receives. One per process. */
function createContext({ services, config, permissions, oplog, log, quiet = false }) {
  const context = {
    services,
    config,
    permissions,
    oplog,
    log,
    quiet,
    registry: null,
    toolCount: 0,
    resourceCount: 0,
    rollbackHandlers: new Map(),
    transportInfo: () => null,
    onRollback(kind, handler) {
      if (!kind || typeof handler !== 'function') throw new Error('onRollback needs a kind and a handler');
      context.rollbackHandlers.set(kind, handler);
    }
  };
  return context;
}

function createMcpService({ services, userData, log = () => {}, overrides = null, quiet = false } = {}) {
  if (!services || !services.store) throw new Error('createMcpService needs the application services');
  if (!userData) throw new Error('createMcpService needs the user data directory');

  const config = createConfig({ userData, overrides, log });
  const permissions = new Permissions({ config, userData, log });
  permissions.services = services;
  const oplog = createOperationLog({
    db: safeDb(services.store),
    userData,
    maxRows: config.get().log.maxRows,
    log
  });
  const auth = createAuth({ userData, log });
  const context = createContext({ services, config, permissions, oplog, log, quiet });

  // The gateway owns the transport-neutral registry, the engines and the
  // operations that REST, CLI and the SDK all reach. It is built eagerly so the
  // tool catalog exists even before a transport starts.
  const gateway = createAgentGateway({
    services,
    userData,
    config,
    permissions,
    oplog,
    context,
    log,
    registerTools: registerAllTools
  });
  // Counts are read from the gateway every time they are reported rather than
  // cached: a per-request MCP server also registers the same catalogs, and a
  // cached number would describe whichever build ran last.
  const catalog = () => ({
    tools: gateway.listTools().length,
    resources: gateway.listResources().length
  });
  context.toolCount = catalog().tools;
  context.resourceCount = catalog().resources;

  let httpTransport = null;
  let restApi = null;
  let startedAt = null;
  let lastError = null;
  let buildCount = 0;

  const buildServer = () => {
    buildCount += 1;
    return buildMcpServer({ context });
  };

  // ------------------------------------------------------------------ start --

  async function start() {
    if (startedAt) return status();
    const current = config.get();
    startedAt = Date.now();
    if (!current.enabled) {
      log('[mcp] disabled by configuration; no transport started');
      return status();
    }
    if (current.transport.http.enabled) {
      try {
        httpTransport = await startHttpTransport({
          buildServer,
          auth,
          host: current.transport.http.host,
          port: current.transport.http.port,
          allowPortFallback: current.transport.http.allowPortFallback,
          log,
          // The REST surface is created after the port is known, so the OpenAPI
          // document advertises the port that was actually bound.
          routes: (req, res, url) => (restApi ? restApi.handle(req, res, url) : false),
          status: () => ({ ...catalog(), permissions: current.permissions.mode })
        });
        // The REST document advertises the port the server actually bound, which
        // may differ from the configured one after a fallback.
        restApi = createRestApi({
          gateway,
          auth,
          host: httpTransport.host,
          port: httpTransport.port,
          log,
          status: () => ({ service: 'flipbook-mcp', tools: context.toolCount, permissions: current.permissions.mode })
        });
        lastError = null;
        log(`[mcp] REST API on http://${httpTransport.host}:${httpTransport.port}/v1 (OpenAPI at /v1/openapi.json)`);
      } catch (err) {
        lastError = err.message;
        httpTransport = null;
        log(`[mcp] HTTP transport failed to start: ${err.message}`);
      }
    }
    writeConnectionFiles();
    return status();
  }

  async function stop() {
    if (httpTransport) {
      try {
        await httpTransport.close();
      } catch (err) {
        log(`[mcp] transport close failed: ${err.message}`);
      }
    }
    httpTransport = null;
    restApi = null;
    startedAt = null;
    return { ok: true };
  }

  // ---------------------------------------------------------------- status --

  function status() {
    return {
      enabled: config.get().enabled,
      running: Boolean(httpTransport),
      url: httpTransport ? httpTransport.url : null,
      restUrl: httpTransport ? `http://${httpTransport.host}:${httpTransport.port}/v1` : null,
      openapiUrl: httpTransport ? `http://${httpTransport.host}:${httpTransport.port}/v1/openapi.json` : null,
      host: httpTransport ? httpTransport.host : null,
      port: httpTransport ? httpTransport.port : null,
      tokenFile: auth.file,
      tokenMasked: auth.describe(),
      ...catalog(),
      permissions: {
        mode: config.get().permissions.mode,
        granted: [...permissions.granted()].sort()
      },
      connections: httpTransport ? httpTransport.connections() : 0,
      operations: oplog.summary(),
      tasks: gateway.tasks.stats(),
      events: gateway.events.stats(),
      sessions: gateway.sessions.stats(),
      buildCount,
      startedAt: startedAt ? new Date(startedAt).toISOString() : null,
      uptimeSeconds: startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0,
      error: lastError,
      connectionFile: connectionFile()
    };
  }

  /** The exact configuration an agent needs, including the stdio variant. */
  function connectionInfo() {
    const current = config.get();
    const url = httpTransport ? httpTransport.url : null;
    const token = auth.value();
    const stdioScript = path.join(__dirname, '..', '..', 'tools', 'flipbook-mcp-stdio.js');
    return {
      http: url
        ? {
            transport: 'streamable-http',
            url,
            headers: { Authorization: `Bearer ${token}` },
            health: url.replace(/\/mcp$/, '/health'),
            rest: url.replace(/\/mcp$/, '/v1'),
            openapi: url.replace(/\/mcp$/, '/v1/openapi.json')
          }
        : null,
      stdio: {
        transport: 'stdio',
        command: process.execPath,
        args: [stdioScript],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          FLIPBOOK_MCP_URL: url || `http://${current.transport.http.host}:${current.transport.http.port}/mcp`,
          FLIPBOOK_MCP_TOKEN: token
        }
      },
      clients: {
        'claude-code': url
          ? { type: 'http', url, headers: { Authorization: `Bearer ${token}` } }
          : { type: 'stdio', command: process.execPath, args: [stdioScript] },
        codex: {
          mcp_servers: {
            flipbook: {
              command: process.execPath,
              args: [stdioScript],
              env: { ELECTRON_RUN_AS_NODE: '1' }
            }
          }
        },
        opencode: {
          mcp: {
            flipbook: url
              ? { type: 'remote', url, headers: { Authorization: `Bearer ${token}` } }
              : { type: 'local', command: [process.execPath, stdioScript] }
          }
        },
        cursor: {
          mcpServers: {
            flipbook: url
              ? { url, headers: { Authorization: `Bearer ${token}` } }
              : { command: process.execPath, args: [stdioScript] }
          }
        }
      },
      permissions: {
        mode: current.permissions.mode,
        granted: [...permissions.granted()].sort()
      },
      ...catalog()
    };
  }

  function connectionFile() {
    return path.join(userData, 'mcp', 'connection.json');
  }

  function homeConnectionFile() {
    const home = process.env.FLIPBOOK_MCP_HOME || os.homedir();
    return path.join(home, '.flipbook', 'mcp.json');
  }

  /**
   * Publish the connection details where an agent can find them.
   *
   * Two files: one inside the app's data directory (authoritative, 0600) and one
   * at ~/.flipbook/mcp.json so an agent does not have to know where Electron
   * put userData. Both are rewritten whenever the port or token changes.
   */
  function writeConnectionFiles() {
    const info = connectionInfo();
    const payload = {
      service: 'flipbook-mcp',
      serverVersion: SERVER_INFO.version,
      generatedAt: new Date().toISOString(),
      pid: process.pid,
      ...info
    };
    for (const file of [connectionFile(), homeConnectionFile()]) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        fs.chmodSync(file, 0o600);
      } catch (err) {
        log(`[mcp] could not write ${file}: ${err.message}`);
      }
    }
    return payload;
  }

  // --------------------------------------------------------------- control --

  function updateConfig(patch) {
    config.update(patch || {});
    oplog.list({ limit: 1 });
    writeConnectionFiles();
    return status();
  }

  function rotateToken() {
    auth.rotate();
    writeConnectionFiles();
    return status();
  }

  /**
   * Build a server and link it to an in-memory transport pair. Used by tests and
   * by any in-process caller that wants a real MCP round trip without a socket.
   */
  function inMemory() {
    const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
    const { server } = buildServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    return {
      server,
      clientTransport,
      serverTransport,
      async connect() {
        await server.connect(serverTransport);
        return { clientTransport };
      }
    };
  }

  context.transportInfo = () => ({
    running: Boolean(httpTransport),
    url: httpTransport ? httpTransport.url : null,
    port: httpTransport ? httpTransport.port : null,
    connections: httpTransport ? httpTransport.connections() : 0
  });

  return {
    config,
    permissions,
    oplog,
    auth,
    context,
    gateway,
    capabilities: CAPABILITIES,
    buildServer,
    start,
    stop,
    status,
    connectionInfo,
    writeConnectionFiles,
    updateConfig,
    rotateToken,
    inMemory,
    homeConnectionFile,
    connectionFile,
    restApi: () => restApi
  };
}

function safeDb(store) {
  try {
    return store.getDb();
  } catch (_) {
    return null;
  }
}

module.exports = { createMcpService, createContext };
