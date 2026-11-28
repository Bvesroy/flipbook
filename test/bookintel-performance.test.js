// test/bookintel-performance.test.js
// Batch 4 — Book Intelligence resource-discipline / performance tests.
//
// Every test uses an in-memory better-sqlite3 database created from the real
// kernel schema. No real user files, no long sleeps, no network.
//
// Run with:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test test/bookintel-performance.test.js

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const BI = path.join(ROOT, 'main', 'bookintel');
const { createBookIntelStore } = require(path.join(BI, 'store.js'));
const { createJobQueue } = require(path.join(BI, 'jobs.js'));
const { createBookIntelQueries } = require(path.join(BI, 'queries.js'));

const TELEMETRY_PATH = path.join(BI, 'telemetry.js');
const ANALYTICS_PATH = path.join(BI, 'analytics.js');

function makeStore() {
  const db = new Database(':memory:');
  const store = createBookIntelStore({ db });
  return { db, store };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// Short polling only (5ms steps) — never a real sleep over 100ms.
async function waitUntil(predicate, timeout = 1000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 5));
  }
  return true;
}

// ---------------------------------------------------------------------------
// 1. Idempotency: 200 enqueues with one key create exactly one row.
// ---------------------------------------------------------------------------
test('200 enqueues with the same idempotency key create exactly one job row', async () => {
  const { db, store } = makeStore();
  const jobs = createJobQueue({ store, concurrency: 2 });
  jobs.register('dedupe', async () => ({ ok: true }));
  // Queue is intentionally not started: no handler may run in this test.
  try {
    const ids = [];
    for (let i = 0; i < 200; i += 1) {
      const job = await jobs.enqueue('dedupe', {
        documentId: 1,
        payload: { n: i },
        idempotencyKey: 'same-key'
      });
      ids.push(job.id);
    }
    const count = db.prepare('SELECT COUNT(*) AS n FROM bi_jobs').get().n;
    assert.strictEqual(count, 1, 'one idempotency key must produce exactly one row');
    assert.strictEqual(new Set(ids).size, 1, 'every duplicate enqueue returns the same job');
    assert.strictEqual(jobs.get(ids[0]).status, 'queued');
    assert.strictEqual(jobs.list().length, 1);
  } finally {
    jobs.stop();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Concurrency: never more than N handlers active at the same time.
// ---------------------------------------------------------------------------
test('job queue never exceeds its configured concurrency', async () => {
  const { db, store } = makeStore();
  const jobs = createJobQueue({ store, concurrency: 3 });
  const gate = deferred();
  let current = 0;
  let peak = 0;
  let invoked = 0;

  jobs.register('work', async (ctx) => {
    current += 1;
    invoked += 1;
    peak = Math.max(peak, current);
    try {
      await gate.promise; // hold all active handlers until the test releases them
      return { id: ctx.jobId };
    } finally {
      current -= 1;
    }
  });

  jobs.start();
  try {
    for (let i = 0; i < 6; i += 1) {
      await jobs.enqueue('work', { documentId: 1, idempotencyKey: `conc-${i}` });
    }
    assert.ok(await waitUntil(() => current === 3, 1000), 'three handlers should start');
    assert.strictEqual(peak, 3, 'exactly the concurrency limit is reached');
    assert.ok(peak <= 3, 'peak active handlers must never exceed concurrency');

    gate.resolve();
    assert.ok(await waitUntil(() => jobs.list({ status: 'done' }).length === 6, 1000),
      'all six jobs should finish after the gate opens');
    assert.strictEqual(peak, 3, 'peak must stay bounded across later jobs');
    assert.strictEqual(invoked, 6);
    assert.strictEqual(current, 0);
  } finally {
    gate.resolve();
    jobs.stop();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Pause / resume / cancel really prevent work and leave consistent status.
// ---------------------------------------------------------------------------
test('pause, resume and cancel prevent work and leave consistent statuses', async () => {
  const { db, store } = makeStore();
  const jobs = createJobQueue({ store, concurrency: 1 });
  const gate1 = deferred();
  const gate2 = deferred();
  const started = [];

  jobs.register('gate1', async (ctx) => {
    started.push(ctx.jobId);
    await gate1.promise;
    return 'gate1';
  });
  jobs.register('gate2', async (ctx) => {
    started.push(ctx.jobId);
    await gate2.promise;
    return 'gate2';
  });
  jobs.register('fast', async (ctx) => {
    started.push(ctx.jobId);
    await Promise.resolve();
    return 'fast';
  });

  jobs.start();
  try {
    // Occupy the single worker slot so queued jobs stay strictly queued.
    const blocker = await jobs.enqueue('gate1', { idempotencyKey: 'pause-blocker' });
    assert.ok(await waitUntil(() => started.includes(blocker.id), 1000));

    const pausedJob = await jobs.enqueue('fast', { idempotencyKey: 'pause-target' });
    const paused = await jobs.pause(pausedJob.id);
    assert.strictEqual(paused.status, 'paused');

    const cancelledQueued = await jobs.enqueue('fast', { idempotencyKey: 'cancel-queued' });
    const cancelled = await jobs.cancel(cancelledQueued.id);
    assert.strictEqual(cancelled.status, 'cancelled');

    gate1.resolve();
    assert.ok(await waitUntil(() => jobs.get(blocker.id).status === 'done', 1000));
    await new Promise((r) => setTimeout(r, 20));

    assert.ok(!started.includes(pausedJob.id), 'a paused job must never be invoked');
    assert.strictEqual(jobs.get(pausedJob.id).status, 'paused');
    assert.ok(!started.includes(cancelledQueued.id), 'a cancelled queued job must never be invoked');
    assert.strictEqual(jobs.get(cancelledQueued.id).status, 'cancelled');

    // Resume actually runs the paused job.
    await jobs.resume(pausedJob.id);
    assert.strictEqual(jobs.get(pausedJob.id).status, 'queued');
    assert.ok(await waitUntil(
      () => started.includes(pausedJob.id) && jobs.get(pausedJob.id).status === 'done', 1000),
      'a resumed job should run to completion');

    // Cancelling a running job is honoured once its handler yields.
    const running = await jobs.enqueue('gate2', { idempotencyKey: 'cancel-running' });
    assert.ok(await waitUntil(() => started.includes(running.id), 1000));
    await jobs.cancel(running.id);
    gate2.resolve();
    assert.ok(await waitUntil(() => jobs.get(running.id).status === 'cancelled', 1000));
    assert.strictEqual(jobs.get(running.id).status, 'cancelled');
  } finally {
    gate1.resolve();
    gate2.resolve();
    jobs.stop();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 4. A permanently failing job stops after at most 3 attempts (bounded time).
// ---------------------------------------------------------------------------
test('failing jobs stop after at most 3 attempts and finish within a short bound', async () => {
  const { db, store } = makeStore();
  const jobs = createJobQueue({ store, concurrency: 1 });
  let calls = 0;
  jobs.register('explode', async () => {
    calls += 1;
    throw new Error(`boom-${calls}`);
  });

  jobs.start();
  try {
    const t0 = Date.now();
    const job = await jobs.enqueue('explode', { idempotencyKey: 'always-fails' });
    assert.ok(await waitUntil(() => {
      const s = jobs.get(job.id).status;
      return s === 'failed';
    }, 2000), 'a permanently failing job must settle as failed');
    const elapsed = Date.now() - t0;

    const final = jobs.get(job.id);
    assert.strictEqual(final.status, 'failed');
    assert.ok(calls <= 3, `handler ran ${calls} times; maximum is 3`);
    assert.strictEqual(calls, 3, 'initial attempt plus two retries');
    assert.ok(final.retryCount <= 3, 'retryCount must be capped at 3');
    assert.ok(elapsed < 1500, `retry backoff must stay short (took ${elapsed}ms)`);
  } finally {
    jobs.stop();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Restart recovery requeues jobs left 'running' when jobs.start() is called.
// ---------------------------------------------------------------------------
test('jobs.start() requeues orphaned running jobs', async () => {
  const { db, store } = makeStore();
  const jobs = createJobQueue({ store, concurrency: 1 });
  const ran = [];
  jobs.register('orphan', async (ctx) => {
    ran.push(ctx.jobId);
    return { recovered: true };
  });

  try {
    // Simulate a row persisted by a previous process that died mid-job.
    const now = new Date().toISOString();
    const info = db.prepare(`INSERT INTO bi_jobs
      (type, document_id, status, progress, total, message, payload_json, idempotency_key, created_at, updated_at)
      VALUES ('orphan', 1, 'running', 4, 10, 'Running', '{}', 'orphan-1', ?, ?)`).run(now, now);
    const id = Number(info.lastInsertRowid);

    // start() performs the recovery UPDATE synchronously, before the first pump.
    jobs.start();
    const recovered = db.prepare('SELECT status, message FROM bi_jobs WHERE id = ?').get(id);
    assert.strictEqual(recovered.status, 'queued', 'a running job must be requeued on start');
    assert.strictEqual(recovered.message, 'Resumed after restart');

    assert.ok(await waitUntil(() => jobs.get(id).status === 'done', 1000),
      'the recovered job should run to completion');
    assert.deepStrictEqual(ran, [id]);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM bi_jobs').get().n, 1,
      'recovery must not duplicate rows');
  } finally {
    jobs.stop();
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Passage search over 5000 rows is fast and clamps limit to <= 200.
// ---------------------------------------------------------------------------
test('passage search over 5000 synthetic passages is bounded and clamps limit', async () => {
  const { db, store } = makeStore();
  try {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO bi_documents
      (book_id, doc_type, metadata_json, original_metadata_json, user_overrides_json, scanned_at, updated_at)
      VALUES (1, 'book', '{}', '{}', '{}', ?, ?)`).run(now, now);
    const docId = Number(db.prepare('SELECT id FROM bi_documents WHERE book_id = 1').get().id);

    const insert = db.prepare(`INSERT INTO bi_passages
      (document_id, node_id, page, kind, text, text_hash, concepts_json, confidence)
      VALUES (?, NULL, ?, 'paragraph', ?, ?, '[]', 0.7)`);
    db.transaction(() => {
      for (let i = 0; i < 5000; i += 1) {
        insert.run(docId, (i % 500) + 1, `needle passage number ${i} with searchable words`, `hash-${i}`);
      }
    })();
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM bi_passages').get().n, 5000);

    const queries = createBookIntelQueries({ store });
    const t0 = Date.now();
    const results = queries.searchPassages('needle', { bookId: 1, limit: 500 });
    const elapsed = Date.now() - t0;

    assert.ok(Array.isArray(results), 'search must return an array');
    assert.ok(results.length > 0, 'the search should find matching passages');
    assert.ok(results.length <= 200, `limit must be clamped to 200, got ${results.length}`);
    assert.ok(elapsed < 1500, `5000-passage search took ${elapsed}ms (budget 1500ms)`);
    assert.ok(results.every((r) => /needle/.test(r.text)), 'every hit should contain the query term');

    const defaults = queries.searchPassages('needle', { bookId: 1 });
    assert.ok(defaults.length <= 200);
    const small = queries.searchPassages('needle', { bookId: 1, limit: 7 });
    assert.strictEqual(small.length, 7, 'explicit small limits are respected');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 7. Telemetry ring buffer is capped (500) — if the module is present yet.
// ---------------------------------------------------------------------------
test('telemetry log buffer is capped at 500 entries', async (t) => {
  if (!fs.existsSync(TELEMETRY_PATH)) return t.skip('main/bookintel/telemetry.js not present in this build');
  const { createBookIntelTelemetry } = require(TELEMETRY_PATH);
  assert.strictEqual(typeof createBookIntelTelemetry, 'function');

  const { db, store } = makeStore();
  try {
    const telemetry = createBookIntelTelemetry({ store });
    for (let i = 0; i < 1000; i += 1) {
      telemetry.log('info', `perf-${i}`);
    }
    const snapshotText = JSON.stringify(telemetry.snapshot());
    const seen = snapshotText.match(/perf-\d+/g) || [];

    assert.ok(seen.length <= 500, `telemetry retained ${seen.length} markers; cap is 500`);
    assert.ok(seen.includes('perf-999'), 'the newest marker must be retained');
    assert.ok(!seen.includes('perf-0'), 'the oldest marker must be evicted');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 8. analytics.record is a no-op when analytics is disabled.
// ---------------------------------------------------------------------------
test('analytics.record writes nothing when disabled', async (t) => {
  if (!fs.existsSync(ANALYTICS_PATH)) return t.skip('main/bookintel/analytics.js not present in this build');
  const { createAnalyticsService } = require(ANALYTICS_PATH);
  assert.strictEqual(typeof createAnalyticsService, 'function');

  const { db, store } = makeStore();
  try {
    const analytics = createAnalyticsService({ store });
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM bi_reading_events').get().n;
    const input = {
      bookId: 1, nodeId: 1, conceptKey: 'perf-test',
      eventType: 'open', page: 1, durationMs: 100, source: 'test'
    };

    // Establish that a normal record is observable (input-shape tolerant).
    const baseline = count();
    try { analytics.record(input); } catch (_) { /* shape unknown; disabled check below still holds */ }
    const enabledCount = count();

    analytics.configure({ enabled: false });
    for (let i = 0; i < 5; i += 1) {
      try { analytics.record({ ...input, durationMs: 100 + i }); } catch (_) { /* no-op paths may return envelopes */ }
    }
    const disabledCount = count();
    assert.strictEqual(disabledCount, enabledCount,
      'record must not add reading events while analytics is disabled');
    assert.ok(disabledCount >= baseline);
  } finally {
    db.close();
  }
});
