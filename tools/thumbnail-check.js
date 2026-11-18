// Verify thumbnails in the real application: real window, real protocol, real
// renderer, real CSS.
//
// The unit tests prove the engine. This proves the wiring — `flipbook-thumb://`
// registered before ready and served after, the CSP allowing it, the preload
// bridge, IntersectionObserver mounting, CSS actually revealing an image, and a
// layout swap painting from memory instead of re-rendering.
//
// It runs against a throwaway library built from benchmark fixtures, so it never
// touches the reader's own books:
//
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --no-sandbox --disable-gpu tools/thumbnail-check.js

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-check-'));

// Seeding runs in a child process *before* Electron is ready: the app registers
// its URL scheme at require time, and that has to happen before ready fires.
const seeded = spawnSync(process.execPath, [path.join(__dirname, 'seed-check-library.js'), userDataDir], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8'
});
if (seeded.status !== 0) {
  process.stdout.write(`seeding failed: ${seeded.stderr || seeded.stdout}\n`);
  process.exit(1);
}
process.stdout.write(seeded.stdout);

process.env.FLIPBOOK_USER_DATA = userDataDir;
process.env.FLIPBOOK_DISABLE_THUMBNAIL_WARMUP = '1';

const { app, BrowserWindow } = require('electron');

const errors = [];
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (_ev, level, msg) => {
    if (level >= 2) errors.push(msg);
  });
  win.webContents.on('did-fail-load', (_ev, code, desc) => errors.push('load failed: ' + desc));
  // Hidden by default; FLIPBOOK_CHECK_VISIBLE=1 leaves the window on screen so a
  // human (or a screenshot) can confirm real covers instead of taking the
  // assertions on trust.
  if (!process.env.FLIPBOOK_CHECK_VISIBLE) win.show = () => {};
});

process.chdir(ROOT);
require(path.join(ROOT, 'main.js'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  await app.whenReady();

  let win = null;
  for (let i = 0; i < 100 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0];
    if (!win) await wait(150);
  }
  if (!win) throw new Error('no window was created');
  if (win.webContents.isLoading()) await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));

  // Let the library render and the visible thumbnails converge.
  if (process.env.FLIPBOOK_CHECK_VISIBLE) {
    win.show();
    win.focus();
    await wait(1500);
  }
  await wait(4500);

  const initial = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
    const api = window.flipbook && window.flipbook.thumbnails;
    const engine = api ? await api.stats() : null;
    const hosts = [...document.querySelectorAll('[data-thumb-state]')];
    const images = [...document.querySelectorAll('img.thumb__img')];
    const painted = images.filter((img) => img.complete && img.naturalWidth > 0);
    const states = {};
    for (const host of hosts) {
      const key = host.dataset.thumbState || 'none';
      states[key] = (states[key] || 0) + 1;
    }
    return JSON.stringify({
      renderer: window.Thumbnails ? window.Thumbnails.stats() : null,
      engine: engine ? { counters: engine.counters, memory: engine.memory, disk: engine.disk } : null,
      hosts: hosts.length,
      states,
      painted: painted.length,
      samples: painted.slice(0, 4).map((img) => ({
        src: (img.currentSrc || img.src || '').slice(0, 60),
        width: img.naturalWidth,
        height: img.naturalHeight
      }))
    });
  })()`));

  // Switch layout: the same documents at a different size must not re-render.
  const afterLayout = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
    const before = window.Thumbnails.stats();
    const toggle = document.querySelector('[data-layout], #layoutToggle, [title="List"], [title="Grid"]');
    if (toggle) toggle.click();
    else {
      const select = document.querySelector('select');
      if (select && select.options && select.options.length > 1) {
        select.selectedIndex = (select.selectedIndex + 1) % select.options.length;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
    const after = window.Thumbnails.stats();
    return JSON.stringify({
      before,
      after,
      delta: {
        requests: after.requests - before.requests,
        memoryPaints: after.memoryPaints - before.memoryPaints,
        batchCalls: after.batchCalls - before.batchCalls
      },
      painted: [...document.querySelectorAll('img.thumb__img')].filter((i) => i.complete && i.naturalWidth > 0).length
    });
  })()`));

  // Rapid scrolling across the library.
  const afterScroll = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
    const scroller = document.querySelector('.library__scroll, #libraryScroller, main') || document.scrollingElement;
    for (let i = 0; i < 12; i++) {
      scroller.scrollTop = i * 700;
      window.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 90));
    }
    await new Promise((r) => setTimeout(r, 1200));
    return JSON.stringify({
      renderer: window.Thumbnails.stats(),
      painted: [...document.querySelectorAll('img.thumb__img')].filter((i) => i.complete && i.naturalWidth > 0).length
    });
  })()`));

  const report = { library: { userData: userDataDir }, initial, layoutSwitch: afterLayout, scroll: afterScroll, errors };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');

  const failures = [];
  if (!initial.painted) failures.push('no thumbnail painted');
  if (initial.samples.some((s) => !/^flipbook-thumb:\/\//.test(s.src))) failures.push('a thumbnail did not use flipbook-thumb://');
  if (initial.samples.some((s) => s.width < 100 || s.height < 100)) failures.push('a thumbnail had no pixel size');
  if (initial.states.error) failures.push(`${initial.states.error} card(s) in the error state`);
  if (initial.states.pending) failures.push(`${initial.states.pending} card(s) still pending after 4.5s`);
  if (afterLayout.delta.memoryPaints === 0) failures.push('a layout switch did not paint from memory');
  if (errors.length) failures.push(`${errors.length} renderer error(s)`);

  process.stdout.write(failures.length ? `FAIL: ${failures.join('; ')}\n` : 'PASS\n');
  fs.rmSync(userDataDir, { recursive: true, force: true });
  return failures.length ? 1 : 0;
}

app.on('ready', () => {
  main()
    .then((code) => app.exit(code))
    .catch((err) => {
      process.stdout.write(`ERROR ${err && err.stack ? err.stack : err}\n`);
      app.exit(1);
    });
});
