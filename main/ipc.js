// Registers every IPC handler Flipbook exposes to the renderer.
// Extracted from main.js so the visual-QA harness (tools/shoot.js) can drive the
// real UI through the same code path instead of stubbing anything.
const { app, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./store');
const { importPdf, removePdf, getBooksDir, extractMetadata, placeholderCover, writeAtomic } = require('./books');
const { rotatePdf, deletePdfPages, reorderPdf, extractPdf, mergePdfs, listPages } = require('./editor');
const { loadAnnotations, saveAnnotations } = require('./annotations');
const { openRemote, normalizeShareUrl, probe, pdfSource, listDriveFolder } = require('./stream');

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

/**
 * Create the store and register all IPC handlers.
 * @returns {{ store: object, booksDir: string, userData: string }}
 */
function registerIpc({ quiet = false } = {}) {
  const userData = app.getPath('userData');
  const booksDir = getBooksDir(userData);
  const store = createStore(path.join(userData, 'flipbook.db'));

  const thumbCache = new Map();

  // Open remote documents, keyed by book id. Only live handles live here; the
  // bytes are released as soon as the reader closes the book.
  const remoteDocs = new Map();
  const invalidateThumbs = (id) => thumbCache.delete(id);

  const assertBook = (id) => {
    const row = store.getBook(id);
    if (!row) throw new Error('Book not found: ' + id);
    return row;
  };

  function backupBook(id) {
    const row = store.getBook(id);
    if (!row || !row.path) return null;
    const dir = path.join(userData, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${id}-${Date.now()}.pdf`);
    fs.copyFileSync(row.path, dest);
    return dest;
  }

  // ---------- library ----------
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
        if (!quiet) console.error('import failed:', f, err.message);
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
  ipcMain.handle('folders:list', () => store.listFoldersWithCounts());

  // Home, browsing and search read straight from the store so the renderer never
  // has to hold the whole library in memory to compute a section.
  ipcMain.handle('library:home', () => {
    const inProgress = store.listInProgress(12);
    const recent = store.getRecent(12);
    const favorites = store.listFavorites();
    const added = store.listAll({ sort: 'created_at' }).slice(0, 12);
    return {
      inProgress,
      recent,
      favorites: favorites.slice(0, 12),
      favoriteCount: favorites.length,
      added,
      collections: store.listFoldersWithCounts(),
      totals: store.totals()
    };
  });
  ipcMain.handle('library:all', (e, opts) => (opts && opts.query != null
    ? store.search(opts.query, opts)
    : store.listAll(opts || {})));
  ipcMain.handle('library:search', (e, query, opts) => store.search(query, opts || {}));
  ipcMain.handle('library:favorites', () => store.listFavorites());
  ipcMain.handle('library:inProgress', (e, limit) => store.listInProgress(limit || 50));
  ipcMain.handle('library:progress', (e, id) => {
    const row = store.getBook(id);
    return row ? store.progressFor(row) : 0;
  });

  ipcMain.handle('books:update', (e, id, patch) => store.updateBook(id, patch || {}));
  ipcMain.handle('books:toggleFavorite', (e, id) => {
    assertBook(id);
    return store.toggleFavorite(id);
  });

  ipcMain.handle('folders:create', (e, name) => {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Collection name is required');
    return store.addFolder(clean);
  });
  ipcMain.handle('folders:rename', (e, id, name) => {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Collection name is required');
    return store.renameFolder(id, clean);
  });
  ipcMain.handle('folders:delete', (e, id) => store.deleteFolder(id));
  ipcMain.handle('folders:assign', (e, bookId, folderId) => store.setBookFolders(bookId, folderId));
  ipcMain.handle('folders:books', (e, id, opts) => store.listBooks({ folderId: id, sort: (opts && opts.sort) || 'created_at' }));

  // ---------- reading ----------
  ipcMain.handle('books:open', (e, id) => {
    const row = assertBook(id);
    const resume = store.resumePoint(id);
    return {
      id: row.id,
      path: row.path,
      title: row.title,
      pageCount: row.page_count,
      lastPage: row.last_page || 1,
      resumePage: resume.page,
      resumeFrom: resume.from,
      resumeRecordedAt: resume.recordedAt,
      // The reader branches on this: a remote book streams instead of reading
      // a local file.
      source: row.source || 'local'
    };
  });
  ipcMain.handle('books:saveProgress', (e, id, page, sessionStartedAt) => {
    const ok = store.saveProgress(id, page);
    store.recordReading(id, page, sessionStartedAt || new Date().toISOString());
    return ok;
  });
  ipcMain.handle('books:readingHistory', (e, id, limit) => store.listReadingHistory(id, limit || 100));
  ipcMain.handle('books:resumePoint', (e, id) => store.resumePoint(id));
  ipcMain.handle('books:readFile', async (e, id) => {
    const row = assertBook(id);
    if (row.source === 'remote') {
      throw new Error('This book streams; open it with books:openRemote');
    }
    return fs.promises.readFile(row.path);
  });

  // ---------- cloud streaming ----------
  // Add one or more share links as streamable books. Nothing is downloaded
  // beyond a probe, and no file is written to disk.
  /**
   * Add one resolved remote file to the library, reusing any existing row.
   *
   * Deliberately does not probe: a probe costs about two seconds per file, and
   * a folder can hold hundreds. Size and type are learned when the book is
   * opened, which is the moment they are actually needed. `probeFirst` is used
   * for a single pasted link so a bad link fails immediately instead of adding
   * a row that cannot open.
   */
  async function addRemoteBook({ url, provider, remoteId, titleHint, probeFirst }) {
    // Re-adding the same link should not duplicate the row.
    const existing = store.listAll({}).find(
      (b) => b.source === 'remote' && b.remote_url === url
    );
    if (existing) {
      if (probeFirst) await assertFetchable(url);
      return existing;
    }

    let info = null;
    if (probeFirst) info = await assertFetchable(url);

    const raw = titleHint || (info && info.fileName) || 'Streamed book';
    const title = String(raw).replace(/\.pdf$/i, '') || 'Streamed book';
    const id = store.addBook({
      title,
      path: url,               // a URL, never a local file
      pageCount: null,
      sizeBytes: info ? info.length : null,
      format: 'pdf'
    });
    store.updateBook(id, {
      source: 'remote',
      remoteUrl: url,
      remoteProvider: provider,
      remoteId,
      remoteEtag: info ? info.etag || null : null
    });
    return store.getBook(id);
  }

  async function assertFetchable(url) {
    const info = await probe(url);
    if (!info.length) {
      throw new Error(
        'That link returned no file. Check the share setting is "Anyone with the link".'
      );
    }
    return info;
  }

  ipcMain.handle('stream:addLinks', async (e, links) => {
    const list = (Array.isArray(links) ? links : [links]).filter(Boolean);
    const added = [];
    const failed = [];
    for (const raw of list) {
      try {
        const normalized = normalizeShareUrl(raw);

        // A folder expands into every PDF it holds, so one link can add many
        // books. Each is resolved on its own so one bad file does not sink the
        // rest of the folder.
        if (normalized.kind === 'folder') {
          if (normalized.provider !== 'gdrive-folder') {
            throw new Error('Only Google Drive folders can be added as a whole.');
          }
          const files = await listDriveFolder(normalized.remoteId);
          for (const file of files) {
            try {
              const book = await addRemoteBook({
                url: `https://drive.google.com/uc?export=download&id=${file.id}`,
                provider: 'gdrive',
                remoteId: file.id,
                titleHint: file.name,
                probeFirst: false
              });
              added.push(book);
            } catch (err) {
              failed.push({ url: file.name || file.id, error: err.message });
            }
          }
          continue;
        }

        added.push(
          await addRemoteBook({
            url: normalized.url,
            provider: normalized.provider,
            remoteId: normalized.remoteId,
            probeFirst: true
          })
        );
      } catch (err) {
        failed.push({ url: String(raw), error: err.message });
      }
    }
    return { added, failed };
  });

  // Open (or re-attach to) a streamed book and hand the renderer a source it
  // can pass straight to pdf.js.
  ipcMain.handle('stream:open', async (e, id) => {
    const row = assertBook(id);
    if (row.source !== 'remote') throw new Error('That book is stored locally');
    if (!row.remote_url) throw new Error('This book has no link stored');

    // Drop any previous handle for this book so a reopened file starts clean.
    const prev = remoteDocs.get(id);
    if (prev) {
      prev.doc.close();
      remoteDocs.delete(id);
    }

    const { doc, descriptor } = await openRemote(row.remote_url);
    remoteDocs.set(id, { doc, descriptor, openedAt: Date.now() });

    // Books added from a folder skip the probe, so fill in the size the first
    // time they are opened.
    if (doc.length && doc.length !== row.size_bytes) {
      try {
        store.updateBook(id, { sizeBytes: doc.length });
      } catch (err) {
        /* a missing size is cosmetic */
      }
    }

    // Only plain values may cross IPC; the renderer assembles the pdf.js source
    // from these and calls stream:readRange for each window.
    return {
      id,
      length: doc.length,
      supportsRange: descriptor.supportsRange,
      fileName: descriptor.fileName,
      contentType: descriptor.contentType
    };
  });

  // pdf.js asks the main process for byte windows through this channel.
  ipcMain.handle('stream:readRange', async (e, id, begin, end) => {
    const entry = remoteDocs.get(id);
    if (!entry) throw new Error('That streamed book is not open');
    const bytes = await entry.doc.getBytes(begin, end);
    return bytes;
  });

  ipcMain.handle('stream:stats', (e, id) => {
    const entry = remoteDocs.get(id);
    if (!entry) return null;
    return {
      bytesFetched: entry.doc.fetched,
      cached: entry.doc.full ? entry.doc.full.length : entry.doc.chunks.reduce((n, c) => n + c.buffer.length, 0),
      supportsRange: entry.descriptor.supportsRange
    };
  });

  ipcMain.handle('stream:close', (e, id) => {
    const entry = remoteDocs.get(id);
    if (entry) {
      entry.doc.close();
      remoteDocs.delete(id);
    }
    return true;
  });

  ipcMain.handle('stream:isRemote', (e, id) => {
    const row = store.getBook(id);
    return !!(row && row.source === 'remote');
  });

  // ---------- bookmarks, notes, annotations ----------
  ipcMain.handle('bookmarks:add', (e, bookId, page, label) => store.addBookmark(bookId, page, label));
  ipcMain.handle('bookmarks:list', (e, bookId) => store.listBookmarks(bookId));
  ipcMain.handle('bookmarks:remove', (e, id) => store.removeBookmark(id));
  ipcMain.handle('notes:list', (e, bookId) => store.listNotes(bookId));
  ipcMain.handle('notes:add', (e, bookId, page, content) => store.addNote(bookId, page, content));
  ipcMain.handle('annotations:load', (e, bookId) => loadAnnotations(bookId, booksDir));
  ipcMain.handle('annotations:save', (e, bookId, list) => {
    saveAnnotations(bookId, Array.isArray(list) ? list : [], booksDir);
    return { ok: true };
  });

  // ---------- page editor ----------
  ipcMain.handle('editor:open', (e, id) => {
    const row = assertBook(id);
    return { id: row.id, title: row.title, pageCount: row.page_count, path: row.path };
  });
  ipcMain.handle('editor:listPages', async (e, id) => {
    const row = assertBook(id);
    const cached = thumbCache.get(id);
    if (cached && cached.path === row.path) return cached;
    const res = await listPages(row.path, { scale: 0.25 });
    thumbCache.set(id, { path: row.path, pages: res.pages });
    return res;
  });
  ipcMain.handle('editor:backup', (e, id) => backupBook(id));
  ipcMain.handle('editor:rotate', async (e, id, pages, deg) => {
    const row = assertBook(id);
    if (!Array.isArray(pages) || pages.length === 0) return { pageCount: row.page_count };
    backupBook(id);
    const r = await rotatePdf(row.path, pages, deg || 90);
    store.updateBook(id, { pageCount: r.pageCount });
    invalidateThumbs(id);
    return r;
  });
  ipcMain.handle('editor:delete', async (e, id, pages) => {
    const row = assertBook(id);
    if (!Array.isArray(pages) || pages.length === 0) return { pageCount: row.page_count };
    if (pages.length >= row.page_count) throw new Error('Cannot delete all pages');
    backupBook(id);
    const r = await deletePdfPages(row.path, pages);
    store.updateBook(id, { pageCount: r.pageCount });
    invalidateThumbs(id);
    return r;
  });
  ipcMain.handle('editor:reorder', async (e, id, newOrder) => {
    const row = assertBook(id);
    if (!Array.isArray(newOrder) || newOrder.length !== row.page_count) {
      throw new Error('Invalid page order');
    }
    backupBook(id);
    const r = await reorderPdf(row.path, newOrder);
    store.updateBook(id, { pageCount: r.pageCount });
    invalidateThumbs(id);
    return r;
  });
  ipcMain.handle('editor:extract', async (e, id, pages) => {
    const row = assertBook(id);
    if (!Array.isArray(pages) || pages.length === 0) throw new Error('No pages selected');
    const base = path.basename(row.path);
    const title = (row.title || path.basename(base, path.extname(base))) + ' (extract)';
    const destName = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${base}`;
    const destPath = path.join(booksDir, destName);
    const coverPath = path.join(booksDir, destName.replace(/\.[^.]+$/, '') + '.png');
    const r = await extractPdf(row.path, pages, destPath);
    const data = fs.readFileSync(destPath);
    const meta = await extractMetadata(new Uint8Array(data));
    writeAtomic(coverPath, (tmp) => fs.writeFileSync(tmp, meta.coverPng || placeholderCover()));
    const newId = store.addBook({
      title,
      path: destPath,
      coverPath,
      pageCount: meta.pageCount || r.pageCount,
      sizeBytes: fs.statSync(destPath).size
    });
    return store.getBook(newId);
  });
  ipcMain.handle('editor:merge', async (e, id, otherId) => {
    const cur = assertBook(id);
    const other = assertBook(otherId);
    backupBook(id);
    const tmpPath = `${cur.path}.merge-tmp`;
    const r = await mergePdfs([cur.path, other.path], tmpPath);
    try {
      fs.renameSync(tmpPath, cur.path);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch (e2) {}
      throw err;
    }
    store.updateBook(id, { pageCount: r.pageCount, sizeBytes: fs.statSync(cur.path).size });
    invalidateThumbs(id);
    return r;
  });

  ipcMain.handle('ping', () => ({ ok: true }));
  ipcMain.handle('getAppPath', () => userData);
  ipcMain.handle('window:control', (e, action) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender);
    if (!win) return false;
    if (action === 'fullscreen') { win.setFullScreen(!win.isFullScreen()); return true; }
    return false;
  });

  const closeAllStreams = () => {
    for (const [, entry] of remoteDocs) {
      try {
        entry.doc.close();
      } catch (err) {
        /* already closed */
      }
    }
    remoteDocs.clear();
  };
  app.on('before-quit', closeAllStreams);
  app.on('window-all-closed', closeAllStreams);

  return { store, booksDir, userData, closeAllStreams };
}

module.exports = { registerIpc, walkPdfs };
