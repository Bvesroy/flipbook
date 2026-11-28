#!/usr/bin/env node
/**
 * tools/flipbook-mcp-stdio.js
 *
 * The stdio bridge for agents that only speak stdio (Claude Code, Codex,
 * OpenCode's local mode, Cursor's command transport).
 *
 * It is a relay, not a second implementation. The tools, resources, permissions
 * and operation log all live in the running Flipbook process; this process
 * forwards MCP requests to that process's Streamable HTTP endpoint and writes
 * the answers back on stdout. One tool surface, one permission policy, one audit
 * trail — whichever transport an agent picks.
 *
 * Connection resolution, in order:
 *   1. FLIPBOOK_MCP_URL / FLIPBOOK_MCP_TOKEN environment variables
 *   2. --url / --token command-line flags
 *   3. ~/.flipbook/mcp.json (written by the app on startup)
 *   4. <FLIPBOOK_USER_DATA or the platform default>/mcp/connection.json
 *
 * Nothing but MCP messages ever goes to stdout; diagnostics go to stderr.
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListPromptsRequestSchema
} = require('@modelcontextprotocol/sdk/types.js');

const LOG_PREFIX = '[flipbook-mcp-stdio]';

function note(message) {
  process.stderr.write(`${LOG_PREFIX} ${message}\n`);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) out.url = argv[++i];
    else if (arg === '--token' && argv[i + 1]) out.token = argv[++i];
    else if (arg === '--connection-file' && argv[i + 1]) out.connectionFile = argv[++i];
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

function candidateFiles(explicit) {
  const files = [];
  if (explicit) files.push(explicit);
  if (process.env.FLIPBOOK_MCP_CONNECTION_FILE) files.push(process.env.FLIPBOOK_MCP_CONNECTION_FILE);
  files.push(path.join(os.homedir(), '.flipbook', 'mcp.json'));
  if (process.env.FLIPBOOK_USER_DATA) {
    files.push(path.join(process.env.FLIPBOOK_USER_DATA, 'mcp', 'connection.json'));
  }
  files.push(path.join(os.homedir(), 'Library', 'Application Support', 'FlipBook', 'mcp', 'connection.json'));
  files.push(path.join(os.homedir(), '.config', 'FlipBook', 'mcp', 'connection.json'));
  return files;
}

function readConnection(explicit) {
  for (const file of candidateFiles(explicit)) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.http && parsed.http.url) {
        return {
          url: parsed.http.url,
          token: (parsed.http.headers && parsed.http.headers.Authorization
            ? String(parsed.http.headers.Authorization).replace(/^Bearer\s+/i, '')
            : null) || parsed.token || null,
          source: file
        };
      }
    } catch (_) {
      /* try the next candidate */
    }
  }
  return null;
}

function resolveConnection(flags) {
  const url = flags.url || process.env.FLIPBOOK_MCP_URL;
  const token = flags.token || process.env.FLIPBOOK_MCP_TOKEN;
  if (url && token) return { url, token, source: 'environment' };
  const file = readConnection(flags.connectionFile);
  if (file) {
    return {
      url: url || file.url,
      token: token || file.token,
      source: file.source
    };
  }
  if (url && !token) return { url, token: null, source: 'environment' };
  return null;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(
      [
        'Flipbook MCP stdio bridge',
        '',
        '  node tools/flipbook-mcp-stdio.js [--url http://127.0.0.1:7333/mcp] [--token <token>]',
        '',
        'Environment: FLIPBOOK_MCP_URL, FLIPBOOK_MCP_TOKEN, FLIPBOOK_MCP_CONNECTION_FILE, FLIPBOOK_USER_DATA',
        ''
      ].join('\n')
    );
    return;
  }

  const connection = resolveConnection(flags);
  if (!connection || !connection.url) {
    note('no Flipbook MCP endpoint found. Start Flipbook, then reconnect.');
    note('looked in: ' + candidateFiles(flags.connectionFile).join(', '));
    process.exit(2);
  }
  if (!connection.token) {
    note(`no bearer token found for ${connection.url}. Read it from the connection file or pass --token.`);
    process.exit(2);
  }

  note(`relaying to ${connection.url} (from ${connection.source})`);

  const upstream = new Client({ name: 'flipbook-stdio-bridge', version: '1.0.0' }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: { headers: { Authorization: `Bearer ${connection.token}` } }
  });

  try {
    await upstream.connect(transport);
  } catch (err) {
    note(`could not reach Flipbook at ${connection.url}: ${err.message}`);
    note('Is Flipbook running? The HTTP transport starts with the app.');
    process.exit(3);
  }

  const server = new Server(
    { name: 'flipbook', version: '1.0.0', title: 'FlipBook (stdio bridge)' },
    { capabilities: { tools: {}, resources: {}, prompts: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    const result = await upstream.listTools(request.params ? { cursor: request.params.cursor } : undefined);
    return result;
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const result = await upstream.callTool(
      { name: request.params.name, arguments: request.params.arguments || {} },
      undefined,
      { timeout: 10 * 60 * 1000, resetTimeoutOnProgress: true }
    );
    return result;
  });

  server.setRequestHandler(ListResourcesRequestSchema, async (request) => {
    const result = await upstream.listResources(request.params ? { cursor: request.params.cursor } : undefined);
    return result;
  });

  server.setRequestHandler(ListResourceTemplatesRequestSchema, async (request) => {
    const result = await upstream.listResourceTemplates(request.params ? { cursor: request.params.cursor } : undefined);
    return result;
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const result = await upstream.readResource({ uri: request.params.uri });
    return result;
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: [] }));

  const stdio = new StdioServerTransport();
  await server.connect(stdio);
  note('ready');

  const shutdown = async (signal) => {
    note(`${signal}; closing`);
    try {
      await server.close();
    } catch (_) {
      /* nothing to do */
    }
    try {
      await upstream.close();
    } catch (_) {
      /* nothing to do */
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.stdin.on('close', () => void shutdown('stdin closed'));
}

main().catch((err) => {
  note(`fatal: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
