// Registers every IPC handler Flipbook exposes to the renderer.
// Extracted from main.js so the visual-QA harness (tools/shoot.js) can drive the
// real UI through the same code path instead of stubbing anything.
const { app, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./store');
const {
  importPdf,
  removePdf,
  getBooksDir,
  extractMetadata,
  placeholderCover,
  writeAtomic
} = require('./books');
const {
  isCloud,
  isCloudFolder,
  exists,
  removeEntry,
  deleteEntry,
  removeFolderEntry,
  deleteFolderEntry,
  capabilitiesFor,
  folderCapabilitiesFor,
  describeState
} = require('./library-files');
const { rotatePdf, deletePdfPages, reorderPdf, extractPdf, mergePdfs, listPages } = require('./editor');
const { loadAnnotations, saveAnnotations } = require('./annotations');
const { openRemote, normalizeShareUrl, probe, pdfSource, listDriveFolder } = require('./stream');
const { resolveFolder, resolveChildFolder, listLocalFolder, encodeBookmark, isReadable } = require('./folders');
const {
  createOfflineDownloader,
  revalidateAll,
  removeOfflineCopy,
  offlineUsage,
  offlineDirFor
} = require('./offline');
const { describeStorage, resolveReadPath } = require('./storage');

function walkPdfs(dir, { recursive = true, all = false } = {}) {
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
    if (entry.isDirectory()) {
      if (recursive) out.push(...walkPdfs(p, { recursive, all }));
      continue;
    }
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (all ? isReadable(entry.name) : lower.endsWith('.pdf')) out.push(p);
  }
  return out;
}

/**
 * Does this build support security-scoped bookmarks?
 *
 * Electron only returns bookmark blobs from a native dialog when the app runs
 * as a Mac App Store build on macOS; elsewhere `securityScopedBookmarks`
 * yields nothing and asking for it does not help. Detection, not optimism: we
 * only request bookmarks when they can actually be produced, and fall back to
 * the plain path otherwise (which is what works in a normal build).
 */
