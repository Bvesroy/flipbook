/* ============================================================================
   Renderer benchmark: startup, home paint, grid/list paint, scroll frames.

   This runs the *real* renderer with the *real* IPC layer against a synthetic
   library in a throw-away userData directory, so the numbers describe the app
   rather than a mock.

     npx electron benchmarks/bench-ui.js --label=before --sizes=500,2000,5000

   Notes on honesty:
   - The window is shown offscreen (`show: false` on a real window still
     composites) so paint cost is real but window-server focus effects are not.
   - Frame timing comes from requestAnimationFrame deltas measured *inside* the
     renderer while a script drives scrollTop, so it reflects what the main
     thread actually managed to produce.
   ========================================================================== */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const h = require('./lib/harness');

function parseArgs(argv) {
  const out = { label: 'run', sizes: [500, 2000, 5000], out: null };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--sizes=')) out.sizes = arg.slice(8).split(',').map(Number).filter((n) => n > 0);
    else if (arg.startsWith('--label=')) out.label = arg.slice(8);
    else if (arg.startsWith('--out=')) out.out = arg.slice(6);
  }
  if (out.sizes.length > 1) {
    // IPC handlers cannot be registered twice in one process, so each library
    // size needs its own Electron process. benchmarks/run-ui.js drives that.
    process.stderr.write('[bench-ui] multiple --sizes given; measuring only the first. Use benchmarks/run-ui.js for a full sweep.\n');
    out.sizes = [out.sizes[0]];
  }
  if (!out.out) out.out = path.join(__dirname, 'results', `ui-${out.label}-${out.sizes[0]}.json`);
  return out;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const SCROLL_SCRIPT = `
  const scroller = document.querySelector('.content, .library, #content, #main') || document.scrollingElement;
  const target = document.getElementById('content') || scroller;
  const el = (target && target.scrollHeight > target.clientHeight) ? target : document.scrollingElement;
  const deltas = [];
  let last = performance.now();
  const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
  const steps = 90;
  await new Promise((resolve) => {
    let i = 0;
    function frame() {
      const now = performance.now();
      deltas.push(now - last);
      last = now;
      i += 1;
      el.scrollTop = Math.round((maxScroll * i) / steps);
      if (i >= steps) { resolve(); return; }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
  return { deltas, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
`;

