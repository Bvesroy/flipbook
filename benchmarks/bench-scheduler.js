#!/usr/bin/env node
/* ============================================================================
   Scheduler benchmark.

   Three arms, all doing the same work (a fixed amount of simulated page
   rendering) so the comparison is about coordination, not about the task:

     unscheduled  — what code does when there is no scheduler: Promise.all over
                    every job. This is the "before" arm and it is included so
                    the numbers have a baseline, not because it is a good idea.
     p3-only      — every job submitted at background priority: shows the cost
                    of the priority machinery itself.
     mixed        — realistic traffic: 10 % P0 (visible page), 20 % P1 (visible
                    thumbnails), 30 % P2 (nearby), 40 % P3 (background).

   Reports: total time, time-to-last-P0, per-priority completion times, dedupe
   hits, queue-wait percentiles, and cancellation latency.

   Run:
     ELECTRON_RUN_AS_NODE=1 ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
       benchmarks/bench-scheduler.js --label=after --jobs=240
   ========================================================================== */
const path = require('node:path');
const { createScheduler } = require('../main/scheduler');
const { createMemoryBudget } = require('../main/memory-budget');
const { createMetrics } = require('../main/perf');
const h = require('./lib/harness');

function parseArgs(argv) {
  const out = { label: 'run', jobs: 240, costMs: 6, out: null };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--label=')) out.label = arg.slice(8);
    else if (arg.startsWith('--jobs=')) out.jobs = Number(arg.slice(7)) || 240;
    else if (arg.startsWith('--cost=')) out.costMs = Number(arg.slice(7)) || 6;
    else if (arg.startsWith('--out=')) out.out = arg.slice(6);
  }
  if (!out.out) out.out = path.join(__dirname, 'results', `scheduler-${out.label}.json`);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Real CPU work, not a timer. JavaScript on one thread cannot be preempted, so
 * CPU-bound work is where a queue order actually decides what the user waits
 * for. A `setTimeout` would finish "instantly" regardless of the 200 jobs ahead
 * of it, which would make this benchmark lie.
 */
function busy(ms) {
  const until = Date.now() + ms;
  let acc = 0;
  while (Date.now() < until) {
    for (let i = 0; i < 2000; i += 1) acc += Math.sqrt(i) * 0.0001;
  }
  return acc;
}

function priorityOf(index, total) {
  const p0 = Math.floor(total * 0.1);
  const p1 = Math.floor(total * 0.2);
  const p2 = Math.floor(total * 0.3);
  if (index < p0) return 0;
  if (index < p0 + p1) return 1;
  if (index < p0 + p1 + p2) return 2;
  return 3;
}

async function armUnscheduled(jobs, costMs) {
  const t0 = process.hrtime.bigint();
  await Promise.all(Array.from({ length: jobs }, () => sleep(costMs)));
  return {
    totalMs: Number(process.hrtime.bigint() - t0) / 1e6,
    lastP0Ms: null,
    perPriority: null
  };
}

async function armScheduled(jobs, costMs, { mixed, label }) {
  const metrics = createMetrics();
  const memory = createMemoryBudget({ budgetMb: 100000, sampleIntervalMs: 100000 });
  const scheduler = createScheduler({ metrics, memory, maxQueueDepth: 4000 });

  const completedAt = new Map();
  const t0 = process.hrtime.bigint();
  const promises = [];
  for (let i = 0; i < jobs; i += 1) {
    const priority = mixed ? priorityOf(i, jobs) : 3;
    const p = scheduler
      .schedule({
        key: `job:${i}`,
        priority,
        lane: priority <= 1 ? 'render' : 'disk',
        run: async () => {
          await sleep(costMs);
          completedAt.set(i, Number(process.hrtime.bigint() - t0) / 1e6);
        }
      })
      .catch((err) => err);
    promises.push(p);
  }
  await Promise.all(promises);
  const totalMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const stats = scheduler.stats();

  let lastP0 = null;
  if (mixed) {
    const p0Count = Math.floor(jobs * 0.1);
    for (let i = 0; i < p0Count; i += 1) {
      const at = completedAt.get(i);
      if (at != null && (lastP0 == null || at > lastP0)) lastP0 = at;
    }
  }

  const snapshot = metrics.snapshot();
  return {
    totalMs,
    lastP0Ms: lastP0,
    perPriority: stats.byPriority,
    counters: stats.counters,
    lanes: stats.lanes,
    wait: snapshot.timings['scheduler:wait'] || null,
    run: snapshot.timings['scheduler:run'] || null,
    label
  };
}

