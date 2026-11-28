// Collection imports, driven through the live renderer with a throwaway library.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Collection import UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow, dialog } = require('electron');
  const { PDFDocument } = require('pdf-lib');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-collection-import-ui-'));
  app.setPath('userData', sandbox);

  async function makePdf(target, label) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 300]);
    page.drawText(label, { x: 20, y: 150 });
    fs.writeFileSync(target, await doc.save());
  }

  test('collection creation, multi-destination folder drops and collection navigation work end to end', async (t) => {
    if (!app.isReady()) await app.whenReady();

    const sourceFolder = path.join(sandbox, 'Collection Folder');
    const nestedFolder = path.join(sourceFolder, 'Nested');
    const folderBook = path.join(nestedFolder, 'Nested Folder Book.pdf');
    fs.mkdirSync(nestedFolder, { recursive: true });
    await makePdf(folderBook, 'Nested folder book');

    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });

    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });
    const win = new BrowserWindow({
      width: 1400,
      height: 900,
      show: false,
      webPreferences: {
        preload: path.join(ROOT, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    t.after(() => {
      if (!win.isDestroyed()) win.close();
      app.quit();
    });

    await win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
    await wait(1400);
    const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
    const state = await js(`
      const waitForDialog = async () => {
        for (let attempt = 0; attempt < 100; attempt++) {
          const dialog = document.querySelector('[role="dialog"]');
          if (dialog) return dialog;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('The collection dialog did not open');
      };
      const creating = window.Library.newCollection();
      const createDialog = await waitForDialog();
      document.querySelector('#collection-name').value = 'Import destination';
      document.querySelector('#collection-name').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[name="collection-icon"][value="bookmark"]').click();
      document.querySelector('[name="collection-color"][value="teal"]').click();
      createDialog.querySelector('[data-dialog-confirm="true"]').click();
      await creating;
      const collection = (await window.flipbook.collections.list()).find((entry) => entry.name === 'Import destination');
      const collectionId = collection.id;
      const course = await window.flipbook.learn.courses.create({ title: 'Dropped reading' });
      const space = window.TabManager.createSpace({ name: 'Dropped books' });
      const dropping = window.Library.handleDroppedFiles(['${sourceFolder.replace(/\\/g, '\\\\')}']);
      const destinationDialog = await waitForDialog();
      const select = (type, id) => {
        const input = [...destinationDialog.querySelectorAll('input[data-destination-type]')]
          .find((entry) => entry.dataset.destinationType === type && entry.dataset.destinationId === String(id));
        if (!input) throw new Error('Missing destination: ' + type + '/' + id);
        input.click();
      };
      select('workspace', space.id);
      select('course', course.id);
      destinationDialog.querySelector('[data-dialog-confirm="true"]').click();
      await dropping;
      const books = await window.flipbook.collections.books(collectionId, { sort: 'title' });
      const savedCourse = await window.flipbook.learn.courses.get(course.id);
      const savedSpace = window.TabManager.spaces().find((entry) => entry.id === space.id);
      const nav = document.querySelector('#collectionList [data-collection="' + collectionId + '"]');
      nav.click();
      for (let attempt = 0; attempt < 100 && !window.Store.state.books.some((book) => book.title === 'Nested Folder Book'); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return {
        view: window.Store.state.view,
        activeCollectionId: window.Store.state.collectionId,
        collectionId,
        navPresent: Boolean(nav),
        collectionIcon: collection.icon,
        collectionColor: collection.color,
        books: books.map((entry) => entry.title),
        visibleBooks: window.Store.state.books.map((entry) => entry.title),
        courseBookIds: savedCourse.books.map((entry) => entry.bookId),
        workspaceBookCount: savedSpace.tabCount
      };
    `);

    assert.equal(state.view, 'collection');
    assert.equal(state.activeCollectionId, state.collectionId);
    assert.equal(state.navPresent, true);
    assert.equal(state.collectionIcon, 'bookmark');
    assert.equal(state.collectionColor, 'teal');
    assert.deepEqual(state.books, ['Nested Folder Book']);
    assert.deepEqual(state.visibleBooks, ['Nested Folder Book']);
    assert.equal(state.courseBookIds.length, 1);
    assert.equal(state.workspaceBookCount, 1);
  });
}