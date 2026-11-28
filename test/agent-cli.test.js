/**
 * test/agent-cli.test.js
 *
 * The CLI as a shell user meets it: a real process, real exit codes, real JSON
 * on stdout. The binary is the same one `npm bin` installs, and the local mode
 * runs the app's own engine headlessly — so this test would fail if the CLI ever
 * grew a second implementation of the library.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { makePdf, PAGE_TEXTS } = require('./mcp-harness');

const REPO = path.join(__dirname, '..');
const CLI = path.join(REPO, 'bin', 'flipbook');

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-cli-'));
  const userData = path.join(root, 'userData');
  const incoming = path.join(root, 'incoming');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(incoming, { recursive: true });
  fs.mkdirSync(path.join(userData, 'mcp'), { recursive: true });
  fs.writeFileSync(
    path.join(userData, 'mcp', 'config.json'),
    JSON.stringify({ permissions: { mode: 'full' }, roots: { importRoots: [incoming], exportRoots: [root] } }, null, 2)
  );
  return { root, userData, incoming };
}

/** Run the CLI in local mode, exactly as `flipbook --local …` would. */
function run(space, args) {
  const result = spawnSync(CLI, ['--local', '--json', ...args], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 120000,
    env: {
      ...process.env,
      FLIPBOOK_AGENT_USER_DATA: space.userData,
      FLIPBOOK_CLI_LOCAL: '1',
      FLIPBOOK_MCP_HOME: space.root
    }
  });
  let json = null;
  const text = (result.stdout || '').trim();
  if (text) {
    try {
      json = JSON.parse(text);
    } catch (_) {
      json = null;
    }
  }
  return { status: result.status, stdout: text, stderr: (result.stderr || '').trim(), json };
}

test('the CLI drives a library and reports in JSON with honest exit codes', async (t) => {
  const space = workspace();
  t.after(() => fs.rmSync(space.root, { recursive: true, force: true }));

  const status = run(space, ['status']);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.json.ok, true);
  assert.equal(status.json.data.mcp.permissions.mode, 'full');
  assert.ok(status.json.data.mcp.permissions.granted.includes('library:write'));
  assert.equal(typeof status.json.data.library.books, 'number');

  const pdf = await makePdf(path.join(space.incoming, 'cli-book.pdf'), PAGE_TEXTS.slice(0, 2));
  const imported = run(space, ['import', pdf]);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.json.data.imported, true);
  const bookId = imported.json.data.bookId;

  const books = run(space, ['books', 'list', '--limit', '5']);
  assert.equal(books.status, 0);
  assert.equal(books.json.data.books.length, 1);

  const search = run(space, ['search', 'cartographer', '--limit', '5']);
  assert.equal(search.status, 0);
  assert.ok(search.json.data.items.length >= 1, 'a fresh import must be searchable from the CLI');

  const one = run(space, ['books', 'get', String(bookId)]);
  assert.equal(one.status, 0);
  assert.equal(one.json.data.book.id, bookId);

  // Usage errors are 2, missing things 3, unconfirmed destructive calls 6.
  assert.equal(run(space, ['books', 'get']).status, 2);
  assert.equal(run(space, ['nonsense']).status, 2);
  assert.equal(run(space, ['books', 'get', '987654']).status, 3);

  const refused = run(space, ['books', 'delete', String(bookId)]);
  assert.equal(refused.status, 6, 'a destructive op without a token must exit 6');
  assert.equal(refused.json.error.code, 'CONFIRMATION_REQUIRED');

  // An unknown flag is a usage error, not a silently ignored argument.
  const unknown = run(space, ['books', 'list', '--not-a-flag']);
  assert.equal(unknown.status, 2);

  const tools = run(space, ['tools', '--capability', 'library:read', '--limit', '5']);
  assert.equal(tools.status, 0);
  const listed = Array.isArray(tools.json.data) ? tools.json.data : tools.json.data.tools;
  assert.ok(listed.length > 0);
  assert.ok(listed.every((tool) => tool.capability === 'library:read'));
  assert.ok(listed.length <= 5, '--limit must be honoured');
});

test('the CLI human output is readable without a JSON flag', async (t) => {
  const space = workspace();
  t.after(() => fs.rmSync(space.root, { recursive: true, force: true }));

  const pdf = await makePdf(path.join(space.incoming, 'human.pdf'), PAGE_TEXTS.slice(0, 1));
  assert.equal(run(space, ['import', pdf]).status, 0);

  const result = spawnSync(CLI, ['--local', 'books', 'list'], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, FLIPBOOK_AGENT_USER_DATA: space.userData, FLIPBOOK_MCP_HOME: space.root }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /human\.pdf|Cartographer|ID/i, 'a table should have a header or the row');
  assert.ok(result.stdout.length > 40, 'human output should not be empty');
});

test('a stale connection file is skipped instead of trusted', async (t) => {
  // The common failure after a crash: the published file names a dead port while
  // an instance is serving. Dying on the file would be a false negative.
  const http = require('node:http');
  const { discover } = require('../main/cli/client');

  const server = http.createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const space = workspace();
  t.after(() => fs.rmSync(space.root, { recursive: true, force: true }));
  const write = (name, port) => {
    const file = path.join(space.root, name);
    fs.writeFileSync(
      file,
      JSON.stringify({ http: { url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: 'Bearer test-token' } } })
    );
    return file;
  };
  const dead = write('dead.json', 1);
  const live = write('live.json', server.address().port);

  const previous = process.env.FLIPBOOK_MCP_CONNECTION;
  t.after(() => {
    if (previous === undefined) delete process.env.FLIPBOOK_MCP_CONNECTION;
    else process.env.FLIPBOOK_MCP_CONNECTION = previous;
  });

  process.env.FLIPBOOK_MCP_CONNECTION = live;
  const found = await discover();
  assert.equal(found.source, live, 'a live file must be used');

  process.env.FLIPBOOK_MCP_CONNECTION = dead;
  const stale = await discover();
  assert.ok(stale.stale && stale.stale.length === 1, 'a dead file must be reported as stale');
  assert.match(stale.stale[0], /dead\.json/, 'the stale report must name the file');
});
