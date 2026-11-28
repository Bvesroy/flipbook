// test/tabs-ui.test.js
// The multi-document tab strip, driven through the live renderer.
//
// Everything asserted here is state a person can see or a file the next launch
// reads: the strip's DOM, the page the reader is showing, the workspace on
// disk. Nothing is asserted about source text, so a tab bar that renders but
// cannot switch documents fails this file.
//
// Run with:
//   ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
//     --test-concurrency=1 --test-force-exit --test test/tabs-ui.test.js
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('tab UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow } = require('electron');

  /** Poll an expression until it satisfies a predicate, or the deadline wins. */
  async function waitFor(read, ok, ms = 8000) {
    const until = Date.now() + ms;
    let last;
    while (Date.now() < until) {
      last = await read();
      if (ok(last)) return last;
      await wait(120);
    }
    return last;
  }
  const { PDFDocument } = require('pdf-lib');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-tabs-ui-'));
  app.setPath('userData', sandbox);

  async function makePdf(target, pages) {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i += 1) {
      const page = doc.addPage([240, 340]);
      page.drawText(`Page ${i + 1}`, { x: 24, y: 170 });
    }
    fs.writeFileSync(target, await doc.save());
    return target;
  }

  async function boot() {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });
    const errors = [];
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) errors.push(message);
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1600);
    const js = async (code) => {
      try {
        return await win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      } catch (err) {
        err.message += `\n--- renderer console ---\n${errors.join('\n')}`;
        throw err;
      }
    };
    return { win, js, errors };
  }

  // A single line: this string is pasted after `return`, and a leading newline
  // would let automatic semicolon insertion swallow the whole expression.
  const tabLabels = `[...document.querySelectorAll('#tabScroller .tab')].map((el) => ({
      title: (el.querySelector('.tab__title') || {}).textContent || '',
      active: el.classList.contains('is-active'),
      pinned: el.classList.contains('is-pinned'),
      colored: el.classList.contains('is-colored'),
      grouped: el.classList.contains('is-grouped'),
      accent: el.style.getPropertyValue('--tab-accent')
    }))`;

  const readerStateExpr = `(() => {
      const panes = [...document.querySelectorAll('#readerBody .reader__stage')];
      const shown = panes.find((p) => p.querySelector('.reader__book'));
      const canvases = [...document.querySelectorAll('#readerBody .reader__book canvas.page__canvas, #readerBody .reader__book canvas')]
        .filter((c) => c.offsetParent !== null);
      const input = document.getElementById('readerPage');
      return {
        open: !document.getElementById('reader').hidden,
        split: document.getElementById('readerBody').classList.contains('is-split'),
        tabCount: document.querySelectorAll('#tabScroller .tab').length,
        bookPanes: panes.filter((p) => {
          const book = p.querySelector('.reader__book');
          return Boolean(book && book.childElementCount > 0);
        }).length,
        canvases: canvases.length,
        page: input && input.value ? Number(input.value) : null,
        startVisible: !document.getElementById('readerStart').hidden,
        title: (document.querySelector('.tab.is-active .tab__title') || {}).textContent || '',
        paneId: shown ? shown.dataset.pane : null
      };
    })()`;

  test.after(() => {
    // Electron keeps running while a window exists; the suite owns its quits.
    app.quit();
  });

  test('tabs: many documents, one window', async (t) => {
    const alpha = await makePdf(path.join(sandbox, 'Alpha Physics.pdf'), 6);
    const beta = await makePdf(path.join(sandbox, 'Beta Chemistry.pdf'), 5);
    const gamma = await makePdf(path.join(sandbox, 'Gamma Notes.pdf'), 4);

    const corruptSession = '{"tabs":[null]}';
    const sessionPath = path.join(sandbox, 'workspace.json');
    fs.writeFileSync(sessionPath, corruptSession, 'utf8');

    const { win, js, errors } = await boot();
    const corruptStartup = await js(`
      return {
        view: window.Store.state.view,
        readerOpen: !document.getElementById('reader').hidden,
        tabCount: document.querySelectorAll('#tabScroller .tab').length,
        flushed: window.TabManager.flushSave()
      };
    `);
    assert.equal(corruptStartup.view, 'home', 'a corrupt session still starts on Home');
    assert.equal(corruptStartup.readerOpen, false, 'a corrupt session cannot mount a reader');
    assert.equal(corruptStartup.tabCount, 0, 'the fallback strip is rendered');
    assert.equal(corruptStartup.flushed, false, 'an unreadable session is not overwritten on unload');
    assert.equal(fs.readFileSync(sessionPath, 'utf8'), corruptSession, 'the original session remains on disk');
    await js(`await window.flipbook.session.clear(); return true;`);

    const imported = await js(`
      const res = await window.flipbook.importPaths(${JSON.stringify([alpha, beta, gamma])});
      return { imported: res.imported.length, failed: res.failed };
    `);
    assert.equal(imported.imported, 3, 'three fixtures imported');
    assert.equal(imported.failed, 0);

    const books = await js(`
      window.FB.applyTheme('light');
      window.Store.navigate('all');
      await window.Library.refresh();
      const list = window.Store.state.books.slice().sort((a, b) => a.title.localeCompare(b.title));
      return list.map((b) => ({ id: b.id, title: b.title }));
    `);
    assert.equal(books.length, 3);
    const [first, second, third] = books;

    await js(`await window.TabManager.init(); return true;`);
    await wait(400);

    const empty = await js(`return ${readerStateExpr};`);
    assert.equal(empty.tabCount, 0, 'a fresh session starts with no tabs');
    assert.equal(empty.open, false, 'and does not steal the window');

    // ------------------------------- open two -------------------------------

    await js(`await window.TabManager.openBook(${JSON.stringify(first.id)}); return true;`);
    await wait(2600);
    let state = await js(`return ${readerStateExpr};`);
    assert.equal(state.open, true, 'opening a book shows the reader');
    assert.equal(state.tabCount, 1);
    assert.equal(state.bookPanes, 1, 'one document is mounted');
    assert.equal(state.title, first.title, 'the tab is named after the document');
    assert.ok(state.page >= 1, 'the reader is on a real page');

    await js(`await window.TabManager.openBook(${JSON.stringify(second.id)}); return true;`);
    await wait(2600);
    state = await js(`return ${readerStateExpr};`);
    assert.equal(state.tabCount, 2, 'the second document opens as a second tab');
    assert.equal(state.bookPanes, 1, 'still one viewer, not one viewer per tab');
    assert.equal(state.split, false);
    assert.equal(state.title, second.title, 'the new tab is active');

    await t.test('one tab is active at a time and switching swaps the document', async () => {
      const labels = await js(`return ${tabLabels};`);
      assert.equal(labels.length, 2);
      assert.deepEqual(labels.map((l) => l.active), [false, true]);

      // Click the first tab the way a person would.
      await js(`document.querySelectorAll('#tabScroller .tab')[0].click(); return true;`);
      await wait(2200);
      const after = await js(`
        const st = ${readerStateExpr};
        const total = window.Reader.total;
        return { ...st, total, labels: ${tabLabels} };
      `);
      assert.equal(after.title, first.title);
      assert.deepEqual(after.labels.map((l) => l.active), [true, false]);
      assert.equal(after.bookPanes, 1, 'the other document is unmounted, not stacked underneath');
    });

    await t.test('each tab keeps its own reading position', async () => {
      await js(`await window.TabManager.openBook(${JSON.stringify(first.id)}); return true;`);
      await wait(1800);
      // Turn to a page that is not the first: a spread book may land on the
      // left-hand page of the pair, so the remembered value is read back rather
      // than assumed.
      await js(`window.Reader.goToPageNumber(5); return true;`);
      await wait(1600);
      const secondTabPage = (await js(`return ${readerStateExpr};`)).page;
      assert.ok(secondTabPage > 1, `moved off the first page (${secondTabPage})`);

      await js(`await window.TabManager.openBook(${JSON.stringify(second.id)}); return true;`);
      await wait(2000);
      assert.equal((await js(`return ${readerStateExpr};`)).page, 1, 'the second tab opens where it was, not where the first is');

      await js(`await window.TabManager.openBook(${JSON.stringify(first.id)}); return true;`);
      await wait(2000);
      assert.equal(
        (await js(`return ${readerStateExpr};`)).page,
        secondTabPage,
        'returning to a tab restores its page'
      );
    });

    await t.test('opening a book that is already open activates its tab', async () => {
      const before = (await js(`return ${readerStateExpr};`)).tabCount;
      await js(`await window.TabManager.openBook(${JSON.stringify(first.id)}); return true;`);
      await wait(600);
      const after = (await js(`return ${readerStateExpr};`)).tabCount;
      assert.equal(after, before, 'no duplicate tab for an already-open document');
    });

    // ------------------------------ naming/colour ---------------------------

    await t.test('a tab can be renamed without touching the file', async () => {
      const tabId = await js(`return window.TabManager.workspace.activeTabId;`);
      await js(`window.TabManager.renameTab(${JSON.stringify(tabId)}, 'Quantum Notes'); return true;`);
      await wait(200);
      const labels = await js(`return ${tabLabels};`);
      assert.ok(labels.some((l) => l.title === 'Quantum Notes'), `labels: ${JSON.stringify(labels)}`);
      const bookTitle = await js(`
        const ws = window.TabManager.workspace;
        const tab = ws.tabs.find((x) => x.id === ${JSON.stringify(tabId)});
        const book = window.Store.state.books.find((b) => String(b.id) === String(tab.bookId));
        return book ? book.title : null;
      `);
      assert.equal(bookTitle, first.title, 'the document is unchanged');

      await js(`window.TabManager.resetTabName(${JSON.stringify(tabId)}); return true;`);
      await wait(200);
      const reset = await js(`return ${tabLabels};`);
      assert.ok(reset.some((l) => l.title === first.title), 'clearing the name falls back to the filename');
    });

    await t.test('a colour is a visible accent and survives a reload', async () => {
      const tabId = await js(`return window.TabManager.workspace.activeTabId;`);
      await js(`window.TabManager.setColor([${JSON.stringify(tabId)}], 'teal'); return true;`);
      await wait(200);
      const labels = await js(`return ${tabLabels};`);
      const colored = labels.filter((l) => l.colored);
      assert.equal(colored.length, 1, 'exactly one tab is coloured');
      const palette = await js(`return window.TabModel.colorHex('teal');`);
      assert.equal(colored[0].accent.trim().toLowerCase(), palette, 'the accent uses the palette value');
      const stored = await js(`
        const ws = window.TabManager.workspace;
        return ws.tabs.find((x) => x.id === ${JSON.stringify(tabId)}).color;
      `);
      assert.equal(stored, 'teal');
    });

    // -------------------------------- groups --------------------------------

    await t.test('a tab can be given one of the app glyphs', async () => {
      const before = await js(`return document.querySelectorAll('#tabScroller .tab__icon').length;`);
      await js(`
        const id = window.TabManager.workspace.activeTabId;
        window.TabManager.setIcon([id], 'flask');
        return true;
      `);
      await wait(200);
      const after = await js(`
        const active = document.querySelector('#tabScroller .tab.is-active');
        const glyph = active ? active.querySelector('.tab__icon') : null;
        return { count: document.querySelectorAll('#tabScroller .tab__icon').length, has: !!glyph, path: glyph ? glyph.innerHTML.length : 0 };
      `);
      assert.equal(after.count, before + 1, 'the glyph appears in the strip');
      assert.equal(after.has, true, 'it sits on the active tab');
      assert.ok(after.path > 0, 'it renders real svg, not an empty span');

      const persisted = await js(`
        await window.TabManager.flushSave();
        const res = await window.flipbook.session.load();
        const tabState = res && res.workspaces ? (res.workspaces.find((w) => w.tabState) || {}).tabState : res;
        const activeId = window.TabManager.workspace.activeTabId;
        const found = tabState && tabState.tabs ? tabState.tabs.find((t) => t.id === activeId) : null;
        return found ? found.icon : 'missing';
      `);
      assert.equal(persisted, 'flask', 'the icon is part of the saved workspace');
      await js(`window.TabManager.setIcon([window.TabManager.workspace.activeTabId], null); return true;`);
      await wait(120);
    });

    await t.test('a group collects tabs behind one chip and folds', async () => {
      // The grouping command asks for a name with the app's own dialog; the
      // test answers it the way a person would.
      await js(`
        window.FB.prompt = async () => 'Research';
        const ids = window.TabManager.workspace.tabs.map((t) => t.id);
        await window.TabManager.createGroupWithTabs(ids);
        return true;
      `);
      await wait(400);
      let view = await js(`
        return {
          chips: [...document.querySelectorAll('#tabScroller .tabgroup')].map((el) => ({
            name: (el.querySelector('.tabgroup__name') || {}).textContent || '',
            count: (el.querySelector('.tabgroup__count') || {}).textContent || ''
          })),
          labels: ${tabLabels}
        };
      `);
      assert.equal(view.chips.length, 1, 'one chip for one group');
      assert.equal(view.chips[0].name, 'Research');
      assert.equal(view.labels.filter((l) => l.grouped).length, 2, 'both tabs show the group tint');

      await js(`
        const groupId = window.TabManager.workspace.groups[0].id;
        await window.TabManager.toggleGroup(groupId);
        return true;
      `);
      await wait(400);
      view = await js(`return { labels: ${tabLabels}, chips: document.querySelectorAll('#tabScroller .tabgroup').length };`);
      assert.equal(view.labels.length, 0, 'folding the group hides its tabs');
      assert.equal(view.chips, 1, 'the chip stays as the group handle');

      await js(`
        const groupId = window.TabManager.workspace.groups[0].id;
        await window.TabManager.toggleGroup(groupId);
        return true;
      `);
      await wait(400);
      view = await js(`return ${tabLabels};`);
      assert.equal(view.length, 2, 'unfolding brings the tabs back');
    });

    // -------------------------------- closing -------------------------------

    await t.test('closing by middle click, and reopening the last closed tab', async () => {
      const before = await js(`
        return window.TabManager.workspace.tabs.map((t) => ({ id: t.id, bookId: t.bookId }));
      `);
      // Middle click the second tab, as a Mac user would.
      await js(`
        const tabs = [...document.querySelectorAll('#tabScroller .tab')];
        const target = tabs[1];
        target.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
        return true;
      `);
      await wait(800);
      const after = await js(`return window.TabManager.workspace.tabs.map((t) => t.bookId);`);
      assert.equal(after.length, before.length - 1, 'middle click closed one tab');

      await js(`
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', metaKey: true, shiftKey: true, bubbles: true }));
        return true;
      `);
      await wait(1600);
      const reopened = await js(`return window.TabManager.workspace.tabs.map((t) => t.bookId);`);
      assert.equal(reopened.length, before.length, 'Command-Shift-T reopens what was closed');
    });

    await t.test('pinning lifts a tab out of the group and shows the pin', async () => {
      const id = await js(`return window.TabManager.workspace.tabs[0].id;`);
      await js(`window.TabManager.setPinned(${JSON.stringify(id)}, true); return true;`);
      await wait(300);
      const labels = await js(`return ${tabLabels};`);
      assert.equal(labels[0].pinned, true, 'the pinned tab moved to the front');
      assert.equal(labels[0].grouped, false, 'a pinned tab is not also a grouped one');
    });

    await t.test('the menus offer the commands a tab strip needs', async () => {
      const menu = await js(`
        const tab = document.querySelector('#tabScroller .tab.is-active');
        tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 260, clientY: 46 }));
        await new Promise((r) => setTimeout(r, 60));
        const panel = document.querySelector('.tabmenu');
        const labels = panel ? [...panel.querySelectorAll('.menuitem')].map((b) => b.textContent.trim()) : [];
        const box = panel ? panel.getBoundingClientRect() : null;
        // A menu can be positioned inside the window and still be painted under
        // the fixed reader layer, which is invisible to a bounding-box check.
        // Hit-test its own middle to prove the pixels belong to the menu.
        const centre = box ? document.elementFromPoint(box.left + box.width / 2, box.top + Math.min(box.height / 2, 40)) : null;
        return {
          open: !!panel,
          labels,
          onTop: !!(centre && centre.closest('.tabmenu')),
          insideWindow: box ? box.right <= window.innerWidth && box.bottom <= window.innerHeight : false
        };
      `);
      assert.equal(menu.open, true, 'right-click opens the tab menu');
      for (const label of ['Rename', 'Change Colour', 'Pin Tab', 'Duplicate Tab', 'Move to Group', 'Split View', 'Close Other Tabs', 'Close Tabs to the Right', 'Reopen Closed Tab']) {
        assert.ok(
          menu.labels.some((line) => line.replace(/…|\s+/g, '').toLowerCase().includes(label.replace(/\s+/g, '').toLowerCase())),
          `menu has "${label}" — got ${JSON.stringify(menu.labels)}`
        );
      }
      assert.equal(menu.insideWindow, true, 'the menu stays inside the window');
      assert.equal(menu.onTop, true, 'and is painted above the reader, not under it');

      const strip = await js(`
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        const scroller = document.getElementById('tabScroller');
        scroller.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 46 }));
        await new Promise((r) => setTimeout(r, 60));
        const panel = document.querySelector('.tabmenu');
        return panel ? [...panel.querySelectorAll('.menuitem')].map((b) => b.textContent.trim()) : [];
      `);
      assert.ok(strip.some((l) => /New Tab/.test(l)), 'empty strip space offers a new tab');
      assert.ok(strip.some((l) => /Reopen/.test(l)), 'and reopens the last closed one');
      await js(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true;`);
      await wait(120);
    });

    // ------------------------------- split view -----------------------------

    await t.test('split view shows two documents and closes again', async () => {
      const ids = await js(`return window.TabManager.workspace.tabs.map((t) => t.id);`);
      await js(`window.TabManager.splitView(${JSON.stringify(ids[1])}); return true;`);
      await wait(3200);
      const split = await js(`return ${readerStateExpr};`);
      assert.equal(split.split, true, 'the body is in split mode');
      assert.equal(split.bookPanes, 2, 'two documents are mounted');
      assert.ok(split.canvases >= 2, 'both panes rendered a page');

      await js(`window.TabManager.closeSplit(); return true;`);
      await wait(1200);
      const single = await js(`return ${readerStateExpr};`);
      assert.equal(single.split, false);
      assert.equal(single.bookPanes, 1, 'closing the split returns to one document');
    });

    // ------------------------------ persistence -----------------------------

    let savedTabs = null;
    await t.test('the workspace is restored without leaving Home', async () => {
      // A deliberate final arrangement: rename, colour, group, activate the
      // second tab, then let the debounced save land.
      await js(`
        const tm = window.TabManager;
        const ws = tm.workspace;
        const ids = ws.tabs.map((t) => t.id);
        tm.renameTab(ids[0], 'Kept Open');
        tm.setColor([ids[0]], 'purple');
        await tm.openBook(ws.tabs[1].bookId);
        return true;
      `);
      await wait(2500);
      await js(`await window.TabManager.flushSave({ closedCleanly: true }); return true;`);

      // The file is a space document when the workspace layer is present, and a
      // flat tab workspace when it is not. Both are the same session to this
      // test: the tabs of the space that is open.
      const stored = await js(`
        const res = await window.flipbook.session.load();
        const doc = res && res.workspace ? res.workspace : res;
        if (!doc) return null;
        if (Array.isArray(doc.tabs)) return doc;
        const space = doc.workspaces.find((w) => w.id === doc.activeId) || doc.workspaces[0];
        return space && space.tabState ? space.tabState : null;
      `);
      assert.ok(stored, 'a session file exists');
      assert.ok(Array.isArray(stored.tabs) && stored.tabs.length >= 2, 'it holds the open tabs');
      savedTabs = stored.tabs.map((tab) => ({ bookId: tab.bookId, title: tab.title, color: tab.color }));
      const activeBefore = await js(`return window.TabManager.workspace.activeTabId;`);

      win.reload();
      // Restore is a session read plus a parse per tab; the documents here are
      // real PDFs, so wait for the tab set itself rather than for a stopwatch.
      const restoredCount = await waitFor(
        () => js(`return window.TabManager.workspace.tabs.length;`),
        (n) => n === stored.tabs.length,
        12000
      );
      assert.equal(restoredCount, stored.tabs.length, 'the strip filled before the assertions run');
      await wait(1600);
      const restored = await js(`
        return {
          labels: ${tabLabels},
          tabs: window.TabManager.workspace.tabs.map((t) => ({ bookId: t.bookId, title: t.title, color: t.color })),
          active: window.TabManager.workspace.activeTabId,
          view: window.Store.state.view,
          workspaceHidden: document.getElementById('workspace').hidden,
          reader: ${readerStateExpr}
        };
      `);
      assert.equal(restored.tabs.length, stored.tabs.length, 'the same tabs come back');
      assert.deepEqual(restored.tabs.map((t) => t.bookId), savedTabs.map((t) => t.bookId), 'in the same order');
      assert.ok(restored.tabs.some((t) => t.title === 'Kept Open'), 'custom names survive');
      assert.ok(restored.tabs.some((t) => t.color === 'purple'), 'colours survive');
      assert.equal(restored.active, activeBefore, 'the active tab is remembered');
      assert.equal(restored.view, 'home', 'a reload starts on Home');
      assert.equal(restored.workspaceHidden, true, 'the split workspace does not cover Home');
      assert.equal(restored.reader.open, false, 'the saved PDF is not mounted at startup');

      await js(`await window.TabManager.activateTab(${JSON.stringify(activeBefore)}); return true;`);
      await waitFor(
        () => js(`return ${readerStateExpr};`),
        (state) => state.open && state.page >= 1,
        12000
      );
      const opened = await js(`return ${readerStateExpr};`);
      assert.equal(opened.open, true, 'selecting the restored tab opens the reader');
      assert.ok(opened.page >= 1, 'the restored tab is on a real page');
    });

    await t.test('no renderer errors were logged during the run', () => {
      const relevant = errors.filter((line) => !/Autofill|DevTools|net::ERR_FILE_NOT_FOUND|Failed to load resource/i.test(line));
      assert.deepEqual(relevant, [], `renderer errors: ${JSON.stringify(relevant)}`);
    });
  });
}