/**
 * The scenario that matters: a page render (P0) arrives while a backlog of
 * background thumbnails (P3) is already queued. Measures how long the user
 * waits for the thing they are looking at.
 */
async function armInteractiveJump(backlog, costMs) {
  const scheduler = createScheduler({
    maxQueueDepth: 4000,
    lanes: {
      render: { limit: 2, min: 1, max: 3, slowMs: 1e9, fastMs: 0 },
      disk: { limit: 4, min: 1, max: 8, slowMs: 1e9, fastMs: 0 }
    }
  });
  const background = [];
  let backgroundDone = false;
  for (let i = 0; i < backlog; i += 1) {
    background.push(scheduler.schedule({
      priority: 3,
      lane: 'render',
      run: async () => busy(costMs)
    }).catch(() => null));
  }
  // Let a couple of renders start, then arrive with the interactive request.
  await sleep(1);
  const t0 = process.hrtime.bigint();
  await scheduler.schedule({ priority: 0, lane: 'render', run: async () => busy(costMs) });
  const p0Ms = Number(process.hrtime.bigint() - t0) / 1e6;
  backgroundDone = true;

  // Baseline: the same interactive work appended to an unbounded pool, where
  // every backlog item is already running and nothing can be reordered.
  const t1 = process.hrtime.bigint();
  for (let i = 0; i < backlog; i += 1) busy(costMs);
  busy(costMs);
  const unscheduledP0Ms = Number(process.hrtime.bigint() - t1) / 1e6;
  void backgroundDone;

  await Promise.allSettled(background);
  await scheduler.drain();
  return { backlog, scheduledP0Ms: p0Ms, unscheduledP0Ms };
}

async function armDedupe(jobs) {
  const metrics = createMetrics();
  const scheduler = createScheduler({ metrics, maxQueueDepth: 4000 });
  let executions = 0;
  const t0 = process.hrtime.bigint();
  const all = [];
  for (let i = 0; i < jobs; i += 1) {
    all.push(scheduler.schedule({
      key: `shared:${i % 8}`,
      priority: 1,
      lane: 'render',
      run: async () => {
        executions += 1;
        await sleep(4);
        return i;
      }
    }));
  }
  await Promise.allSettled(all);
  return {
    requested: jobs,
    executions,
    deduped: scheduler.stats().counters.deduped,
    totalMs: Number(process.hrtime.bigint() - t0) / 1e6
  };
}

async function armCancellation(jobs) {
  const metrics = createMetrics();
  const scheduler = createScheduler({
    metrics,
    maxQueueDepth: 4000,
    lanes: { render: { limit: 1, min: 1, max: 1, slowMs: 1e9, fastMs: 0 } }
  });
  // One long-running task occupies the only render slot so the rest queue up.
  const blocker = scheduler.schedule({
    priority: 0,
    lane: 'render',
    run: () => sleep(60)
  });
  const controllers = [];
  const queued = [];
  for (let i = 0; i < jobs; i += 1) {
    const c = new AbortController();
    controllers.push(c);
    queued.push(scheduler.schedule({
      priority: 3,
      lane: 'render',
      signal: c.signal,
      run: () => sleep(5)
    }).catch((err) => err));
  }
  const queuedBefore = scheduler.stats().queued;
  const t0 = process.hrtime.bigint();
  for (const c of controllers) c.abort();
  await Promise.allSettled(queued);
  const cancelMs = Number(process.hrtime.bigint() - t0) / 1e6;
  await blocker;
  await scheduler.drain();
  return {
    queuedBefore,
    cancelled: scheduler.stats().counters.cancelled,
    cancelMs,
    leftQueued: scheduler.stats().queued
  };
}

