/* ============================================================================
   Local Deep Research bridge — opt-in, local-only REST API.

   This is a thin, dependency-free adapter over the LDR service. It turns the
   documented service methods into the REST endpoints LDR publishes, without
   ever reimplementing research logic (the renderer and the service remain the
   single source of truth for results and for the canonical envelope).

   Security posture
   ----------------
   * node:http only. No Express, no npm dependency and — deliberately — no
     `child_process` import anywhere in this file. There is no shell path.
   * The listener is bound to a loopback interface only; a non-loopback host is
     rejected at construction. Incoming `Host` headers are checked too, so a
     DNS-rebinding page cannot reach the API through a browser.
   * Every `/api/v1/*` route requires `Authorization: Bearer <token>`. The token
     comes from `options.token` or `process.env.LDR_API_TOKEN`. If neither is
     set, a random one is generated at start() and printed exactly once via the
     injected logger. It is never part of the /health response.
   * No CORS headers are emitted at all (cross-origin browsers get no readable
     response). Request bodies are capped at 256 KB, JSON is parsed defensively,
     all text is funnelled through contracts.cleanText / normalizeQuery, and
     every handler has a timeout. stop() is clean and drops keep-alive sockets.

   Nothing here touches Electron, the DOM or the filesystem directly.
   ========================================================================== */

'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const contracts = require('../contracts');

const CODES = contracts.CODES;

const BODY_LIMIT_BYTES = 256 * 1024;
const MAX_URL_BYTES = 4096;
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 30_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;
const HANDLER_TIMEOUT_MS = 120_000;
const MAX_LIMIT = 50;
const TOKEN_ENV = 'LDR_API_TOKEN';

/** Never let these keys leave the unauthenticated /health endpoint. */
const SECRET_KEYS = new Set([
  'token', 'accesstoken', 'bearertoken', 'apitoken', 'authorization',
  'password', 'secret', 'clientsecret', 'apikey'
]);

/** GET endpoints -> service method (documented service contract). */
const GET_ACTIONS = Object.freeze({
  '/api/v1/engines': 'listEngines',
  '/api/v1/strategies': 'listStrategies',
  '/api/v1/config': 'configGet',
  '/api/v1/runs': 'listRuns',
  '/api/v1/analytics': 'analytics',
  '/api/v1/digests': 'listDigests',
  '/api/v1/benchmarks': 'evalsList'
});

/** POST endpoints -> service method + fixed strategy. `strategy` is never
    taken from the request body: a caller cannot choose which runner runs. */
const POST_ACTIONS = Object.freeze({
  '/api/v1/search': { method: 'search', queryRequired: true },
  '/api/v1/quick_summary': { method: 'run', strategy: 'quick-summary', queryRequired: true },
  '/api/v1/detailed_research': { method: 'run', strategy: 'detailed-research', queryRequired: true },
  '/api/v1/generate_report': { method: 'run', strategy: 'report-generation', queryRequired: true },
  '/api/v1/analyze_documents': { method: 'run', strategy: 'document-analysis', queryRequired: true },
  '/api/v1/benchmark': { method: 'evalsRun' }
});

const KNOWN_PATHS = new Map();
KNOWN_PATHS.set('/health', 'GET');
for (const path of Object.keys(GET_ACTIONS)) KNOWN_PATHS.set(path, 'GET');
for (const path of Object.keys(POST_ACTIONS)) KNOWN_PATHS.set(path, 'POST');

const SPECIAL_KEYS = new Set(['query', 'engine', 'scope', 'limit', 'bookId', 'strategy']);

/* -------------------------------- helpers --------------------------------- */

function safeLog(log, message) {
  try { log(message); } catch (_) { /* logging is optional */ }
}

function invalidError(message) {
  return Object.assign(new Error(message), { code: CODES.invalid });
}

/** Strict loopback test — private LAN ranges, 0.0.0.0 and '::' are NOT allowed. */
function isLoopbackHost(raw) {
  const host = String(raw == null ? '' : raw).replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return host.split('.').every((part) => {
      const value = Number(part);
      return Number.isInteger(value) && value >= 0 && value <= 255;
    });
  }
  return false;
}

/** Pull the hostname out of an HTTP Host header, with or without a port. */
function hostFromHeader(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end >= 0 ? raw.slice(1, end) : raw.slice(1);
  }
  return raw.split(':')[0];
}

