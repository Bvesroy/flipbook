/**
 * main/cli/client.js
 *
 * The transport the CLI speaks: REST against a running Flipbook, or the
 * gateway in-process for a headless library.
 *
 * The CLI never contains an operation. It names one and prints the answer, so a
 * `flipbook move-book` on the command line and a `tools/call` from Claude Code
 * run the same handler with the same permission check and the same audit record.
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_PORT = 7333;

/** Error carrying the protocol code so the CLI can choose an exit status. */
class CliError extends Error {
  constructor(code, message, details = null, hint = null) {
    super(message);
    this.code = code;
    this.details = details;
    this.hint = hint;
  }
}

/** Where a running instance publishes its port and token. */
function candidateConnectionFiles({ userData = null, home = null } = {}) {
  const files = [];
  // An explicit pointer is the whole answer: a caller that names a file is not
  // asking for a search, and tests need a closed set.
  if (process.env.FLIPBOOK_MCP_CONNECTION) return [process.env.FLIPBOOK_MCP_CONNECTION];
  if (userData) files.push(path.join(userData, 'mcp', 'connection.json'));
  if (process.env.FLIPBOOK_USER_DATA) files.push(path.join(process.env.FLIPBOOK_USER_DATA, 'mcp', 'connection.json'));
  if (process.env.FLIPBOOK_AGENT_USER_DATA) files.push(path.join(process.env.FLIPBOOK_AGENT_USER_DATA, 'mcp', 'connection.json'));
  files.push(path.join(home || os.homedir(), '.flipbook', 'mcp.json'));
  const platform = (() => {
    if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'flipbook');
    if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'flipbook');
    return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'flipbook');
  })();
  files.push(path.join(platform, 'mcp', 'connection.json'));
  return files;
}

/** Is anything answering health at this REST base? Short timeout, never throws. */
async function probe(rest, timeoutMs = 600) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${rest}/health`, { signal: controller.signal });
    return response.ok;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Find a live instance: the explicit flags first, then the published connection
 * files. A file that names a dead port is skipped rather than trusted — a stale
 * file is the common case after a crash, and dying on it while another instance
 * is serving would be a false negative.
 */
async function discover({ url = null, token = null, userData = null } = {}) {
  if (url && token) return { url, token, source: 'flags' };
  if (process.env.FLIPBOOK_MCP_URL && process.env.FLIPBOOK_MCP_TOKEN) {
    return { url: process.env.FLIPBOOK_MCP_URL, token: process.env.FLIPBOOK_MCP_TOKEN, source: 'env' };
  }
  const found = [];
  for (const file of candidateConnectionFiles({ userData })) {
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      continue;
    }
    const http = parsed && parsed.http;
    if (!http || !http.url || !http.headers) continue;
    const bearer = String(http.headers.Authorization || http.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!bearer) continue;
    found.push({
      url: url || http.url,
      token: token || bearer,
      source: file,
      rest: http.rest || http.url.replace(/\/mcp$/, '/v1')
    });
  }
  for (const candidate of found) {
    // eslint-disable-next-line no-await-in-loop
    if (await probe(candidate.rest)) return candidate;
  }
  if (found.length) {
    // Nothing answered. Keep the first for the error message and name every
    // file that turned out to be stale, so the fix is obvious.
    return { ...found[0], stale: found.map((entry) => `${entry.rest} (${entry.source})`) };
  }
  const fallback = url || `http://127.0.0.1:${DEFAULT_PORT}/mcp`;
  return { url: fallback, token: token || null, source: 'default', rest: fallback.replace(/\/mcp$/, '/v1') };
}

/**
 * An HTTP client bound to one instance.
 *
 * Every method returns the unwrapped payload and throws CliError on failure, so
 * command code is a straight line with no envelope handling.
 */
