// test/reader-ui.test.js
// Behavioural coverage for the reader controls that are only reachable through
// the live renderer: the one-click paper toggle and the page overview grid.
//
// These assert against rendered DOM state, not against source text, because the
// bugs they guard against (a dead toggle, an empty overview) are invisible to
// any static check.
//
// Run with: npm run test:electron
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Electron must be driven from inside its own runtime; under `node --test`
// (ELECTRON_RUN_AS_NODE) there is no app/browser process to host a window.
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('reader UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-reader-ui-'));
  app.setPath('userData', sandbox);

  let win;

  async function bootRenderer() {
    // Electron's app object exists before the process is ready; a window cannot
    // be created until it is.
    if (!app.isReady()) {
      await app.whenReady();
    }

    // Register the real IPC surface so the renderer talks to a real store.
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();

    const rendererErrors = [];
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    const wc = win.webContents;
    wc.on('console-message', (_e, level, msg) => {
      if (level >= 2) rendererErrors.push(msg);
    });
    await wait(1400);
    const run = async (code) => {
      try {
        // Wrap in an async IIFE so snippets may use top-level await, matching
        // how tools/shoot.js drives the same renderer.
        return await wc.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${rendererErrors.join('\n')}`;
        err.rendererErrors = rendererErrors;
        throw err;
      }
    };
    return run;
  }

  let js;

  test('reader controls', async (t) => {
    js = await bootRenderer();

    // Same bootstrap the visual harness uses: applyTheme seeds the root theme
    // before the first refresh, and refresh is what fills Store.state.books.
    await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(600);
    let hasBooks = await js(`return Boolean(window.Store.state.books && window.Store.state.books.length);`);
    if (!hasBooks) {
      const fixturePdf = path.join(ROOT, 'benchmarks/thumbnails/.fixtures/standard.pdf');
      await js(`await window.flipbook.importPaths(${JSON.stringify([fixturePdf])}); await window.Library.refresh(); return true;`);
      await wait(600);
    }
    const opened = await js(`
      const books = window.Store.state.books;
      if (!books.length) return false;
      await window.Library.openBook(books[0]);
      return true;
    `);
    if (!opened) {
      t.diagnostic('no books in the development library; reader controls not exercised');
      return;
    }
    await wait(2600);

    await t.test('paper toggle swaps light and dark in one click', async () => {
      const btn = await js(`return !!document.getElementById('readerThemeBtn');`);
      assert.ok(btn, 'one-click paper toggle button exists');

      await js(`window.Reader.setPaper('light'); return true;`);
      await wait(400);

      await js(`document.getElementById('readerThemeBtn').click(); return true;`);
      await wait(500);
      let state = await js(`
        return {
          paper: document.getElementById('reader').dataset.paper,
          icon: document.querySelector('#readerThemeBtn [data-icon]').dataset.icon
        };
      `);
      assert.equal(state.paper, 'dark', 'one click switches to dark paper');
      assert.equal(state.icon, 'sun', 'toggle shows a sun while reading dark');

      await js(`document.getElementById('readerThemeBtn').click(); return true;`);
      await wait(500);
      state = await js(`
        return {
          paper: document.getElementById('reader').dataset.paper,
          icon: document.querySelector('#readerThemeBtn [data-icon]').dataset.icon
        };
      `);
      assert.equal(state.paper, 'light', 'second click returns to light paper');
      assert.equal(state.icon, 'moon', 'toggle shows a moon while reading light');
    });

    await t.test('contents button opens a thumbnail of every page', async () => {
      await js(`document.getElementById('readerTocBtn').click(); return true;`);
      await wait(3000);

      const state = await js(`
        const pv = document.getElementById('readerPageView');
        const items = [...pv.querySelectorAll('.pageview__item')];
        return {
          visible: !pv.hidden,
          items: items.length,
          total: window.Reader.total || null,
          labelled: [...pv.querySelectorAll('.pageview__label')].map((n) => n.textContent),
          withCanvas: items.filter((i) => i.querySelector('.pageview__thumb canvas')).length,
          current: items.filter((i) => i.classList.contains('is-current')).length
        };
      `);

      assert.equal(state.visible, true, 'overview is open');
      assert.ok(state.items > 0, 'overview renders at least one page');
      if (state.total) {
        assert.equal(state.items, state.total, 'one thumbnail per page in the book');
      }
      assert.equal(state.labelled.length, state.items, 'every thumbnail is numbered');
      assert.equal(
        state.labelled[0],
        '1',
        'numbering starts at 1'
      );
      assert.ok(state.withCanvas > 0, 'thumbnails contain rendered page canvases');
      assert.equal(state.current, 1, 'exactly one page is marked current');
    });

    await t.test('clicking a thumbnail jumps to that page and closes the overview', async () => {
      const target = await js(`
        const items = [...document.querySelectorAll('.pageview__item')];
        if (items.length < 3) return null;
        const idx = 2;
        items[idx].click();
        return idx + 1;
      `);
      if (target === null) {
        return;
      }
      await wait(900);
      const state = await js(`
        return {
          hidden: document.getElementById('readerPageView').hidden,
          page: window.Reader.page ? window.Reader.page() : null,
          input: document.getElementById('readerPage').value
        };
      `);
      assert.equal(state.hidden, true, 'overview closes after picking a page');
      assert.equal(Number(state.input), target, 'reader moved to the chosen page');
    });

    await t.test('Escape closes the overview before leaving the reader', async () => {
      await js(`document.getElementById('readerTocBtn').click(); return true;`);
      await wait(600);
      assert.equal(await js(`return !document.getElementById('readerPageView').hidden;`), true);

      await js(`
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      `);
      await wait(400);

      const state = await js(`
        return {
          overviewHidden: document.getElementById('readerPageView').hidden,
          readerHidden: document.getElementById('reader').hidden
        };
      `);
      assert.equal(state.overviewHidden, true, 'Escape closes the overview');
      assert.equal(state.readerHidden, false, 'Escape does not also close the reader');
    });
  });
}
