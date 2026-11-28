/* ============================================================================
   Local Deep Research bridge — minimal RFC 6455 WebSocket endpoint.

   A dependency-free WebSocket *upgrade handler* for an http.Server that the
   caller owns. It speaks just enough of RFC 6455 to push `ldr:event` payloads
   from the service to authenticated browser clients:

     * handshake         SHA-1 + base64 Sec-WebSocket-Accept (node:crypto only)
     * auth              ?token=... or Authorization: Bearer <token>, compared
                         in constant time via crypto.timingSafeEqual
     * frames            text (0x1), close (0x8), ping (0x9)/pong (0xA)
     * masking           client frames are unmasked; server frames never are
     * limits            1 MB per frame, 50 concurrent clients, 30s heartbeat
     * no throws         every public method catches and returns a plain value

   Loopback posture
   ----------------
   This module never binds a socket — it only attaches an `upgrade` listener to
   the http.Server handed to it. Binding to a loopback interface is therefore
   the API server's responsibility (see ../api/server.js), not ours. As defence
   in depth, upgrade requests carrying a non-loopback Host header are rejected
   (a browser cannot use a WebSocket upgrade to reach a rebinding page's
   origin), and `status().loopbackOnly` records the intent. No token is ever
   exposed through status().

   Return shapes (consistent with the sibling api/ and mcp/ servers)
   -----------------------------------------------------------------
   start(), stop(), status() -> plain status snapshot object.
   push(payload)             -> number of clients the frame was queued to.
   Public methods may be awaited (awaiting a plain value is a no-op) but never
   throw, so they are safe to call straight across IPC.

   Nothing here touches Electron, the DOM or the filesystem.
   ========================================================================== */

'use strict';

const crypto = require('node:crypto');
const contracts = require('../contracts');

const CODES = contracts.CODES;

const WS_PATH = '/ws';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 1024 * 1024; // 1 MB
const MAX_CLIENTS = 50;
const HEARTBEAT_MS = 30_000;
const TOKEN_ENV = 'LDR_API_TOKEN';

/* WebSocket close codes we send or accept. */
const CLOSE_NORMAL = 1000;
const CLOSE_GOING_AWAY = 1001;
const CLOSE_PROTOCOL = 1002;
const CLOSE_UNSUPPORTED = 1003;
const CLOSE_TOO_BIG = 1009;

/* OpCodes. */
const OP_TEXT = 0x1;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xA;

/* HTTP reason phrases for handshake rejections (fixed strings only). */
const REASONS = Object.freeze({
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  503: 'Service Unavailable'
});

/* -------------------------------- helpers --------------------------------- */

function safeLog(log, message) {
  try { log(message); } catch (_) { /* logging is optional */ }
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

function hostFromHeader(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end >= 0 ? raw.slice(1, end) : raw.slice(1);
  }
  return raw.split(':')[0];
}

function bearerToken(req) {
  const value = String((req && req.headers && req.headers.authorization) || '').trim();
  const match = /^Bearer[ \t]+(.+)$/i.exec(value);
  return match ? match[1].trim() : '';
}