function createHttpClient({ url, token, timeoutMs = 120000, hint = null }) {
  const rest = String(url).replace(/\/mcp$/, '/v1').replace(/\/+$/, '');

  async function request(method, pathname, body = null, { timeout = timeoutMs, raw = false } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let response;
    try {
      response = await fetch(rest + pathname, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body ? { 'content-type': 'application/json' } : {})
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
    } catch (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') throw new CliError('TIMEOUT', `The request to ${rest} timed out after ${timeout} ms.`);
      throw new CliError('UNAVAILABLE', `Cannot reach Flipbook at ${rest}: ${err.message}`, null, hint || 'Is the app running with the MCP server enabled? Try `flipbook doctor`.');
    }
    clearTimeout(timer);
    const text = await response.text();
    if (raw) return { status: response.status, text };
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch (_) {
      throw new CliError('INTERNAL', `The server returned non-JSON (HTTP ${response.status}).`);
    }
    if (payload && payload.ok) return payload.data === undefined ? null : payload.data;
    const error = (payload && payload.error) || { code: 'INTERNAL', message: `HTTP ${response.status}` };
    throw new CliError(error.code, error.message, error.details || null, error.hint || null);
  }

  return {
    kind: 'http',
    rest,
    url,
    call: (name, args = {}) => request('POST', `/ops/${encodeURIComponent(name)}`, args),
    tools: () => request('GET', '/tools').then((data) => data.tools),
    resources: () => request('GET', '/resources').then((data) => data.resources),
    status: () => request('GET', '/status'),
    // /health answers with the status fields at the top level rather than under
    // `data`, so it is read whole instead of unwrapped.
    health: async () => {
      try {
        const response = await fetch(`${rest}/health`, { headers: { authorization: `Bearer ${token}` } });
        return await response.json();
      } catch (err) {
        throw new CliError('UNAVAILABLE', `Cannot reach Flipbook at ${rest}: ${err.message}`);
      }
    },
    events: (params = {}) => request('GET', `/events?${new URLSearchParams(params)}`),
    operations: (params = {}) => request('GET', `/operations?${new URLSearchParams(params)}`),
    request,
    /** Stream events as server-sent events, calling onEvent for each. */
    async follow({ since = 0, types = null } = {}, onEvent = () => {}) {
      const params = new URLSearchParams({ stream: '1', since: String(since) });
      if (types) params.set('types', types.join(','));
      const controller = new AbortController();
      const response = await fetch(`${rest}/events?${params}`, {
        headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
        signal: controller.signal
      }).catch((err) => {
        throw new CliError('UNAVAILABLE', `Cannot stream events from ${rest}: ${err.message}`);
      });
      if (!response.ok) throw new CliError('UNAVAILABLE', `The event stream refused the connection (HTTP ${response.status}).`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      return {
        stop: () => controller.abort(),
        async pump() {
          while (true) {
            // eslint-disable-next-line no-await-in-loop
            const { value, done } = await reader.read();
            if (done) return;
            buffer += decoder.decode(value, { stream: true });
            let index = buffer.indexOf('\n\n');
            while (index !== -1) {
              const chunk = buffer.slice(0, index);
              buffer = buffer.slice(index + 2);
              const dataLine = chunk.split('\n').find((line) => line.startsWith('data: '));
              if (dataLine) {
                try {
                  onEvent(JSON.parse(dataLine.slice(6)));
                } catch (_) {
                  /* a malformed frame is not worth aborting the stream */
                }
              }
              index = buffer.indexOf('\n\n');
            }
          }
        }
      };
    }
  };
}

/**
 * An in-process client over a headless library. Used by `flipbook --local` and
 * by the test suite, where no HTTP server exists.
 *
 * better-sqlite3 loads only under Electron's node, so this path is normally
 * reached through the `flipbook` shim, which re-execs the Electron binary with
 * ELECTRON_RUN_AS_NODE=1.
 */
function createLocalClient({ userData = null, mode = 'full', log = () => {} } = {}) {
  const { createHeadlessHost } = require('../agent/host');
  const { createMcpService } = require('../mcp/service');

  const services = createHeadlessHost({ userData, log, optional: ['settings', 'learn', 'journal', 'arxiv', 'annas', 'text'] });
  const mcp = createMcpService({ services, userData: services.userData, overrides: { permissions: { mode } }, log });
  const gateway = mcp.gateway;

  return {
    kind: 'local',
    rest: null,
    url: null,
    userData: services.userData,
    services,
    gateway,
    call: async (name, args = {}) => {
      const result = await gateway.invoke(name, args, { clientName: 'flipbook-cli' });
      if (result.ok) return result.data;
      throw new CliError(result.error.code, result.error.message, result.error.details, result.error.hint);
    },
    tools: async () => gateway.listTools(),
    resources: async () => gateway.listResources(),
    status: async () => gateway.status(),
    health: async () => ({ ...gateway.status(), tools: gateway.listTools().length }),
    events: async (params = {}) => gateway.invoke('list_events', { since: Number(params.since || 0), limit: Number(params.limit || 200) }, {}).then((r) => r.data),
    operations: async (params = {}) =>
      gateway.operations.history({ limit: Number(params.limit || 50), offset: Number(params.offset || 0), tool: params.tool || null, status: params.status || null }),
    async follow({ since = 0, types = null } = {}, onEvent = () => {}) {
      const subscription = gateway.events.subscribe(types ? { types } : null, onEvent, { since });
      return { stop: () => subscription.unsubscribe(), pump: () => new Promise(() => {}) };
    },
    close: () => {
      try {
        services.close();
      } catch (_) {}
    }
  };
}

/** Build whichever client the flags asked for. */
async function openClient({ local = false, url = null, token = null, userData = null, mode = null, log = () => {} } = {}) {
  if (local) {
    return createLocalClient({ userData, mode: mode || 'full', log });
  }
  const found = await discover({ url, token, userData });
  if (!found.token) {
    throw new CliError(
      'UNAUTHORIZED',
      'No bearer token found, so no request was sent.',
      { searched: candidateConnectionFiles({ userData }) },
      'Run `flipbook doctor` to see what was searched, or pass --token / set FLIPBOOK_MCP_TOKEN. Use --local to work on the library without the app running.'
    );
  }
  const client = createHttpClient({
    url: found.url,
    token: found.token,
    hint: found.stale
      ? `No instance answered. These connection file(s) are stale: ${found.stale.join(', ')}. Restart FlipBook to refresh them, or pass --url and --token.`
      : null
  });
  if (found.stale) client.stale = found.stale;
  return client;
}

module.exports = { openClient, createHttpClient, createLocalClient, discover, probe, candidateConnectionFiles, CliError, DEFAULT_PORT };