/** Fixed-length hashes make the comparison constant-time for any input size. */
function tokenMatches(presented, expected) {
  const a = crypto.createHash('sha256').update(String(presented)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function bearerToken(req) {
  const value = String((req.headers && req.headers.authorization) || '').trim();
  const match = /^Bearer[ \t]+(.+)$/i.exec(value);
  return match ? match[1].trim() : '';
}

/** Defensive redaction for the unauthenticated health payload. */
function stripSecrets(value, depth = 0) {
  if (Array.isArray(value)) {
    if (depth > 6) return [];
    return value.map((item) => stripSecrets(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    if (depth > 6) return {};
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEYS.has(String(key).toLowerCase())) continue;
      out[key] = stripSecrets(item, depth + 1);
    }
    return out;
  }
  return value;
}

/** Bound and sanitise any JSON value; only primitives/arrays/plain objects. */
function sanitizeValue(raw, depth = 0) {
  if (raw == null) return null;
  if (typeof raw === 'string') return contracts.cleanText(raw, 2000);
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw;
  if (depth >= 3) return Array.isArray(raw) ? [] : {};
  if (Array.isArray(raw)) return raw.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  if (typeof raw === 'object') {
    const out = {};
    let count = 0;
    for (const [key, item] of Object.entries(raw)) {
      if (count++ >= 30) break;
      const cleanKey = contracts.cleanText(key, 64);
      if (!cleanKey) continue;
      out[cleanKey] = sanitizeValue(item, depth + 1);
    }
    return out;
  }
  return null;
}

/** Validate an untrusted request body into a bounded service params object. */
function normalizeParams(body, options = {}) {
  const source = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const cleaned = sanitizeValue(source);
  const out = {};
  for (const [key, value] of Object.entries(cleaned)) {
    if (!SPECIAL_KEYS.has(key)) out[key] = value;
  }

  if (options.queryRequired || Object.prototype.hasOwnProperty.call(source, 'query')) {
    out.query = contracts.normalizeQuery(source.query);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'engine')) {
    const engine = contracts.cleanText(source.engine, 64);
    if (engine) {
      if (!contracts.ENGINES.includes(engine)) throw invalidError(`Unknown engine "${engine}".`);
      out.engine = engine;
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'scope')) {
    const scope = contracts.cleanText(source.scope, 32);
    if (scope) {
      if (!contracts.EGRESS_SCOPES.includes(scope)) throw invalidError(`Unknown egress scope "${scope}".`);
      out.scope = scope;
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'limit')) {
    const parsed = Number(contracts.cleanText(source.limit, 12));
    if (Number.isFinite(parsed)) out.limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(parsed)));
  }
  if (Object.prototype.hasOwnProperty.call(source, 'bookId')) {
    const bookId = contracts.cleanText(source.bookId, 120);
    if (bookId) out.bookId = bookId;
  }
  if (options.strategy) out.strategy = options.strategy; // fixed by the route, never by the body
  return out;
}

/** Accept canonical envelopes as-is; wrap anything else in the success one. */
function enveloped(result) {
  if (result && typeof result === 'object' && typeof result.ok === 'boolean') return result;
  return contracts.ok(result === undefined ? null : result);
}

/** Map the closed error vocabulary onto honest HTTP statuses. */
function statusFor(envelope) {
  if (!envelope || envelope.ok !== false) return 200;
  switch (envelope.code) {
    case CODES.invalid: return 400;
    case CODES.notFound: return 404;
    case CODES.blocked: return 403;
    case CODES.rateLimited: return 429;
    case CODES.cancelled: return 409;
    case CODES.unavailable:
    case CODES.offline: return 503;
    case 'too-large': return 413;
    default: return 500;
  }
}

/** All responses are JSON with no CORS headers and no caching. */
function json(res, statusCode, payload, headers) {
  if (!res || res.writableEnded || res.destroyed) return;
  let text;
  try {
    text = JSON.stringify(payload);
  } catch (_) {
    statusCode = 500;
    text = JSON.stringify(contracts.fail(new Error('The response could not be serialised.')));
  }
  const body = Buffer.from(text);
  const out = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  };
  if (headers) Object.assign(out, headers);
  try {
    res.writeHead(statusCode, out);
    res.end(body);
  } catch (_) { /* the client went away */ }
}

function methodNotAllowed(res, allow) {
  return json(
    res,
    405,
    contracts.fail(Object.assign(new Error(`Use ${allow} for this endpoint.`), { code: CODES.invalid })),
    { allow }
  );
}

/** Read a request body with a hard 256 KB ceiling, without buffering past it. */
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers && req.headers['content-length']);
    const tooLarge = () => Object.assign(
      new Error(`Request body exceeds the ${Math.floor(maxBytes / 1024)} KB limit.`),
      { code: 'too-large' }
    );
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { req.resume(); } catch (_) { /* drain so the socket can be reused */ }
      reject(tooLarge());
      return;
    }

    const chunks = [];
    let total = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        finish(reject, tooLarge());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!settled) finish(resolve, Buffer.concat(chunks)); });
    req.on('error', (err) => { finish(reject, err); });
    req.on('aborted', () => {
      finish(reject, Object.assign(new Error('The client closed the request.'), { code: CODES.cancelled }));
    });
  });
}

