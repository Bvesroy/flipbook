// Collection creation (books + folders + Drive link) and All Books collection navigation,
// driven through the live renderer with a throwaway library.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inElectron = !!process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE;

if (!inElectron) {
  test('Collection + All Books nav UI tests require the Electron runtime', { skip: 'run with the Electron binary' }, () => {});
} else {
  const { app, BrowserWindow, dialog, ipcMain } = require('electron');
  const { PDFDocument } = require('pdf-lib');

  app.setName('flipbook');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'flipbook-collection-allbooks-nav-'));
  app.setPath('userData', sandbox);

  async function makePdf(target, label) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([200, 300]);
    page.drawText(label, { x: 20, y: 150 });
    fs.writeFileSync(target, await doc.save());
  }

  test('collection creation with staged books/folders/Drive link and All Books collection navigation', async (t) => {
    if (!app.isReady()) await app.whenReady();

    // Fixture files for Test 1
    const stagedBook = path.join(sandbox, 'Staged Single Book.pdf');
    await makePdf(stagedBook, 'Staged Single Book');

    const sourceFolder = path.join(sandbox, 'Staged Folder');
    const nestedFolder = path.join(sourceFolder, 'Nested');
    const folderBookA = path.join(sourceFolder, 'Folder Root Book.pdf');
    const folderBookB = path.join(nestedFolder, 'Folder Nested Book.pdf');
    fs.mkdirSync(nestedFolder, { recursive: true });
    await makePdf(folderBookA, 'Folder Root Book');
    await makePdf(folderBookB, 'Folder Nested Book');

    // Fixture files for Test 2
    const secondColBook = path.join(sandbox, 'Second Collection Book.pdf');
    await makePdf(secondColBook, 'Second Collection Book');
    const uncollectedBook = path.join(sandbox, 'Uncollected Library Book.pdf');
    await makePdf(uncollectedBook, 'Uncollected Library Book');

    let nextPickFile = stagedBook;
    let nextPickFolder = sourceFolder;
    dialog.showOpenDialog = async (opts = {}) => {
      const props = Array.isArray(opts.properties) ? opts.properties : [];
      if (props.includes('openDirectory')) {
        return { canceled: false, filePaths: [nextPickFolder] };
      }
      return { canceled: false, filePaths: [nextPickFile] };
    };

    const { registerIpc } = require(path.join(ROOT, 'main', 'ipc.js'));
    registerIpc({ quiet: true });

    const streamCalls = [];
    ipcMain.removeHandler('stream:addLinks');
    ipcMain.handle('stream:addLinks', async (_e, links) => {
      streamCalls.push(links);
      return { added: [], failed: [] };
    });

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

    let firstCollectionId = null;

    await t.test('Test 1: creating a collection with staged books, folders, and a Google Drive link', async () => {
      const driveUrl = 'https://drive.google.com/file/d/test-collection-drive-id/view';
      const state = await js(`
        const waitForDialog = async () => {
          for (let attempt = 0; attempt < 100; attempt++) {
            const nameEl = document.querySelector('#collection-name');
            const dlg = nameEl && nameEl.closest('[role="dialog"]');
            if (dlg) return dlg;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          throw new Error('The collection dialog did not open');
        };
        const findButton = (dlg, labelPrefix) => {
          const btn = [...dlg.querySelectorAll('button')].find((b) =>
            (b.textContent || '').trim().startsWith(labelPrefix)
          );
          if (!btn) throw new Error('Missing button: ' + labelPrefix);
          return btn;
        };

        const creating = window.Library.newCollection();
        const dlg = await waitForDialog();

        const nameInput = dlg.querySelector('#collection-name');
        nameInput.value = 'Physics & Notes';
        nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        dlg.querySelector('[name="collection-icon"][value="bookmark"]').click();
        dlg.querySelector('[name="collection-color"][value="teal"]').click();

        // Stage a local PDF via Add Books...
        findButton(dlg, 'Add Books').click();
        for (let attempt = 0; attempt < 100; attempt++) {
          if (dlg.textContent.includes('Staged Single Book.pdf')) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }

        // Stage a local folder with nested PDFs via Add Folders...
        findButton(dlg, 'Add Folders').click();
        for (let attempt = 0; attempt < 100; attempt++) {
          if (dlg.textContent.includes('Staged Folder')) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }

        // Enter a Google Drive link
        const urlInput = dlg.querySelector('#collection-source-url');
        if (!urlInput) throw new Error('Missing #collection-source-url');
        urlInput.value = ${JSON.stringify(driveUrl)};
        urlInput.dispatchEvent(new Event('input', { bubbles: true }));

        dlg.querySelector('[data-dialog-confirm="true"]').click();
        await creating;

        const collections = await window.flipbook.collections.list();
        const collection = collections.find((c) => c.name === 'Physics & Notes');
        if (!collection) throw new Error('Collection was not created');
        const books = await window.flipbook.collections.books(collection.id, { sort: 'title' });
        return {
          collectionId: collection.id,
          icon: collection.icon,
          color: collection.color,
          bookTitles: books.map((b) => b.title).sort()
        };
      `);

      firstCollectionId = state.collectionId;
      assert.equal(state.icon, 'bookmark');
      assert.equal(state.color, 'teal');
      assert.deepEqual(state.bookTitles, [
        'Folder Nested Book',
        'Folder Root Book',
        'Staged Single Book'
      ]);
      assert.equal(streamCalls.length, 1);
      assert.ok(
        Array.isArray(streamCalls[0])
          ? streamCalls[0].includes(driveUrl)
          : streamCalls[0] === driveUrl,
        `Expected stream:addLinks to receive ${driveUrl}, got ${JSON.stringify(streamCalls[0])}`
      );
    });

    await t.test('Test 2: automatic navigation in All Books filters by collection and resets to All Books', async () => {
      nextPickFile = secondColBook;

      const result = await js(`
        const waitForDialog = async () => {
          for (let attempt = 0; attempt < 100; attempt++) {
            const nameEl = document.querySelector('#collection-name');
            const dlg = nameEl && nameEl.closest('[role="dialog"]');
            if (dlg) return dlg;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          throw new Error('The collection dialog did not open');
        };
        const findButton = (dlg, labelPrefix) => {
          const btn = [...dlg.querySelectorAll('button')].find((b) =>
            (b.textContent || '').trim().startsWith(labelPrefix)
          );
          if (!btn) throw new Error('Missing button: ' + labelPrefix);
          return btn;
        };

        // Create second collection with a different book
        const creating = window.Library.newCollection();
        const dlg = await waitForDialog();
        const nameInput = dlg.querySelector('#collection-name');
        nameInput.value = 'Literature';
        nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        findButton(dlg, 'Add Books').click();
        for (let attempt = 0; attempt < 100; attempt++) {
          if (dlg.textContent.includes('Second Collection Book.pdf')) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        dlg.querySelector('[data-dialog-confirm="true"]').click();
        await creating;

        // Import an uncollected book directly into the library
        await window.flipbook.importPaths([${JSON.stringify(uncollectedBook)}]);

        const collections = await window.flipbook.collections.list();
        const secondCol = collections.find((c) => c.name === 'Literature');
        if (!secondCol) throw new Error('Second collection not found');

        // Navigate to All Books
        window.Store.navigate('all');
        await window.Library.loadView();
        window.Library.render();

        const nav = document.querySelector('.allbooks-collections');
        if (!nav) throw new Error('Missing .allbooks-collections');
        const buttons = [...nav.querySelectorAll('[data-allbooks-collection]')];
        const navIds = buttons.map((b) => b.dataset.allbooksCollection);
        const navLabels = buttons.map((b) => b.textContent.trim());
        const initialAllTitles = window.Store.state.books.map((b) => b.title).sort();

        // Click the first collection in .allbooks-collections
        const firstBtn = nav.querySelector('[data-allbooks-collection="' + ${JSON.stringify(firstCollectionId)} + '"]');
        if (!firstBtn) throw new Error('Missing button for first collection');
        firstBtn.click();
        for (let attempt = 0; attempt < 100; attempt++) {
          if (
            window.Store.state.allBooksCollectionId === ${JSON.stringify(firstCollectionId)} &&
            window.Store.state.books.length === 3
          ) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const filteredStateIds = window.Store.state.allBooksCollectionId;
        const filteredBookTitles = window.Store.state.books.map((b) => b.title).sort();
        const renderedFilteredCount = document.querySelectorAll('.book').length;

        // Click All Books in .allbooks-collections
        const allBtn = document.querySelector('.allbooks-collections [data-allbooks-collection="all"]');
        if (!allBtn) throw new Error('Missing All Books button in .allbooks-collections');
        allBtn.click();
        for (let attempt = 0; attempt < 100; attempt++) {
          if (
            window.Store.state.allBooksCollectionId === null &&
            window.Store.state.books.length === 5
          ) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const resetCollectionId = window.Store.state.allBooksCollectionId;
        const resetBookTitles = window.Store.state.books.map((b) => b.title).sort();
        const renderedResetCount = document.querySelectorAll('.book').length;

        return {
          secondCollectionId: secondCol.id,
          navIds,
          navLabels,
          initialAllTitles,
          filteredStateIds,
          filteredBookTitles,
          renderedFilteredCount,
          resetCollectionId,
          resetBookTitles,
          renderedResetCount
        };
      `);

      assert.ok(result.navIds.includes('all'), 'Expected "all" button in .allbooks-collections');
      assert.ok(
        result.navIds.includes(String(firstCollectionId)),
        'Expected first collection button in .allbooks-collections'
      );
      assert.ok(
        result.navIds.includes(String(result.secondCollectionId)),
        'Expected second collection button in .allbooks-collections'
      );

      assert.deepEqual(result.initialAllTitles, [
        'Folder Nested Book',
        'Folder Root Book',
        'Second Collection Book',
        'Staged Single Book',
        'Uncollected Library Book'
      ]);

      assert.equal(result.filteredStateIds, firstCollectionId);
      assert.deepEqual(result.filteredBookTitles, [
        'Folder Nested Book',
        'Folder Root Book',
        'Staged Single Book'
      ]);
      assert.equal(result.renderedFilteredCount, 3);

      assert.equal(result.resetCollectionId, null);
      assert.deepEqual(result.resetBookTitles, [
        'Folder Nested Book',
        'Folder Root Book',
        'Second Collection Book',
        'Staged Single Book',
        'Uncollected Library Book'
      ]);
    });
  });
}
