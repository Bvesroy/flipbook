const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { createStore } = require('./main/store');
const { importPdf, removePdf, getBooksDir } = require('./main/books');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 860,
    backgroundColor: '#2b2b3e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile('renderer/index.html');
}

let store = null;
let booksDir = null;

function walkPdfs(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkPdfs(p));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf')) out.push(p);
  }
  return out;
}

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  booksDir = getBooksDir(userData);
  store = createStore(path.join(userData, 'flipbook.db'));

  ipcMain.handle('books:list', (e, opts) => store.listBooks(opts || {}));
  ipcMain.handle('books:import', async () => {
    const r = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (r.canceled) return [];
    const imported = [];
    for (const f of r.filePaths) {
      try {
        imported.push(await importPdf(store, f, booksDir));
      } catch (err) {
        console.error('import failed:', f, err.message);
      }
    }
    return imported;
  });
  ipcMain.handle('books:importFolder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (r.canceled || r.filePaths.length === 0) return { imported: [], failed: 0 };
    const pdfs = walkPdfs(r.filePaths[0]);
    const imported = [];
    let failed = 0;
    for (const f of pdfs) {
      try {
        imported.push(await importPdf(store, f, booksDir));
      } catch (err) {
        failed++;
      }
    }
    return { imported, failed };
  });
  ipcMain.handle('books:importPaths', async (e, paths) => {
    const imported = [];
    let failed = 0;
    for (const p of paths || []) {
      if (!p || typeof p !== 'string' || !p.toLowerCase().endsWith('.pdf')) continue;
      try {
        imported.push(await importPdf(store, p, booksDir));
      } catch (err) {
        failed++;
      }
    }
    return { imported, failed };
  });
  ipcMain.handle('books:remove', (e, id) => removePdf(store, id));
  ipcMain.handle('books:recent', () => store.getRecent(8));
  ipcMain.handle('folders:list', () => store.listFolders());
  ipcMain.handle('books:open', (e, id) => {
    const row = store.getBook(id);
    if (!row) throw new Error('Book not found: ' + id);
    return { id: row.id, path: row.path, title: row.title, pageCount: row.page_count, lastPage: row.last_page || 1 };
  });
  ipcMain.handle('books:saveProgress', (e, id, page) => store.saveProgress(id, page));
  ipcMain.handle('books:readFile', (e, idOrPath) => {
    const p = typeof idOrPath === 'number' ? store.getBook(idOrPath)?.path : idOrPath;
    if (!p) throw new Error('Book not found');
    return fs.readFileSync(p);
  });
  ipcMain.handle('bookmarks:add', (e, bookId, page, label) => store.addBookmark(bookId, page, label));
  ipcMain.handle('bookmarks:list', (e, bookId) => store.listBookmarks(bookId));
  ipcMain.handle('bookmarks:remove', (e, id) => store.removeBookmark(id));
  ipcMain.handle('notes:list', (e, bookId) => store.listNotes(bookId));
  ipcMain.handle('notes:add', (e, bookId, page, content) => store.addNote(bookId, page, content));

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

ipcMain.handle('ping', () => ({ ok: true }));
ipcMain.handle('getAppPath', () => app.getPath('userData'));
