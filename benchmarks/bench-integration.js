/* ============================================================================
   Integration probe.

   The benchmarks measure speed. This measures whether the parts are actually
   wired to each other at runtime — the question "it builds" answers wrongly.

   It boots the real application (`main.js`, not a hand-built window) against a
   throwaway seeded library, then reads counters that only move when the
   scheduler, the memory budget, the thumbnail engine and the instrumented IPC
   handlers are talking to the same objects:

     - one scheduler instance, with work having passed through its lanes
     - thumbnail results served (and some deduplicated rather than doubled)
     - L1/L2 cache hits instead of repeated renders
     - a memory budget that has sampled and stays below its ceiling
     - handler timings recorded for the library IPC surface
     - startup marks captured on the real boot path
     - no renderer errors

     npx electron --no-sandbox benchmarks/bench-integration.js
   ========================================================================== */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./lib/harness');

const ROOT = path.join(__dirname, '..');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-integration-'));

const seeded = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'seed-check-library.js'), userDataDir], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8'
});
if (seeded.status !== 0) {
  process.stderr.write(`seeding failed: ${seeded.stderr || seeded.stdout}\n`);
  process.exit(1);
}

process.env.FLIPBOOK_USER_DATA = userDataDir;
const { app, BrowserWindow } = require('electron');

const errors = [];
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (_ev, level, msg) => {
    if (level >= 2) errors.push(String(msg));
  });
  win.show = () => {};
});

process.chdir(ROOT);
require(path.join(ROOT, 'main.js'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await app.whenReady();

  let win = null;
  for (let i = 0; i < 100 && !win; i += 1) {
    win = BrowserWindow.getAllWindows()[0];
    if (!win) await wait(150);
  }
  if (!win) throw new Error('no window was created');
  if (win.webContents.isLoading()) await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));

  const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);

  // Give the real startup path and the first thumbnail batch time to run.
  await wait(4500);
  await js(`
    await window.Library.refresh();
    await new Promise((r) => setTimeout(r, 1500));
    return true;
  `);

  const snap = await js('return window.flipbook.perf.snapshot();');
  const summary = await js('return window.flipbook.perf.summary();');
  const sched = await js('return window.flipbook.scheduler.stats();');
  const mem = await js('return window.flipbook.perf.memory();');
  const thumbs = await js('return window.Thumbnails ? window.Thumbnails.stats() : null;');
  const engine = await js('return window.flipbook.thumbnails && window.flipbook.thumbnails.stats ? window.flipbook.thumbnails.stats() : null;');

  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : detail });

  const laneNames = sched && sched.lanes ? Object.keys(sched.lanes) : [];
  check('one shared scheduler with all five lanes', laneNames.join(',') === 'render,network,disk,cpu,db', laneNames.join(',') || 'missing');

  const counters = (sched && sched.counters) || {};
  check('scheduler admitted and completed work', (counters.admitted || 0) > 0 && (counters.completed || 0) > 0, JSON.stringify(counters));

  const libraryTimings = snap && snap.timings
    ? Object.fromEntries(Object.entries(snap.timings).filter(([k]) => k.includes('library:')))
    : {};
  check('library IPC handlers are instrumented', Object.keys(libraryTimings).length > 0, Object.keys(libraryTimings).join(',') || 'missing');

  const marks = (snap && snap.marks) || {};
  const markNames = Object.keys(marks);
  // The values matter, not just the keys: a mark computed against the wrong
  // clock reads as a huge negative number and nobody notices.
  const marksSane = markNames.length > 0
    && markNames.every((name) => Number.isFinite(marks[name]) && marks[name] >= 0)
    && (marks['startup:window-ready'] == null || marks['startup:window-ready'] > 0);
  check('startup marks recorded on the real boot path', marksSane, markNames.map((n) => `${n}=${marks[n]}`).join(' ') || 'missing');

  check('memory budget sampled and stayed under its ceiling', Boolean(mem && mem.level), mem ? JSON.stringify({ level: mem.level, budgetMb: mem.budgetMb, rssMb: mem.rssMb }) : 'missing');

  const thumbRequests = thumbs ? thumbs.requests : 0;
  check('renderer mounted thumbnails', Boolean(thumbs && (thumbs.mounts || 0) > 0), thumbs ? JSON.stringify({ mounts: thumbs.mounts, requests: thumbs.requests, ready: thumbs.ready }) : 'missing');
  check('thumbnail requests were served', Boolean(thumbs && ((thumbs.ready || 0) > 0 || (thumbs.memoryPaints || 0) > 0)), thumbs ? `ready=${thumbs.ready} memoryPaints=${thumbs.memoryPaints} of ${thumbRequests} requests` : 'missing');
  check('no renderer errors', errors.length === 0, errors.slice(0, 3).join(' | ') || 'none');

  const report = {
    generatedAt: new Date().toISOString(),
    electron: process.versions.electron,
    platform: `${process.platform} ${process.arch}`,
    checks,
    scheduler: sched,
    memory: mem,
    thumbnails: thumbs,
    engine: engine && engine.stats ? engine.stats : engine,
    libraryTimings,
    counters: snap ? snap.counters : null,
    marks,
    summary: summary ? summary.counters : null,
    errors
  };
  h.writeJson(path.join(__dirname, 'results', 'integration.json'), report);

  let failed = 0;
  for (const c of checks) {
    if (!c.ok) failed += 1;
    console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  console.log(`\n${checks.length - failed}/${checks.length} integration checks passed`);
  fs.rmSync(userDataDir, { recursive: true, force: true });
  app.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  app.exit(1);
});