function supportsScopedBookmarks() {
  if (process.platform !== 'darwin') return false;
  if (process.mas !== true) return false;
  try {
    const { app } = require('electron');
    return typeof app.startAccessingSecurityScopedResource === 'function';
  } catch (err) {
    return false;
  }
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

  // Offline copies of cloud books live in <project>/.flipbook/offline, kept
  // apart from the library's own book store and from application code. This
  // downloader is the only writer of the offline_* columns.
  const offlineDir = offlineDirFor(path.resolve(__dirname, '..'));

  const broadcast = (channel, payload) => {
    for (const win of require('electron').BrowserWindow.getAllWindows()) {
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    }
  };

  const offline = createOfflineDownloader({
    dir: offlineDir,
    onProgress: (payload) => broadcast('storage:progress', payload),
    onChange: (bookId, row) => {
      if (!row) return;
      broadcast('storage:changed', { bookId, storage: describeStorage(row) });
    }
  });

  // Reconcile at startup: a copy deleted in Finder, a file that changed size,
  // or a download cut short by a crash must never read as available offline.
  try {
    revalidateAll({ store, dir: offlineDir, isDownloading: offline.isDownloading });
  } catch (err) {
    if (!quiet) console.error('offline reconcile failed:', err.message);
  }

  const assertBook = (id) => {
    const row = store.getBook(id);
    if (!row) throw new Error('Book not found: ' + id);
    return row;
  };

  // What the last delete moved to the Trash, so a mistake can be described
  // precisely (and found in Finder) instead of just reported as "deleted".
  let lastTrashed = null;

  /** Release any live streamed handle for a book before its row goes away. */
  const closeStreamFor = (id) => {
    const entry = remoteDocs.get(id);
    if (entry) {
      try {
        entry.doc.close();
      } catch (err) {
        /* already closed */
      }
      remoteDocs.delete(id);
    }
  };

  /** Tell the window the library changed underneath it. */
  const notifyLibraryChanged = () => {
    for (const win of require('electron').BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('library:changed');
    }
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
  // Legacy path kept for callers of the old channel; it now routes through the
  // same guarded implementation as the two explicit operations below.
  ipcMain.handle('books:remove', (e, id) => removePdf(store, id));
  // ---------- removing and deleting ----------
  // Two operations, two channels, one guard. `library:remove` drops the entry;
  // `library:delete` moves the file to the macOS Trash and then drops it. A
  // cloud book is refused by both, in the main process, from its own row.

  const trashedCopy = (p) => shell.trashItem(p);

  /** What this book can do, so the UI offers only actions that would succeed. */
  ipcMain.handle('library:capabilities', (e, id) => {
    const row = store.getBook(id);
    if (!row) throw new Error('Book not found: ' + id);
    return capabilitiesFor(row);
  });

  ipcMain.handle('library:remove', (e, id) => {
    const row = store.getBook(id);
    if (isCloud(row)) {
      throw new Error(
        'This book streams from a link. Removing it would remove the only reference to a file that does not live on this Mac.'
      );
    }
    // A book the reader still has open is closed first, so nothing is left
    // holding a handle to a file we are about to remove.
    closeStreamFor(id);
    invalidateThumbs(id);
    const result = removeEntry({ store, booksDir, row });
    notifyLibraryChanged();
    return result;
  });

  ipcMain.handle('library:delete', async (e, id) => {
    const row = store.getBook(id);
    if (isCloud(row)) {
      throw new Error(
        'A cloud original is never deleted from Flipbook. Remove the entry, or discard the offline copy, instead.'
      );
    }
    closeStreamFor(id);
    const result = await deleteEntry({ store, booksDir, row, trash: trashedCopy });
    invalidateThumbs(id);
    notifyLibraryChanged();
    if (result.trashed.length) {
      lastTrashed = { id: row.id, title: row.title, paths: result.trashed, at: Date.now() };
    }
    return result;
  });

  /** Download a cloud book so it reads with no connection. */
  ipcMain.handle('library:downloadOffline', async (e, id) => {
    const row = assertBook(id);
    if (!isCloud(row)) throw new Error('That book is already stored on this Mac.');
    const updated = await offline.downloadOffline({ store, dir: offlineDir }, id);
    if (updated && updated.offline_error) throw new Error(updated.offline_error);
    notifyLibraryChanged();
    return { ok: true, id, bytes: updated ? updated.offline_copy_bytes : null };
  });

  /**
   * File state for a list of books, in one round trip.
   * The library asks once per render instead of once per card.
   */
  ipcMain.handle('library:fileStates', (e, ids) => {
    const out = {};
    for (const id of Array.isArray(ids) ? ids : []) {
      const row = store.getBook(id);
      if (!row) continue;
      out[id] = describeState(row);
    }
    return out;
  });

  ipcMain.handle('library:lastTrashed', () => lastTrashed);

  ipcMain.handle('library:revealInFinder', (e, id) => {
    const row = assertBook(id);
    if (isCloud(row)) {
      if (!row.offline_copy_path || !exists(row.offline_copy_path)) {
        throw new Error('There is no offline copy to show');
      }
      shell.showItemInFolder(row.offline_copy_path);
      return true;
    }
    if (!exists(row.path)) throw new Error('That file is no longer at its original location');
    shell.showItemInFolder(row.path);
    return true;
  });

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

  // ---------- folder links: real directories, not static entries ----------
  //
  // Adding a folder makes it a library entry with a saved location, so it can
  // be opened, browsed and re-read on the next launch. The bookmark is what
  // survives a restart on macOS, where a path alone is not permission to read
  // Documents, Desktop or Downloads.

  /** Register one filesystem path as a browseable folder entry. */
  async function addLocalFolderLink(targetPath, { bookmark = null, parentId = null } = {}) {
    const resolved = path.resolve(String(targetPath));
    const stat = await fs.promises.stat(resolved);
    if (!stat.isDirectory()) {
      throw new Error('That is a file, not a folder. Add it as a book instead.');
    }

    let encoded = bookmark;
    if (!encoded) encoded = makeBookmarkForPath(resolved);

    const { id, created } = store.addFolderLink({
      name: path.basename(resolved) || resolved,
      path: resolved,
      bookmark: encoded,
      kind: 'local',
      parentId
    });

    // Prove the folder is readable right now. A folder the app cannot read is
    // still added — the user chose it — but they are told immediately instead
    // of discovering a permission wall on first click.
    const probeListing = await listLocalFolder(store.getFolder(id));
    return {
      folder: store.getFolder(id),
      created,
      state: probeListing.state,
      message: probeListing.message,
      itemCount: (probeListing.folders || []).length + (probeListing.files || []).length
    };
  }

  /**
   * Create a security-scoped bookmark for a path.
   * Electron only exposes this on macOS; elsewhere the plain path is enough.
   */
  function makeBookmarkForPath(targetPath) {
    // A bookmark can only be minted by the native picker (see
    // folders:addFromDialog). For a path we were handed there is nothing to
    // create, so the path is stored and used directly; a permission wall
    // surfaces as `denied` with a Relocate action rather than a silent failure.
    void targetPath;
    return null;
  }

  ipcMain.handle('folders:addLink', async (e, input) => {
    const raw = String(input == null ? '' : input).trim();
    if (!raw) throw new Error('Paste a folder path or a folder link.');

    // A pasted https:// Drive folder link becomes a cloud folder entry.
    if (/^https?:\/\//i.test(raw)) {
      const normalized = normalizeShareUrl(raw);
      if (normalized.kind !== 'folder') {
        throw new Error('That is a file link, not a folder link. Add it from Import → From a Link.');
      }
      if (normalized.provider !== 'gdrive-folder') {
        throw new Error('Only Google Drive folders can be added as a link.');
      }
      const remoteId = normalized.remoteId;
      const { id, created } = store.addFolderLink({
        name: 'Drive folder',
        provider: 'gdrive',
        remoteId,
        kind: 'cloud'
      });
      // One request both proves access and tells us what is inside, so the
      // entry is never shown as an empty folder that later turns out to hold
      // books.
      const listing = await resolveFolder(store.getFolder(id));
      return {
        folder: store.getFolder(id),
        created,
        state: listing.state,
        message: listing.message,
        itemCount: (listing.folders || []).length + (listing.files || []).length
      };
    }

    // A filesystem path.
    const cleaned = raw.startsWith('file://') ? require('node:url').fileURLToPath(raw) : raw;
    return addLocalFolderLink(cleaned);
  });

  /** Open the native folder picker and register the chosen directory. */
  ipcMain.handle('folders:addFromDialog', async () => {
    const wantBookmark = supportsScopedBookmarks();
    const r = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: 'Add a Folder to Your Library',
      buttonLabel: 'Add Folder',
      // Only requested where it works; see supportsScopedBookmarks().
      securityScopedBookmarks: wantBookmark
    });
    if (r.canceled || !r.filePaths.length) return null;

    // The picker is the only place macOS will mint a bookmark for a location,
    // so when one comes back we store it: that is what makes the folder
    // reachable again after a restart without a permission prompt.
    const bookmark = wantBookmark && Array.isArray(r.bookmarks) ? r.bookmarks[0] : null;
    return addLocalFolderLink(r.filePaths[0], { bookmark: bookmark || null });
  });

  /** Resolve a folder into its current, real contents. */
  ipcMain.handle('folders:resolve', async (e, id) => {
    const folder = store.getFolder(id);
    if (!folder) throw new Error('That folder is not in your library.');
    const listing = await resolveFolder(folder);
    store.touchFolder(id);
    return {
      id: folder.id,
      name: folder.name,
      kind: folder.kind,
      path: folder.path,
      provider: folder.provider,
      remoteId: folder.remote_id,
      trail: [
        ...store.folderTrail(id).map((f) => ({ id: f.id, name: f.name, kind: f.kind, path: f.path })),
        ...(listing.trail ? listing.trail.slice(1) : [])
      ],
      ...listing
    };
  });

  /**
   * Resolve a child folder that is not itself a stored row.
   *
   * Navigating into a subfolder is browsing a directory the parent already
   * granted access to, so it does not need its own database row. The renderer
   * passes the parent id plus either a path, a relative name, or, for cloud folders, the
   * child's remote id.
   */
  ipcMain.handle('folders:resolveChild', async (e, parentId, child) => {
    const parent = store.getFolder(parentId);
    if (!parent) throw new Error('That folder is not in your library.');
    return resolveChildFolder(parent, child);
  });

  /** Remove a folder entry. Nothing on disk or in the cloud is touched. */
  ipcMain.handle('folders:removeLink', (e, id) => {
    const folder = store.getFolder(id);
    if (!folder) return false;
    const result = removeFolderEntry({ store, folder });
    notifyLibraryChanged();
    return result;
  });

  /** Delete a local folder: moves to macOS Trash, then drops entry. */
  ipcMain.handle('folders:deleteLink', async (e, id) => {
    const folder = store.getFolder(id);
    if (!folder) throw new Error('Folder not found: ' + id);
    const result = await deleteFolderEntry({ store, booksDir, folder, trash: trashedCopy });
    notifyLibraryChanged();
    return result;
  });

  /** Folder capabilities for context menus and visual affordances. */
  ipcMain.handle('folders:capabilities', (e, id) => {
    const folder = store.getFolder(id);
    if (!folder) throw new Error('Folder not found: ' + id);
    return folderCapabilitiesFor(folder);
  });

  /** Native macOS confirmation dialog for destructive actions. */
  ipcMain.handle('dialog:confirmDelete', async (e, { title, path: itemPath, isFolder = false }) => {
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.fromWebContents(e.sender);
    const itemType = isFolder ? 'folder' : 'file';
    const result = await dialog.showMessageBox(win || undefined, {
      type: 'warning',
      buttons: ['Move to Trash', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      message: `Move “${title}” to the Trash?`,
      detail: `The ${itemType} at “${itemPath || title}” will be moved to the macOS Trash and removed from Flipbook. You can put it back from Finder.`
    });
    return result.response === 0;
  });

  ipcMain.handle('folders:renameLink', (e, id, name) => {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('A folder name is required');
    return store.updateFolder(id, { name: clean });
  });

  /**
   * Open the folder in Finder. Used by the folder context menu so the real
   * directory is one click away, which is the honest answer to "is this a real
   * folder?"
   */
  ipcMain.handle('folders:revealInFinder', async (e, id) => {
    const folder = store.getFolder(id);
    if (!folder || !folder.path) return false;
    const { shell } = require('electron');
    shell.showItemInFolder(folder.path);
    return true;
  });

  /** Add every readable book inside a folder entry to the library. */
  ipcMain.handle('folders:importContents', async (e, id, opts) => {
    const folder = store.getFolder(id);
    if (!folder) throw new Error('That folder is not in your library.');
    const recursive = !!(opts && opts.recursive);
    const imported = [];
    let failed = 0;

    if (folder.provider) {
      const listing = await resolveFolder(folder);
      if (listing.state !== 'ok') throw new Error(listing.message || 'That folder could not be read.');
      for (const f of listing.files) {
        if (!f.readable) continue;
        try {
          imported.push(await addRemoteBook({
            url: f.url,
            provider: folder.provider,
            remoteId: f.remoteId,
            titleHint: f.name,
            probeFirst: false
          }));
        } catch (err) {
          failed++;
        }
      }
      return { imported, failed };
    }

    const pdfs = walkPdfs(folder.path, { recursive, all: true });
    for (const p of pdfs) {
      try {
        imported.push(await importPdf(store, p, booksDir));
      } catch (err) {
        failed++;
      }
    }
    return { imported, failed };
  });

  /** List every folder entry currently in the library. */
  ipcMain.handle('folders:listLinks', () => {
    return store.listRootFolders().map((f) => ({
      id: f.id,
      name: f.name,
      kind: f.kind,
      path: f.path,
      provider: f.provider,
      remoteId: f.remote_id,
      lastOpenedAt: f.last_opened_at
    }));
  });

  // ---------- reading ----------
  ipcMain.handle('books:open', (e, id) => {
    const row = assertBook(id);
    const resume = store.resumePoint(id);

    // Offline-first: when a validated copy is on disk it is the read path,
    // whether or not the network is up. Anything else streams.
    const storage = describeStorage(row);
    const readPath = resolveReadPath(row, storage);
    const offlineRead = !!(readPath && readPath.via === 'offline-copy');
    return {
      id: row.id,
      path: row.path,
      title: row.title,
      pageCount: row.page_count,
      lastPage: row.last_page || 1,
      resumePage: resume.page,
      resumeFrom: resume.from,
      resumeRecordedAt: resume.recordedAt,
      // The reader branches on readVia. `source` is kept for older callers.
      source: offlineRead ? 'local' : (row.source || 'local'),
      origin: storage.origin,
      availability: storage.availability,
      readVia: readPath ? readPath.via : 'stream',
      offlineState: storage.offlineState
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
    // The offline copy is read like any local file, so nothing downstream has
    // to know where the bytes came from.
    const readPath = resolveReadPath(row);
    if (!readPath) {
      throw new Error('This book has no readable file. Make it available offline, or check its link.');
    }
    if (readPath.via === 'stream') {
      throw new Error('This book streams and has no offline copy yet. Use “Make Available Offline” first.');
    }
    return fs.promises.readFile(readPath.path);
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
      // `origin` is the authoritative storage fact (see
      // docs/flipbook-feature-contract.md §2.1); `source` is kept in step only
      // because older rows and the legacy IPC predicates still read it.
      origin: 'remote',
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
    if (info.length === 0) {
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

        // A folder link becomes a real, browseable folder entry. It is not
        // expanded into loose rows: the folder keeps its identity so its
        // contents, subfolders included, can be navigated inside Flipbook.
        if (normalized.kind === 'folder') {
          if (normalized.provider !== 'gdrive-folder') {
            throw new Error('Only Google Drive folders can be added as a whole.');
          }
          const { id, created } = store.addFolderLink({
            name: 'Drive folder',
            provider: 'gdrive',
            remoteId: normalized.remoteId,
            kind: 'cloud'
          });
          // Prove access now so a private folder fails here rather than on a
          // later click.
          const listing = await resolveFolder(store.getFolder(id));
          if (listing.state !== 'ok' && created) {
            store.deleteFolder(id);
            throw new Error(listing.message || 'That folder could not be read.');
          }
          added.push({ ...store.getFolder(id), isFolderEntry: true });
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
    if (!entry) {
      // pdf.js can still ask for a window while the reader is tearing down.
      // Answer with nothing rather than logging an error for a book the user
      // has already closed.
      return new Uint8Array(0);
    }
    return entry.doc.getBytes(begin, end);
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

  // ---------- offline copies ----------
  // "Make Available Offline": pull the cloud file once into
  // <project>/.flipbook/offline and map it to the library entry.
  ipcMain.handle('offline:download', async (e, id) => {
    const row = assertBook(id);
    const updated = await offline.downloadOffline({ store, dir: offlineDir }, id);
    notifyLibraryChanged();
    return updated || store.getBook(id);
  });
  ipcMain.handle('offline:cancel', (e, id) => {
    assertBook(id);
    const ok = offline.cancelDownload(id);
    notifyLibraryChanged();
    return ok;
  });
  ipcMain.handle('offline:remove', (e, id) => {
    assertBook(id);
    // Only the cached bytes go: the cloud original, the row and everything
    // anchored to it are left exactly as they were.
    const result = removeOfflineCopy(
      {
        store,
        dir: offlineDir,
        cancelDownload: offline.cancelDownload,
        onChange: (bookId, row) => {
          if (!row) return;
          broadcast('storage:changed', { bookId, storage: describeStorage(row) });
        }
      },
      id
    );
    notifyLibraryChanged();
    return { ...result, book: store.getBook(id) };
  });
  ipcMain.handle('offline:usage', () => offlineUsage(store));
  ipcMain.handle('offline:status', (e, id) => {
    const row = assertBook(id);
    const storage = describeStorage(row);
    return {
      bookId: row.id,
      state: storage.offlineState,
      availability: storage.availability,
      hasOfflineCopy: storage.hasOfflineCopy,
      downloading: offline.isDownloading(row.id),
      bytes: row.offline_copy_bytes || null,
      path: row.offline_copy_path || null,
      at: row.offline_copy_at || null,
      error: row.offline_error || null
    };
  });
  ipcMain.handle('offline:dir', () => offlineDir);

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

  /**
   * Open a book found inside a folder entry, by path.
   *
   * A file inside a browsing session is not a library row and does not need to
   * become one: it is imported (which copies it into the managed library, the
   * same way any import works) and then opened. That keeps one code path for
   * reading, so a folder-opened book supports the reader, annotations and the
   * page editor exactly like an imported one.
   */
  ipcMain.handle('folders:openFile', async (e, folderId, relativeOrName) => {
    const folder = store.getFolder(folderId);
    if (!folder) throw new Error('That folder is not in your library.');
    const requested = String(relativeOrName || '');
    if (!requested) throw new Error('No file was named.');

    if (folder.provider) {
      const url = `https://drive.google.com/uc?export=download&id=${requested}&confirm=t`;
      return addRemoteBook({
        url,
        provider: folder.provider,
        remoteId: requested,
        probeFirst: true
      });
    }

    // Keep the read inside the folder the user opened.
    const parentPath = path.resolve(folder.path);
    const target = path.isAbsolute(requested)
      ? path.resolve(requested)
      : path.resolve(parentPath, requested);
    const rel = path.relative(parentPath, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('That file is outside the folder you opened.');
    }
    if (!isReadable(path.basename(target))) {
      throw new Error('Flipbook can only open PDF and EPUB files.');
    }
    if (!fs.existsSync(target)) {
      throw new Error('That file is no longer in the folder.');
    }

    // Reuse the row if this exact file was already imported.
    const existing = store.listAll({}).find((b) => b.source !== 'remote' && b.path && (b.path === target || b.title === path.basename(target, path.extname(target))));
    if (existing && fs.existsSync(existing.path)) return existing;

    return importPdf(store, target, booksDir);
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
    // In-flight downloads are aborted and their partials removed: a .part that
    // survives a quit would boot as a phantom download.
    offline.shutdown();
  };
  app.on('before-quit', closeAllStreams);
  app.on('window-all-closed', closeAllStreams);

  return { store, booksDir, userData, closeAllStreams };
}

module.exports = { registerIpc, walkPdfs, supportsScopedBookmarks };
