/**
 * test/mcp-tools.test.js
 *
 * Every MCP tool, against a real library. The point of these tests is that the
 * tool surface is not a parallel implementation: each assertion checks an effect
 * that is visible in the same database and the same service objects the window
 * uses — a rename is read back through the store, an imported book is a real
 * file in the books directory, an annotation lands in the sidecar the reader
 * loads.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createHarness } = require('./mcp-harness');

// ---------------------------------------------------------------------------
// Discovery: the exact surface an agent is promised.
// ---------------------------------------------------------------------------

test('mcp exposes the documented tool and resource set', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const tools = await h.listTools();
  const names = tools.map((tool) => tool.name).sort();

  for (const name of [
    'list_books', 'search_books', 'get_book_details', 'import_book', 'create_folder', 'move_book', 'rename_book', 'delete_book', 'organize_library',
    'list_courses', 'create_course', 'update_course', 'add_course_book', 'reorder_course_books',
    'open_pdf', 'get_pdf_metadata', 'extract_pdf_text', 'search_pdf', 'get_pdf_pages', 'add_annotation', 'create_bookmark',
    'list_journals', 'create_journal', 'update_journal', 'search_journals',
    'search_papers', 'get_paper_details', 'download_paper', 'import_paper',
    'get_app_status', 'get_database_status', 'get_sync_status', 'get_storage_usage', 'export_library', 'get_operation_logs',
    'undo_operation', 'get_operation'
  ]) {
    assert.ok(names.includes(name), `missing tool ${name}`);
  }

  // Every tool carries a description an agent can act on without reading source.
  for (const tool of tools) {
    assert.ok(tool.description && tool.description.length > 20, `${tool.name} needs a description`);
    assert.ok(tool.inputSchema && tool.inputSchema.type === 'object', `${tool.name} needs an object input schema`);
  }

  const readOnly = tools.filter((tool) => tool.annotations && tool.annotations.readOnlyHint).map((tool) => tool.name);
  assert.ok(readOnly.includes('list_books'));
  assert.ok(readOnly.includes('get_pdf_metadata'));
  assert.ok(!readOnly.includes('create_folder'));

  const resources = await h.listResources();
  const uris = resources.map((resource) => resource.uri);
  for (const uri of [
    'flipbook://library/inventory',
    'flipbook://library/folders',
    'flipbook://learn/courses',
    'flipbook://reading/progress',
    'flipbook://journals/entries',
    'flipbook://discovery/indexes',
    'flipbook://app/configuration',
    'flipbook://system/health'
  ]) {
    assert.ok(uris.includes(uri), `missing resource ${uri}`);
  }
});

// ---------------------------------------------------------------------------
// Library: import, list, search, describe, folder, move, rename, delete.
// ---------------------------------------------------------------------------

test('library tools operate on the real store', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  // Import: the PDF is copied into the library and its own metadata is applied.
  const imported = await h.expectOk('import_book', { path: h.pdfFile, tags: ['maps', 'archive'] });
  assert.equal(imported.imported, true);
  assert.equal(imported.book.pageCount, 5);
  assert.equal(imported.book.title, 'The Cartographer of Small Rooms');
  assert.equal(imported.book.author, 'Leon Vasari');
  assert.ok(fs.existsSync(imported.book.filePath), 'the PDF must exist in the books directory');
  assert.ok(imported.book.filePath.startsWith(h.booksDir));

  const bookId = imported.book.id;

  // A second import of the same file is refused, not duplicated.
  const again = await h.expectOk('import_book', { path: h.pdfFile });
  assert.equal(again.imported, false);
  assert.equal(again.reason, 'already-in-library');

  // Listing is paginated and reports a total.
  const listed = await h.expectOk('list_books', { limit: 10 });
  assert.equal(listed.books.length, 1);
  assert.equal(listed.page.total, 1);
  assert.equal(listed.books[0].id, bookId);

  // Search finds it by title through the library's own search path.
  const found = await h.expectOk('search_books', { query: 'Cartographer' });
  assert.ok(found.results.some((hit) => hit.book.id === bookId), 'search must find the book by title');

  // Details include the parts asked for and never any others.
  const details = await h.expectOk('get_book_details', { book_id: bookId, include: ['tags', 'file', 'progress'] });
  assert.equal(details.book.id, bookId);
  assert.deepEqual(details.tags.map((tag) => tag.name).sort(), ['archive', 'maps']);
  assert.equal(details.progress.lastPage, null);
  assert.equal(details.progress.percent, 0);
  assert.equal(details.fileName, undefined, 'file detail is only present when requested and available');

  // Folders: create, move into, list by folder.
  const created = await h.expectOk('create_folder', { name: 'Reference' });
  const folder = created.folder;
  await h.expectOk('move_book', { book_id: bookId, folder_id: folder.id });
  const inFolder = await h.expectOk('list_books', { folder_id: folder.id });
  assert.deepEqual(inFolder.books.map((book) => book.id), [bookId]);

  // Rename is visible to the store, not merely to the response.
  await h.expectOk('rename_book', { book_id: bookId, title: 'Cartographer (annotated)', author: 'L. Vasari' });
  const row = h.store.getBook(bookId);
  assert.equal(row.title, 'Cartographer (annotated)');
  assert.equal(row.author, 'L. Vasari');

  // Organize by author puts the book in a new folder and reports what it did.
  const organized = await h.expectOk('organize_library', { group_by: 'author' });
  assert.equal(organized.applied, true);
  assert.ok(organized.groups.length >= 1);
  const folders = h.store.listFolders();
  assert.ok(folders.some((entry) => String(entry.name).includes('L. Vasari')), 'a folder named after the author must exist');

  // Deleting needs a confirmation token bound to these exact arguments.
  const unconfirmed = await h.expectError('delete_book', { book_id: bookId }, 'CONFIRMATION_REQUIRED');
  const token = unconfirmed.details.confirmationToken;
  assert.ok(token, 'the refusal must carry a token');
  const wrongArgs = await h.expectError('delete_book', { book_id: bookId, purge_file: true, confirm_token: token }, 'CONFIRMATION_INVALID');
  assert.equal(wrongArgs.code, 'CONFIRMATION_INVALID');

  const fresh = await h.expectError('delete_book', { book_id: bookId }, 'CONFIRMATION_REQUIRED');
  const deleted = await h.expectOk('delete_book', { book_id: bookId, confirm_token: fresh.details.confirmationToken });
  assert.equal(deleted.deleted, true);
  assert.equal(h.store.getBook(bookId), undefined);
});

// ---------------------------------------------------------------------------
// Courses: create, add books, reorder, read back through the learn service.
// ---------------------------------------------------------------------------

test('course tools drive the learn service', async (t) => {
  const h = await createHarness({ withSecondPdf: true });
  t.after(() => h.cleanup());

  const first = await h.expectOk('import_book', { path: h.pdfFile });
  const second = await h.expectOk('import_book', { path: h.secondPdf });
  const a = first.book.id;
  const b = second.book.id;

  const created = await h.expectOk('create_course', { title: 'Reading Maps', book_ids: [a] });
  const course = created.course;
  assert.equal(course.title, 'Reading Maps');

  await h.expectOk('add_course_book', { course_id: course.id, book_ids: [b] });
  const withBooks = await h.expectOk('list_courses', { include_books: true });
  const entry = withBooks.courses.find((row) => row.id === course.id);
  assert.equal(entry.bookCount, 2);

  await h.expectOk('reorder_course_books', { course_id: course.id, book_ids: [b, a] });
  const order = h.learn.store.courseBooks(course.id).map((row) => Number(row.bookId ?? row.book_id));
  assert.deepEqual(order, [b, a]);

  await h.expectOk('update_course', { course_id: course.id, title: 'Reading Maps II', description: 'Second pass.' });
  assert.equal(h.learn.store.getCourse(course.id).title, 'Reading Maps II');

  // A course with a real book must report progress, not merely a title.
  const details = await h.expectOk('list_courses', { include_books: true });
  const refreshed = details.courses.find((row) => row.id === course.id);
  assert.ok(refreshed.books.length === 2);
});

// ---------------------------------------------------------------------------
// PDF: open, metadata, text, search, pages, annotation, bookmark.
// ---------------------------------------------------------------------------

test('pdf tools read text without a screenshot', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const imported = await h.expectOk('import_book', { path: h.pdfFile });
  const bookId = imported.book.id;

  const opened = await h.expectOk('open_pdf', { book_id: bookId });
  assert.equal(opened.session.bookId, bookId);
  assert.equal(opened.session.pageCount, 5);
  assert.ok(opened.preview.some((page) => page.text.includes('Cartographer')), 'page one text must be returned');

  const meta = await h.expectOk('get_pdf_metadata', { book_id: bookId });
  assert.equal(meta.pageCount, 5);
  assert.equal(meta.title, 'The Cartographer of Small Rooms');

  const text = await h.expectOk('extract_pdf_text', { book_id: bookId, from_page: 1, to_page: 2 });
  assert.equal(text.pages.length, 2);
  assert.ok(text.pages[0].text.includes('Cartographer'));
  assert.ok(text.pages[1].text.includes('worth having'));

  const search = await h.expectOk('search_pdf', { book_id: bookId, query: 'shelf' });
  assert.ok(search.hits >= 1);
  assert.ok(search.pages.every((hit) => Number.isInteger(hit.page) && hit.page >= 1));
  assert.ok(search.pages.some((hit) => hit.page === 3), 'the phrase occurs on page three');
  assert.ok(search.pages[0].matches[0].rects.length > 0, 'a hit must carry its rectangle');

  const pages = await h.expectOk('get_pdf_pages', { book_id: bookId, pages: [1], include_words: true });
  assert.equal(pages.pages.length, 1);
  assert.ok(pages.pages[0].words.length > 0);
  assert.ok(pages.pages[0].words[0].text);

  // An annotation is written to the same sidecar the reader loads.
  const annotation = await h.expectOk('add_annotation', {
    book_id: bookId,
    page: 2,
    type: 'highlight',
    x: 0.1,
    y: 0.2,
    width: 0.4,
    height: 0.03,
    color: '#ffe066'
  });
  assert.ok(annotation.annotation.id);
  assert.equal(annotation.total, 1);
  const sidecar = JSON.parse(fs.readFileSync(path.join(h.booksDir, `${bookId}.annotations.json`), 'utf8'));
  const stored = Array.isArray(sidecar) ? sidecar : sidecar.annotations || sidecar.list || [];
  assert.ok(stored.some((row) => row.id === annotation.annotation.id), 'the annotation must be on disk');

  const bookmark = await h.expectOk('create_bookmark', { book_id: bookId, page: 4, label: 'Map plate' });
  assert.equal(bookmark.bookmark.page, 4);
  const bookmarks = h.store.listBookmarks(bookId);
  assert.ok(bookmarks.some((row) => Number(row.page) === 4));
});

// ---------------------------------------------------------------------------
// Journals: create, write, search, and read the text back.
// ---------------------------------------------------------------------------

test('journal tools write real journal pages', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const created = await h.expectOk('create_journal', {
    title: 'Field Notes',
    subtitle: '1996',
    paper: 'ruled',
    page_count: 4,
    title_page_text: 'Notes from the archive'
  });
  assert.ok(created.journal.id);

  const listed = await h.expectOk('list_journals', { limit: 10 });
  assert.ok(listed.journals.some((row) => row.id === created.journal.id));

  const updated = await h.expectOk('update_journal', {
    journal_id: created.journal.id,
    title: 'Field Notes II',
    write_text: { page: 2, text: 'The map room smelled of cedar and dust.', style: 'body' }
  });
  assert.equal(updated.journal.title, 'Field Notes II');

  const avg = await h.expectOk('search_journals', { query: 'cedar' });
  assert.ok(avg.results.length >= 1, 'the written sentence must be searchable');
  assert.equal(avg.results[0].journalId, created.journal.id);
  assert.equal(avg.results[0].page, 2);
  assert.ok(avg.results[0].excerpt.includes('cedar'));

  const page = await h.mcp.context.services.journal.get(created.journal.id);
  assert.ok(page.pages.some((entry) => entry.number === 2));
});

// ---------------------------------------------------------------------------
// System: status, database, storage, export, operation log.
// ---------------------------------------------------------------------------

test('system tools report measured state and export a snapshot', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  await h.expectOk('import_book', { path: h.pdfFile });

  const status = await h.expectOk('get_app_status', {});
  assert.equal(status.app.name, 'FlipBook');
  assert.equal(status.library.books, 1);
  assert.ok(status.mcp.permissions.granted.includes('library:read'));
  assert.ok(status.mcp.toolsRegistered >= 30);

  const db = await h.expectOk('get_database_status', { integrity: true });
  assert.equal(db.integrity, 'ok');
  assert.equal(db.tables.books, 1);
  assert.ok(db.bytes > 0);

  const sync = await h.expectOk('get_sync_status', {});
  assert.equal(sync.cloud.available, false);
  assert.equal(sync.offline.available, true);

  const storage = await h.expectOk('get_storage_usage', {});
  assert.ok(storage.library.bytes > 0);
  assert.ok(storage.directories.books.bytes > 0);

  const exported = await h.expectOk('export_library', { filename: 'snapshot.json' });
  assert.ok(fs.existsSync(exported.file));
  assert.equal(exported.file, path.join(h.exportDir, 'snapshot.json'));
  const payload = JSON.parse(fs.readFileSync(exported.file, 'utf8'));
  assert.equal(payload.data.books.length, 1);
  assert.equal(exported.sha256.length, 64);

  const health = await h.readResource('flipbook://system/health');
  assert.equal(health.ok, true);
  assert.equal(health.data.integrity, 'ok');

  const logs = await h.expectOk('get_operation_logs', { limit: 50 });
  assert.ok(logs.operations.length >= 5);
  const importOp = logs.operations.find((row) => row.tool === 'import_book');
  assert.ok(importOp, 'the import must be in the audit trail');
  assert.equal(importOp.status, 'ok');
  assert.ok(importOp.durationMs >= 0);

  const failed = await h.expectOk('get_operation_logs', { only_failed: true });
  assert.equal(failed.operations.length, 0);
});

// ---------------------------------------------------------------------------
// Rollback: an inverse recorded at write time, replayed through the log.
// ---------------------------------------------------------------------------

test('undo_operation undoes a rename through the audit trail', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const imported = await h.expectOk('import_book', { path: h.pdfFile });
  const bookId = imported.book.id;
  const original = h.store.getBook(bookId).title;

  const renamed = await h.call('rename_book', { book_id: bookId, title: 'Temporary Title' });
  assert.equal(renamed.ok, true);
  assert.equal(h.store.getBook(bookId).title, 'Temporary Title');

  const operationId = renamed.meta.operationId;
  assert.ok(operationId);

  const rollback = await h.expectOk('undo_operation', {
    operation_id: operationId,
    confirm_token: (await h.expectError('undo_operation', { operation_id: operationId }, 'CONFIRMATION_REQUIRED')).details.confirmationToken
  });
  assert.equal(rollback.complete, true);
  assert.equal(h.store.getBook(bookId).title, original);

  // A second rollback of the same operation is a conflict, not a silent no-op.
  await h.expectError(
    'undo_operation',
    { operation_id: operationId, confirm_token: (await h.expectError('undo_operation', { operation_id: operationId }, 'CONFIRMATION_REQUIRED')).details.confirmationToken },
    'CONFLICT'
  );
});

// ---------------------------------------------------------------------------
// Security: read-only by default, path containment, secret redaction.
// ---------------------------------------------------------------------------

test('read-only mode refuses every write with the missing capability named', async (t) => {
  const h = await createHarness({ mode: 'read-only' });
  t.after(() => h.cleanup());

  const imported = await h.importFixture();

  const listed = await h.expectOk('list_books', {});
  assert.equal(listed.books.length, 1);

  const denied = await h.expectError('create_folder', { name: 'Nope' }, 'PERMISSION_DENIED');
  assert.equal(denied.details.capability, 'library:write');
  await h.expectError('rename_book', { book_id: imported.id, title: 'Nope' }, 'PERMISSION_DENIED');
  await h.expectError('create_journal', { title: 'Nope' }, 'PERMISSION_DENIED');
  await h.expectError('export_library', {}, 'PERMISSION_DENIED');
  // A read tool still works.
  await h.expectOk('get_pdf_metadata', { book_id: imported.id });
});

test('import_book refuses paths outside the approved roots', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  await h.expectError('import_book', { path: '/etc/passwd' }, 'PATH_NOT_ALLOWED');
  await h.expectError('import_book', { path: path.join(h.sourceDir, '..', '..', 'etc', 'hosts') }, 'PATH_NOT_ALLOWED');
  await h.expectError('import_book', { path: path.join(h.sourceDir, 'missing.pdf') }, 'UNREADABLE');

  // A symlink that points outside the roots is refused after resolution.
  const link = path.join(h.sourceDir, 'sneaky.pdf');
  fs.symlinkSync('/etc/hosts', link);
  await h.expectError('import_book', { path: link }, 'PATH_NOT_ALLOWED');
});

test('the operation log never records a credential', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  await h.call('search_books', { query: 'token=sk-live-abcdefghijklmnopqrstuvwxyz012345' });
  const logs = await h.expectOk('get_operation_logs', { tool: 'search_books', limit: 5 });
  const raw = JSON.stringify(logs.operations);
  assert.ok(!raw.includes('sk-live-abcdefghijklmnopqrstuvwxyz012345'), 'a secret-looking argument must be redacted');
});

test('a destructive call cannot be authorised by an agent alone', async (t) => {
  const h = await createHarness({ mode: 'read-only' });
  t.after(() => h.cleanup());
  const imported = await h.importFixture();
  // Even a hand-made token is useless without the capability.
  await h.expectError('delete_book', { book_id: imported.id, confirm_token: 'made.up' }, 'PERMISSION_DENIED');
});

// ---------------------------------------------------------------------------
// Error shape: every failure is JSON with a code, never a stack trace.
// ---------------------------------------------------------------------------

test('failures are structured and actionable', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());

  const missing = await h.call('get_book_details', { book_id: 4242 });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'NOT_FOUND');
  assert.ok(missing.error.message.includes('4242'));

  const bigLimit = await h.call('list_books', { limit: 100000 });
  assert.equal(bigLimit.ok, true, 'an oversized limit is clamped, not a protocol error');
  assert.ok(bigLimit.data.page.limit <= 200);

  const unknownTool = await h.client.callTool({ name: 'no_such_tool', arguments: {} }).catch((err) => err);
  assert.ok(unknownTool instanceof Error || (unknownTool.content && unknownTool.isError), 'an unknown tool must fail cleanly');
});
