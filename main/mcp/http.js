/**
 * main/mcp/http.js
 *
 * Streamable HTTP transport for Flipbook's MCP surface.
 *
 * One HTTP server, one endpoint (`POST /mcp`). Each POST gets its own MCP server
 * and transport instance in stateless mode, which is what makes concurrent
 * agents safe: two clients calling list_books at the same time never share a
 * transport, a session or a request id. All the state they do share — the
 * library, the permission policy, the operation log — lives in the services.
 *
 * Authentication is a bearer token checked before the body is parsed, so an
 * unauthenticated caller cannot even make the process do JSON work. Every other
 * path answers with a JSON error rather than an HTML page.
 */

'use strict';

const http = require('node:http');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

const MAX_BODY_BYTES = 4 * 1024 * 1024;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store'
  });
  res.end(body);
}

function readBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request body too large.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * @param {object} options
 * @param {Function} options.buildServer  () => { server, registry }
 * @param {object} options.auth           from createAuth()
 * @param {string} options.host           loopback address to bind
 * @param {number} options.port           0 picks a free port
 * @param {boolean} [options.allowPortFallback]
 * @param {(msg: string) => void} [options.log]
 * @param {Function} [options.status]     () => object, for /health
 * @param {Function} [options.routes]     async (req, res, url) => boolean, extra routes (REST API) tried before /mcp
 */
async function startHttpTransport({
  buildServer,
  auth,
  host = '127.0.0.1',
  port = 7333,
  allowPortFallback = true,
  log = () => {},
  status = () => ({}),
  routes = null
}) {
  const live = new Set();
  let closing = false;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const route = url.pathname.replace(/\/+$/, '') || '/';

    // A health probe is deliberately unauthenticated and deliberately thin: it
    // proves the process is alive without revealing a single book.
    if (route === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(res, 200, { ok: true, service: 'flipbook-mcp', ...status() });
      return;
    }

    // The REST surface shares this server and this port: an agent that can
    // reach MCP can reach /v1 without a second configuration step. It is
    // scoped to /v1 on purpose — the router must never claim the MCP endpoint,
    // or a client configured against /mcp would get a REST 404 back.
    if (routes && (url.pathname === '/v1' || url.pathname.startsWith('/v1/'))) {
      try {
        if (await routes(req, res, url)) return;
      } catch (err) {
        log(`[mcp] route handler failed: ${err && err.message}`);
        if (!res.headersSent) {
          sendJson(res, 500, { ok: false, error: { code: 'INTERNAL', message: (err && err.message) || 'The request failed.' } });
        }
        return;
      }
    }

    if (route !== '/mcp' && route !== '/') {
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `No MCP endpoint at ${route}.` } });
      return;
    }

    if (!auth.verify(req.headers.authorization)) {
      sendJson(res, 401, {
        ok: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'A bearer token is required.',
          hint: 'Read the token from <userData>/mcp/token or the connection file, then send Authorization: Bearer <token>.'
        }
      });
      return;
    }

    if (req.method === 'GET') {
      sendJson(res, 405, {
        ok: false,
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'This endpoint is stateless and offers no server-initiated stream.',
          hint: 'POST JSON-RPC to /mcp. Tool and resource discovery happens over POST.'
        }
      });
      return;
    }

    if (req.method === 'DELETE') {
      // Stateless sessions are ephemeral; there is nothing to terminate.
      sendJson(res, 200, { ok: true, data: { terminated: true } });
      return;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: `Use POST, not ${req.method}.` } });
      return;
    }

    let parsedBody;
    try {
      const raw = await readBody(req);
      parsedBody = raw ? JSON.parse(raw) : undefined;
    } catch (err) {
      sendJson(res, err.statusCode || 400, {
        ok: false,
        error: { code: 'INVALID_ARGUMENT', message: err.statusCode === 413 ? err.message : `Body is not valid JSON: ${err.message}` }
      });
      return;
    }

    let session = null;
    try {
      session = buildServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      });
      const entry = { transport, server: session.server };
      live.add(entry);
      res.on('close', () => {
        live.delete(entry);
        Promise.resolve(transport.close()).catch(() => {});
        Promise.resolve(session.server.close()).catch(() => {});
      });
      await session.server.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch (err) {
      log(`[mcp] http request failed: ${err && err.message}`);
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: { code: 'INTERNAL', message: (err && err.message) || 'The MCP server could not handle that request.' }
        });
      } else {
        res.end();
      }
    }
  });

  server.keepAliveTimeout = 62000;
  server.headersTimeout = 65000;

  const listen = (bindPort) =>
    new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(bindPort, host);
    });

  let actualPort = port;
  try {
    await listen(port);
  } catch (err) {
    if (err.code === 'EADDRINUSE' && allowPortFallback) {
      log(`[mcp] port ${port} is in use; falling back to an ephemeral port`);
      actualPort = 0;
      await listen(0);
    } else {
      throw err;
    }
  }
  actualPort = server.address().port;
  const url = `http://${host}:${actualPort}/mcp`;
  log(`[mcp] streamable HTTP listening on ${url}`);

  return {
    server,
    url,
    port: actualPort,
    host,
    connections: () => live.size,
    close() {
      if (closing) return Promise.resolve();
      closing = true;
      for (const entry of live) {
        Promise.resolve(entry.transport.close()).catch(() => {});
        Promise.resolve(entry.server.close()).catch(() => {});
      }
      live.clear();
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

module.exports = { startHttpTransport, MAX_BODY_BYTES };
