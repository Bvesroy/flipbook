// Visual QA harness: launches Flipbook's real renderer with the real IPC layer,
// drives the UI, and writes PNG screenshots for review.
// Run: npx electron tools/shoot.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

// Run through `electron tools/shoot.js` the app is named "Electron", which sends
// app.getPath('userData') somewhere else and gives us an empty database. Pin it
// to the real app directory so screenshots show the real library.
app.setName('flipbook');
app.setPath('userData', path.join(app.getPath('appData'), 'flipbook'));

const { registerIpc } = require('../main/ipc');

const OUT = path.join(__dirname, '..', 'shots');
fs.mkdirSync(OUT, { recursive: true });

const THEMES = (process.env.SHOT_THEME || 'light,dark').split(',');
const W = parseInt(process.env.SHOT_W || '1440', 10);
const H = parseInt(process.env.SHOT_H || '900', 10);
const ONLY = process.env.SHOT_ONLY || '';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  registerIpc({ quiet: true });

  const win = new BrowserWindow({
    width: W,
    height: H,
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
    if (level >= 2) {
      errors.push(msg);
      console.log('[renderer error]', msg);
    }
  });

  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  await wait(1400);

  async function shot(name) {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, `${name}.png`), img.toPNG());
  }

  async function js(code) {
    return win.webContents.executeJavaScript(`(async () => { ${code} })()`);
  }

  const want = (k) => !ONLY || ONLY.split(',').includes(k);

  for (const theme of THEMES) {
    await js(`window.FB.applyTheme(${JSON.stringify(theme)}); return true;`);
    await wait(300);

    if (want('home')) {
      await js(`
        window.Store.navigate('home');
        await window.Library.refresh();
        return true;
      `);
      await wait(700);
      await shot(`${theme}-01-home`);
    }

    if (want('all')) {
      await js(`
        window.Store.navigate('all');
        await window.Library.refresh();
        return true;
      `);
      await wait(600);
      await shot(`${theme}-02-allbooks-grid`);
    }

    if (want('compact')) {
      await js(`
        window.Store.setLayout('compact');
        window.Library.render();
        return true;
      `);
      await wait(400);
      await shot(`${theme}-03-compact`);
    }

    if (want('list')) {
      await js(`
        window.Store.setLayout('list');
        window.Library.render();
        return true;
      `);
      await wait(400);
      await shot(`${theme}-04-list`);
    }

    if (want('detail')) {
      await js(`
        window.Store.setLayout('detail');
        window.Library.render();
        return true;
      `);
      await wait(400);
      await shot(`${theme}-05-detail`);
    }

    if (want('inspector')) {
      await js(`
        window.Store.setLayout('grid');
        window.Library.render();
        const books = window.Store.state.books;
        if (books.length) window.Store.select(books[0].id, true);
        return true;
      `);
      await wait(700);
      await shot(`${theme}-06-inspector`);
    }

    if (want('finder')) {
      await js(`
        window.Store.navigate('finder');
        await window.Library.refresh();
        return true;
      `);
      await wait(1200);
      await shot(`${theme}-11-finder`);
      await js(`window.Settings.open('finder'); return true;`);
      await wait(700);
      await shot(`${theme}-12-finder-settings`);
      await js(`window.Settings.close(); return true;`);
    }

    if (want('empty')) {
      await js(`
        window.Store.closeInspector();
        window.Store.setFilter('favorites');
        window.Library.render();
        return true;
      `);
      await wait(400);
      await shot(`${theme}-07-empty-filter`);
      await js(`window.Store.setFilter('all'); return true;`);
    }
  }

  // reader surfaces
  if (want('reader')) {
    await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(400);
    const opened = await js(`
      const books = window.Store.state.books;
      if (!books.length) return false;
      await window.Library.openBook(books[0]);
      return true;
    `);
    if (opened) {
      await wait(2600);
      await shot('reader-01-open');

      await js(`document.getElementById('readerNotesBtn').click(); return true;`);
      await wait(700);
      await shot('reader-02-panel');
      await js(`document.getElementById('readerPanelClose').click(); return true;`);

      await js(`document.getElementById('readerDisplayBtn').click(); return true;`);
      await wait(400);
      await shot('reader-03-display');
      await js(`document.getElementById('readerDisplayBtn').click(); return true;`);

      await js(`window.Reader.setPaper('sepia'); return true;`);
      await wait(500);
      await shot('reader-04-sepia');
      await js(`window.Reader.setPaper('dark'); return true;`);
      await wait(500);
      await shot('reader-05-dark');
      await js(`window.Reader.setPaper('light'); return true;`);

      // one-click paper toggle must flip light <-> dark and stay in sync
      await js(`document.getElementById('readerThemeBtn').click(); return true;`);
      await wait(600);
      await shot('reader-07-theme-toggle-dark');
      await js(`document.getElementById('readerThemeBtn').click(); return true;`);
      await wait(600);
      await shot('reader-08-theme-toggle-light');

      // page overview: every page gets a thumbnail
      await js(`document.getElementById('readerTocBtn').click(); return true;`);
      await wait(2500);
      await shot('reader-09-page-overview');
      await js(`document.getElementById('pageViewClose').click(); return true;`);
      await wait(400);

      // pinch-zoom surface
      await js(`
        const stage = document.getElementById('readerStage');
        for (let i = 0; i < 14; i++) {
          stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -8, ctrlKey: true, bubbles: true, cancelable: true }));
        }
        return true;
      `);
      await wait(900);
      await shot('reader-06-zoomed');
      await js(`window.Reader.setZoom(100); return true;`);
      await wait(400);

      await js(`window.Reader.close(); return true;`);
      await wait(400);
    }
  }

  // tab strip: three documents, a renamed tab, a colour, a group and the
  // tab menu open, in whichever appearance the run is on.
  if (want('tabs')) {
    await js(`
      window.FB.applyTheme(${JSON.stringify('light')});
      window.Store.navigate('all');
      await window.Library.refresh();
      await window.TabManager.init();
      await window.TabManager.closeAllTabs();
      const books = window.Store.state.books.filter((b) => b.path).slice(0, 3);
      for (const book of books) { await window.TabManager.openBook(book.id); }
      return books.length;
    `).then((n) => console.log('[tabs] opened', n));
    await wait(4200);

    const ready = await js(`
      const tm = window.TabManager;
      const ws = tm.workspace;
      if (!ws || ws.tabs.length < 2) return false;
      const ids = ws.tabs.map((t) => t.id);
      tm.renameTab(ids[0], 'Quantum Computing');
      tm.setColor([ids[0]], 'blue');
      if (ids[2]) {
        tm.setColor([ids[2]], 'teal');
        window.__prompt = window.FB.prompt;
        window.FB.prompt = async () => 'Research';
        await tm.createGroupWithTabs([ids[2]]);
        window.FB.prompt = window.__prompt;
      }
      await tm.openBook(ws.tabs[1].bookId);
      return true;
    `);
    await wait(2600);
    if (ready) {
      await shot('tabs-01-light');
      // the tab context menu, as a right-click would show it
      await js(`
        const tab = document.querySelector('#tabScroller .tab.is-active');
        if (tab) tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 320, clientY: 46 }));
        return true;
      `);
      await wait(500);
      await shot('tabs-02-menu');

      await js(`
        window.FB.applyTheme('dark');
        window.Reader.setPaper('dark');
        return true;
      `);
      await wait(900);
      await shot('tabs-03-dark');
      await js(`window.TabManager.closeAllTabs(); window.Reader.hide(); window.FB.applyTheme('light'); return true;`);
      await wait(600);
    }
  }

  // split-view workspace: two local documents, the comparison drawer, notes.
  // The pair is chosen at runtime because a library can contain share links
  // that no longer resolve; a pair that fails to open is skipped, not shipped
  // as a screenshot.
  if (want('workspace')) {
    // A saved workspace restores each pane's last zoom, which can leave a page
    // wider than the panel it is now shown in. Start the shot from a clean
    // layout so both documents open at fit-width.
    await js(`localStorage.removeItem('flipbook.workspace.v1'); window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(600);
    const candidates = await js(`
      const books = (window.Store.state.books || []).filter((b) => (b.origin || b.source) !== 'remote');
      return JSON.stringify(books.slice(0, 6).map((b) => b.id));
    `);
    const ids = JSON.parse(candidates || '[]');
    for (let i = 0; i + 1 < ids.length; i += 1) {
      await js(`window.Workspace.close(); return true;`);
      await wait(250);
      await js(`window.Workspace.openSplit(${ids[i]}, ${ids[i + 1]}); return true;`);
      await wait(3400);
      // A mounted pane keeps its empty state in the DOM but hidden, so the test
      // is whether both panels ended up ready, not whether an empty node exists.
      const ready = await js(`return document.querySelectorAll('.ws__slot .pane.is-ready').length;`);
      if (ready >= 2) {
        await shot('workspace-01-split');
        await js(`window.Workspace.showCompare(); return true;`);
        await wait(1600);
        await shot('workspace-02-compare');
        await js(`window.Workspace.showNotes(); return true;`);
        await wait(900);
        await shot('workspace-03-notes');
        break;
      }
    }
    await js(`window.Workspace.close(); return true;`);
    await wait(400);
  }

  // settings and modal surfaces
  if (want('settings')) {
    await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(400);
    await js(`window.Settings.open(); return true;`);
    await wait(600);
    await shot('settings-01-general');

    const tabs = ['reading', 'library', 'shortcuts', 'storage'];
    for (const t of tabs) {
      await js(`document.querySelector('[data-stab="${t}"]').click(); return true;`);
      await wait(400);
      await shot(`settings-02-${t}`);
      if (t === 'shortcuts') {
        const mm = await js(`
          const sheet = document.querySelector('.sheet');
          const body = sheet.querySelector('.sheet__body');
          const rows = body.querySelectorAll('.shortcut');
          const last = rows[rows.length - 1];
          return JSON.stringify({
            rows: rows.length,
            bodyClient: body.clientHeight,
            bodyScroll: body.scrollHeight,
            scrollable: body.scrollHeight > body.clientHeight,
            sheetH: Math.round(sheet.getBoundingClientRect().height),
            lastBottom: last ? Math.round(last.getBoundingClientRect().bottom) : null,
            bodyBottom: Math.round(body.getBoundingClientRect().bottom)
          });
        `);
        console.log('shortcuts:', mm);
        const sc = await js(`
          const body = document.querySelector('.sheet__body');
          body.scrollTop = body.scrollHeight;
          const rows = body.querySelectorAll('.shortcut');
          const last = rows[rows.length - 1];
          return JSON.stringify({
            afterScrollLastBottom: Math.round(last.getBoundingClientRect().bottom),
            bodyBottom: Math.round(body.getBoundingClientRect().bottom),
            fullyReachable: last.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1
          });
        `);
        console.log('shortcuts-scroll:', sc);
        await js(`document.querySelector('.sheet__body').scrollTop = 0; return true;`);
      }
    }
    await js(`document.body.querySelector('.sheet__close, #settingsClose')?.click(); return true;`);
    await wait(400);
  }

  // cloud link dialog
  if (want('link')) {
    await js(`window.FB.applyTheme('light'); window.Store.navigate('all'); await window.Library.refresh(); return true;`);
    await wait(400);
    await js(`window.Library.addFromLink(); return true;`);
    await wait(600);
    await shot('cloud-01-link-dialog');
    await js(`
      const scrim = document.querySelector('.modal-scrim');
      if (scrim) scrim.remove();
      return true;
    `);
    await wait(300);

    await js(`document.getElementById('importBtn').click(); return true;`);
    await wait(400);
    await shot('cloud-02-import-menu');
    await js(`document.querySelectorAll('.popover--context').forEach(p => p.remove()); return true;`);
    await wait(200);
  }

  // window-size checks at the smallest supported width
  if (want('narrow')) {
    win.setSize(900, 620);
    await wait(500);
    await js(`
      window.FB.applyTheme('light');
      window.Store.navigate('all');
      await window.Library.refresh();
      return true;
    `);
    await wait(600);
    await shot('narrow-900x620');
  }

  if (errors.length) console.log(`\n${errors.length} renderer errors`);
  else console.log('\nno renderer errors');

  win.destroy();
  app.quit();
}

app.whenReady().then(() =>
  run().catch((err) => {
    console.error(err);
    app.quit();
  })
);