async function readJson(req) {
  const bytes = await readBody(req, BODY_LIMIT_BYTES);
  if (!bytes.length) return {};
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (_) {
    throw invalidError('The request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidError('The request body must be a JSON object.');
  }
  return parsed;
}

/* ------------------------------ the server --------------------------------- */

/**
 * @param {object}  options
 * @param {object}  options.service               LDR service from service.js
 * @param {number}  [options.port=0]              ephemeral port when 0
 * @param {string}  [options.host='127.0.0.1']    loopback interface only
 * @param {string}  [options.token]               bearer token override
 * @param {Function}[options.log]                  (message) => void
 * @returns {{start:Function, stop:Function, status:Function, address:Function}}
 */
function createApiServer(options = {}) {
  const service = options.service && typeof options.service === 'object' ? options.service : null;
  const requestedPort = Number(options.port);
  const port = Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535
    ? requestedPort
    : 0;
  const host = String(options.host || '127.0.0.1');
  const log = typeof options.log === 'function' ? options.log : () => {};
  const handlerTimeoutMs = Number(options.handlerTimeoutMs) > 0
    ? Number(options.handlerTimeoutMs)
    : HANDLER_TIMEOUT_MS;

  if (!isLoopbackHost(host)) {
    throw invalidError(`Refusing to bind to non-loopback host "${host}". The LDR API is local-only.`);
  }

  let server = null;
  let starting = null;
  let activeToken = '';
  let tokenSource = null;
  let tokenPrinted = false;
  const sockets = new Set();

  /** Resolve the token at start(), generating + logging one only when needed. */
  function resolveToken() {
    if (activeToken) return;
    const configured = contracts.cleanText(options.token, 256);
    const fromEnv = contracts.cleanText(process.env[TOKEN_ENV], 256);
    if (configured) {
      activeToken = configured;
      tokenSource = 'option';
    } else if (fromEnv) {
      activeToken = fromEnv;
      tokenSource = 'environment';
    } else {
      activeToken = crypto.randomBytes(32).toString('base64url');
      tokenSource = 'generated';
      if (!tokenPrinted) {
        tokenPrinted = true;
        safeLog(log, `[ldr-api] generated bearer token (shown once): ${activeToken}`);
      }
    }
  }

  function authorized(req) {
    if (!activeToken) return false;
    const presented = bearerToken(req);
    return !!presented && tokenMatches(presented, activeToken);
  }

  /** Call a documented service method with a watchdog, normalising the result. */
  async function callService(method, args = [], timeoutMs = handlerTimeoutMs) {
    const fn = service && typeof service[method] === 'function' ? service[method] : null;
    if (!fn) {
      throw Object.assign(new Error(`The LDR service does not expose ${method}().`), {
        code: CODES.unavailable
      });
    }
    let timer = null;
    const watchdog = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error('The request timed out.'), { code: CODES.unavailable }));
      }, timeoutMs);
    });
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => fn.apply(service, args)),
        watchdog
      ]);
      return enveloped(result);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** /health is unauthenticated and must never carry a token or secret. */
  async function health() {
    if (service && typeof service.health === 'function') {
      return stripSecrets(enveloped(await callService('health')));
    }
    if (service && typeof service.status === 'function') {
      return stripSecrets(enveloped(await callService('status')));
    }
    return contracts.ok({ status: 'ok' });
  }

  async function dispatch(req, res, pathname) {
    // Reject DNS-rebinding attempts: the Host header must also be loopback.
    const headerHost = hostFromHeader(req.headers && req.headers.host);
    if (headerHost && !isLoopbackHost(headerHost)) {
      return json(res, 403, contracts.fail(Object.assign(
        new Error('This API only accepts loopback hosts.'), { code: CODES.blocked }
      )));
    }

    const isApi = pathname === '/api/v1' || pathname.startsWith('/api/v1/');
    if (isApi && !authorized(req)) {
      return json(
        res,
        401,
        { ok: false, error: 'A valid bearer token is required.', code: CODES.blocked },
        { 'www-authenticate': 'Bearer' }
      );
    }

    if (pathname === '/health') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      const envelope = await health();
      return json(res, statusFor(envelope), envelope);
    }

    if (Object.prototype.hasOwnProperty.call(GET_ACTIONS, pathname)) {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      const envelope = await callService(GET_ACTIONS[pathname]);
      return json(res, statusFor(envelope), envelope);
    }

    const runMatch = /^\/api\/v1\/runs\/([^/]+)$/.exec(pathname);
    if (runMatch) {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      let id;
      try {
        id = decodeURIComponent(runMatch[1]);
      } catch (_) {
        throw invalidError('Malformed run id.');
      }
      id = contracts.cleanText(id, 120);
      if (!id) throw invalidError('A run id is required.');
      const envelope = await callService('getRun', [id]);
      return json(res, statusFor(envelope), envelope);
    }

    if (Object.prototype.hasOwnProperty.call(POST_ACTIONS, pathname)) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      const spec = POST_ACTIONS[pathname];
      const body = await readJson(req);
      const params = normalizeParams(body, spec);
      const envelope = await callService(spec.method, [params]);
      return json(res, statusFor(envelope), envelope);
    }

    if (KNOWN_PATHS.has(pathname)) return methodNotAllowed(res, KNOWN_PATHS.get(pathname));
    return json(res, 404, contracts.fail(Object.assign(
      new Error('Unknown endpoint.'), { code: CODES.notFound }
    )));
  }

  /** node:http request entry point. Never throws across the event loop. */
  function handleRequest(req, res) {
    res.on('error', () => {});
    Promise.resolve().then(async () => {
      const rawUrl = String(req.url || '');
      if (Buffer.byteLength(rawUrl) > MAX_URL_BYTES) {
        throw invalidError('The request URL is too long.');
      }
      let url;
      try {
        url = new URL(rawUrl, 'http://localhost');
      } catch (_) {
        throw invalidError('Malformed request URL.');
      }
      const pathname = url.pathname.length > 1
        ? (url.pathname.replace(/\/+$/, '') || '/')
        : url.pathname;
      await dispatch(req, res, pathname);
    }).catch((err) => {
      const envelope = contracts.fail(err);
      json(res, statusFor(envelope), envelope);
    });
  }

  /** Non-blocking: resolves once the socket is listening. */
  function start() {
    if (starting) return starting;
    if (server && server.listening) return Promise.resolve(address());
    resolveToken();

    const current = http.createServer(handleRequest);
    current.requestTimeout = REQUEST_TIMEOUT_MS;
    current.headersTimeout = HEADERS_TIMEOUT_MS;
    current.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;

    current.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.on('error', () => {});
    });
    current.on('upgrade', (_req, socket) => {
      try { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch (_) { /* gone */ }
    });
    current.on('clientError', (_err, socket) => {
      if (!socket || socket.destroyed) return;
      try { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); } catch (_) { /* gone */ }
    });

    starting = new Promise((resolve, reject) => {
      const onError = (err) => {
        current.removeListener('listening', onListening);
        starting = null;
        server = null;
        reject(err);
      };
      const onListening = () => {
        current.removeListener('error', onError);
        current.on('error', (err) => safeLog(log, `[ldr-api] server error: ${err && err.message ? err.message : err}`));
        server = current;
        safeLog(log, `[ldr-api] REST API listening on ${address()}`);
        resolve(address());
      };
      current.once('error', onError);
      current.once('listening', onListening);
      try {
        current.listen(port, host);
      } catch (err) {
        onError(err);
      }
    });
    return starting;
  }

  /** Close the listener and drop every keep-alive socket. Safe to call twice. */
  function stop() {
    starting = null;
    const current = server;
    server = null;
    if (!current) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      let guard = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (guard) clearTimeout(guard);
        for (const socket of sockets) {
          try { socket.destroy(); } catch (_) { /* already gone */ }
        }
        sockets.clear();
        try { current.removeAllListeners(); } catch (_) { /* best effort */ }
        resolve();
      };
      try {
        current.close(finish);
      } catch (_) {
        finish();
      }
      try {
        if (typeof current.closeAllConnections === 'function') current.closeAllConnections();
      } catch (_) { /* older Node: destroy() below covers it */ }
      guard = setTimeout(finish, 2000);
      if (typeof guard.unref === 'function') guard.unref();
    });
  }

  /** Human-readable base URL, or null when not listening. */
  function address() {
    const current = server;
    if (!current || !current.listening) return null;
    const info = current.address();
    if (!info || typeof info === 'string') return typeof info === 'string' ? info : null;
    const shown = host.includes(':') ? `[${host.replace(/^\[|\]$/g, '')}]` : host;
    return `http://${shown}:${info.port}`;
  }

  /** Local inspection only. `token` is exposed here, never over HTTP. */
  function status() {
    const current = server;
    const listening = !!(current && current.listening);
    const info = listening ? current.address() : null;
    return {
      running: listening,
      starting: !!starting && !listening,
      host,
      port: info && typeof info === 'object' ? info.port : null,
      address: address(),
      tokenSource,
      tokenConfigured: !!activeToken,
      token: activeToken || null,
      activeConnections: sockets.size,
      bodyLimitBytes: BODY_LIMIT_BYTES
    };
  }

  return { start, stop, status, address };
}

module.exports = {
  createApiServer,
  isLoopbackHost,
  BODY_LIMIT_BYTES,
  HEADERS_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  HANDLER_TIMEOUT_MS
};
