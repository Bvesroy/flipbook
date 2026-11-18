/* ============================================================================
   Memory-growth benchmark.

   The claim under test: browsing thousands of documents does not make the
   application's memory grow without bound. So the benchmark seeds a large
   library, scrolls the grid through it repeatedly, and samples memory at the
   same point in every pass.

   A pass is identical every time, so a flat line means the windowing, the cache
   budgets and the scheduler's cancellation are actually releasing resources. A
   rising line means something is accumulating and the report says so.

     npx electron benchmarks/bench-memory.js --label=after --size=2000 --passes=8
   ========================================================================== */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./lib/harness');

function parseArgs(argv) {
  const out = { label: 'run', size: 2000, passes: 8, out: null };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--label=')) out.label = arg.slice(8);
    else if (arg.startsWith('--size=')) out.size = Number(arg.slice(7)) || 2000;
    else if (arg.startsWith('--passes=')) out.passes = Number(arg.slice(9)) || 8;
    else if (arg.startsWith('--out=')) out.out = arg.slice(6);
  }
  if (!out.out) out.out = path.join(__dirname, 'results', `memory-${out.label}.json`);
  return out;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const SCROLL_PASS = `
  const el = document.getElementById('content');
  const max = Math.max(1, el.scrollHeight - el.clientHeight);
  const steps = 40;
  await new Promise((resolve) => {
    let i = 0;
    function frame() {
      i += 1;
      el.scrollTop = Math.round((max * i) / steps);
      if (i >= steps) { resolve(); return; }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
  el.scrollTop = 0;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { scrollHeight: el.scrollHeight, nodes: document.querySelectorAll('#content *').length };
`;

async function main() {
  const args = parseArgs(process.argv);
  app.setName('flipbook-bench-memory');
  await app.whenReady();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `flipbook-bench-memory-${args.size}-`));
  app.setPath('userData', dir);

  const { createStore } = require('../main/store');
  const { getBooksDir } = require('../main/books');
  fs.mkdirSync(getBooksDir(dir), { recursive: true });
  const seedStore = createStore(path.join(dir, 'flipbook.db'));
  h.seedLibrary(seedStore, args.size);
  seedStore.close();

  const { registerIpc } = require('../main/ipc');
  const ipc = registerIpc({ quiet: true });

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) errors.push(String(msg));
  });

  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  await wait(500);
  const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);

  await js(`
    window.Store.setLayout('grid');
    window.Store.navigate('all');
    await window.Library.refresh();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return true;
  `);

  const report = {
    label: args.label,
    generatedAt: new Date().toISOString(),
    size: args.size,
    passes: args.passes,
    electron: process.versions.electron,
    platform: `${process.platform} ${process.arch}`,
    samples: [],
    errors
  };

  async function sample(label) {
    const metrics = app.getAppMetrics();
    const renderer = metrics.find((m) => m.type === 'Tab' || m.type === 'Renderer');
    const mem = renderer && renderer.memory ? Math.round((renderer.memory.workingSetSize / 1024) * 10) / 10 : null;
    const heap = await js('return performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576 * 10) / 10 : null;');
    const nodes = await js('return document.querySelectorAll("#content *").length;');
    const thumbs = await js('return window.Thumbnails ? window.Thumbnails.stats() : null;');
    const budget = ipc.memoryBudget ? ipc.memoryBudget.stats() : null;
    const sched = ipc.scheduler ? ipc.scheduler.stats() : null;
    return {
      label,
      rendererRssMb: mem,
      jsHeapMb: heap,
      domNodes: nodes,
      thumbnailsKnown: thumbs ? thumbs.known : null,
      thumbnailsWaiting: thumbs ? thumbs.waiting : null,
      mainRssMb: budget && budget.sample ? budget.sample.rssMb : null,
      memoryLevel: budget ? budget.level : null,
      schedulerQueued: sched ? sched.queued : null,
      schedulerActive: sched ? sched.active : null
    };
  }

  report.samples.push(await sample('baseline'));

  for (let pass = 1; pass <= args.passes; pass += 1) {
    // eslint-disable-next-line no-await-in-loop
    const geom = await js(SCROLL_PASS);
    // eslint-disable-next-line no-await-in-loop
    await wait(150);
    // eslint-disable-next-line no-await-in-loop
    const s = await sample(`pass-${pass}`);
    s.scrollHeight = geom.scrollHeight;
    report.samples.push(s);
    process.stderr.write(`[bench-memory] pass ${pass}: renderer ${s.rendererRssMb} MB, nodes ${s.domNodes}\n`);
  }

  const first = report.samples[0];
  const last = report.samples[report.samples.length - 1];
  report.delta = {
    rendererRssMb: last.rendererRssMb != null && first.rendererRssMb != null ? h.round(last.rendererRssMb - first.rendererRssMb) : null,
    jsHeapMb: last.jsHeapMb != null && first.jsHeapMb != null ? h.round(last.jsHeapMb - first.jsHeapMb) : null,
    domNodes: last.domNodes - first.domNodes,
    thumbnailsKnown: (last.thumbnailsKnown || 0) - (first.thumbnailsKnown || 0)
  };
  // Growth per pass, excluding the first (which pays the one-off cost of the
  // first paint and the first thumbnail batch).
  const steady = report.samples.slice(1).filter((s) => s.rendererRssMb != null);
  report.slopeMbPerPass = steady.length >= 2
    ? h.round((steady[steady.length - 1].rendererRssMb - steady[0].rendererRssMb) / (steady.length - 1))
    : null;

  h.writeJson(args.out, report);

  const rows = report.samples.map((s) => [
    s.label,
    s.rendererRssMb ?? '—',
    s.jsHeapMb ?? '—',
    s.domNodes,
    s.thumbnailsKnown ?? '—',
    s.schedulerQueued ?? '—'
  ]);
  console.log(`\n== memory over ${args.passes} passes of a ${args.size}-book library ==`);
  console.log(h.formatTable(rows, ['sample', 'renderer RSS MB', 'JS heap MB', 'DOM nodes', 'thumbs known', 'queued']));
  console.log(`\nsteady-state growth: ${report.slopeMbPerPass} MB per pass; DOM delta ${report.delta.domNodes} nodes`);
  if (errors.length) console.log('renderer errors:', errors.slice(0, 5));
  console.log(`\nwrote ${args.out}`);

  win.destroy();
  fs.rmSync(dir, { recursive: true, force: true });
  app.exit(0);
}

main().catch((err) => {
  console.error(err);
  app.exit(1);
});
