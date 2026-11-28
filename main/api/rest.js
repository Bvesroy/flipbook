/**
 * main/api/rest.js
 *
 * The REST surface: a thin alias layer over the gateway.
 *
 * Nothing here contains business logic. Each route names an operation, passes
 * the request body through, and renders the result — so REST cannot drift from
 * MCP because there is only one implementation underneath both.
 *
 * Three rules the routes keep:
 *
 *  • Loopback and a bearer token. The token is either the installation token or
 *    a session token; a session token additionally binds every call to that
 *    session's permission ceiling and rate limit.
 *  • HTTP status follows the error code, so a client can branch on the status
 *    line without parsing the body (403 permission, 404 unknown, 409 conflict,
 *    428 confirmation required).
 *  • Events stream over SSE with `id:` set to the event's sequence number, so
 *    the standard `Last-Event-ID` reconnect works with no custom client code.
 */

'use strict';

const { buildOpenApi } = require('./openapi');

const MAX_BODY_BYTES = 4 * 1024 * 1024;

const STATUS_BY_CODE = {
  INVALID_ARGUMENT: 400,
  PERMISSION_DENIED: 403,
  PATH_NOT_ALLOWED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  CONFIRMATION_REQUIRED: 428,
  CONFIRMATION_INVALID: 428,
  LIMIT_EXCEEDED: 413,
  UNAVAILABLE: 503,
  UNREADABLE: 422,
  IO_ERROR: 500,
  DB_ERROR: 500,
  TIMEOUT: 504,
  INTERNAL: 500,
  UNAUTHORIZED: 401
};

