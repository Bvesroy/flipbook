/* ============================================================================
   Local Deep Research bridge — minimal MCP server over stdio.

   A dependency-free JSON-RPC 2.0 server that speaks newline-delimited JSON on
   an injected stdin/stdout pair. It is for LOCAL use only: it never opens a
   socket, never binds a port and never reads anything except the stream it was
   handed. stdout carries JSON lines and nothing else; diagnostics go to the
   caller-supplied `log` (stderr by default).

   Security rails (every one of them is mandatory, not best-effort):
     - a hard 1 MB ceiling on a single message, with discard-until-newline;
     - JSON.parse in a try/catch with a spec-correct parse error response;
     - every research question passes through contracts.normalizeQuery;
     - every URL-shaped string in every tool result is re-validated through
       contracts.assertPublicUrl (file:, javascript:, credentials and private
       hosts are removed rather than forwarded);
     - get_configuration drops secret-named keys at any depth and redacts
       values that look like credentials, so no API key can escape.

   The service is the object from `../service.js`. This module does not create
   it; it only calls documented methods and tolerates their canonical envelope
   ({ ok, value } / { ok:false, error, code }).
   ========================================================================== */

'use strict';

const contracts = require('../contracts');

const SERVER_NAME = 'flipbook-ldr-mcp';
const SERVER_VERSION = '1.0.0';
const PROTOCOL_VERSION = '2024-11-05';
const MAX_MESSAGE_BYTES = 1024 * 1024; // 1 MB

/* JSON-RPC 2.0 error codes. */
const RPC = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603
});

/* -------------------------------------------------------------------------- *
 * Tool catalogue (JSON Schema draft 2020-12)
 * -------------------------------------------------------------------------- */

const SCHEMA = 'https://json-schema.org/draft/2020-12/schema';

function strSchema(description) {
  return { type: 'string', description };
}

function objectSchema(properties, required) {
  const schema = {
    $schema: SCHEMA,
    type: 'object',
    properties,
    additionalProperties: false
  };
  if (required && required.length) schema.required = required;
  return schema;
}

const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'search',
    description: 'Search one LDR engine (or "meta" for all) for web results.',
    inputSchema: objectSchema({
      engine: strSchema('Engine id (e.g. wikipedia, brave, meta). Defaults to meta.'),
      query: strSchema('The research question.')
    }, ['query'])
  },
  {
    name: 'quick_research',
    description: 'Produce a quick summary of a research question.',
    inputSchema: objectSchema({ query: strSchema('The research question.') }, ['query'])
  },
  {
    name: 'detailed_research',
    description: 'Run the detailed-research strategy on a question.',
    inputSchema: objectSchema({ query: strSchema('The research question.') }, ['query'])
  },
  {
    name: 'generate_report',
    description: 'Generate a structured markdown report on a question.',
    inputSchema: objectSchema({ query: strSchema('The research question.') }, ['query'])
  },
  {
    name: 'analyze_documents',
    description: 'Analyze the documents in a book against a question.',
    inputSchema: objectSchema({
      query: strSchema('The question to ask the documents.'),
      bookId: strSchema('Identifier of the book whose documents are analyzed.')
    }, ['query', 'bookId'])
  },
  {
    name: 'list_search_engines',
    description: 'List the available LDR search engines.',
    inputSchema: objectSchema({}, [])
  },
  {
    name: 'list_strategies',
    description: 'List the available LDR research strategies.',
    inputSchema: objectSchema({}, [])
  },
  {
    name: 'get_configuration',
    description: 'Return the non-secret LDR configuration (keys/tokens are hidden).',
    inputSchema: objectSchema({}, [])
  }
]);

const TOOL_NAMES = new Set(TOOL_DEFINITIONS.map((tool) => tool.name));

/* Maps an MCP tool name to a service strategy id. */
const STRATEGY_FOR_TOOL = Object.freeze({
  quick_research: 'quick-summary',
  detailed_research: 'detailed-research',
  generate_report: 'report-generation',
  analyze_documents: 'document-analysis'
});

/* -------------------------------------------------------------------------- *
 * Security helpers
 * -------------------------------------------------------------------------- */

