// test/reader-context-menu.test.js
// Behavioural coverage for the Reader Page Right-Click Context Menu:
// - Right-clicking on a reader page opens the menu with Annotations and all
//   four reading view modes (single, double, book, scroll).
// - Viewport edge clamping keeps the menu inside the window bounds.
// - Switching view modes via the menu updates the active pane and preserves
//   St.PageFlip page turning when returning to book mode.
//
// Run with: ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test test/reader-context-menu.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('reader context menu UI tests require the Electron runtime', { skip: 'run with Electron' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-reader-menu-'));
  app.setPath('userData', sandbox);

  let win;

  async function bootRenderer() {
    if (!app.isReady()) await app.whenReady();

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
    return async (code) => {
      try {
        return await wc.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${rendererErrors.join('\n')}`;
        throw err;
      }
    };
  }

  test('reader page right-click context menu', async (t) => {
    const js = await bootRenderer();

    await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(600);

    let hasBooks = await js(`return Boolean(window.Store.state.books && window.Store.state.books.length);`);
    if (!hasBooks) {
      const fixturePdf = path.join(ROOT, 'benchmarks/thumbnails/.fixtures/standard.pdf');
      await js(`await window.flipbook.importPaths(${JSON.stringify([fixturePdf])}); await window.Library.refresh(); return true;`);
      await wait(900);
      hasBooks = await js(`return Boolean(window.Store.state.books && window.Store.state.books.length);`);
    }
    assert.ok(hasBooks, 'library has at least one book to open in reader');

    const opened = await js(`
      const books = window.Store.state.books;
      await window.Library.openBook(books[0]);
      return true;
    `);
    assert.ok(opened, 'book opens in reader');
    await wait(1200);

    // Ensure we start in book mode on page 1
    await js(`await window.Reader.setViewMode('book'); return true;`);
    await wait(500);

    await t.test('right-clicking reader page opens context menu with annotations and all 4 view modes', async () => {
      const menuInfo = await js(`
        const stage = document.getElementById('readerStage');
        const target = stage.querySelector('[data-page]') || stage.querySelector('.stf__block') || stage;
        const rect = target.getBoundingClientRect();
        const x = Math.round(rect.left + Math.min(120, rect.width / 2));
        const y = Math.round(rect.top + Math.min(120, rect.height / 2));
        target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: x,
          clientY: y
        }));
        const menu = document.querySelector('.reader-page-menu');
        if (!menu) return null;
        const items = [...menu.querySelectorAll('.reader-page-menu__item')].map((el) => ({
          action: el.dataset.action,
          viewMode: el.dataset.viewMode || null,
          label: el.querySelector('.reader-page-menu__label')?.textContent || '',
          active: el.classList.contains('is-active'),
          checked: el.getAttribute('aria-checked')
        }));
        return { open: window.FlipbookPageContextMenu.isOpen(), items };
      `);

      assert.ok(menuInfo && menuInfo.open, 'context menu opens on right-click');
      const actions = menuInfo.items.map((i) => i.action);
      assert.ok(actions.includes('annotations'), 'includes Annotations item');
      assert.ok(actions.includes('add-note'), 'includes Add Note item');
      assert.ok(actions.includes('highlight'), 'includes Highlight item');
      assert.ok(actions.includes('view:single'), 'includes Single Page View');
      assert.ok(actions.includes('view:double'), 'includes Double Page View');
      assert.ok(actions.includes('view:book'), 'includes Page / Book Flip View');
      assert.ok(actions.includes('view:scroll'), 'includes Single Continuous Space Mode');

      const bookItem = menuInfo.items.find((i) => i.viewMode === 'book');
      assert.strictEqual(bookItem.active, true, 'current mode (book) is marked active');
      assert.strictEqual(bookItem.checked, 'true', 'current mode has aria-checked="true"');
    });

    await t.test('Escape dismisses the context menu', async () => {
      const openAfterEsc = await js(`
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return window.FlipbookPageContextMenu.isOpen();
      `);
      assert.strictEqual(openAfterEsc, false, 'menu closes on Escape');
    });

    await t.test('menu clamps within viewport bounds near bottom-right corner', async () => {
      const bounds = await js(`
        const stage = document.getElementById('readerStage');
        const target = stage.querySelector('[data-page]') || stage.querySelector('.stf__block') || stage;
        target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: window.innerWidth - 4,
          clientY: window.innerHeight - 4
        }));
        const menu = document.querySelector('.reader-page-menu');
        const r = menu.getBoundingClientRect();
        window.FlipbookPageContextMenu.hide();
        return {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          vw: window.innerWidth,
          vh: window.innerHeight
        };
      `);
      assert.ok(bounds.left >= 0 && bounds.right <= bounds.vw, `menu stays within horizontal viewport (${bounds.right} <= ${bounds.vw})`);
      assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.vh, `menu stays within vertical viewport (${bounds.bottom} <= ${bounds.vh})`);
    });

    await t.test('annotations item toggles annotation mode', async () => {
      const result = await js(`
        const stage = document.getElementById('readerStage');
        const target = stage.querySelector('[data-page]') || stage.querySelector('.stf__block') || stage;
        target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 300 }));
        const item = document.querySelector('.reader-page-menu [data-action="annotations"]');
        item.click();
        const afterOpen = document.getElementById('reader').classList.contains('annotate')
          || document.getElementById('readerAnnotateBtn')?.classList.contains('is-active')
          || !document.getElementById('anToolbar')?.hidden;
        // Toggle back off
        target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 300, clientY: 300 }));
        const item2 = document.querySelector('.reader-page-menu [data-action="annotations"]');
        item2.click();
        return { afterOpen };
      `);
      assert.strictEqual(result.afterOpen, true, 'clicking Annotations activates annotation mode');
    });

    await t.test('switching single, double, scroll, and book modes via menu preserves St.PageFlip turning', async () => {
      for (const mode of ['single', 'double', 'scroll', 'book']) {
        const activeMode = await js(`
          const stage = document.getElementById('readerStage');
          const target = stage.querySelector('[data-page]') || stage.querySelector('.stf__block') || stage;
          target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 320, clientY: 320 }));
          const btn = document.querySelector('.reader-page-menu [data-view-mode="${mode}"]');
          if (!btn) throw new Error('Missing view mode item: ${mode}');
          btn.click();
          return window.Reader.activePaneInfo()?.viewMode;
        `);
        assert.strictEqual(activeMode, mode, `view mode switched to ${mode}`);
        await wait(350);
      }

      // Verify St.PageFlip DOM and page turning work in book mode
      const turnResult = await js(`
        const block = document.querySelector('#readerStage .stf__block');
        const beforePage = window.Reader.page();
        window.Reader.nextPage();
        return {
          hasBlock: Boolean(block && block.offsetWidth > 0 && block.offsetHeight > 0),
          beforePage
        };
      `);
      assert.ok(turnResult.hasBlock, 'St.PageFlip .stf__block is rendered with positive dimensions');
      await wait(700);

      const afterNext = await js(`
        const p = window.Reader.page();
        window.Reader.prevPage();
        return p;
      `);
      assert.ok(afterNext > turnResult.beforePage, `nextPage advanced page (${turnResult.beforePage} -> ${afterNext})`);
      await wait(700);
    });

    if (win && !win.isDestroyed()) win.destroy();
  });

  test.after(() => {
    if (win && !win.isDestroyed()) win.destroy();
    fs.rmSync(sandbox, { recursive: true, force: true });
    app.quit();
  });
}
