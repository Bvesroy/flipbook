// Boot the real application against the real library, capture what it renders,
// and report the thumbnail state at the moment of capture.
//
// Unlike tools/thumbnail-check.js (which uses a throwaway library of fixtures),
// this runs against the reader's own data and writes a PNG of the window so the
// result can be looked at instead of inferred:
//
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --no-sandbox --disable-gpu tools/app-verify.js build/app-verify.png
//
// It only reads. The one write is the PNG path you pass (must end in .png).

const fs = require('node:fs');
const path = require('node:path');

const { app, BrowserWindow } = require('electron');

app.setName('flipbook');
process.chdir(path.join(__dirname, '..'));

// Electron passes its own switches (and the script name) through argv. Only an
// explicit .png argument is treated as a destination, so a stray flag can never
// make this overwrite a source file.
const argPath = process.argv.slice(1).find((a) => !a.startsWith('-') && /\.png$/i.test(a));
const outFile = path.resolve(argPath || path.join(__dirname, '..', 'build', 'app-verify.png'));
const errors = [];

app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (_ev, level, msg) => {
    if (level >= 2) errors.push(msg);
  });
  win.webContents.on('did-fail-load', (_ev, code, desc) => errors.push('load failed: ' + desc));
});

require(path.join(__dirname, '..', 'main.js'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PROBE = `(async () => {
  const hosts = [...document.querySelectorAll('[data-thumb-state]')];
  const states = {};
  const codes = {};
  for (const host of hosts) {
    const key = host.dataset.thumbState || 'none';
    states[key] = (states[key] || 0) + 1;
    if (host.dataset.thumbCode) codes[host.dataset.thumbCode] = (codes[host.dataset.thumbCode] || 0) + 1;
  }
  const images = [...document.querySelectorAll('img.thumb__img')];
  const painted = images.filter((img) => img.complete && img.naturalWidth > 0);
  let engine = null;
  let renderer = null;
  try {
    engine = await window.flipbook.thumbnails.stats();
  } catch (_) {}
  if (window.Thumbnails) renderer = window.Thumbnails.stats();
  return JSON.stringify({
    title: document.title,
    cards: document.querySelectorAll('.book, .bookcard, .continuecard, .filerow, .filecard').length,
    hosts: hosts.length,
    states,
    codes,
    painted: painted.length,
    cssCovers: [...document.querySelectorAll('[data-thumb-state="ready"].thumb--bg')].length,
    samples: painted.slice(0, 3).map((img) => ({
      src: (img.currentSrc || img.src || '').slice(0, 56),
      width: img.naturalWidth,
      height: img.naturalHeight
    })),
    engine: engine ? { counters: engine.counters, memory: engine.memory, disk: engine.disk } : null,
    renderer,
    firstCoverMs: window.__firstCoverMs
  });
})()`;

async function main() {
  await app.whenReady();

  let win = null;
  for (let i = 0; i < 120 && !win; i++) {
    win = BrowserWindow.getAllWindows()[0];
    if (!win) await wait(150);
  }
  if (!win) throw new Error('no window was created');
  if (win.webContents.isLoading()) await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));

  // User-visible start of the measure: navigation began; the first real cover
  // pixel on screen is the moment the view stops looking empty.
  await win.webContents.executeJavaScript(`(() => {
    window.__firstCoverMs = null;
    const t0 = performance.now();
    const coverOnScreen = (host) => {
      if (!host || host.dataset.thumbState !== 'ready') return false;
      const img = host.querySelector('img.thumb__img');
      if (img && img.complete && img.naturalWidth > 0) return true;
      // A cached cover is painted as a CSS layer on the host, so there is no
      // <img> to measure — ask the computed style instead.
      try {
        const bg = getComputedStyle(host, '::before').backgroundImage;
        return Boolean(bg && bg.indexOf('flipbook-thumb://') !== -1);
      } catch (_) {
        return false;
      }
    };
    const tick = () => {
      const painted = [...document.querySelectorAll('[data-thumb-state]')].some(coverOnScreen);
      if (painted && window.__firstCoverMs == null) window.__firstCoverMs = Math.round(performance.now() - t0);
      if (window.__firstCoverMs == null) requestAnimationFrame(tick);
    };
    tick();
  })()`);

  // Give the library time to paint and the visible thumbnail requests to settle
  // (cloud cards fall back to a placeholder after their 6 s budget).
  await wait(12000);

  const probe = JSON.parse(await win.webContents.executeJavaScript(PROBE));

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const image = await win.webContents.capturePage();
  fs.writeFileSync(outFile, image.toPNG());

  const report = {
    capturedAt: new Date().toISOString(),
    window: { width: win.getBounds().width, height: win.getBounds().height, visible: win.isVisible() },
    screenshot: outFile,
    bytes: fs.statSync(outFile).size,
    probe,
    errors
  };
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');

  const ok = Boolean(probe.title) && errors.length === 0;
  process.stdout.write(ok ? 'RENDERED\n' : 'PROBLEM\n');
  return ok ? 0 : 1;
}

app.on('ready', () => {
  main()
    .then((code) => app.exit(code))
    .catch((err) => {
      process.stdout.write(`ERROR ${err && err.stack ? err.stack : err}\n`);
      app.exit(1);
    });
});
