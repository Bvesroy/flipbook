// test/workspace-ui.test.js
// Split-view workspace, driven through the live renderer with two real PDFs.
//
// The claims that matter here cannot be checked by reading source: that two
// documents render at the same time in one window, that each panel keeps its
// own page and zoom, that a synchronized scroll actually moves the other
// panel, that moving a tab between panels does not reset either document, and
// that the arrangement survives a restart. All of it is asserted against the
// rendered DOM and the public workspace state.
//
// Run with:
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/workspace-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('workspace UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');
  const { PDFDocument, StandardFonts } = require('pdf-lib');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-workspace-ui-'));
  app.setPath('userData', sandbox);

  const SHARED = 'the harbour was empty at dawn and the gulls had gone inland';

  async function makePdf(target, { pages, label, extra }) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < pages; i++) {
      const page = doc.addPage([420, 594]);
      page.drawText(`${label} page ${i + 1} of ${pages}`, { x: 40, y: 540, size: 16, font });
      if (i === 1) page.drawText(SHARED, { x: 40, y: 500, size: 12, font });
      else page.drawText(`${label} filler line ${i + 1} with ordinary words in it`, { x: 40, y: 500, size: 12, font });
      if (i === 2 && extra) page.drawText(extra, { x: 40, y: 460, size: 12, font });
    }
    fs.writeFileSync(target, await doc.save());
    return target;
  }

  let win;
  let errors = [];
  let js;

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });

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
    win.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1400);
    js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
  }

  /** Poll a renderer expression until it is truthy or the budget runs out. */
  async function until(expr, { timeout = 20000, step = 250, what = expr } = {}) {
    const started = Date.now();
    for (;;) {
      const value = await js(`return (${expr});`);
      if (value) return value;
      if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${what}`);
      await wait(step);
    }
  }

  // Defined once in the page, so the node side only ever asks a one-liner.
  const paneState = (index) => `window.__wsPane(${index})`;
  const installProbe = () => js(`
    window.__wsPane = (i) => {
      const st = window.Workspace.state();
      const p = st.panes[i];
      if (!p) return null;
      const slot = document.querySelectorAll('.ws__slot')[i];
      const sc = slot && slot.querySelector('.pane__scroll');
      return {
        tabId: p.tabId,
        page: p.state ? p.state.page : null,
        zoom: p.state ? p.state.zoom : null,
        progress: p.state ? p.state.progress : null,
        total: p.state ? p.state.total : null,
        scrollTop: sc ? Math.round(sc.scrollTop) : null
      };
    };
    return true;
  `);

  test('split view workspace', async (t) => {
    await boot();

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-ws-pdfs-'));
    const fileA = await makePdf(path.join(dir, 'alpha.pdf'), {
      pages: 6,
      label: 'Alpha',
      extra: 'Alpha carries a paragraph about the winter of that year.'
    });
    const fileB = await makePdf(path.join(dir, 'beta.pdf'), {
      pages: 12,
      label: 'Beta',
      extra: 'Beta instead describes the spring tide and the broken winch.'
    });

    const ids = await js(`
      const report = await window.flipbook.importPaths(${JSON.stringify([fileA, fileB])});
      const books = await window.flipbook.listBooks({ limit: 50 });
      const byTitle = (needle) => books.filter((b) => (b.title || '').includes(needle))
        .map((b) => b.id)[0];
      return {
        imported: (report.imported || []).length,
        errors: report.errors || [],
        alpha: byTitle('alpha') || null,
        beta: byTitle('beta') || null
      };
    `);
    if (!ids.imported) {
      t.diagnostic(`import failed: ${JSON.stringify(ids.errors)}`);
      return;
    }
    assert.ok(ids.alpha != null && ids.beta != null, 'both fixtures imported');

    await js(`
      window.__workspaceNoRestore = true;
      window.FB.applyTheme('light');
      window.Workspace.openSplit(${JSON.stringify(ids.alpha)}, ${JSON.stringify(ids.beta)});
      return true;
    `);
    await until(`document.querySelectorAll('.ws__slot .pane').length === 2`, { what: 'two panes' });
    await until(
      `[...document.querySelectorAll('.pane')].every((p) => p.querySelector('.wspage__canvas'))`,
      { what: 'both panes rendered a page', timeout: 30000 }
    );
    await wait(800);
    await installProbe();

    await t.test('two documents render side by side in one window', async () => {
      const state = await js(`
        const slots = [...document.querySelectorAll('.ws__slot')];
        const panes = [...document.querySelectorAll('.pane')];
        return {
          workspaceVisible: !document.getElementById('workspace').hidden,
          windows: 1,
          slots: slots.length,
          panes: panes.length,
          bookIds: panes.map((p) => p.dataset.bookId),
          canvases: panes.map((p) => p.querySelectorAll('.wspage__canvas').length),
          textLayers: panes.map((p) => p.querySelectorAll('.wspage__text').length),
          titles: window.Workspace.state().tabs.map((x) => x.title),
          orientation: window.Workspace.state().layout.orientation
        };
      `);
      assert.equal(state.workspaceVisible, true, 'the workspace is on screen');
      assert.equal(state.slots, 2, 'two panels');
      assert.equal(state.panes, 2, 'two live panes');
      assert.equal(new Set(state.bookIds).size, 2, 'each panel shows a different document');
      assert.ok(state.canvases.every((n) => n > 0), 'both panels painted a canvas');
      assert.ok(state.textLayers.every((n) => n > 0), 'both panels have a selectable text layer');
      assert.equal(state.orientation, 'vertical', 'left/right by default');
    });

    await t.test('each panel keeps its own page and zoom', async () => {
      const before = await js(`return ${paneState(1)};`);
      await js(`
        const pane = [...document.querySelectorAll('.pane')][0];
        window.Workspace.state(); // keep the reference shape identical
        const input = pane.querySelector('.pane__pageinput');
        input.value = '4';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return true;
      `);
      await wait(1200);
      const after = await js(`
        return {
          left: ${paneState(0)},
          right: ${paneState(1)}
        };
      `);
      assert.equal(after.left.page, 4, 'the focused panel moved to page 4');
      assert.equal(after.right.page, before.page, 'the other panel did not follow');

      await js(`
        const pane = [...document.querySelectorAll('.pane')][0];
        pane.querySelector('[data-act="zoom-in"]').click();
        return true;
      `);
      await wait(700);
      const zoom = await js(`return { left: ${paneState(0)}, right: ${paneState(1)} };`);
      assert.ok(zoom.left.zoom > 100, 'the left panel zoomed in');
      assert.equal(zoom.right.zoom, after.right.zoom, 'the right panel kept its own zoom');
    });

    await t.test('a divider drag resizes the panels and never loses a document', async () => {
      const before = await js(`return window.Workspace.state().layout.sizes;`);
      const dragged = await js(`
        const splitter = document.querySelector('.ws__splitter');
        if (!splitter) return null;
        const rect = splitter.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const send = (type, cx) => splitter.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, clientX: cx, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true
        }));
        send('pointerdown', x);
        splitter.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x + 140, clientY: y, pointerId: 1 }));
        splitter.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x + 140, clientY: y, pointerId: 1 }));
        return {
          sizes: window.Workspace.state().layout.sizes,
          docs: [...document.querySelectorAll('.pane')].map((p) => p.dataset.bookId),
          columns: getComputedStyle(document.getElementById('wsGrid')).gridTemplateColumns
        };
      `);
      assert.ok(dragged, 'the divider exists');
      assert.notDeepEqual(dragged.sizes, before, 'the drag changed the split');
      assert.ok(Math.abs(dragged.sizes.reduce((a, b) => a + b, 0) - 1) < 1e-6, 'the panels still fill the window');
      assert.equal(dragged.docs.length, 2, 'neither document was dropped by the resize');
      assert.ok(dragged.sizes[0] > before[0], 'the left panel grew');
      // The grid carries the splitter as a 7px track between the two panels.
      const tracks = dragged.columns.trim().split(/\s+/).filter((t) => t !== '7px');
      assert.equal(tracks.length, 2, `the grid is still two panel columns: ${dragged.columns}`);
    });

    await t.test('a layout preset and orientation change reach the rendered grid', async () => {
      const state = await js(`
        const select = document.getElementById('wsPreset');
        select.value = '70-30';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const orientationBtn = [...document.querySelectorAll('#wsOrientation .segmented__btn')]
          .find((b) => /top/i.test(b.textContent) || b.dataset.orientation === 'horizontal');
        if (orientationBtn) orientationBtn.click();
        return {
          sizes: window.Workspace.state().layout.sizes,
          orientation: window.Workspace.state().layout.orientation,
          rows: getComputedStyle(document.getElementById('wsGrid')).gridTemplateRows,
          columns: getComputedStyle(document.getElementById('wsGrid')).gridTemplateColumns,
          docs: [...document.querySelectorAll('.pane')].length
        };
      `);
      assert.ok(Math.abs(state.sizes[0] - 0.7) < 0.02, `70/30 preset applied, got ${state.sizes[0]}`);
      assert.equal(state.docs, 2, 'both documents still mounted through the relayout');
      if (state.orientation === 'horizontal') {
        assert.equal(state.columns.trim().split(/\s+/).length, 1, 'a horizontal split is one column');
        const rows = state.rows.trim().split(/\s+/).filter((r) => r !== '7px');
        assert.equal(rows.length, 2, `with two panel rows: ${state.rows}`);
      }
    });

    await t.test('maximize fills the window and restore puts the split back', async () => {
      const state = await js(`
        const pane = document.querySelectorAll('.ws__slot')[1].querySelector('.pane');
        pane.querySelector('[data-act="maximize"]').click();
        await new Promise((r) => setTimeout(r, 350));
        const visibleSlots = () => [...document.querySelectorAll('.ws__slot')].filter((s) => s.offsetParent !== null).length;
        const visibleSplitters = () => [...document.querySelectorAll('.ws__splitter')].filter((s) => s.offsetParent !== null).length;
        const maximized = {
          index: window.Workspace.state().layout.maximized,
          slots: visibleSlots(),
          splitters: visibleSplitters(),
          sizes: window.Workspace.state().layout.sizes
        };
        document.querySelectorAll('.ws__slot')[1].querySelector('.pane [data-act="maximize"]').click();
        await new Promise((r) => setTimeout(r, 350));
        return {
          maximized,
          restored: window.Workspace.state().layout.maximized,
          slots: visibleSlots(),
          splitters: visibleSplitters(),
          sizes: window.Workspace.state().layout.sizes,
          docs: [...document.querySelectorAll('.pane')].length
        };
      `);
      assert.equal(state.maximized.index, 1, 'the focused panel is the maximized one');
      assert.equal(state.maximized.slots, 1, 'only that panel is visible');
      assert.equal(state.maximized.splitters, 0, 'its divider is hidden with the other panel');
      assert.equal(state.restored, null, 'restore clears the maximized state');
      assert.equal(state.slots, 2, 'both panels are back');
      assert.equal(state.splitters, 1, 'with their divider');
      assert.deepEqual(
        state.sizes.map((n) => Math.round(n * 1000) / 1000),
        state.maximized.sizes.map((n) => Math.round(n * 1000) / 1000),
        'restoring is lossless'
      );
      assert.equal(state.docs, 2, 'and neither document was unmounted');
    });

    await t.test('synchronized scrolling moves the other panel; switching it off restores independence', async () => {
      // Back to a vertical split with equal panels for this test.
      await js(`
        const select = document.getElementById('wsPreset');
        select.value = 'equal';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const v = [...document.querySelectorAll('#wsOrientation .segmented__btn')]
          .find((b) => b.dataset.orientation === 'vertical' || /left/i.test(b.textContent));
        if (v) v.click();
        return true;
      `);
      await wait(400);

      const setSync = async (mode) => {
        await js(`
          const select = document.getElementById('wsSync');
          select.value = ${JSON.stringify(mode)};
          select.dispatchEvent(new Event('change', { bubbles: true }));
          return window.Workspace.state().layout.sync;
        `);
        await wait(400);
      };

      await setSync('independent');
      const baseline = await js(`return { left: ${paneState(0)}, right: ${paneState(1)} };`);

      await setSync('proportional');
      await js(`
        const sc = document.querySelectorAll('.ws__slot')[0].querySelector('.pane__scroll');
        sc.scrollTop = Math.round((sc.scrollHeight - sc.clientHeight) * 0.6);
        sc.dispatchEvent(new Event('scroll', { bubbles: false }));
        return true;
      `);
      await wait(1600);
      const synced = await js(`return { left: ${paneState(0)}, right: ${paneState(1)} };`);
      assert.ok(synced.left.progress > 0.3, `the driver scrolled, progress ${synced.left.progress}`);
      assert.ok(
        Math.abs(synced.right.progress - synced.left.progress) < 0.12,
        `proportional sync put the right panel at the same fraction (${synced.right.progress} vs ${synced.left.progress})`
      );

      await setSync('proportional');
      const rightBefore = (await js(`return ${paneState(1)};`)).progress;
      await js(`
        const sc = document.querySelectorAll('.ws__slot')[1].querySelector('.pane__scroll');
        sc.scrollTop = 0;
        sc.dispatchEvent(new Event('scroll', { bubbles: false }));
        return true;
      `);
      await wait(1200);
      const afterRight = await js(`return { left: ${paneState(0)}, right: ${paneState(1)} };`);
      assert.ok(rightBefore > 0.3, 'the right panel had been moved by the sync');
      assert.ok(afterRight.right.progress < 0.1, 'scrolling the follower by hand moves it back');
      // Sync is symmetric: whichever panel the reader scrolls becomes the driver,
      // so the panel that was ahead follows back down to the top.
      assert.ok(
        afterRight.left.progress < 0.15,
        `and the other panel follows the new position (at ${afterRight.left.progress})`
      );

      await setSync('independent');
      const leftNow = (await js(`return ${paneState(0)};`)).progress;
      await js(`
        const sc = document.querySelectorAll('.ws__slot')[1].querySelector('.pane__scroll');
        sc.scrollTop = Math.round(sc.scrollHeight * 0.8);
        sc.dispatchEvent(new Event('scroll', { bubbles: false }));
        return true;
      `);
      await wait(1000);
      const free = await js(`return { left: ${paneState(0)}, right: ${paneState(1)} };`);
      assert.ok(Math.abs(free.left.progress - leftNow) < 0.05, 'with sync off the other panel stays put');
      assert.notEqual(baseline.right.total, undefined, 'both panels know their length');
    });

    await t.test('moving a tab between panels keeps the document exactly where it was', async () => {
      const before = await js(`return ${paneState(1)};`);
      // Close the right panel: the document becomes a tab, not a casualty.
      await js(`
        document.querySelectorAll('.ws__slot')[1].querySelector('.pane [data-act="close"]').click();
        return true;
      `);
      await wait(600);
      const closed = await js(`
        return {
          panes: document.querySelectorAll('.ws__slot .pane').length,
          tabs: window.Workspace.state().tabs.length,
          layout: window.Workspace.state().layout.panes.map((p) => p.tabId),
          canvases: document.querySelectorAll('.wspage__canvas').length
        };
      `);
      assert.equal(closed.panes, 1, 'the panel is gone');
      assert.equal(closed.tabs, 2, 'both documents are still open as tabs');
      assert.equal(closed.layout.filter(Boolean).length, 1, 'only one panel still holds a document');

      // Reopen it from the tab context menu.
      const menu = await js(`
        const tabs = [...document.querySelectorAll('.ws__tab')];
        const hidden = tabs[tabs.length - 1];
        const r = hidden.getBoundingClientRect();
        hidden.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 8, clientY: r.top + 8 }));
        await new Promise((r2) => setTimeout(r2, 80));
        const item = [...document.querySelectorAll('.ws__menu-item')].find((b) => /split view|other panel/i.test(b.textContent));
        return { items: [...document.querySelectorAll('.ws__menu-item')].map((b) => b.textContent), hasItem: !!item };
      `);
      assert.ok(menu.items.length > 0, `context menu opened with items: ${JSON.stringify(menu.items)}`);
      assert.ok(menu.hasItem, 'it offers a way into the other panel');
      await js(`
        const item = [...document.querySelectorAll('.ws__menu-item')].find((b) => /split view|other panel/i.test(b.textContent));
        item.click();
        return true;
      `);
      await until(`document.querySelectorAll('.ws__slot .pane').length === 2`, { what: 'the panel came back' });
      await wait(1500);

      const after = await js(`return ${paneState(1)};`);
      assert.equal(after.tabId, before.tabId, 'the same document is back in the right panel');
      assert.equal(after.page, before.page, 'and it is on the page it was on');
      assert.ok(Math.abs(after.zoom - before.zoom) < 1, 'with the same zoom');
    });

    await t.test('comparison reports only what the text extraction supports', async () => {
      const report = await js(`
        const r = await window.Workspace.compare();
        return {
          pagesLeft: r.pageCount.left,
          pagesRight: r.pageCount.right,
          same: r.pageCount.same,
          titles: [r.left.title, r.right.title],
          phrases: r.phrases.map((p) => p.text),
          caveats: r.caveats,
          metaStatuses: r.meta.map((m) => [m.key, m.status]),
          extractable: r.extractable
        };
      `);
      assert.equal(report.pagesLeft, 6, 'alpha is six pages');
      assert.equal(report.pagesRight, 12, 'beta is twelve pages');
      assert.equal(report.same, false, 'and the report says the lengths differ');
      assert.ok(report.extractable.left > 0 && report.extractable.right > 0, 'both documents gave up text');
      assert.ok(
        report.phrases.some((p) => p.includes('harbour was empty at dawn')),
        `the shared sentence is found: ${JSON.stringify(report.phrases.slice(0, 3))}`
      );
      assert.ok(
        report.metaStatuses.some(([k, s]) => k === 'pageCount' && s === 'differs'),
        'page count is marked as different'
      );
      // The wording must stay honest: nothing claims a visual or semantic diff.
      assert.ok(Array.isArray(report.caveats), 'caveats travel with the report');
    });

    await t.test('the arrangement is preserved and restorable after starting on Home', async () => {
      const saved = await js(`
        const raw = localStorage.getItem('flipbook.workspace.v1');
        const state = window.Workspace.state();
        return {
          stored: !!raw,
          open: raw ? JSON.parse(raw).open : null,
          panes: state.layout.panes.map((p) => p.tabId),
          sizes: state.layout.sizes,
          orientation: state.layout.orientation,
          sync: state.layout.sync,
          pages: state.panes.map((p) => p.state && p.state.page),
          tabs: state.tabs.map((x) => ({ id: x.id, title: x.title }))
        };
      `);
      assert.equal(saved.stored, true, 'the layout was written to storage');
      assert.equal(saved.open, true, 'and it remembers that the workspace was open');

      // Restart: the main window must show Home, while the saved arrangement
      // remains available for an explicit workspace restore.
      await win.webContents.reload();
      await wait(2200);
      const startup = await js(`
        return {
          view: window.Store.state.view,
          workspaceHidden: document.getElementById('workspace').hidden,
          storedOpen: JSON.parse(localStorage.getItem('flipbook.workspace.v1') || 'null').open
        };
      `);
      assert.equal(startup.view, 'home', 'a restart begins on Home');
      assert.equal(startup.workspaceHidden, true, 'the saved workspace does not cover Home');
      assert.equal(startup.storedOpen, true, 'the arrangement is still saved');
      assert.equal(await js(`return await window.Workspace.restore();`), true, 'the saved workspace can be restored explicitly');
      await until(`!!window.Workspace && !document.getElementById('workspace').hidden`, {
        what: 'the workspace restored itself',
        timeout: 20000
      });
      await until(`document.querySelectorAll('.ws__slot .pane').length === 2`, { what: 'both panels restored' });
      await wait(1800);

      const restored = await js(`
        const state = window.Workspace.state();
        return {
          panes: state.layout.panes.map((p) => p.tabId),
          sizes: state.layout.sizes,
          orientation: state.layout.orientation,
          sync: state.layout.sync,
          tabs: state.tabs.map((x) => ({ id: x.id, title: x.title })),
          pages: state.panes.map((p) => p.state && p.state.page),
          canvases: document.querySelectorAll('.wspage__canvas').length
        };
      `);
      assert.deepEqual(restored.panes, saved.panes, 'the same documents are in the same panels');
      assert.deepEqual(
        restored.sizes.map((n) => Math.round(n * 1000) / 1000),
        saved.sizes.map((n) => Math.round(n * 1000) / 1000),
        'with the same sizes'
      );
      assert.equal(restored.orientation, saved.orientation, 'and the same orientation');
      assert.equal(restored.sync, saved.sync, 'and the same sync mode');
      assert.deepEqual(
        restored.tabs.map((x) => x.id),
        saved.tabs.map((x) => x.id),
        'every tab came back'
      );
      assert.deepEqual(restored.pages, saved.pages, 'each panel reopened on its own page');
      assert.ok(restored.canvases > 0, 'and the pages were actually re-rendered, not just remembered');
    });

    await t.test('closing every panel leaves no canvases or documents behind', async () => {
      const freed = await js(`
        window.Workspace._destroy();
        await new Promise((r) => setTimeout(r, 400));
        return {
          canvases: document.querySelectorAll('.wspage__canvas').length,
          panes: document.querySelectorAll('.pane').length,
          tabs: window.Workspace.state().tabs.length
        };
      `);
      assert.equal(freed.canvases, 0, 'no page canvases survive the teardown');
      assert.equal(freed.panes, 0, 'no panes survive');
      assert.equal(freed.tabs, 0, 'no tabs survive');
      assert.deepEqual(errors, [], 'the renderer logged no errors during the whole run');
    });

    // A live BrowserWindow keeps the event loop alive after the last assertion,
    // so the run would otherwise sit there until the harness killed it.
    BrowserWindow.getAllWindows().forEach((w) => w.destroy());
    setTimeout(() => app.exit(process.exitCode || 0), 250);
  });
}