/** Fixed-length hashes keep the comparison constant-time for any input size. */
function tokenMatches(presented, expected) {
  const a = crypto.createHash('sha256').update(String(presented)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function acceptKey(key) {
  return crypto.createHash('sha1').update(String(key) + WS_GUID, 'binary').digest('base64');
}

function isValidCloseCode(code) {
  return code === CLOSE_NORMAL || code === CLOSE_GOING_AWAY || code === CLOSE_PROTOCOL ||
    code === CLOSE_UNSUPPORTED || (code >= 1007 && code <= 1011) ||
    (code >= 3000 && code <= 4999);
}

/** Build an *unmasked* server frame (clients must receive unmasked frames). */
function buildFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload == null ? '' : String(payload));
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function closeFrame(code) {
  const body = Buffer.alloc(2);
  body.writeUInt16BE(code, 0);
  return buildFrame(OP_CLOSE, body);
}

function writeFrame(client, frame) {
  if (!client || client.closed || !client.socket || client.socket.destroyed) return false;
  try {
    client.socket.write(frame);
    return true;
  } catch (_) {
    return false;
  }
}

/* -------------------------------- factory --------------------------------- */

/**
 * @param {object}   options
 * @param {object}   options.httpServer - an http.Server (loopback-bound elsewhere).
 * @param {object}   [options.service]   - LDR service; may expose onEvent/subscribe/on.
 * @param {string}   [options.token]     - bearer token (env or generated if absent).
 * @param {Function} [options.log]       - (message) => void.
 * @returns {{start:Function, stop:Function, status:Function, push:Function}}
 */
function createWsServer(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const httpServer = opts.httpServer && typeof opts.httpServer.on === 'function' ? opts.httpServer : null;
  const service = opts.service && typeof opts.service === 'object' ? opts.service : null;
  const log = typeof opts.log === 'function' ? opts.log : () => {};

  const clients = new Set();
  let started = false;
  let heartbeat = null;
  let unsubscribeService = null;
  let activeToken = '';
  let tokenSource = null;
  let tokenLogged = false;

  function resolveToken() {
    if (activeToken) return;
    const configured = contracts.cleanText(opts.token, 1024);
    const fromEnv = contracts.cleanText(process.env[TOKEN_ENV], 1024);
    if (configured) {
      activeToken = configured;
      tokenSource = 'option';
    } else if (fromEnv) {
      activeToken = fromEnv;
      tokenSource = 'environment';
    } else {
      activeToken = crypto.randomBytes(32).toString('base64url');
      tokenSource = 'generated';
      if (!tokenLogged) {
        tokenLogged = true;
        safeLog(log, `[ldr-ws] generated bearer token (shown once): ${activeToken}`);
      }
    }
  }

  /* --------------------------- connection lifecycle --------------------------- */

  function removeClient(client) {
    if (!client) return;
    client.closed = true;
    client.buffer = null;
    clients.delete(client);
  }

  function endClient(client, code, graceful) {
    if (!client || client.closed) return;
    removeClient(client);
    if (graceful) writeFrame(client, closeFrame(code));
    try { client.socket.end(); } catch (_) { /* gone */ }
    if (!graceful) {
      try { client.socket.destroy(); } catch (_) { /* gone */ }
      return;
    }
    // Give the close frame a moment to flush, then reap the socket.
    const guard = setTimeout(() => {
      try { client.socket.destroy(); } catch (_) { /* gone */ }
    }, 500);
    if (typeof guard.unref === 'function') guard.unref();
  }

  function rejectUpgrade(socket, statusCode, extraHeaders) {
    if (!socket || socket.destroyed) return;
    const lines = [
      `HTTP/1.1 ${statusCode} ${REASONS[statusCode] || 'Error'}`,
      'Connection: close',
      'Content-Length: 0',
      'Cache-Control: no-store'
    ];
    if (extraHeaders) {
      for (const [name, value] of Object.entries(extraHeaders)) {
        // Only fixed, caller-controlled header values reach this function.
        lines.push(`${name}: ${value}`);
      }
    }
    lines.push('', '');
    try { socket.end(lines.join('\r\n')); } catch (_) { /* gone */ }
  }

  /* ------------------------------ frame parsing ------------------------------ */

  function handleFrame(client, frame) {
    switch (frame.opcode) {
      case OP_TEXT:
        if (!frame.fin) { endClient(client, CLOSE_UNSUPPORTED, true); return; }
        // Client text is parsed and validated; delivery to app code is optional
        // because the documented flow is server -> client (service events).
        if (frame.payload.length > MAX_FRAME_BYTES) { endClient(client, CLOSE_TOO_BIG, true); return; }
        return;
      case OP_CLOSE: {
        if (frame.payload.length === 1) { endClient(client, CLOSE_PROTOCOL, true); return; }
        let code = CLOSE_NORMAL;
        if (frame.payload.length >= 2) code = frame.payload.readUInt16BE(0);
        if (!isValidCloseCode(code)) code = CLOSE_PROTOCOL;
        endClient(client, code, true);
        return;
      }
      case OP_PING:
        writeFrame(client, buildFrame(OP_PONG, frame.payload));
        return;
      case OP_PONG:
        client.alive = true;
        return;
      default:
        // Binary, continuation and reserved opcodes are not negotiated here.
        endClient(client, CLOSE_UNSUPPORTED, true);
        return;
    }
  }

  function processBuffer(client) {
    while (!client.closed) {
      const buf = client.buffer;
      if (!buf || buf.length < 2) return;

      const first = buf[0];
      const second = buf[1];
      const fin = (first & 0x80) !== 0;
      const rsv = first & 0x70;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;

      if (rsv !== 0) { endClient(client, CLOSE_PROTOCOL, true); return; }

      if (length === 126) {
        if (buf.length < offset + 2) return;
        length = buf.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (buf.length < offset + 8) return;
        const wide = buf.readBigUInt64BE(offset);
        offset += 8;
        if (wide > BigInt(Number.MAX_SAFE_INTEGER)) { endClient(client, CLOSE_TOO_BIG, true); return; }
        length = Number(wide);
      }

      if (!masked) { endClient(client, CLOSE_PROTOCOL, true); return; }
      if (length > MAX_FRAME_BYTES) { endClient(client, CLOSE_TOO_BIG, true); return; }

      const needed = offset + 4 + length; // 4-byte masking key follows the length
      if (buf.length < needed) {
        // Refuse to let an incomplete frame grow without bound.
        if (buf.length > MAX_FRAME_BYTES + 64) { endClient(client, CLOSE_TOO_BIG, true); return; }
        return;
      }

      const mask = buf.subarray(offset, offset + 4);
      const payload = Buffer.from(buf.subarray(offset + 4, needed)); // copy before unmasking
      client.buffer = buf.subarray(needed);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];

      handleFrame(client, { fin, opcode, payload });
    }
  }

  function feed(client, chunk) {
    if (client.closed) return;
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    client.buffer = client.buffer && client.buffer.length ? Buffer.concat([client.buffer, data]) : data;
    if (client.buffer.length > MAX_FRAME_BYTES + 64) { endClient(client, CLOSE_TOO_BIG, true); return; }
    processBuffer(client);
  }

  /* --------------------------------- upgrade -------------------------------- */

  function requestAuthorized(req, url) {
    if (!activeToken) return false;
    const candidates = [bearerToken(req)];
    try {
      const queryToken = url && url.searchParams.get('token');
      if (queryToken) candidates.push(queryToken);
    } catch (_) { /* no query token */ }
    for (const value of candidates) {
      if (value && tokenMatches(value, activeToken)) return true;
    }
    return false;
  }

  function onUpgrade(req, socket, head) {
    try {
      let url;
      try { url = new URL(String(req.url || ''), 'http://localhost'); } catch (_) {
        rejectUpgrade(socket, 400);
        return;
      }
      // Not our endpoint: stay silent so another upgrade listener can handle it.
      if (url.pathname !== WS_PATH) return;

      if (!started) { rejectUpgrade(socket, 503); return; }

      const headerHost = hostFromHeader(req.headers && req.headers.host);
      if (headerHost && !isLoopbackHost(headerHost)) { rejectUpgrade(socket, 403); return; }

      const upgrade = String((req.headers && req.headers.upgrade) || '').toLowerCase();
      const connection = String((req.headers && req.headers.connection) || '').toLowerCase();
      const version = String((req.headers && req.headers['sec-websocket-version']) || '');
      const key = String((req.headers && req.headers['sec-websocket-key']) || '');
      let keyBytes = null;
      try { keyBytes = Buffer.from(key, 'base64'); } catch (_) { /* invalid */ }

      if (upgrade !== 'websocket' || !/(?:^|,)\s*upgrade\s*(?:,|$)/.test(connection) ||
          version !== '13' || !keyBytes || keyBytes.length !== 16) {
        rejectUpgrade(socket, 400);
        return;
      }

      if (!requestAuthorized(req, url)) {
        rejectUpgrade(socket, 401, { 'www-authenticate': 'Bearer' });
        return;
      }
      if (clients.size >= MAX_CLIENTS) { rejectUpgrade(socket, 503); return; }

      const accept = acceptKey(key);
      const response = [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        ''
      ].join('\r\n');
      try { socket.setNoDelay(true); } catch (_) { /* optional */ }
      try { socket.write(response); } catch (_) { try { socket.destroy(); } catch (__) {} return; }

      const client = {
        id: contracts.makeId('ws'),
        socket,
        buffer: Buffer.alloc(0),
        alive: true,
        closed: false
      };
      clients.add(client);

      socket.on('data', (chunk) => {
        try { feed(client, chunk); } catch (_) { endClient(client, CLOSE_PROTOCOL, true); }
      });
      socket.on('close', () => removeClient(client));
      socket.on('error', () => removeClient(client));
      if (head && head.length) {
        try { feed(client, head); } catch (_) { endClient(client, CLOSE_PROTOCOL, true); }
      }
    } catch (_) {
      try { if (socket && !socket.destroyed) socket.end(); } catch (__) { /* gone */ }
    }
  }

  /* ---------------------------- service event bridge ------------------------ */

  function subscribeService() {
    if (!service) return null;
    const handler = (payload) => { push(payload); };
    try {
      if (typeof service.onEvent === 'function') {
        const off = service.onEvent(handler);
        return typeof off === 'function' ? off : null;
      }
      if (typeof service.subscribe === 'function') {
        const off = service.subscribe(handler);
        return typeof off === 'function' ? off : null;
      }
      if (typeof service.on === 'function') {
        const event = contracts.EVENTS.run; // 'ldr:event'
        service.on(event, handler);
        if (typeof service.off === 'function') return () => service.off(event, handler);
        if (typeof service.removeListener === 'function') return () => service.removeListener(event, handler);
      }
    } catch (err) {
      safeLog(log, `[ldr-ws] service event subscription failed: ${err && err.message ? err.message : String(err)}`);
    }
    return null;
  }

  /* -------------------------------- heartbeat ------------------------------- */

  function heartbeatTick() {
    try {
      for (const client of Array.from(clients)) {
        if (!client.alive) { endClient(client, CLOSE_GOING_AWAY, false); continue; }
        client.alive = false;
        writeFrame(client, buildFrame(OP_PING, Buffer.alloc(0)));
      }
    } catch (err) {
      safeLog(log, `[ldr-ws] heartbeat error: ${err && err.message ? err.message : String(err)}`);
    }
  }

  /* -------------------------------- public API ------------------------------ */

  function status() {
    try {
      return {
        running: !!started,
        path: WS_PATH,
        clients: clients.size,
        maxClients: MAX_CLIENTS,
        frameLimitBytes: MAX_FRAME_BYTES,
        heartbeatMs: HEARTBEAT_MS,
        tokenConfigured: !!activeToken,
        tokenSource: tokenSource,
        httpListening: !!(httpServer && httpServer.listening),
        loopbackOnly: true
      };
    } catch (_) {
      return {
        running: false, path: WS_PATH, clients: 0, maxClients: MAX_CLIENTS,
        frameLimitBytes: MAX_FRAME_BYTES, heartbeatMs: HEARTBEAT_MS,
        tokenConfigured: false, tokenSource: null, httpListening: false,
        loopbackOnly: true
      };
    }
  }

  function start() {
    try {
      if (started) return status();
      if (!httpServer) {
        safeLog(log, '[ldr-ws] start() requires an http.Server; not started.');
        return status();
      }
      resolveToken();
      httpServer.addListener('upgrade', onUpgrade);
      unsubscribeService = subscribeService();
      heartbeat = setInterval(heartbeatTick, HEARTBEAT_MS);
      if (typeof heartbeat.unref === 'function') heartbeat.unref();
      started = true;
      safeLog(log, `[ldr-ws] upgrade handler attached at ${WS_PATH}`);
    } catch (err) {
      safeLog(log, `[ldr-ws] start failed: ${err && err.message ? err.message : String(err)}`);
    }
    return status();
  }

  function stop() {
    try {
      if (!started) return status();
      started = false;
      try { httpServer.removeListener('upgrade', onUpgrade); } catch (_) { /* gone */ }
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (unsubscribeService) {
        try { unsubscribeService(); } catch (_) { /* gone */ }
        unsubscribeService = null;
      }
      for (const client of Array.from(clients)) endClient(client, CLOSE_GOING_AWAY, true);
      clients.clear();
      safeLog(log, '[ldr-ws] stopped');
    } catch (err) {
      safeLog(log, `[ldr-ws] stop failed: ${err && err.message ? err.message : String(err)}`);
    }
    return status();
  }

  /** Broadcast a payload as one text frame to every authenticated client. */
  function push(payload) {
    try {
      if (clients.size === 0) return 0;
      let text;
      try { text = typeof payload === 'string' ? payload : JSON.stringify(payload); }
      catch (_) { text = String(payload); }
      const data = Buffer.from(text == null ? '' : String(text));
      if (data.length > MAX_FRAME_BYTES) {
        safeLog(log, '[ldr-ws] dropped an oversized broadcast frame.');
        return 0;
      }
      const frame = buildFrame(OP_TEXT, data);
      let sent = 0;
      for (const client of clients) if (writeFrame(client, frame)) sent += 1;
      return sent;
    } catch (err) {
      safeLog(log, `[ldr-ws] push failed: ${err && err.message ? err.message : String(err)}`);
      return 0;
    }
  }

  return { start, stop, status, push };
}

module.exports = {
  createWsServer,
  WS_PATH,
  MAX_FRAME_BYTES,
  MAX_CLIENTS,
  HEARTBEAT_MS,
  isLoopbackHost,
  buildFrame
};