async function runSize(size, args, report) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `flipbook-bench-ui-${size}-`));
  app.setPath('userData', dir);

  // Seed before the IPC layer opens the same database file.
  const { createStore } = require('../main/store');
  const { getBooksDir } = require('../main/books');
  fs.mkdirSync(getBooksDir(dir), { recursive: true });
  const seedStart = process.hrtime.bigint();
  const seedStore = createStore(path.join(dir, 'flipbook.db'));
  h.seedLibrary(seedStore, size);
  seedStore.close();
  const seedMs = Number(process.hrtime.bigint() - seedStart) / 1e6;

  delete require.cache[require.resolve('../main/ipc')];
  const { registerIpc } = require('../main/ipc');
  const ipcStart = process.hrtime.bigint();
  registerIpc({ quiet: true });
  const ipcRegisterMs = Number(process.hrtime.bigint() - ipcStart) / 1e6;

  const t0 = process.hrtime.bigint();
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

  const navStart = process.hrtime.bigint();
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  await win.webContents.executeJavaScript(
    'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))'
  );
  const loadMs = Number(process.hrtime.bigint() - navStart) / 1e6;

  const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);

  // Let the initial home boot complete so we time navigation, not the boot.
  await wait(400);

  const res = { size, seedMs: h.round(seedMs), ipcRegisterMs: h.round(ipcRegisterMs), loadMs: h.round(loadMs) };

  // --- data fetch alone (IPC + JSON parse), separated from DOM work ---
  res.fetchAll = h.roundStats(h.stats(await h.timeAsync(async () => {
    await js(`
      await window.flipbook.libraryAll({ sort: 'created_at', order: 'desc' });
      return true;
    `);
  }, { iterations: 5, warmup: 1 })));

  // --- home paint ---
  res.home = h.roundStats(h.stats(await h.timeAsync(async () => {
    await js(`
      window.Store.set({ home: null });
      window.Store.navigate('home');
      await window.Library.refresh();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return true;
    `);
  }, { iterations: 5, warmup: 1 })));

  // --- full grid paint ---
  res.grid = h.roundStats(h.stats(await h.timeAsync(async () => {
    await js(`
      window.Store.setLayout('grid');
      window.Store.navigate('all');
      await window.Library.refresh();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return true;
    `);
  }, { iterations: 5, warmup: 1 })));

  res.domNodesGrid = await js('return document.querySelectorAll("#content *").length;');

  // --- list paint ---
  res.list = h.roundStats(h.stats(await h.timeAsync(async () => {
    await js(`
      window.Store.setLayout('list');
      window.Store.navigate('all');
      await window.Library.refresh();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return true;
    `);
  }, { iterations: 5, warmup: 1 })));

  res.domNodesList = await js('return document.querySelectorAll("#content *").length;');

  // --- scroll smoothness on the newest layout we painted (list) ---
  const scrollList = await js(SCROLL_SCRIPT);
  res.scrollList = h.roundStats(h.stats(scrollList.deltas.slice(1)));

  // --- scroll smoothness on the grid ---
  await js(`
    window.Store.setLayout('grid');
    window.Store.navigate('all');
    await window.Library.refresh();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return true;
  `);
  const scrollGrid = await js(SCROLL_SCRIPT);
  res.scrollGrid = h.roundStats(h.stats(scrollGrid.deltas.slice(1)));
  res.scrollGridLongFrames = scrollGrid.deltas.slice(1).filter((d) => d > 32).length;

  // --- rapid document switching (open/close 8 books in a row) ---
  res.switching = h.roundStats(h.stats(await h.timeAsync(async () => {
    await js(`
      const ids = window.Store.state.books.slice(0, 8).map((b) => b.id);
      for (const id of ids) {
        window.Store.set({ selectionId: id });
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return true;
    `);
  }, { iterations: 3, warmup: 1 })));

  const mem = app.getAppMetrics();
  const renderer = mem ? mem.find((m) => m.type === 'Tab' || m.type === 'Renderer') : null;
  res.rendererMemoryMb = renderer && renderer.memory ? Math.round(renderer.memory.workingSetSize / 1024 * 10) / 10 : null;
  res.errors = errors.slice(0, 10);
  res.totalMs = h.round(Number(process.hrtime.bigint() - t0) / 1e6);

  win.destroy();
  fs.rmSync(dir, { recursive: true, force: true });
  report.sizes[size] = res;
  return res;
}

async function main() {
  const args = parseArgs(process.argv);
  app.setName('flipbook-bench');
  await app.whenReady();

  const report = {
    label: args.label,
    generatedAt: new Date().toISOString(),
    electron: process.versions.electron,
    node: process.versions.node,
    platform: `${process.platform} ${process.arch}`,
    sizes: {}
  };

  for (const size of args.sizes) {
    process.stderr.write(`[bench-ui] size=${size} …\n`);
    // eslint-disable-next-line no-await-in-loop
    await runSize(size, args, report);
  }

  h.writeJson(args.out, report);

  for (const size of args.sizes) {
    const r = report.sizes[size];
    const rows = [
      ['fetch all (IPC)', r.fetchAll ? r.fetchAll.p50 : '—', r.fetchAll ? r.fetchAll.p95 : '—', r.fetchAll ? r.fetchAll.p99 : '—'],
      ['home paint', r.home.p50, r.home.p95, r.home.p99],
      ['grid paint', r.grid.p50, r.grid.p95, r.grid.p99],
      ['list paint', r.list.p50, r.list.p95, r.list.p99],
      ['scroll grid frame', r.scrollGrid.p50, r.scrollGrid.p95, r.scrollGrid.p99],
      ['scroll list frame', r.scrollList.p50, r.scrollList.p95, r.scrollList.p99]
    ];
    console.log(`\n== ${size} books == (DOM ${r.domNodesGrid} grid / ${r.domNodesList} list nodes, renderer RSS ${r.rendererMemoryMb} MB)`);
    console.log(h.formatTable(rows, ['phase', 'p50', 'p95', 'p99']));
    console.log(`load ${r.loadMs} ms · seed ${r.seedMs} ms · long frames during grid scroll: ${r.scrollGridLongFrames}`);
    if (r.errors.length) console.log('renderer errors:', r.errors);
  }
  console.log(`\nwrote ${args.out}`);
  app.exit(0);
}

main().catch((err) => {
  console.error(err);
  app.exit(1);
});
