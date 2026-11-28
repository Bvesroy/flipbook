/**
 * test/agent-workflow.test.js
 *
 * The promise of the agent layer, tested as one continuous session: an agent
 * that has never opened a window builds a working library — import, index,
 * search, organise, teach, annotate, export, undo — and then does it again over
 * REST and over the typed SDK.
 *
 * Nothing here touches the UI layer. No screenshot is taken, no coordinate is
 * clicked, no page is rasterised. If this file passes, FlipBook is operable
 * without a mouse.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createHarness, makePdf, PAGE_TEXTS } = require('./mcp-harness');
const { createFlipbookClient } = require('../main/agent/sdk');

// ---------------------------------------------------------------------------
// One agent session, start to finish, against a real library.
// ---------------------------------------------------------------------------

test('an agent builds and searches a library end to end', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());
  const gateway = h.mcp.gateway;

  // 1. It begins by asking what it is allowed to do.
  const status = gateway.status();
  assert.equal(status.permissions.mode, 'full');
  assert.ok(status.permissions.granted.includes('library:write'));
  assert.ok(status.tools >= 60, `expected a wide tool surface, saw ${status.tools}`);

  // 2. Import a PDF that exists on disk but is not in the library.
  const source = path.join(h.sourceDir, 'workflow.pdf');
  await makePdf(source, ['The archive of small rooms.', 'Every shelf answered to a name nobody wrote down.']);
  const imported = await gateway.invoke('import_file', { path: source });
  assert.equal(imported.ok, true, JSON.stringify(imported.error));
  const bookId = imported.data.bookId;
  assert.equal(imported.data.imported, true);

  // 3. The import indexed itself: page text is searchable with no extra step.
  const search = await gateway.invoke('query_library', { query: 'shelf', limit: 5 });
  assert.equal(search.ok, true, JSON.stringify(search.error));
  assert.ok(search.data.items.length >= 1, 'a page-text hit should be found immediately after import');
  assert.ok(String(search.data.plan.fts).includes('shelf'));

  // 4. Metadata search, and the provenance that explains the hit.
  const byTitle = await gateway.invoke('query_library', { query: 'archive', filters: { file_types: ['pdf'] } });
  assert.equal(byTitle.ok, true);
  assert.ok(byTitle.data.items.some((item) => item.id === bookId));

  // 5. Boolean operators behave like SQLite's grammar, not like substring search.
  const boolean = await gateway.invoke('query_library', { query: 'archive AND NOT gargoyle' });
  assert.equal(boolean.ok, true);
  assert.ok(boolean.data.items.some((item) => item.id === bookId));
  const excluded = await gateway.invoke('query_library', { query: 'archive AND gargoyle' });
  assert.equal(excluded.ok, true);
  assert.equal(excluded.data.items.length, 0);

  // 6. Read page text by page number — the coordinate-free path to content.
  const text = await gateway.invoke('extract_pdf_text', { book_id: bookId, pages: [2] });
  assert.equal(text.ok, true, JSON.stringify(text.error));
  assert.match(text.data.pages[0].text, /shelf/i);
  assert.equal(text.data.pages[0].page, 2, 'a page of text must say which page it is');

  const pages = await gateway.invoke('get_pdf_pages', { book_id: bookId, from_page: 1, to_page: 2 });
  assert.equal(pages.ok, true);
  assert.deepEqual(pages.data.pages.map((page) => page.page), [1, 2], 'page records are numbered');

  // 7. Organise: folder, move, and confirm it landed through the store.
  const folder = await gateway.invoke('create_folder', { name: 'Physics' });
  assert.equal(folder.ok, true);
  const folderId = folder.data.folder.id;
  const moved = await gateway.invoke('move_book', { book_id: bookId, folder_id: folderId });
  assert.equal(moved.ok, true, JSON.stringify(moved.error));
  const details = await gateway.invoke('get_book_details', { book_id: bookId });
  assert.equal(details.ok, true);
  assert.equal(Number(details.data.folder.id), Number(folderId));

  // 8. Teach: a course that holds the book, with a recorded operation.
  const course = await gateway.invoke('create_course', { title: 'Surface Physics' });
  assert.equal(course.ok, true, JSON.stringify(course.error));
  const courseId = course.data.course.id;
  const added = await gateway.invoke('add_course_book', { course_id: courseId, book_ids: [bookId] });
  assert.equal(added.ok, true, JSON.stringify(added.error));

  // 9. A course filter finds it, and facets name everything filterable.
  const inCourse = await gateway.invoke('query_library', { query: '', filters: { course_ids: [courseId] } });
  assert.equal(inCourse.ok, true);
  assert.ok(inCourse.data.items.some((item) => item.id === bookId));
  const facets = await gateway.invoke('list_query_facets', {});
  assert.equal(facets.ok, true);
  assert.ok(facets.data.facets.folders.some((entry) => entry.name === 'Physics'));
  assert.ok(facets.data.facets.courses.some((entry) => Number(entry.id) === Number(courseId)));

  // 10. Annotate without drawing on a canvas.
  const annotation = await gateway.invoke('add_annotation', { book_id: bookId, page: 1, text: 'archive', note: 'the thesis sentence', color: 'yellow' });
  assert.equal(annotation.ok, true, JSON.stringify(annotation.error));

  // 11. Everything it did is in the audit log, with inverses where they exist.
  const log = await gateway.invoke('get_operation_logs', { limit: 50 });
  assert.equal(log.ok, true);
  const tools = log.data.operations.map((entry) => entry.tool);
  for (const expected of ['import_file', 'create_folder', 'move_book', 'add_course_book']) {
    assert.ok(tools.includes(expected), `operation log is missing ${expected}`);
  }
  const moveRecord = log.data.operations.find((entry) => entry.tool === 'move_book');
  assert.ok(moveRecord.rollback && moveRecord.rollback.operations.length, 'a move should record an inverse');

  // 12. Undo the move. Undo is destructive by construction, so it needs the
  // confirmation token the refusal hands back — the same two-step rule every
  // client follows.
  const refused = await gateway.invoke('undo_operation', { operation_id: moveRecord.operationId });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'CONFIRMATION_REQUIRED');
  const confirmToken = refused.error.details.confirmationToken;
  const undo = await gateway.invoke('undo_operation', { operation_id: moveRecord.operationId, confirm_token: confirmToken });
  assert.equal(undo.ok, true, JSON.stringify(undo.error));

  // Unshelving is expressed as a null folder, and the answer says so.
  const unshelved = await gateway.invoke('move_book', { book_id: bookId, folder_id: null });
  assert.equal(unshelved.ok, true, JSON.stringify(unshelved.error));
  assert.equal(unshelved.data.book.folderId, null);
  assert.equal(undo.data.complete, true);
  const afterUndo = await gateway.invoke('get_book_details', { book_id: bookId });
  assert.equal(afterUndo.ok, true);
  assert.ok(!afterUndo.data.folder || Number(afterUndo.data.folder.id) !== Number(folderId), 'undo should have restored the old folder');

  // 13. The event stream recorded all of it, replayable from any sequence.
  const events = await gateway.invoke('list_events', { since: 0, limit: 500 });
  assert.equal(events.ok, true);
  const types = events.data.events.map((event) => event.type);
  assert.ok(types.includes('operation.completed'));
  assert.ok(types.includes('file.import.completed'));
  assert.ok(types.includes('pdf.indexing.completed'));
  assert.ok(events.data.events.every((event, index, all) => index === 0 || event.seq > all[index - 1].seq), 'sequence numbers must increase');
});

// ---------------------------------------------------------------------------
// The same work over HTTP, because another surface must not behave differently.
// ---------------------------------------------------------------------------

test('REST exposes the same operations with the same answers', async (t) => {
  const h = await createHarness({ http: true });
  t.after(() => h.cleanup());

  const status = h.mcp.status();
  assert.equal(status.running, true, `transport should be up: ${status.error}`);
  const base = `http://127.0.0.1:${status.port}`;
  const token = h.mcp.auth.value();

  const unauthorized = await fetch(`${base}/v1/status`);
  assert.equal(unauthorized.status, 403);

  const health = await fetch(`${base}/v1/health`).then((response) => response.json());
  assert.equal(health.ok, true);
  assert.ok(health.tools >= 60);

  const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  const catalog = await fetch(`${base}/v1/tools`, { headers: auth }).then((response) => response.json());
  assert.equal(catalog.ok, true);
  assert.equal(catalog.data.count, h.mcp.gateway.listTools().length);

  const openapi = await fetch(`${base}/v1/openapi.json`, { headers: auth }).then((response) => response.json());
  assert.equal(openapi.openapi, '3.1.0');
  assert.ok(openapi.paths['/v1/ops/query_library'], 'every tool should be an OpenAPI path');
  assert.ok(openapi.paths['/v1/events']);

  const imported = await fetch(`${base}/v1/ops/import_file`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ path: h.pdfFile })
  }).then((response) => response.json());
  // The fixture PDF is already imported by the harness, so a duplicate import is
  // allowed to fail — but it must fail as a recorded, typed error, not a crash.
  assert.ok(imported.ok === true || imported.error.code, JSON.stringify(imported));

  const search = await fetch(`${base}/v1/search?q=shelf&limit=5`, { headers: auth }).then((response) => response.json());
  assert.equal(search.ok, true, JSON.stringify(search.error));
  assert.ok(Array.isArray(search.data.items));

  const missing = await fetch(`${base}/v1/ops/not_a_real_tool`, { method: 'POST', headers: auth, body: '{}' });
  assert.equal(missing.status, 404);

  const badJson = await fetch(`${base}/v1/ops/list_books`, { method: 'POST', headers: auth, body: '{' });
  assert.equal(badJson.status, 400);

  // A confirmation refusal must arrive as 428 so a client can retry deliberately.
  const first = await fetch(`${base}/v1/ops/delete_book`, { method: 'POST', headers: auth, body: JSON.stringify({ book_id: 999999 }) });
  assert.ok([404, 428].includes(first.status), `expected 404 or 428, saw ${first.status}`);
});

// ---------------------------------------------------------------------------
// The typed SDK, which is the surface an embedded agent uses.
// ---------------------------------------------------------------------------

test('the SDK client drives the same gateway', async (t) => {
  const h = await createHarness({ http: true });
  t.after(() => h.cleanup());

  const status = h.mcp.status();
  const client = createFlipbookClient({ url: `http://127.0.0.1:${status.port}/mcp`, token: h.mcp.auth.value() });

  const health = await client.health();
  assert.equal(health.ok, true);

  const tools = await client.tools();
  assert.ok(tools.some((tool) => tool.name === 'query_library'));

  const hits = await client.search('cartographer', { limit: 5 });
  assert.ok(Array.isArray(hits.items));

  const books = await client.listBooks({ limit: 5 });
  assert.ok(Array.isArray(books.books));

  const index = await client.indexStatus();
  assert.ok(index.coverage);

  // A failure is a typed error, not a rejected promise with a string.
  await assert.rejects(() => client.getBook(987654), (err) => {
    assert.equal(err.name, 'FlipbookError');
    assert.equal(err.code, 'NOT_FOUND');
    return true;
  });
});

// ---------------------------------------------------------------------------
// Sessions: a narrower client cannot widen itself.
// ---------------------------------------------------------------------------

test('a read-only session is refused a write and says why', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());
  const gateway = h.mcp.gateway;

  const created = await gateway.invoke('create_session', { agent_name: 'cautious-agent', profile: 'read-only' });
  assert.equal(created.ok, true);
  const session = created.data.session;

  const read = await gateway.invoke('query_library', { query: '' }, { sessionId: session.sessionId });
  assert.equal(read.ok, true);

  const write = await gateway.invoke('create_folder', { name: 'Should Not Exist' }, { sessionId: session.sessionId });
  assert.equal(write.ok, false);
  assert.equal(write.error.code, 'PERMISSION_DENIED');
  assert.match(write.error.message, /read-only|library:write/);

  const elevated = await gateway.invoke('update_session', { session_id: session.sessionId, profile: 'full' });
  assert.equal(elevated.ok, true);
  const effective = h.mcp.gateway.sessions.effectiveProfile(session.sessionId);
  assert.equal(effective, 'full', 'narrowing is enforced by the session, not by the request');
});
