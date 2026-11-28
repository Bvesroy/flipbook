const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('journal window UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow, ipcMain } = require('electron');
  app.setName('flipbook');
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-journal-window-')));

  let win = null;

  test.after(() => {
    if (win && !win.isDestroyed()) win.destroy();
    app.quit();
  });

  test('journal is isolated and can switch back to the library', async () => {
    if (!app.isReady()) await app.whenReady();
    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });

    win = new BrowserWindow({
      width: 1100,
      height: 780,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'), { query: { window: 'journal' } });
    await wait(1400);

    const surface = await win.webContents.executeJavaScript(`({
      journalWindow: document.body.classList.contains('journal-window'),
      sidebarDisplay: getComputedStyle(document.getElementById('sidebar')).display,
      libraryToolbarDisplay: getComputedStyle(document.getElementById('importBtn')).display,
      readerActionsDisplay: getComputedStyle(document.querySelector('#readerStart .start__actions')).display,
      readerAiDisplay: getComputedStyle(document.getElementById('readerAiBtn')).display,
      readerDiscoverDisplay: getComputedStyle(document.getElementById('readerDiscoverBtn')).display,
      startOpenLabel: document.getElementById('startOpenBtn')?.textContent.trim() || null,
      startBrowseLabel: document.getElementById('startBrowseBtn')?.textContent.trim() || null,
      readerBackLabel: document.getElementById('readerBack').getAttribute('aria-label'),
      journalShelf: Boolean(document.querySelector('#content .journals')),
      sidebarJournalItem: Boolean(document.querySelector('.sidebar [data-view="journal"]')),
      journalPolicyLoaded: Boolean(window.JournalWindowPolicy),
      libraryMenuActionBlocked: !window.JournalWindowPolicy?.allows('newCollection'),
      switcherLabel: document.getElementById('windowSwitcherBtn')?.textContent.trim() || null
    })`);

    assert.equal(surface.journalWindow, true);
    assert.equal(surface.sidebarDisplay, 'none');
    assert.equal(surface.libraryToolbarDisplay, 'none');
    assert.notEqual(surface.readerActionsDisplay, 'none');
    assert.equal(surface.readerAiDisplay, 'none');
    assert.equal(surface.readerDiscoverDisplay, 'none');
    assert.equal(surface.startOpenLabel, 'New Journal…');
    assert.equal(surface.startBrowseLabel, 'All Journals');
    assert.equal(surface.readerBackLabel, 'Back to journals');
    assert.equal(surface.journalShelf, true);
    assert.equal(surface.sidebarJournalItem, false);
    assert.equal(surface.journalPolicyLoaded, true);
    assert.equal(surface.libraryMenuActionBlocked, true);
    assert.equal(surface.switcherLabel, 'Library');

    const returnedToLibrary = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('library window command was not sent')), 3000);
      ipcMain.once('window:open-main', (...args) => {
        clearTimeout(timeout);
        resolve(args);
      });
    });
    await win.webContents.executeJavaScript(`document.getElementById('windowSwitcherBtn').click()`);
    await returnedToLibrary;
  });
}