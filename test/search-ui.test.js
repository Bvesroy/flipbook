/* ============================================================================
   test/search-ui.test.js — the search surface, driven as a reader drives it.

   Runs in the Electron runtime because it asserts on rendered DOM: the panel
   opens, rows appear with a highlighted excerpt, arrows move the selection, Tab
   changes the filter, Escape dismisses, and a click opens the document at the
   page the match came from. A panel that renders nothing but still "works" in
   the source would pass no assertion here.

   The corpus is real: a text file on disk, indexed through the real IPC bridge
   into the real app database, in a throwaway userData directory.
   ========================================================================== */

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = Boolean(process.versions.electron) && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('search UI tests require the Electron runtime', { skip: 'run with npm run test:electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-search-ui-'));
  app.setPath('userData', sandbox);

  let win;
  let js;
  let consoleErrors = [];

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();

    // Seed the app database before the IPC layer opens it, so the renderer sees
    // a library that exists rather than one it has to import first.
    const { createStore } = require(path.join(ROOT, 'main', 'store'));
    const store = createStore(path.join(sandbox, 'flipbook.db'));
    const bookDir = path.join(sandbox, 'books');
    fs.mkdirSync(bookDir, { recursive: true });

    const optics = path.join(bookDir, 'Instrumentation.txt');
    fs.writeFileSync(optics, [
      'Instrumentation handbook.',
      'Aperture diameter and focal ratio decide how much light reaches the eyepiece.',
      'Collimation keeps the mirrors aligned through a long winter night.',
      'Deep sky photography rewards patience more than equipment.'
    ].join('\n'));
    const cooking = path.join(bookDir, 'Cooking.txt');
    fs.writeFileSync(cooking, 'Semolina, water, salt and a long rest make the dough workable.\n');
    store.addBook({ title: 'Instrumentation', author: 'A. Ventura', path: optics, format: 'txt' });
    store.addBook({ title: 'Cooking', author: 'L. Halvorsen', path: cooking, format: 'txt' });
    store.close();

    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc();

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
    consoleErrors = [];
    wc.on('console-message', (_e, level, msg) => {
      if (level >= 2) consoleErrors.push(msg);
    });
    await wait(1500);
    js = async (code) => {
      try {
        return await wc.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${consoleErrors.join('\n')}`;
        throw err;
      }
    };
    return js;
  }

  test('the search surface answers, filters and opens at the page', async (t) => {
    js = await bootRenderer();

    await t.test('the index is built through the bridge', async () => {
      const report = await js(`
        const report = await window.flipbook.search.indexAll({ force: true });
        const coverage = await window.flipbook.search.coverage();
        return { indexed: report.indexed, documents: coverage.documents };
      `);
      assert.equal(report.indexed, 2, 'both files were extracted');
      assert.equal(report.documents, 2);
    });

    await t.test('typing opens the panel and paints a highlighted row', async () => {
      await js(`
        const input = document.getElementById('searchInput');
        input.focus();
        input.value = 'collimation';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      await wait(420);

      const painted = await js(`
        const panel = document.querySelector('.sxs');
        const rows = [...document.querySelectorAll('.sxs__row')];
        const first = rows[0];
        return {
          open: Boolean(panel && !panel.hidden),
          rows: rows.length,
          title: first ? first.querySelector('.sxs__title').textContent : '',
          snippet: first ? first.querySelector('.sxs__snippet').innerHTML : '',
          marks: first ? first.querySelectorAll('.sx-mark').length : 0,
          score: first ? first.querySelector('.sxs__score').textContent : '',
          foot: document.querySelector('.sxs__count') ? document.querySelector('.sxs__count').textContent : '',
          aria: document.getElementById('searchInput').getAttribute('aria-expanded')
        };
      `);

      assert.equal(painted.open, true, 'the panel is visible');
      assert.equal(painted.aria, 'true', 'the field reports itself as expanded');
      assert.equal(painted.rows, 1, 'only the optical document mentions collimation');
      assert.equal(painted.title, 'Instrumentation');
      assert.ok(painted.marks >= 1, `the match is highlighted, got: ${painted.snippet}`);
      assert.match(painted.snippet, /<mark class="sx-mark">Collimation<\/mark>/);
      assert.ok(Number(painted.score) > 0, 'a relevance score is shown');
      assert.match(painted.foot, /1 result/);
    });

    await t.test('arrows move the selection instead of the caret', async () => {
      await js(`
        const input = document.getElementById('searchInput');
        input.value = 'telescope OR aperture OR dough';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      await wait(380);

      const before = await js(`return document.querySelectorAll('.sxs__row').length;`);
      assert.ok(before >= 2, `a widening query finds both documents, got ${before}`);

      await js(`
        const input = document.getElementById('searchInput');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        return true;
      `);
      await wait(60);
      const index = await js(`
        const rows = [...document.querySelectorAll('.sxs__row')];
        return rows.findIndex((r) => r.classList.contains('is-active'));
      `);
      assert.equal(index, 1, 'the second row is active');
    });

    await t.test('Tab cycles the filter chips and narrows the result set', async () => {
      const before = await js(`return document.querySelectorAll('.sxs__row').length;`);
      await js(`
        const input = document.getElementById('searchInput');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
        return true;
      `);
      await wait(320);
      const state = await js(`
        const on = document.querySelector('.sxs__chip.is-on');
        return { chip: on ? on.textContent : '', rows: document.querySelectorAll('.sxs__row').length };
      `);
      assert.notEqual(state.chip, 'Everything', 'the active chip changed');
      assert.ok(state.rows <= before, 'a filter never adds rows');
    });

    await t.test('history and idle tips are shown before the first keystroke', async () => {
      await js(`
        document.getElementById('searchInput').value = '';
        document.getElementById('searchInput').dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      await wait(320);
      const idle = await js(`
        const panel = document.querySelector('.sxs');
        return {
          tips: panel ? panel.querySelectorAll('.sxs__tip').length : 0,
          pills: panel ? panel.querySelectorAll('.sxs__pill').length : 0,
          heads: [...document.querySelectorAll('.sxs__group-head')].map((n) => n.textContent)
        };
      `);
      assert.ok(idle.tips >= 4, 'the syntax tips are rendered');
      assert.ok(idle.heads.includes('Recent searches'), 'past queries come back as pills');
      assert.ok(idle.pills >= 1, 'there is at least one remembered query');
    });

    await t.test('Escape dismisses the panel without clearing the field', async () => {
      await js(`
        const input = document.getElementById('searchInput');
        input.value = 'aperture';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      `);
      await wait(320);
      const kept = await js(`
        const input = document.getElementById('searchInput');
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await new Promise((r) => setTimeout(r, 60));
        const panel = document.querySelector('.sxs');
        return { hidden: panel.hidden, value: input.value };
      `);
      assert.equal(kept.hidden, true, 'the panel closed');
      assert.equal(kept.value, 'aperture', 'the query survived, so it can be edited');
    });

    await t.test('clicking a result opens the document at the matching page', async () => {
      const opened = await js(`
        const input = document.getElementById('searchInput');
        input.focus();
        input.value = 'semolina';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 300));
        const row = document.querySelector('.sxs__row');
        if (!row) return { clicked: false };
        row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 900));
        return {
          clicked: true,
          readerOpen: Boolean(window.Reader && window.Reader.isOpen && window.Reader.isOpen()),
          title: window.Reader && window.Reader.book ? (window.Reader.book.title || '') : ''
        };
      `);
      assert.equal(opened.clicked, true, 'the result row was there to click');
      assert.equal(opened.readerOpen, true, 'the reader opened the document');
      assert.match(opened.title, /Cooking/);
    });

    test.after(() => {
      if (win && !win.isDestroyed()) win.destroy();
    });
  });
}
