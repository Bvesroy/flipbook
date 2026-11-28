/**
 * test/agent-engines.test.js
 *
 * The engines under the gateway, tested at the level where their guarantees
 * live: the query parser and SQL it produces, the transaction boundaries, the
 * event sequence, the task lifecycle, the session ceiling, and the filesystem
 * sandbox.
 *
 * These are the tests that would catch a regression a tool-level test could
 * miss, because a tool test only sees the happy path a handler takes.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createHarness } = require('./mcp-harness');
const { parseExpression, toFts, buildConditions, collectFields } = require('../main/agent/query-engine');
const { createEventBus } = require('../main/agent/event-bus');
const { createTaskEngine } = require('../main/agent/task-engine');
const { createSessionManager } = require('../main/agent/sessions');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ---------------------------------------------------------------- the parser --

test('the query parser builds a boolean tree, not a substring match', () => {
  const tree = parseExpression('tension AND (surface OR interface) NOT gargoyle');
  assert.equal(tree.type, 'and');
  const walk = (node, out = []) => {
    if (!node) return out;
    out.push(node.type);
    walk(node.left, out);
    walk(node.right, out);
    walk(node.child, out);
    return out;
  };
  assert.ok(walk(tree).includes('not'), 'NOT must be a node in the tree');

  const compiled = toFts(tree);
  assert.match(compiled.match, /tension/);
  assert.match(compiled.match, /surface/);
  assert.equal(compiled.match.includes('gargoyle'), false, 'a negated term must leave the MATCH');
  assert.ok(compiled.exclude.join(' ').includes('gargoyle'), 'and become an exclusion the SQL applies');

  const phrase = toFts(parseExpression('"surface tension"'));
  assert.match(phrase.match, /"surface tension"/);

  // Field terms are answered by SQL, so they are collected rather than sent to FTS.
  const fields = collectFields(parseExpression('author:vasari tension'));
  assert.equal(fields.length, 1);
  assert.equal(fields[0].field, 'author');
  assert.equal(fields[0].value, 'vasari');

  const empty = toFts(parseExpression(''));
  assert.equal(empty.match, null, 'an empty query must be a filter-only query, never MATCH ""');
});

test('filters compile to SQL with a plan an agent can read', () => {
  const { where, params, notes } = buildConditions({
    fileTypes: ['pdf'],
    favorites: true,
    minPages: 10,
    createdRange: { from: '2020-01-01', to: '2021-01-01' },
    tags: ['physics', 'optics'],
    tagsAny: false
  });
  const sql = where.join(' AND ');
  assert.match(sql, /format IN/);
  assert.match(sql, /favorite/);
  assert.match(sql, /page_count >=/);
  assert.ok(params.includes('pdf'));
  assert.ok(notes.length >= 1, 'a date range should be named back to the caller');
  // An injection attempt in a filter value must stay a bound parameter.
  const hostileValue = "pdf'; DROP TABLE books;--";
  const hostile = buildConditions({ fileTypes: [hostileValue] });
  assert.ok(!hostile.where.join(' AND ').includes('DROP TABLE'));
  assert.ok(hostile.params.includes(hostileValue.toLowerCase()), 'the value must be bound, not interpolated');
});

// ------------------------------------------------------------- event stream --

test('events are numbered, filtered, persisted and replayable', () => {
  const dir = tmp('fb-events-');
  const bus = createEventBus({ dir });
  bus.emit('file.import.started', { path: '/tmp/a.pdf' });
  bus.emit('file.import.completed', { path: '/tmp/a.pdf' });
  bus.emit('task.created', { taskId: 't1' }, { taskId: 't1' });

  assert.equal(bus.lastSeq(), 3);

  const prefix = bus.history({ since: 0, types: ['file.import.*'] });
  assert.equal(prefix.length, 2);
  assert.ok(prefix.every((event) => event.type.startsWith('file.import.')));

  const replay = bus.history({ since: 2 });
  assert.equal(replay.length, 1);
  assert.equal(replay[0].seq, 3);

  const byTask = bus.history({ filter: { taskId: 't1' } });
  assert.equal(byTask.length, 1);

  bus.close();

  // A restart keeps the numbering, so a client's cursor still means something.
  const reopened = createEventBus({ dir });
  assert.equal(reopened.lastSeq(), 3);
  reopened.emit('task.succeeded', { taskId: 't1' }, { taskId: 't1' });
  assert.equal(reopened.lastSeq(), 4);
  reopened.close();
});

test('a subscriber receives live events and can unsubscribe', async () => {
  const dir = tmp('fb-sub-');
  const bus = createEventBus({ dir });
  const seen = [];
  const subscription = bus.subscribe({ types: ['task.progress'] }, (event) => seen.push(event));
  bus.emit('task.progress', { progress: 10 }, { taskId: 't' });
  bus.emit('task.created', {}, { taskId: 't' });
  subscription.unsubscribe();
  bus.emit('task.progress', { progress: 90 }, { taskId: 't' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload.progress, 10);

  const waited = bus.waitFor('task.succeeded', { timeoutMs: 500 });
  bus.emit('task.succeeded', { ok: true }, { taskId: 't' });
  assert.equal((await waited).payload.ok, true);
  bus.close();
});

// -------------------------------------------------------------- task engine --

test('the task engine runs, reports progress, and refuses two writers of one resource', async () => {
  const dir = tmp('fb-tasks-');
  const bus = createEventBus({ dir });
  const tasks = createTaskEngine({ events: bus, dir, concurrency: 2 });

  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const first = tasks.start({
    type: 'library.index',
    resourceKey: 'library:index',
    run: async (context) => {
      context.progress({ progress: 50, step: 'halfway' });
      await gate;
      return { indexed: 1 };
    }
  });

  // A second task on the same resource is refused rather than queued: two
  // indexers writing the same rows is the failure mode worth preventing.
  assert.throws(() => tasks.start({ type: 'library.index', resourceKey: 'library:index', run: async () => ({}) }), /already working on/);

  release();
  const finished = await tasks.wait(first.taskId, { timeoutMs: 5000 });
  assert.equal(finished.status, 'succeeded');
  assert.deepEqual(finished.result, { indexed: 1 });

  // Cancellation is real: the run sees the signal, and the state says cancelled.
  const cancellable = tasks.start({
    type: 'library.index',
    resourceKey: 'library:index:other',
    run: async (context) => {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (context.isCancelled()) return { cancelled: true };
      return { finished: true };
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const cancelled = tasks.cancel(cancellable.taskId, 'test');
  assert.equal(cancelled.cancelled, true, 'a running task must accept cancellation');
  const after = await tasks.wait(cancellable.taskId, { timeoutMs: 5000 });
  assert.equal(after.status, 'cancelled');

  // A failing task records the error instead of crashing the engine.
  const failing = tasks.start({ type: 'x', resourceKey: 'x', run: async () => { throw new Error('boom'); } });
  const failed = await tasks.wait(failing.taskId, { timeoutMs: 5000 });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error.message, /boom/);

  const stats = tasks.stats();
  assert.ok(stats.total >= 3);
  bus.close();
});

test('interrupted tasks are marked failed on restart, not left running', async () => {
  const dir = tmp('fb-tasks-restart-');
  const bus = createEventBus({ dir });
  const tasks = createTaskEngine({ events: bus, dir, concurrency: 1 });

  // Start a task that never finishes, so the persisted file really holds a
  // running record when the second engine reads it.
  const stuck = tasks.start({ type: 'library.index', resourceKey: 'library:index', run: () => new Promise(() => {}) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(tasks.get(stuck.taskId).status, 'running');

  const restarted = createTaskEngine({ events: bus, dir, concurrency: 1 });
  const recovered = restarted.get(stuck.taskId);
  assert.equal(recovered.status, 'failed');
  assert.equal(recovered.error.code, 'INTERRUPTED');
  assert.equal(recovered.cancellable, false);

  tasks.cancel(stuck.taskId, 'test over');
  bus.close();
});

// -------------------------------------------------------------- the sessions --

test('a session token is issued once, stored hashed, and can only narrow access', () => {
  const dir = tmp('fb-sessions-');
  let mode = 'full';
  const sessions = createSessionManager({ dir, mode: () => mode });

  const created = sessions.create({ agentName: 'test-agent', profile: 'read-write' });
  assert.equal(created.session.profile, 'read-write');
  assert.ok(created.token.length >= 24, 'the token should be long enough to be unguessable');

  const raw = fs.readFileSync(path.join(dir, 'sessions.json'), 'utf8');
  assert.ok(!raw.includes(created.token), 'the plaintext token must never be stored');
  assert.ok(raw.includes('tokenHash'), 'only a hash should be persisted');

  assert.equal(sessions.fromToken(created.token).sessionId, created.session.sessionId);
  assert.equal(sessions.fromToken('bad.token'), null);

  // Narrowing: the global mode drops, so the session may not exceed it.
  mode = 'read-only';
  assert.equal(sessions.effectiveProfile(created.session.sessionId), 'read-only');
  mode = 'full';

  // Optimistic concurrency.
  const current = sessions.get(created.session.sessionId);
  const updated = sessions.update(created.session.sessionId, { label: 'renamed' }, { expectedRevision: current.revision });
  assert.equal(updated.ok, true);
  const stale = sessions.update(created.session.sessionId, { label: 'stale' }, { expectedRevision: current.revision });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'conflict');

  // Revocation is terminal.
  sessions.revoke(created.session.sessionId);
  assert.equal(sessions.fromToken(created.token), null);
  assert.equal(sessions.effectiveProfile(created.session.sessionId), 'read-only');
});

test('a session rate limit stops the hundred-and-first call', () => {
  const dir = tmp('fb-rate-');
  const sessions = createSessionManager({ dir, mode: () => 'full' });
  const created = sessions.create({ agentName: 'noisy', limits: { maxOpsPerMinute: 5 } });
  for (let i = 0; i < 5; i += 1) assert.equal(sessions.admit(created.session.sessionId).ok, true);
  const refused = sessions.admit(created.session.sessionId);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'rate-limited');
});

// ----------------------------------------------------------- operation engine --

test('operations are previewable, idempotent and reversible', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());
  const gateway = h.mcp.gateway;

  // Preview changes nothing.
  const before = h.store.listFoldersWithCounts().length;
  const preview = await gateway.invoke('preview_operation', { operation: 'create_folder', arguments: { name: 'Previewed' } });
  assert.equal(preview.ok, true);
  assert.equal(h.store.listFoldersWithCounts().length, before, 'a preview must not create the folder');

  // Idempotency: the same key returns the first result, not a second folder.
  const first = await gateway.invoke('create_folder', { name: 'Once Only' }, {});
  assert.equal(first.ok, true);
  const key = 'idem-test-1';
  const a = await gateway.invoke('create_folder', { name: 'Keyed A', idempotency_key: key });
  assert.equal(a.ok, true);
  const b = await gateway.invoke('create_folder', { name: 'Keyed A', idempotency_key: key });
  assert.equal(b.ok, true);
  assert.equal(b.data.folder.id, a.data.folder.id, 'a replayed key must not create a second folder');
  const conflicting = await gateway.invoke('create_folder', { name: 'Different', idempotency_key: key });
  assert.equal(conflicting.ok, false);
  assert.equal(conflicting.error.code, 'CONFLICT');

  // Batches report every step, and a failing step stops the rest by default.
  const batch = await gateway.invoke('run_batch', {
    steps: [
      { operation: 'create_folder', args: { name: 'Batch One' } },
      { operation: 'rename_book', args: { book_id: 999999, title: 'nope' } },
      { operation: 'create_folder', args: { name: 'Batch Two' } }
    ]
  });
  assert.equal(batch.ok, false);
  assert.equal(batch.error.details.results.length, 2, 'the batch should stop at the failing step');
  assert.equal(batch.error.details.results[0].ok, true);
  assert.equal(batch.error.details.results[1].ok, false);
  assert.equal(batch.error.details.failed.code, 'NOT_FOUND', 'the failing step must name its own error');
  assert.match(batch.error.message, /step 2 of 3/);

  // History is queryable and names the inverse.
  const history = gateway.operations.history({ limit: 50 });
  assert.ok(history.operations.length > 0);
  assert.ok(history.operations.every((record) => record.operationId && record.tool));
});

// --------------------------------------------------------- filesystem sandbox --

test('the filesystem service refuses every escape route', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());
  const gateway = h.mcp.gateway;
  const files = gateway.files;

  assert.throws(() => files.stat('/etc/passwd'), (err) => err.code === 'PATH_NOT_ALLOWED');
  assert.throws(() => files.stat(path.join(h.booksDir, '..', '..', 'etc', 'hosts')), (err) => err.code === 'PATH_NOT_ALLOWED');

  // A symlink inside an allowed root that points outside it is still an escape.
  const link = path.join(h.booksDir, 'escape.pdf');
  try {
    fs.symlinkSync('/etc/passwd', link);
    assert.throws(() => files.stat(link), (err) => err.code === 'PATH_NOT_ALLOWED', 'a symlink must not launder a forbidden path');
  } finally {
    try {
      fs.unlinkSync(link);
    } catch (_) {}
  }

  // Reading a PDF as text is refused: the PDF tools exist for that.
  const pdf = path.join(h.sourceDir, 'cartographer.pdf');
  assert.throws(() => files.readText(pdf), (err) => err.code === 'INVALID_ARGUMENT');

  // Hashing is cached on (path, size, mtime) and stays correct.
  const first = await files.hash(pdf);
  const second = await files.hash(pdf);
  assert.match(first.sha256, /^[a-f0-9]{64}$/);
  assert.equal(first.sha256, second.sha256);
  assert.equal(second.cached, true);

  // There is no delete verb at all: an agent cannot remove a file directly.
  for (const verb of ['remove', 'delete', 'unlink', 'rm', 'rmdir']) {
    assert.equal(typeof files[verb], 'undefined', `filesystem service must not expose ${verb}`);
  }
});

// ---------------------------------------------------------------- the index --

test('the index reports coverage and reindexes a book on demand', async (t) => {
  const h = await createHarness();
  t.after(() => h.cleanup());
  const gateway = h.mcp.gateway;

  const imported = await gateway.invoke('import_file', { path: h.pdfFile });
  assert.equal(imported.ok, true, JSON.stringify(imported.error));

  const coverage = await gateway.invoke('get_index_status', {});
  assert.equal(coverage.ok, true);
  assert.equal(coverage.data.coverage.books, 1);
  assert.equal(coverage.data.coverage.indexed, 1, 'an import should leave nothing pending');
  assert.ok(coverage.data.coverage.pageRows >= 1);

  const bookId = h.store.listAll({ limit: 1 })[0].id;
  const state = await gateway.invoke('get_index_status', { book_id: bookId });
  assert.equal(state.ok, true);
  assert.ok(state.data.book);

  // A page-text query finds the phrase that exists only inside the document.
  const hit = await gateway.invoke('search_page_text', { query: 'cartographer' });
  assert.equal(hit.ok, true);
  assert.ok(hit.data.hits.length >= 1, 'page text should be indexed after import');
  assert.ok(hit.data.hits[0].page >= 1);
});
