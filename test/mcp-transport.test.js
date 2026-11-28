/**
 * test/mcp-transport.test.js
 *
 * The transports, the concurrency contract, and one full agent session.
 *
 * These tests use the same service graph as the app but talk to it the way an
 * agent actually does: over a socket with a bearer token, and through the stdio
 * bridge process that Claude Code or Cursor would spawn. What is being proven is
 * that transport choice does not change the answer, that parallel agents cannot
 * corrupt the library, and that a complete piece of work — import, read, search,
 * annotate, organise, journal, export — needs no window at all.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { createHarness } = require('./mcp-harness');

const ACCEPT = 'application/json, text/event-stream';

async function rpc(url, token, payload) {
  const headers = { 'content-type': 'application/json', accept: ACCEPT };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    json = { unparsed: text };
  }
  return { status: response.status, body: json, headers: response.headers };
}

async function startHttp(h, options = {}) {
  await h.mcp.stop();
  h.mcp.updateConfig({ transport: { http: { enabled: true, host: '127.0.0.1', port: options.port ?? 0 } } });
  const status = await h.mcp.start();
  if (!status.url) throw new Error(`HTTP transport did not start: ${status.error}`);
  return { url: status.url, token: h.mcp.auth.value(), status };
}

// ---------------------------------------------------------------------------
// HTTP transport: authentication, health, JSON-RPC, error shapes.
// ---------------------------------------------------------------------------

test('http transport authenticates before doing any work', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const http = await startHttp(h);
  const healthUrl = http.url.replace(/\/mcp$/, '/health');

  const health = await fetch(healthUrl);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.service, 'flipbook-mcp');
  assert.ok(healthBody.tools >= 30);

  const anonymous = await rpc(http.url, null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.error.code, 'UNAUTHORIZED');

  const wrong = await rpc(http.url, 'not-the-token', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(wrong.status, 401);

  const stream = await fetch(http.url, { headers: { authorization: `Bearer ${http.token}`, accept: ACCEPT } });
  assert.equal(stream.status, 405, 'a stateless endpoint must refuse a server-initiated stream');

  const missing = await fetch(http.url.replace('/mcp', '/nope'), { headers: { authorization: `Bearer ${http.token}` } });
  assert.equal(missing.status, 404);

  const malformed = await rpc(http.url, http.token, '{');
  assert.equal(malformed.status, 400);
});

test('http transport serves the full JSON-RPC surface', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const http = await startHttp(h);
  const imported = await h.expectOk('import_book', { path: h.pdfFile });

  const init = await rpc(http.url, http.token, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'http-test', version: '1' } }
  });
  assert.equal(init.status, 200);
  assert.ok(init.body.result.serverInfo.name === 'flipbook');

  const tools = await rpc(http.url, http.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = tools.body.result.tools.map((tool) => tool.name);
  assert.ok(names.includes('list_books'));

  const call = await rpc(http.url, http.token, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_book_details', arguments: { book_id: imported.book.id } }
  });
  const payload = JSON.parse(call.body.result.content[0].text);
  assert.equal(payload.ok, true);
  assert.equal(payload.data.book.id, imported.book.id);

  const failure = await rpc(http.url, http.token, {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'get_book_details', arguments: { book_id: 999 } }
  });
  const failurePayload = JSON.parse(failure.body.result.content[0].text);
  assert.equal(failurePayload.ok, false);
  assert.equal(failurePayload.error.code, 'NOT_FOUND');

  const resources = await rpc(http.url, http.token, { jsonrpc: '2.0', id: 5, method: 'resources/list' });
  assert.ok(resources.body.result.resources.length >= 8);

  const read = await rpc(http.url, http.token, {
    jsonrpc: '2.0',
    id: 6,
    method: 'resources/read',
    params: { uri: 'flipbook://pdf/' + imported.book.id + '/metadata' }
  });
  const body = JSON.parse(read.body.result.contents[0].text);
  assert.equal(body.ok, true);
  assert.equal(body.data.pageCount, 5);
});

// ---------------------------------------------------------------------------
// Concurrency: many agents, one library.
// ---------------------------------------------------------------------------

test('concurrent HTTP agents do not corrupt the library', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const http = await startHttp(h);
  const imported = await h.expectOk('import_book', { path: h.pdfFile });
  const bookId = imported.book.id;

  // Five agents, six calls each, all overlapping. Reads and writes are mixed on
  // purpose: the point is that the write lock is the store's business, not the
  // transport's.
  const agents = Array.from({ length: 5 }, (_, agent) => agent);
  const work = agents.flatMap((agent) =>
    [1, 2, 3, 4, 5].map((step) =>
      rpc(http.url, http.token, {
        jsonrpc: '2.0',
        id: agent * 100 + step,
        method: 'tools/call',
        params:
          step % 2 === 0
            ? { name: 'get_book_details', arguments: { book_id: bookId } }
            : { name: 'create_folder', arguments: { name: `Folder ${agent}-${step}` } }
      })
    )
  );

  const results = await Promise.all(work);
  assert.equal(results.length, 25);
  for (const result of results) {
    assert.equal(result.status, 200);
    const payload = JSON.parse(result.body.result.content[0].text);
    assert.equal(payload.ok, true, `a concurrent call failed: ${payload.error && payload.error.message}`);
  }

  const folders = h.store.listFolders().filter((folder) => String(folder.name).startsWith('Folder '));
  assert.equal(folders.length, 15, 'every concurrent create_folder must have produced exactly one folder');

  const integrity = h.store.getDb().prepare('PRAGMA integrity_check').get();
  assert.equal(Object.values(integrity)[0], 'ok');

  // The audit trail recorded all 25 calls plus the setup, each once.
  const logs = await h.expectOk('get_operation_logs', { limit: 200 });
  const creates = logs.operations.filter((row) => row.tool === 'create_folder' && row.ok);
  assert.equal(creates.length, 15);
  for (const row of creates) {
    assert.equal(row.status, 'ok');
    assert.ok(row.durationMs >= 0);
  }
});

test('concurrent writes on one book stay consistent', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const imported = await h.expectOk('import_book', { path: h.pdfFile });
  const bookId = imported.book.id;

  const writes = Array.from({ length: 12 }, (_, i) =>
    h.call('add_annotation', {
      book_id: bookId,
      page: 1 + (i % 5),
      type: 'sticky',
      x: 0.1 + i * 0.01,
      y: 0.2,
      note: `concurrent ${i}`
    })
  );
  const results = await Promise.all(writes);
  assert.equal(results.filter((result) => result.ok).length, 12);

  const sidecar = JSON.parse(fs.readFileSync(path.join(h.booksDir, `${bookId}.annotations.json`), 'utf8'));
  const stored = Array.isArray(sidecar) ? sidecar : sidecar.annotations || [];
  assert.equal(stored.length, 12, 'no annotation may be lost to a concurrent writer');

  const integrity = h.store.getDb().prepare('PRAGMA integrity_check').get();
  assert.equal(Object.values(integrity)[0], 'ok');
});

// ---------------------------------------------------------------------------
// stdio bridge: the path Claude Code, Codex and Cursor use.
// ---------------------------------------------------------------------------

test('the stdio bridge relays to the running app', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const http = await startHttp(h);
  const imported = await h.expectOk('import_book', { path: h.pdfFile });

  const bridge = spawn(process.execPath, [path.join(__dirname, '..', 'tools', 'flipbook-mcp-stdio.js')], {
    env: { ...process.env, FLIPBOOK_MCP_URL: http.url, FLIPBOOK_MCP_TOKEN: http.token, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const pending = new Map();
  let buffer = '';
  bridge.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (!line) continue;
      let message = null;
      try {
        message = JSON.parse(line);
      } catch (_) {
        continue;
      }
      if (message.id != null && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      }
    }
  });
  const stderr = [];
  bridge.stderr.on('data', (chunk) => stderr.push(chunk.toString('utf8')));

  const send = (payload) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`stdio bridge timed out; stderr: ${stderr.join('')}`)), 15000);
      pending.set(payload.id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      bridge.stdin.write(`${JSON.stringify(payload)}\n`);
    });

  t.after(() => {
    try {
      bridge.kill('SIGTERM');
    } catch (_) {}
  });

  const init = await send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' } }
  });
  assert.equal(init.result.serverInfo.name, 'flipbook');
  bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  const tools = await send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.ok(tools.result.tools.length >= 30);

  const call = await send({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'extract_pdf_text', arguments: { book_id: imported.book.id, pages: [1] } }
  });
  const payload = JSON.parse(call.result.content[0].text);
  assert.equal(payload.ok, true);
  assert.ok(payload.data.pages[0].text.includes('Cartographer'));

  const resources = await send({ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'flipbook://library/inventory' } });
  const inventory = JSON.parse(resources.result.contents[0].text);
  assert.equal(inventory.ok, true);
  assert.equal(inventory.data.totals.books, 1);
});

// ---------------------------------------------------------------------------
// End to end: one agent, one book, no window.
// ---------------------------------------------------------------------------

test('a full workflow runs without any visual step', async (t) => {
  const h = await createHarness({ withSecondPdf: true });
  t.after(() => h.cleanup());
  const http = await startHttp(h);
  let id = 0;
  const call = async (name, args) => {
    const result = await rpc(http.url, http.token, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
    const payload = JSON.parse(result.body.result.content[0].text);
    if (!payload.ok) throw new Error(`${name}: ${payload.error.code} ${payload.error.message}`);
    return payload.data;
  };

  // 1. Discover what the app can do.
  const status = await call('get_app_status', {});
  assert.equal(status.library.books, 0);

  // 2. Import two books.
  const first = await call('import_book', { path: h.pdfFile });
  const second = await call('import_book', { path: h.secondPdf });
  assert.equal((await call('list_books', {})).page.total, 2);

  // 3. Read one without a screenshot.
  const opened = await call('open_pdf', { book_id: first.book.id });
  assert.ok(opened.preview[0].text.length > 0);
  const text = await call('extract_pdf_text', { book_id: first.book.id, from_page: 1, to_page: 5 });
  assert.equal(text.pages.length, 5);

  // 4. Find a phrase and mark it.
  const hits = await call('search_pdf', { book_id: first.book.id, query: 'archive' });
  assert.ok(hits.hits >= 1);
  await call('add_annotation', { book_id: first.book.id, page: hits.pages[0].page, type: 'highlight', note: 'found by agent' });
  await call('create_bookmark', { book_id: first.book.id, page: hits.pages[0].page, label: 'Agent bookmark' });

  // 5. Organise: folder, move, course.
  const folder = await call('create_folder', { name: 'Agent Shelf' });
  await call('move_book', { book_id: second.book.id, folder_id: folder.folder.id });
  const course = await call('create_course', { title: 'Agent Course', book_ids: [first.book.id, second.book.id] });
  assert.equal(course.books.length, 2);
  await call('reorder_course_books', { course_id: course.course.id, book_ids: [second.book.id, first.book.id] });

  // 6. Write into a journal and find it again.
  const journal = await call('create_journal', { title: 'Agent Log', page_count: 3 });
  await call('update_journal', {
    journal_id: journal.journal.id,
    write_text: { page: 2, text: 'Imported two books and marked one phrase.' }
  });
  const journalHits = await call('search_journals', { query: 'phrase' });
  assert.ok(journalHits.results.length >= 1);

  // 7. Report and export.
  const storage = await call('get_storage_usage', {});
  assert.ok(storage.library.books === 2);
  const exported = await call('export_library', {});
  assert.ok(fs.existsSync(exported.file));

  // 8. Everything that happened is attributable.
  const logs = await call('get_operation_logs', { limit: 100 });
  const tools = new Set(logs.operations.map((row) => row.tool));
  for (const expected of ['import_book', 'open_pdf', 'extract_pdf_text', 'search_pdf', 'add_annotation', 'create_folder', 'create_course', 'create_journal', 'export_library']) {
    assert.ok(tools.has(expected), `${expected} must be in the audit trail`);
  }
  assert.equal(logs.operations.filter((row) => !row.ok && row.status === 'error').length, 0, 'no step of the workflow failed');

  const integrity = h.store.getDb().prepare('PRAGMA integrity_check').get();
  assert.equal(Object.values(integrity)[0], 'ok');
});