/** URL-shaped substrings: scheme://..., bare //host, or an unsafe scheme. */
const URL_GLOBAL = /\b(?:https?:\/\/[^\s"'<>]+|file:\/\/[^\s"'<>]*|javascript:[^\s"'<>]*|data:[^\s"'<>]*|vbscript:[^\s"'<>]*|ftp:\/\/[^\s"'<>]+|\/\/[^\s"'<>]+)/gi;

/**
 * Re-validate every URL-shaped substring in a piece of text. A URL that fails
 * the public-URL guard is removed (empty string) rather than passed through.
 */
function scrubString(text) {
  return String(text).replace(URL_GLOBAL, (match) => {
    try {
      return contracts.assertPublicUrl(match);
    } catch (_) {
      return '';
    }
  });
}

/** Recursively scrub every string in a tool result through assertPublicUrl. */
function scrubUrls(value) {
  if (typeof value === 'string') return scrubString(value);
  if (Array.isArray(value)) return value.map(scrubUrls);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = scrubUrls(value[key]);
    return out;
  }
  return value;
}

/** Key names whose values must never leave the process. */
const SECRET_KEY = /(?:key|token|password|passwd|pwd|secret|credential|authorization|bearer)/i;
/** Words that, appearing inside a string value, mark it as a credential. */
const SECRET_VALUE = /(?:api[-_ ]?key|secret|token|password|passwd|credential|authorization|bearer)/i;

/**
 * Build a configuration view that contains only non-secret keys and values.
 * Secret-named keys are dropped at any depth; surviving string values that
 * look like credentials are replaced with '[redacted]'.
 */
function sanitizeConfig(value, key = '') {
  if (SECRET_KEY.test(key)) return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeConfig(item, '')).filter((item) => item !== undefined);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      const clean = sanitizeConfig(childValue, childKey);
      if (clean !== undefined) out[childKey] = clean;
    }
    return out;
  }
  if (typeof value === 'string') {
    return SECRET_VALUE.test(value) ? '[redacted]' : value;
  }
  return value;
}

/* -------------------------------------------------------------------------- *
 * Errors
 * -------------------------------------------------------------------------- */

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

/** A tool-level failure is reported as an isError result, not a JSON-RPC error. */
class ToolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolError';
  }
}

/** Logging is optional and must never break a request. */
function safeLog(log, message) {
  try {
    log(message);
  } catch (_) {
    /* logging is optional */
  }
}

/* -------------------------------------------------------------------------- *
 * Factory
 * -------------------------------------------------------------------------- */

/**
 * @param {object} options
 * @param {object} options.service - the LDR service instance (mandatory).
 * @param {import('stream').Readable} [options.stdin]  - JSON-line input.
 * @param {import('stream').Writable} [options.stdout] - JSON-line output.
 * @param {(message: string) => void} [options.log]    - diagnostics sink.
 * @returns {{ start(): void, stop(): void, status(): object }}
 */