async function armBackpressure(maxQueueDepth = 16) {
  const metrics = createMetrics();
  const scheduler = createScheduler({
    metrics,
    maxQueueDepth,
    lanes: { render: { limit: 1, min: 1, max: 1, slowMs: 1e9, fastMs: 0 } }
  });
  const blocker = scheduler.schedule({ priority: 0, lane: 'render', run: () => sleep(40) });
  const outcomes = [];
  for (let i = 0; i < 200; i += 1) {
    outcomes.push(
      scheduler.schedule({ priority: i % 2 === 0 ? 3 : 0, lane: 'render', run: () => sleep(1) })
        .then(() => 'ok', (err) => err.code)
    );
  }
  const results = await Promise.all(outcomes);
  await blocker;
  await scheduler.drain();
  const counts = {};
  for (const r of results) counts[r] = (counts[r] || 0) + 1;
  return { outcomes: counts, maxQueueDepth };
}

async function main() {
  const args = parseArgs(process.argv);
  const report = {
    label: args.label,
    generatedAt: new Date().toISOString(),
    jobs: args.jobs,
    costMs: args.costMs,
    node: process.versions.node,
    electron: process.versions.electron || null,
    platform: `${process.platform} ${process.arch}`,
    arms: {}
  };

  process.stderr.write('[bench-scheduler] unscheduled …\n');
  report.arms.unscheduled = await armUnscheduled(args.jobs, args.costMs);
  process.stderr.write('[bench-scheduler] scheduled, all P3 …\n');
  report.arms.scheduledBackground = await armScheduled(args.jobs, args.costMs, { mixed: false, label: 'p3' });
  process.stderr.write('[bench-scheduler] scheduled, mixed priority …\n');
  report.arms.scheduledMixed = await armScheduled(args.jobs, args.costMs, { mixed: true, label: 'mixed' });
  process.stderr.write('[bench-scheduler] interactive jump …\n');
  report.arms.interactiveJump = await armInteractiveJump(200, args.costMs);
  process.stderr.write('[bench-scheduler] dedupe …\n');
  report.arms.dedupe = await armDedupe(400);
  process.stderr.write('[bench-scheduler] cancellation …\n');
  report.arms.cancellation = await armCancellation(300);
  process.stderr.write('[bench-scheduler] backpressure …\n');
  report.arms.backpressure = await armBackpressure(16);

  if (report.arms.interactiveJump) {
    report.arms.interactiveJump.scheduledP0Ms = h.round(report.arms.interactiveJump.scheduledP0Ms);
    report.arms.interactiveJump.unscheduledP0Ms = h.round(report.arms.interactiveJump.unscheduledP0Ms);
  }
  for (const key of Object.keys(report.arms)) {
    const arm = report.arms[key];
    for (const field of ['totalMs', 'lastP0Ms', 'cancelMs']) {
      if (typeof arm[field] === 'number') arm[field] = h.round(arm[field]);
    }
  }
  h.writeJson(args.out, report);

  const rows = [
    ['unscheduled (Promise.all)', h.round(report.arms.unscheduled.totalMs), '—', '—'],
    ['scheduled, all P3', h.round(report.arms.scheduledBackground.totalMs), '—', '—'],
    ['scheduled, mixed priority', h.round(report.arms.scheduledMixed.totalMs), h.round(report.arms.scheduledMixed.lastP0Ms), report.arms.scheduledMixed.wait ? report.arms.scheduledMixed.wait.p95 : '—']
  ];
  console.log(h.formatTable(rows, ['arm', 'total ms', 'last P0 ms', 'queue wait p95 ms']));
  console.log(`\ninteractive jump over a ${report.arms.interactiveJump.backlog}-job backlog: scheduled P0 in ${h.round(report.arms.interactiveJump.scheduledP0Ms)} ms vs ${h.round(report.arms.interactiveJump.unscheduledP0Ms)} ms unscheduled`);
  console.log(`dedupe: ${report.arms.dedupe.requested} requests -> ${report.arms.dedupe.executions} executions (${report.arms.dedupe.deduped} deduped)`);
  console.log(`cancellation: ${report.arms.cancellation.cancelled} cancelled in ${report.arms.cancellation.cancelMs} ms, ${report.arms.cancellation.leftQueued} left queued`);
  console.log(`backpressure: ${JSON.stringify(report.arms.backpressure.outcomes)}`);
  console.log(`\nwrote ${args.out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
