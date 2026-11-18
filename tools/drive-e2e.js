// End-to-end speed check in the real application.
//
// The transport benchmarks (tools/drive-bench.js, tools/drive-ab.js) measure
// main/stream.js in isolation. This measures what the reader actually
// experiences: boot the app on the real library, open a cloud book through the
// real renderer, and time until openBook() resolves - which happens only after
// the first page has been rendered into the viewer.
//
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --no-sandbox --disable-gpu tools/drive-e2e.js --book=514 [--again]
//
// It writes nothing except the app's own remote cache, which opening a book in
// the app writes anyway.
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.setName('flipbook');
app.setPath('userData', path.join(app.getPath('appData'), 'flipbook'));

const args = process.argv.slice(1);
const bookId = Number((args.find((a) => /^--book=/.test(a)) || '--book=514').split('=')[1]);
const again = args.includes('--again');

const errors = [];
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', (_ev, level, msg) => {
    if (level >= 2) errors.push(msg);
  });
  win.webContents.on('did-fail-load', (_ev, _code, desc) => errors.push(`load failed: ${desc}`));
});

process.chdir(path.join(__dirname, '..'));
require(path.join(__dirname, '..', 'main.js'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, { timeout = 60000, every = 100 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return Date.now() - start;
    await wait(every);
  }
  throw new Error('timed out waiting for the renderer');
}

setTimeout(async () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) {
    console.log(JSON.stringify({ error: 'no window' }));
    app.exit(1);
    return;
  }
  const run = (code) => win.webContents.executeJavaScript(code, true);

  try {
    // The library must be mounted before a book can be opened from it.
    await until(() => run(`!!(window.Reader && window.Reader.openBook)`), { timeout: 60000 });
    await until(() => run(`document.querySelectorAll('[data-id]').length > 0`), { timeout: 60000 });

    const title = await run(`(document.querySelector('[data-id="${bookId}"]') || {}).textContent || ''`);
    const open = async () => {
      const t0 = Date.now();
      const ok = await run(`window.Reader.openBook(${bookId})`);
      const ms = Date.now() - t0;
      // The viewer paints the first page before openBook resolves; give the
      // compositor one frame so the number is not optimistic.
      await wait(120);
      return { ok, ms };
    };

    const first = await open();
    const stats1 = await run(`window.flipbook.streamStats(${bookId})`);

    let second = null;
    if (again) {
      await run(`window.Reader.close()`);
      await wait(600);
      second = await open();
    }

    const page = await run(`(() => {
      const canvas = document.querySelector('#reader canvas, .reader canvas, .page canvas');
      return canvas ? { w: canvas.width, h: canvas.height } : null;
    })()`);

    console.log(JSON.stringify({
      bookId,
      title: String(title).trim(),
      firstOpenMs: first.ms,
      opened: first.ok,
      firstPageCanvas: page,
      bytesFetched: stats1 && stats1.bytesFetched,
      requests: stats1 && stats1.queue && stats1.queue.batches,
      cacheHits: stats1 && stats1.cacheHits,
      reopenMs: second ? second.ms : null,
      errors
    }, null, 2));
    app.exit(0);
  } catch (err) {
    console.log(JSON.stringify({ bookId, error: err.message, errors }));
    app.exit(1);
  }
}, 1200);