function createMcpServer({ service, stdin = process.stdin, stdout = process.stdout, log } = {}) {
  const input = stdin;
  const output = stdout;
  const emitLog = typeof log === 'function'
    ? log
    : (message) => {
        try { process.stderr.write(`[ldr-mcp] ${message}\n`); } catch (_) { /* ignore */ }
      };

  let started = false;
  let pending = Buffer.alloc(0);
  let discarding = false;

  /* ---- low-level response writers (stdout is JSON-lines only) ---- */

  function writeMessage(message) {
    try {
      output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      safeLog(emitLog, `failed to write response: ${error && error.message ? error.message : String(error)}`);
    }
  }

  function sendResult(id, result) {
    writeMessage({ jsonrpc: '2.0', id, result });
  }

  function sendError(id, code, message) {
    writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
  }

  /* ---- service invocation ---- */

  async function callService(method, params) {
    const fn = service && typeof service[method] === 'function' ? service[method] : null;
    if (!fn) throw new ToolError(`Service method "${method}" is not available.`);
    return fn.call(service, params);
  }

  /** Normalise a required query argument, or raise a tool-level error. */
  function queryFrom(args, field = 'query') {
    if (!args || typeof args[field] !== 'string' && typeof args[field] !== 'number') {
      throw new ToolError(`The "${field}" argument is required.`);
    }
    try {
      return contracts.normalizeQuery(args[field]);
    } catch (error) {
      throw new ToolError(error && error.message ? error.message : 'Invalid query.');
    }
  }

  /** Turn a canonical service envelope into either content or a ToolError. */
  function unwrap(envelope) {
    if (envelope && typeof envelope === 'object' && envelope.ok === false) {
      throw new ToolError(envelope.error || envelope.code || 'The request failed.');
    }
    if (envelope && typeof envelope === 'object' && Object.prototype.hasOwnProperty.call(envelope, 'value')) {
      return envelope.value;
    }
    return envelope;
  }

  function toText(value) {
    if (typeof value === 'string') return value;
    if (value === undefined) return '';
    try {
      return JSON.stringify(value, null, 2);
    } catch (_) {
      return String(value);
    }
  }

  /* ---- tools/call dispatch ---- */

  async function runTool(name, rawArgs) {
    const args = rawArgs == null ? {} : rawArgs;
    if (typeof args !== 'object' || Array.isArray(args)) {
      throw new ToolError('The "arguments" value must be an object.');
    }

    let envelope;
    switch (name) {
      case 'search': {
        const query = queryFrom(args);
        const engine = Object.prototype.hasOwnProperty.call(args, 'engine')
          ? contracts.cleanText(args.engine, 80)
          : 'meta';
        envelope = await callService('search', { engine, query });
        break;
      }
      case 'quick_research':
      case 'detailed_research':
      case 'generate_report':
      case 'analyze_documents': {
        const query = queryFrom(args);
        const params = { strategy: STRATEGY_FOR_TOOL[name], query };
        if (name === 'analyze_documents') {
          if (typeof args.bookId !== 'string' || !args.bookId.trim()) {
            throw new ToolError('The "bookId" argument is required.');
          }
          params.bookId = contracts.cleanText(args.bookId, 200);
        }
        envelope = await callService('run', params);
        break;
      }
      case 'list_search_engines':
        envelope = await callService('listEngines');
        break;
      case 'list_strategies':
        envelope = await callService('listStrategies');
        break;
      case 'get_configuration': {
        const configEnvelope = await callService('configGet');
        const value = unwrap(configEnvelope);
        return { ok: true, value: sanitizeConfig(value) };
      }
      default:
        throw new ToolError(`Unknown tool "${name}".`);
    }

    const value = unwrap(envelope);
    return { ok: true, value: scrubUrls(value) };
  }

  /* ---- method dispatch ---- */

  async function dispatch(method, params) {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
        };

      case 'ping':
        return {};

      case 'shutdown':
        // Acknowledged only. Lifecycle stays with the owner via stop().
        safeLog(emitLog, 'shutdown request received');
        return {};

      case 'tools/list':
        return { tools: TOOL_DEFINITIONS.map((tool) => ({ ...tool })) };

      case 'tools/call': {
        if (!params || typeof params.name !== 'string' || !TOOL_NAMES.has(params.name)) {
          throw new RpcError(RPC.INVALID_PARAMS, 'Unknown or missing tool name.');
        }
        try {
          const result = await runTool(params.name, params.arguments);
          return { content: [{ type: 'text', text: toText(result) }] };
        } catch (error) {
          const message = error && error.message ? error.message : String(error);
          return { isError: true, content: [{ type: 'text', text: message }] };
        }
      }

      default:
        throw new RpcError(RPC.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  /* ---- stream framing ---- */

  function handleLine(buffer) {
    let text = buffer.toString('utf8');
    if (text.endsWith('\r')) text = text.slice(0, -1);
    if (!text.trim()) return; // tolerate blank keepalive lines

    let message;
    try {
      message = JSON.parse(text);
    } catch (_) {
      sendError(null, RPC.PARSE_ERROR, 'Parse error');
      return;
    }

    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      const id = message && Object.prototype.hasOwnProperty.call(message, 'id') ? message.id : null;
      sendError(id, RPC.INVALID_REQUEST, 'Invalid Request');
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    const id = hasId ? message.id : null;
    // A notification (no id) gets no response, but is still dispatched.
    Promise.resolve()
      .then(() => dispatch(message.method, message.params))
      .then((result) => { if (hasId) sendResult(id, result); })
      .catch((error) => {
        if (error instanceof RpcError) {
          if (hasId) sendError(id, error.code, error.message);
        } else {
          const detail = error && error.message ? error.message : String(error);
          safeLog(emitLog, `internal error: ${detail}`);
          if (hasId) sendError(id, RPC.INTERNAL_ERROR, 'Internal error');
        }
      });
  }

  function processChunk(chunk) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let newline;
    while ((newline = pending.indexOf(0x0A)) !== -1) {
      const line = pending.subarray(0, newline);
      pending = pending.subarray(newline + 1);
      if (line.length > MAX_MESSAGE_BYTES) {
        sendError(null, RPC.INVALID_REQUEST, 'Message too large');
      } else {
        handleLine(line);
      }
    }
    if (pending.length > MAX_MESSAGE_BYTES) {
      // Discard the rest of this oversized frame up to its newline.
      pending = Buffer.alloc(0);
      discarding = true;
    }
  }

  function onData(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    if (discarding) {
      const newline = buf.indexOf(0x0A);
      if (newline === -1) return;
      discarding = false;
      sendError(null, RPC.INVALID_REQUEST, 'Message too large');
      processChunk(buf.subarray(newline + 1));
      return;
    }
    processChunk(buf);
  }

  function onError(error) {
    safeLog(emitLog, `stdin error: ${error && error.message ? error.message : String(error)}`);
  }

  /* ---- public lifecycle ---- */

  function start() {
    if (started) return;
    if (!input || typeof input.on !== 'function') {
      throw new TypeError('createMcpServer requires a readable stdin stream.');
    }
    if (!output || typeof output.write !== 'function') {
      throw new TypeError('createMcpServer requires a writable stdout stream.');
    }
    started = true;
    input.on('data', onData);
    input.on('error', onError);
    safeLog(emitLog, `started (${SERVER_NAME} ${SERVER_VERSION}, ${PROTOCOL_VERSION})`);
  }

  function stop() {
    if (!started) return;
    started = false;
    if (typeof input.removeListener === 'function') {
      input.removeListener('data', onData);
      input.removeListener('error', onError);
    }
    pending = Buffer.alloc(0);
    discarding = false;
    safeLog(emitLog, 'stopped');
  }

  function status() {
    return {
      running: started,
      name: SERVER_NAME,
      version: SERVER_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      transport: 'stdio',
      tools: TOOL_DEFINITIONS.length,
      maxMessageBytes: MAX_MESSAGE_BYTES
    };
  }

  return { start, stop, status };
}

module.exports = { createMcpServer, TOOL_DEFINITIONS, PROTOCOL_VERSION, MAX_MESSAGE_BYTES };