function statusFor(code) {
  return STATUS_BY_CODE[code] || 500;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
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
 * @param {object} options.gateway   from createAgentGateway
 * @param {object} options.auth      installation token authority
 * @param {Function} [options.status] minimal status for the unauthenticated probe
 */
function createRestApi({ gateway, auth, host = '127.0.0.1', port = 7333, log = () => {}, status = null }) {
  const baseUrl = `http://${host}:${port}`;
  let openApiCache = null;

  /** Resolve the caller: installation token, or a session token. */
  function authenticate(req) {
    const header = req.headers.authorization;
    if (auth && auth.verify(header)) {
      return { ok: true, kind: 'installation', sessionId: null };
    }
    const match = /^Bearer\s+(.+)$/i.exec(String(header || '').trim());
    if (match && gateway.sessions) {
      const session = gateway.sessions.fromToken(match[1]);
      if (session) return { ok: true, kind: 'session', sessionId: session.sessionId };
    }
    return { ok: false };
  }

  function openapi() {
    if (!openApiCache) openApiCache = buildOpenApi(gateway, { baseUrl });
    return openApiCache;
  }

  function fail(res, error, meta = {}) {
    sendJson(res, statusFor(error && error.code), { ok: false, error, meta });
  }

  /** Unwrap a gateway result into an HTTP response. */
  function reply(res, result) {
    if (!result || result.ok !== true) {
      return fail(res, (result && result.error) || { code: 'INTERNAL', message: 'The operation failed.' }, (result && result.meta) || {});
    }
    return sendJson(res, 200, { ok: true, data: result.data === undefined ? null : result.data, meta: result.meta || {} });
  }

  function queryArgs(url) {
    const out = {};
    for (const [key, value] of url.searchParams.entries()) {
      if (key === 'q' || key === 'query') {
        out.query = value;
        continue;
      }
      if (/^(limit|offset|book_id|bookId|page|folder_id|course_id|tag_id)$/.test(key)) {
        out[key] = Number(value);
        continue;
      }
      out[key] = value;
    }
    if (out.bookId != null && out.book_id == null) {
      out.book_id = out.bookId;
      delete out.bookId;
    }
    return out;
  }

  async function handle(req, res, url) {
    const route = url.pathname.replace(/\/+$/, '') || '/';

    // Unauthenticated, thin, and deliberately free of library detail.
    if (route === '/v1/health') {
      const base = typeof status === 'function' ? status() : { service: 'flipbook-agent-gateway' };
      sendJson(res, 200, { ok: true, ...base, api: { rest: true, mcp: true, openapi: `${baseUrl}/v1/openapi.json` } });
      return true;
    }
    if (route === '/v1/openapi.json') {
      sendJson(res, 200, openapi());
      return true;
    }

    const caller = authenticate(req);
    if (!caller.ok) {
      return fail(
        res,
        {
          code: 'PERMISSION_DENIED',
          message: 'A bearer token is required.',
          hint: 'Read the token from <userData>/mcp/token or the connection file, then send Authorization: Bearer <token>.',
          details: null
        },
        {}
      ), true;
    }

    const sessionId = caller.sessionId;
    const clientName = String(req.headers['user-agent'] || 'rest-client').slice(0, 80);

    const op = async (name, args) => {
      const result = await gateway.invoke(name, args, { sessionId, clientName });
      reply(res, result);
      return true;
    };

    try {
      // ------------------------------------------------------------- status --
      if (route === '/v1/status' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, data: gateway.status(), meta: { caller: caller.kind } });
        return true;
      }
      if (route === '/v1/tools' && req.method === 'GET') {
        const tools = gateway.listTools();
        sendJson(res, 200, { ok: true, data: { tools, count: tools.length } });
        return true;
      }
      if (route === '/v1/resources' && req.method === 'GET') {
        const resources = gateway.listResources();
        sendJson(res, 200, { ok: true, data: { resources, count: resources.length } });
        return true;
      }

      // ------------------------------------------------------------- search --
      if (route === '/v1/search' && req.method === 'GET') {
        const args = queryArgs(url);
        const filters = {};
        if (args.types) filters.file_types = String(args.types).split(',').map((entry) => entry.trim()).filter(Boolean);
        if (args.folder_id) filters.folder_ids = [Number(args.folder_id)];
        if (args.course_id) filters.course_ids = [Number(args.course_id)];
        if (args.tags) filters.tags = String(args.tags).split(',').map((entry) => entry.trim()).filter(Boolean);
        for (const key of ['folder_id', 'course_id', 'tags', 'types']) delete args[key];
        return op('query_library', { ...args, filters });
      }
      if (route === '/v1/library/books' && req.method === 'GET') {
        return op('list_books', queryArgs(url));
      }
      const bookMatch = /^\/v1\/library\/books\/(\d+)$/.exec(route);
      if (bookMatch && req.method === 'GET') {
        return op('get_book_details', { book_id: Number(bookMatch[1]) });
      }
      const pageTextMatch = /^\/v1\/pdf\/(\d+)\/pages\/(\d+)\/text$/.exec(route);
      if (pageTextMatch && req.method === 'GET') {
        return op('extract_pdf_text', { book_id: Number(pageTextMatch[1]), pages: [Number(pageTextMatch[2])] });
      }

      // -------------------------------------------------------------- tools --
      const toolMatch = /^\/v1\/tools\/([A-Za-z0-9_]+)$/.exec(route);
      if (toolMatch && req.method === 'GET') {
        const tool = gateway.listTools().find((entry) => entry.name === toolMatch[1]);
        if (!tool) return fail(res, { code: 'NOT_FOUND', message: `No tool named ${toolMatch[1]}.` }), true;
        sendJson(res, 200, { ok: true, data: tool });
        return true;
      }

      // ---------------------------------------------------------- resources --
      const resourceMatch = /^\/v1\/resources\/([A-Za-z0-9_-]+)$/.exec(route);
      if (resourceMatch && req.method === 'GET') {
        const result = await gateway.readResource(resourceMatch[1]);
        const text = result && result.contents && result.contents[0] ? result.contents[0].text : '{}';
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch (_) {
          parsed = { ok: false, error: { code: 'INTERNAL', message: 'The resource did not return JSON.' } };
        }
        if (parsed.ok) sendJson(res, 200, parsed);
        else fail(res, parsed.error || { code: 'INTERNAL', message: 'Resource read failed.' });
        return true;
      }

      // ------------------------------------------------------------ the ops --
      const opMatch = /^\/v1\/ops\/([A-Za-z0-9_]+)$/.exec(route);
      if (opMatch) {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: { code: 'INVALID_ARGUMENT', message: `Use POST for /v1/ops/${opMatch[1]}.` } });
          return true;
        }
        let args = {};
        try {
          const raw = await readBody(req);
          args = raw ? JSON.parse(raw) : {};
        } catch (err) {
          sendJson(res, err.statusCode || 400, {
            ok: false,
            error: { code: 'INVALID_ARGUMENT', message: err.statusCode === 413 ? err.message : `Body is not valid JSON: ${err.message}` }
          });
          return true;
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          sendJson(res, 400, { ok: false, error: { code: 'INVALID_ARGUMENT', message: 'The body must be a JSON object of arguments.' } });
          return true;
        }
        return op(opMatch[1], args);
      }
      if (route === '/v1/ops' && req.method === 'GET') {
        const tools = gateway.listTools();
        sendJson(res, 200, { ok: true, data: { operations: tools.map((tool) => tool.name) } });
        return true;
      }

      // -------------------------------------------------------------- tasks --
      if (route === '/v1/tasks' && req.method === 'GET') {
        return op('list_tasks', queryArgs(url));
      }
      const taskMatch = /^\/v1\/tasks\/([A-Za-z0-9_-]+)$/.exec(route);
      if (taskMatch && req.method === 'GET') return op('get_task', { task_id: taskMatch[1] });
      const taskCancel = /^\/v1\/tasks\/([A-Za-z0-9_-]+)\/cancel$/.exec(route);
      if (taskCancel && req.method === 'POST') {
        let body = {};
        try {
          const raw = await readBody(req);
          body = raw ? JSON.parse(raw) : {};
        } catch (_) {}
        return op('cancel_task', { task_id: taskCancel[1], ...body });
      }

      // ------------------------------------------------------------- events --
      if (route === '/v1/events' && req.method === 'GET') {
        const since = Number(url.searchParams.get('since') || req.headers['last-event-id'] || 0) || 0;
        const types = url.searchParams.get('types');
        const limit = Math.min(Number(url.searchParams.get('limit') || 200) || 200, 1000);
        const streaming = url.searchParams.get('stream') === '1' || String(req.headers.accept || '').includes('text/event-stream');

        if (!streaming) {
          const result = await gateway.invoke('list_events', { since, limit, types: types ? types.split(',').map((entry) => entry.trim()).filter(Boolean) : undefined }, { sessionId, clientName });
          return reply(res, result), true;
        }

        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no'
        });
        const filter = types ? { types: types.split(',').map((entry) => entry.trim()).filter(Boolean) } : null;
        const write = (event) => {
          res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        };
        for (const event of gateway.events.history({ since, limit, filter })) write(event);
        const sub = gateway.events.subscribe(filter, write, { since: null });
        const keepAlive = setInterval(() => res.write(`: keep-alive ${Date.now()}\n\n`), 15000);
        if (keepAlive.unref) keepAlive.unref();
        const close = () => {
          clearInterval(keepAlive);
          sub.unsubscribe();
        };
        req.on('close', close);
        req.on('error', close);
        return true;
      }
      if (route === '/v1/events/types' && req.method === 'GET') {
        const result = await gateway.invoke('get_event_stream_info', {}, { sessionId, clientName });
        return reply(res, result), true;
      }

      // ----------------------------------------------------------- sessions --
      if (route === '/v1/sessions' && req.method === 'GET') return op('list_sessions', queryArgs(url));
      if (route === '/v1/sessions' && req.method === 'POST') {
        let body = {};
        try {
          const raw = await readBody(req);
          body = raw ? JSON.parse(raw) : {};
        } catch (_) {}
        return op('create_session', body);
      }
      const sessionMatch = /^\/v1\/sessions\/([A-Za-z0-9_-]+)$/.exec(route);
      if (sessionMatch) {
        if (req.method === 'GET') return op('get_session', { session_id: sessionMatch[1] });
        if (req.method === 'DELETE') return op('revoke_session', { session_id: sessionMatch[1] });
        if (req.method === 'PATCH' || req.method === 'PUT') {
          let body = {};
          try {
            const raw = await readBody(req);
            body = raw ? JSON.parse(raw) : {};
          } catch (_) {}
          return op('update_session', { session_id: sessionMatch[1], ...body });
        }
      }

      // --------------------------------------------------------- operations --
      if (route === '/v1/operations' && req.method === 'GET') {
        const args = queryArgs(url);
        const result = gateway.operations.history({
          limit: Math.min(Number(args.limit) || 50, 200),
          offset: Number(args.offset) || 0,
          tool: args.tool || null,
          status: args.status || null,
          sessionId: args.session_id || null
        });
        sendJson(res, 200, { ok: true, data: result });
        return true;
      }
      const opIdMatch = /^\/v1\/operations\/([A-Za-z0-9_.-]+)$/.exec(route);
      if (opIdMatch && req.method === 'GET') return op('get_operation', { operation_id: opIdMatch[1] });
      const undoMatch = /^\/v1\/operations\/([A-Za-z0-9_.-]+)\/undo$/.exec(route);
      if (undoMatch && req.method === 'POST') {
        let body = {};
        try {
          const raw = await readBody(req);
          body = raw ? JSON.parse(raw) : {};
        } catch (_) {}
        return op('undo_operation', { operation_id: undoMatch[1], ...body }).then((handled) => handled);
      }

      // -------------------------------------------------------------- batch --
      if (route === '/v1/batch' && req.method === 'POST') {
        let body = {};
        try {
          const raw = await readBody(req);
          body = raw ? JSON.parse(raw) : {};
        } catch (_) {}
        return op('run_batch', body);
      }

      sendJson(res, 404, {
        ok: false,
        error: {
          code: 'NOT_FOUND',
          message: `No REST route at ${route}.`,
          hint: 'GET /v1/openapi.json lists every route; POST /v1/ops/<tool-name> calls any operation.',
          details: null
        }
      });
      return true;
    } catch (err) {
      log(`[agent] REST handler failed on ${route}: ${err && err.message}`);
      if (!res.headersSent) fail(res, { code: err.code || 'INTERNAL', message: err.message || 'The request failed.' });
      else res.end();
      return true;
    }
  }

  return { handle, openapi, baseUrl, authenticate };
}

module.exports = { createRestApi, STATUS_BY_CODE, statusFor };
