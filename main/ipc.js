// Registers every IPC handler Flipbook exposes to the renderer.
// Extracted from main.js so the visual-QA harness (tools/shoot.js) can drive the
// real UI through the same code path instead of stubbing anything.
const { app, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./store');
const {
  getLibrarySummary,
  createBackup,
  inspectBackup,
  restoreBackup
} = require('./backup-service');
const { BACKUP_FILE_EXTENSION } = require('./backup-format');
const {
  importPdf,
  removePdf,
  getBooksDir,
  extractMetadata,
  placeholderCover,
  writeAtomic,
  findSameFile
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
const { rotatePdf, deletePdfPages, reorderPdf, extractPdf, mergePdfs, listPages, extractTextPdf } = require('./editor');
const { createRemoteCache } = require('./remote-cache');
const { createStreamMetrics } = require('./remote-metrics');
const { loadAnnotations, saveAnnotations } = require('./annotations');
const {
  detectAgents,
  verifyAgent,
  saveAgentConfig,
  startOrganizeSession,
  cancelOrganizeSession,
  applyCategorizationProposal
} = require('./agent-runner');
const { createAutoOrganizer } = require('./auto-organize');
const { createThumbnailManager } = require('./thumbnails');
const { createScheduler } = require('./scheduler');
const { createMemoryBudget } = require('./memory-budget');
const { createMetrics } = require('./perf');
const { createWorkspaceStore, registerSessionIpc } = require('./session');
const { createWorkspaceStore: createResearchWorkspaceStore } = require('./workspace/store');
const { createRelationshipEngine } = require('./workspace/relationships');
const { registerWorkspaceIpc } = require('./workspace/ipc');
const { openRemote, revalidate, normalizeShareUrl, probe, pdfSource, listDriveFolder, FULL_OPEN_WINDOW } = require('./stream');
const { resolveFolder, resolveChildFolder, listLocalFolder, encodeBookmark, isReadable } = require('./folders');
const {
  createOfflineDownloader,
  revalidateAll,
  removeOfflineCopy,
  offlineUsage,
  offlineDirFor
} = require('./offline');
const { describeStorage, resolveReadPath } = require('./storage');
const { homeSnapshot } = require('./library-query');
const { createArxivService } = require('./arxiv/service');
const { ArxivError } = require('./arxiv/client');
const { createAnnasService } = require('./annas/service');
const { createZlibService } = require('./zlib/service');
const { registerZlibIpc } = require('./zlib/ipc');
const { createFinderService } = require('./finder');
const { createResearchService } = require('./research/service');
const { registerResearchIpc } = require('./research/ipc');
const { FinderError } = require('./finder/errors');
const { AnnasError, asAnnasError } = require('./annas/client');
const { createQuelleService } = require('./quelle/service');
const { registerQuelleIpc } = require('./quelle/ipc');
const { createAiService } = require('./ai/service');
const { createCanvasFactory } = require('./thumb/transport');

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
    let isDir = entry.isDirectory();
    let isFil = entry.isFile();
    if (!isDir && !isFil && entry.isSymbolicLink()) {
      try {
        const st = fs.statSync(p);
        isDir = st.isDirectory();
        isFil = st.isFile();
      } catch (_) {}
    }
    if (isDir) {
      if (recursive) out.push(...walkPdfs(p, { recursive, all }));
      continue;
    }
    if (!isFil) continue;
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
function registerIpc({ quiet = false, metrics: injectedMetrics = null, scheduler: injectedScheduler = null } = {}) {
  const userData = app.getPath('userData');
  const booksDir = getBooksDir(userData);
  const store = createStore(path.join(userData, 'flipbook.db'));

  // Phase-3 research workspace state: collections, relationships, research
  // notes, page history and cross-document search. Its schema is additive (see
  // main/workspace/schema.js), so an existing library is upgraded in place.
  const researchWorkspace = createResearchWorkspaceStore({ db: store.getDb() });
  const relationships = createRelationshipEngine({ db: store.getDb() });

  // Tab workspace persistence lives in its own module: it is the only state
  // Flipbook writes outside the library database, and it has to be atomic.
  const workspaceStore = registerSessionIpc({ store: createWorkspaceStore({ dir: userData }) });

  const thumbCache = new Map();

  // Open remote documents, keyed by book id. Only live handles live here; the
  // bytes are released as soon as the reader closes the book.
  const remoteDocs = new Map();

  // Segment cache for cloud documents. This is *not* an offline copy: it is a
  // byte-range cache that survives restarts so a second open of the same
  // document costs one conditional request instead of a full download. Offline
  // copies stay in main/offline.js and are still the only thing that may mark a
  // book as available offline.
  const remoteCache = createRemoteCache({
    dir: path.join(userData, 'remote-cache'),
    log: () => {}
  });

  // Per-book streaming metrics, so the reader can show real numbers and the
  // benchmark harness can compare against docs/benchmarks/baseline.json.
  const streamMetrics = new Map();

  // Process-wide performance plumbing. One metrics registry, one memory budget
  // and one scheduler are shared by everything that runs in the background —
  // thumbnails are a client of them, not a parallel system.
  //
  // `main.js` creates the registry before the window exists so it can record
  // startup marks along the boot path. When it passes that registry in, the IPC
  // surface reports the same numbers the boot path wrote; creating a second one
  // here would make `perf:summary` silently disagree with the startup timing it
  // is supposed to expose.
  const metrics = injectedMetrics || createMetrics();
  const memoryBudget = createMemoryBudget({ metrics });
  memoryBudget.start();
  const processScheduler = injectedScheduler || createScheduler({
    metrics,
    memory: memoryBudget,
    maxQueueDepth: 4000
  });

  // One thumbnail engine for the whole process. It owns first-page rendering
  // and the L1/L2/L3 caches, and schedules its work through the shared
  // scheduler above; the adapter below only translates its results into the
  // shapes older call sites expect.
  const thumbnailManager = createThumbnailManager({
    userData,
    booksDir,
    store,
    openRemote,
    getOpenDoc: (id) => remoteDocs.get(id),
    scheduler: processScheduler,
    memory: memoryBudget,
    metrics
  });
  const thumbnailEngine = thumbnailManager.engine;
  const invalidateThumbs = (id) => {
    thumbCache.delete(id);
    thumbnailManager.invalidate(id);
  };

  // Offline copies of cloud books live in <userData>/offline, beside the book
  // store and the database. They must not sit next to the application code:
  // inside a packaged .app that location is inside app.asar, which is read-only
  // and not a directory that can be created. During development the project
  // root and the userData directory are different places, so this follows the
  // app rather than the checkout. This downloader is the only writer of the
  // offline_* columns.
  const offlineDir = process.env.FLIPBOOK_OFFLINE_DIR
    ? path.resolve(process.env.FLIPBOOK_OFFLINE_DIR)
    : path.join(userData, 'offline');

  const broadcast = (channel, payload) => {
    for (const win of require('electron').BrowserWindow.getAllWindows()) {
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    }
  };

  // Automatic organization. It is created here — after the store and the
  // window channel exist — so an import anywhere in this file can schedule one
  // run without knowing anything about agents.
  const autoOrganizer = createAutoOrganizer({
    store,
    userDataPath: userData,
    onChange: () => {
      broadcast('library:changed');
      broadcast('archives:changed');
    },
    onStatus: (status) => broadcast('ai:autoStatus', status)
  });

  /** Queue an automatic pass after a burst of imports settles. */
  const scheduleAutoOrganize = (reason) => {
    try {
      autoOrganizer.schedule(reason);
    } catch (_) {}
  };

  const offline = createOfflineDownloader({
    dir: offlineDir,
    onProgress: (payload) => broadcast('storage:progress', payload),
    onChange: (bookId, row) => {
      if (!row) return;
      broadcast('storage:changed', { bookId, storage: describeStorage(row) });
    }
  });

  // The arXiv service owns every request to export.arxiv.org and every file it
  // downloads. It is constructed here because it needs the same store, the same
  // progress channel and the same thumbnail engine as the rest of the app: a
  // paper is a book, so it uses the book machinery rather than a parallel one.
  const research = createArxivService({
    store,
    userData,
    thumbnails: { request: (id) => thumbnailManager.getThumbnailForBook(id) },
    onProgress: (payload) => broadcast('research:progress', payload),
    onChange: (bookId) => {
      broadcast('library:changed');
      if (bookId) {
        const row = store.getBook(bookId);
        if (row) broadcast('research:changed', { bookId, book: row, paper: store.getPaperMeta(bookId) });
      }
    },
    log: quiet ? () => {} : (msg) => console.log('[arxiv]', msg)
  });

  // Anna's Archive. Same shape as the arXiv service: it owns the only code that
  // talks to that mirror, it needs the store and the thumbnail engine because an
  // acquisition is a book, and it reports progress on its own channel.
  const acquisition = createAnnasService({
    store,
    userData,
    thumbnails: { request: (id) => thumbnailManager.getThumbnailForBook(id) },
    onProgress: (payload) => broadcast('annas:progress', payload),
    onChange: (payload) => {
      broadcast('library:changed');
      broadcast('annas:changed', payload || {});
    },
    log: quiet ? () => {} : (msg) => console.log('[annas]', msg)
  });

  // Z-Library. Same shape again, with one difference that matters: this service
  // can download a file, so it owns the credential (Keychain), the destination
  // path and the integrity check, and the research module only ever sees its
  // read-only search surface.
  const zlib = createZlibService({
    store,
    userData,
    thumbnails: { request: (id) => thumbnailManager.getThumbnailForBook(id) },
    onProgress: (payload) => broadcast('zlib:progress', payload),
    onChange: (payload) => {
      broadcast('library:changed');
      broadcast('zlib:changed', payload || {});
    },
    log: quiet ? () => {} : (msg) => console.log('[zlib]', msg)
  });
  registerZlibIpc({
    ipcMain,
    service: zlib,
    shell,
    log: quiet ? () => {} : (msg) => console.log('[zlib]', msg)
  });

  // Quelle. A Python CLI, so the service owns the runtime discovery and the
  // subprocess boundary; it needs the same store and progress channel as every
  // other section, and it writes into the same library rows.
  const publications = createQuelleService({
    store,
    userData,
    resourcesPath: process.resourcesPath,
    onProgress: (payload) => broadcast('quelle:progress', payload),
    onChange: (bookId) => {
      broadcast('library:changed');
      if (bookId) broadcast('quelle:changed', { bookId });
    },
    log: quiet ? () => {} : (msg) => console.log('[quelle]', msg)
  });
  registerQuelleIpc({
    ipcMain,
    service: publications,
    shell,
    dialog,
    BrowserWindow: require('electron').BrowserWindow,
    broadcast
  });

  // PDF Finder (ZotFetch's pipeline, native). It finds an open PDF through the
  // configured sources, validates it, downloads it, and registers it as an
  // ordinary book. Like every other service here it owns its network access and
  // writes only through the store, so the renderer never sees a raw response or
  // a file path it chose itself.
  const finder = createFinderService({
    store,
    userData,
    thumbnails: { request: (id) => thumbnailManager.getThumbnailForBook(id) },
    onProgress: (payload) => broadcast('finder:progress', payload),
    onChange: (payload) => {
      broadcast('library:changed');
      broadcast('finder:changed', payload || {});
    },
    log: quiet ? () => {} : (msg) => console.log('[finder]', msg)
  });

  // Research Discovery. Reads the metadata the layers above already resolved and
  // turns it into related/foundational/citing work. It shares the finder's HTTP
  // client (and therefore its per-domain pacing), reads keys from the Keychain,
  // and uses the existing AI provider manager for the analyst — no local model is
  // downloaded and no second network stack is introduced.
  let discovery = null;
  // The analyst needs the provider manager, and the AI service is constructed
  // below this block. A holder keeps the getter safe at construction time, when
  // `aiService` itself is still in its temporal dead zone.
  let aiServiceRef = null;
  try {
    discovery = createResearchService({
      store,
      userData,
      broadcast,
      ai: {
        get providers() {
          return aiServiceRef ? aiServiceRef.providers : null;
        }
      },
      // Two functions only: does an account exist, and search the catalogue.
      // Discovery has no path to a download or to a credential from here.
      zlibClient: {
        configured: () => zlib.isConfigured(),
        search: (params) => zlib.discoverySearch(params)
      },
      log: quiet ? () => {} : (msg) => console.log('[research]', msg)
    });
  } catch (err) {
    // Discovery is additive. A failure to construct it must not stop the app
    // opening a PDF, so it degrades to "research unavailable" in the UI.
    if (!quiet) console.error('research service unavailable:', err.message);
    discovery = null;
  }

  if (discovery) {
    registerResearchIpc({
      ipcMain,
      service: discovery,
      shell,
      log: quiet ? () => {} : (msg) => console.log('[research]', msg)
    });
  }

  // Reconcile at startup: a copy deleted in Finder, a file that changed size,
  // or a download cut short by a crash must never read as available offline.
  try {
    revalidateAll({ store, dir: offlineDir, isDownloading: offline.isDownloading });
  } catch (err) {
    if (!quiet) console.error('offline reconcile failed:', err.message);
  }

  // Thumbnail completion is announced, not broadcast as a library change.
  // Coalesced per tick so a burst of forty finished previews is one message.
  let pendingThumbEvents = [];
  let thumbFlushTimer = null;
  thumbnailEngine.on((event) => {
    if (!event || (event.type !== 'ready' && event.type !== 'failed')) return;
    pendingThumbEvents.push(event);
    if (thumbFlushTimer) return;
    thumbFlushTimer = setTimeout(() => {
      thumbFlushTimer = null;
      const batch = pendingThumbEvents;
      pendingThumbEvents = [];
      if (batch.length === 0) return;
      for (const win of require('electron').BrowserWindow.getAllWindows()) {
        if (win && !win.isDestroyed()) win.webContents.send('thumbnails:events', batch);
      }
    }, 60);
    if (typeof thumbFlushTimer.unref === 'function') thumbFlushTimer.unref();
  });

  // Thumbnail generation for the library runs behind the UI, at the lowest
  // priority, after the window has had time to paint. It deliberately does not
  // re-render the library: each finished thumbnail is announced on its own
  // channel so the renderer can patch one card instead of the whole grid.
  if (!process.env.FLIPBOOK_DISABLE_THUMBNAIL_WARMUP) {
    setTimeout(() => {
      thumbnailManager.reconcileLibraryThumbnails({
        includeRemote: false
      }).catch((err) => {
        if (!quiet) console.error('thumbnail warmup failed:', err.message);
      });
    }, 1200).unref?.();
  }

  // Background incremental content indexing: extract and index text for unindexed or modified files
  let isIndexingInProgress = false;
  async function triggerBackgroundIndexing() {
    if (isIndexingInProgress) return;
    isIndexingInProgress = true;
    try {
      const pending = store.listPendingIndexBooks();
      for (const item of pending) {
        if (!item.path || !fs.existsSync(item.path)) continue;
        if (item.origin === 'remote' && item.offline_state !== 'complete') continue;
        if (item.format === 'pdf') {
          try {
            const pages = await extractTextPdf(item.path);
            store.indexBookPages(item.id, pages);
          } catch (_) {}
        }
        await new Promise((r) => setTimeout(r, 20));
      }
    } catch (_) {
    } finally {
      isIndexingInProgress = false;
    }
  }

  setTimeout(() => {
    triggerBackgroundIndexing();
  }, 1000);

  const assertBook = (id) => {
    let row = store.getBook(id);
    if (!row) throw new Error('Book not found: ' + id);
    if (row.path && !fs.existsSync(row.path) && row.source !== 'remote' && row.origin !== 'remote') {
      const resolved = store.resolveBookForFile({
        path: row.path,
        title: row.title,
        sizeBytes: row.size_bytes,
        pageCount: row.page_count
      });
      if (resolved) row = resolved;
    }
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
      // The segment cache index must be flushed before the handle goes away, or
      // the next open re-downloads what is already on disk.
      if (entry.cache && entry.cache.flush) entry.cache.flush().catch(() => {});
      remoteDocs.delete(id);
      streamMetrics.delete(id);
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
  /**
   * Import one file into the library.
   *
   * Returns `{ book, reason }` and never throws: a file that cannot be imported
   * is a described outcome the person can act on, and an import that failed
   * silently was the whole complaint this report started from. Re-importing a
   * file already in the library is a success that reuses the existing row, not a
   * duplicate.
   */
  async function importOne(filePath) {
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return { book: null, reason: 'That file did not arrive with a location Flipbook can read. Use Import… and pick it in the panel.' };
    }
    if (!filePath.toLowerCase().endsWith('.pdf')) {
      return { book: null, reason: `Only PDFs can be imported, and ${path.basename(filePath)} is not one.` };
    }
    if (!fs.existsSync(filePath)) {
      return { book: null, reason: `${path.basename(filePath)} is no longer at that location.` };
    }
    try {
      if (process.env.FLIPBOOK_IMPORT_DEBUG) {
        try { console.log('IMPORT', filePath, 'size', fs.statSync(filePath).size, 'rows', store.listBooks ? store.listBooks({}).length : '?'); } catch (_) {}
      }
      const existing = store.resolveBookForFile({
        path: filePath,
        title: path.basename(filePath, path.extname(filePath)),
        sizeBytes: fs.statSync(filePath).size
      });
      if (existing) { if (process.env.FLIPBOOK_IMPORT_DEBUG) console.log('IMPORT reuse resolve', existing.id, existing.title); return { book: existing, reused: true, reason: null }; }
      // Copying the file into the library gives it a new path, so a second
      // import of the same PDF would look new and shelve a duplicate. Size and
      // content answer it properly.
      const same = await findSameFile(store, filePath);
      if (same) { if (process.env.FLIPBOOK_IMPORT_DEBUG) console.log('IMPORT reuse same', same.id, same.title); return { book: same, reused: true, reason: null }; }
      return { book: await importPdf(store, filePath, booksDir), reason: null };
    } catch (err) {
      const message = err && err.message ? err.message : String(err || 'unknown error');
      if (!quiet) console.error('import failed:', filePath, message);
      // A permission error is the one failure whose own text says nothing about
      // what to do, so it is the one failure that gets a sentence written here.
      if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
        return { book: null, reason: `Flipbook is not allowed to read ${path.basename(filePath)}. Move it somewhere you can read it, or grant access in System Settings → Privacy & Security → Files and Folders.` };
      }
      return { book: null, reason: `${path.basename(filePath)}: ${message}` };
    }
  }

  /** The shape every import surface answers with. */
  function importReport(imported, errors) {
    return { imported, failed: errors.length, errors };
  }

  /**
   * A file whose location the renderer could not resolve is still reported.
   *
   * Dropping from an app that hands over bytes rather than a path (and any
   * sandboxed file provider) yields a File with no path. Answering "0 imported,
   * 0 failed" for that described nothing at all, so it is counted as a failure
   * with the one instruction that works.
   */
  const NO_PATH_REASON = 'That file arrived without a location Flipbook can read — drag it from Finder, or use Import…';

  ipcMain.handle('books:import', async () => {
    const r = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (r.canceled) return importReport([], []);
    const imported = [];
    const errors = [];
    for (const f of r.filePaths) {
      const result = await importOne(f);
      if (result.book) imported.push(result.book);
      else errors.push({ path: f, message: result.reason });
    }
    if (imported.length) scheduleAutoOrganize('import');
    return importReport(imported, errors);
  });
  ipcMain.handle('books:importFolder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (r.canceled || r.filePaths.length === 0) return importReport([], []);
    const pdfs = walkPdfs(r.filePaths[0]);
    const imported = [];
    const errors = [];
    for (const f of pdfs) {
      const result = await importOne(f);
      if (result.book) imported.push(result.book);
      else errors.push({ path: f, message: result.reason });
    }
    if (imported.length) scheduleAutoOrganize('import-folder');
    // A folder with no PDFs in it is not a failure; it is an empty answer.
    return importReport(imported, errors);
  });
  ipcMain.handle('books:importPaths', async (e, paths) => {
    const list = Array.isArray(paths) ? paths : [paths];
    const imported = [];
    const errors = [];
    for (const p of list) {
      if (p == null || p === '') {
        errors.push({ path: null, message: NO_PATH_REASON });
        continue;
      }
      const result = await importOne(p);
      if (process.env.FLIPBOOK_IMPORT_DEBUG) console.log('IMPORT result', p && path.basename(String(p)).slice(0, 40), '=>', result.book ? [result.book.id, result.book.title, result.reused] : result.reason);
      if (result.book) imported.push(result.book);
      else errors.push({ path: typeof p === 'string' ? p : null, message: result.reason });
    }
    if (imported.length) scheduleAutoOrganize('import-paths');
    return importReport(imported, errors);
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

/** The custom scheme every preview URL uses (see main/thumb/protocol.js). */
const THUMB_SCHEME = 'flipbook-thumb';

/**
 * Attach cached cover URLs to library rows.
 *
 * A view that knows its covers up front paints them in the same frame as the
 * cards: no request round trip, no observer callback, no blank plate. Only
 * documents whose preview is already on disk get a URL, so this adds a stat per
 * row (10s of microseconds) and never renders, downloads or blocks. Rows with
 * no cached preview keep `thumb_url: null` and take the normal path.
 *
 * `limit` caps the work per page: anything beyond it is asked for later anyway.
 */
function withThumbUrls(rows, variant, limit = 160) {
  // FLIPBOOK_THUMB_PRELOAD=0 turns the preload off, so the same build can be
  // measured with and without it instead of comparing across machines.
  if (process.env.FLIPBOOK_THUMB_PRELOAD === '0') return rows;
  if (!Array.isArray(rows) || !rows.length || !thumbnailManager || typeof thumbnailManager.peekMany !== 'function') return rows;
  const items = rows.slice(0, limit).map((row, i) => ({
    bookId: row && row.id != null ? row.id : null,
    variant: variant || 'grid',
    index: i
  }));
  let hits;
  try {
    hits = thumbnailManager.peekMany(items, { variant: variant || 'grid' });
  } catch (_) {
    return rows;
  }
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    const row = rows[i];
    if (!row || typeof row !== 'object') continue;
    if (hit && hit.url) {
      row.thumb_url = hit.url;
      row.thumb_variant = hit.variant;
      row.thumb_width = hit.width || null;
      row.thumb_height = hit.height || null;
      row.thumb_aspect = hit.aspectRatio || null;
      row.thumb_fallback = Boolean(hit.fallback);
      continue;
    }
    // Nothing rendered yet, but a cover from the pre-engine cache may exist:
    // it is a real page, so show it now and let the engine replace it.
    if (row.cover_path && row.id != null) {
      row.thumb_url = `${THUMB_SCHEME}://legacy/${row.id}`;
      row.thumb_variant = 'legacy';
      row.thumb_width = null;
      row.thumb_height = null;
      row.thumb_aspect = row.cover_aspect || null;
      row.thumb_fallback = true;
    }
  }
  return rows;
}

function withThumbUrlsInSnapshot(snapshot, variant) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  for (const key of ['inProgress', 'recent', 'favorites', 'added']) {
    if (Array.isArray(snapshot[key])) withThumbUrls(snapshot[key], variant);
  }
  return snapshot;
}

  ipcMain.handle('books:recent', () => withThumbUrls(store.getRecent(8), 'list'));
  ipcMain.handle('folders:list', () => store.listFoldersWithCounts());

  // Home, browsing and search read straight from the store so the renderer never
  // has to hold the whole library in memory to compute a section.
  // Hot read paths are timed from the main-process side so the IPC cost is
  // measured rather than inferred from the renderer's wall clock.
  ipcMain.handle('library:home', metrics.instrumentHandler('library:home', (e, opts) => {
    metrics.count('library:home:calls');
    return withThumbUrlsInSnapshot(homeSnapshot(store, opts || {}), (opts && opts.variant) || 'grid');
  }));
  ipcMain.handle('library:all', metrics.instrumentHandler('library:all', (e, opts) => withThumbUrls(
    opts && opts.query != null ? store.search(opts.query, opts) : store.listAll(opts || {}),
    (opts && opts.variant) || 'grid'
  )));
  ipcMain.handle('library:search', metrics.instrumentHandler('library:search', (e, query, opts) => withThumbUrls(store.search(query, opts || {}), (opts && opts.variant) || 'grid')));
  ipcMain.handle('library:searchUniversal', (e, query, filters, opts) => store.searchUniversal(query, filters || {}, opts || {}));
  ipcMain.handle('library:searchFacets', () => store.getSearchFilterFacets());
  ipcMain.handle('library:reindex', async (e, bookId) => {
    if (bookId) {
      store.indexBookMetadata(bookId);
      const row = store.getBook(bookId);
      if (row && row.path && fs.existsSync(row.path) && row.format === 'pdf') {
        try {
          const pages = await extractTextPdf(row.path);
          store.indexBookPages(bookId, pages);
        } catch (_) {}
      }
      return store.getSearchIndexStatus(bookId);
    }
    store.indexAllMetadata();
    triggerBackgroundIndexing();
    return { ok: true };
  });
  ipcMain.handle('library:searchIndexStatus', (e, bookId) => {
    return bookId ? store.getSearchIndexStatus(bookId) : store.listPendingIndexBooks();
  });
  ipcMain.handle('library:favorites', (e, opts) => store.listFavorites(opts || {}));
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
  ipcMain.handle('folders:books', (e, id, opts) => withThumbUrls(
    store.listBooks({ folderId: id, sort: opts && opts.sort, order: opts && opts.order }),
    (opts && opts.variant) || 'list'
  ));

  // ---------- organization & categories ----------
  ipcMain.handle('categories:list', () => store.listCategories());
  ipcMain.handle('categories:tree', (e, opts) => store.listCategoryTree(opts || { includeCounts: true }));
  ipcMain.handle('categories:get', (e, id) => store.getCategory(id));
  ipcMain.handle('categories:create', (e, payload) => store.addCategory(payload));
  ipcMain.handle('categories:update', (e, id, patch) => store.updateCategory(id, patch));
  ipcMain.handle('categories:move', (e, id, newParentId) => store.moveCategory(id, newParentId));
  ipcMain.handle('categories:delete', (e, id) => store.deleteCategory(id));
  ipcMain.handle('categories:books', (e, id, opts) => store.listCategoryBooks(id, opts || {}));
  ipcMain.handle('categories:assign', (e, bookId, categoryIds) => store.assignBookCategories(bookId, categoryIds));
  ipcMain.handle('categories:bookCategories', (e, bookId) => store.getBookCategories(bookId));
  ipcMain.handle('categories:path', (e, id) => store.getCategoryPath(id));

  // ---------- tags ----------
  ipcMain.handle('tags:list', () => store.listAllTags());
  ipcMain.handle('tags:bookTags', (e, bookId) => store.listBookTags(bookId));
  ipcMain.handle('tags:bookTagDetails', (e, bookId) => store.listBookTagDetails(bookId));
  ipcMain.handle('tags:setBookTags', (e, bookId, tagNames) => store.setBookTags(bookId, tagNames));
  ipcMain.handle('tags:addBookTag', (e, bookId, tagName) => {
    const tagId = store.ensureTag(tagName);
    return store.tagBook(bookId, tagId);
  });
  ipcMain.handle('tags:removeBookTag', (e, bookId, tagIdOrName) => store.removeBookTag(bookId, tagIdOrName));
  ipcMain.handle('tags:delete', (e, tagId) => store.deleteTag(tagId));
  ipcMain.handle('tags:rename', (e, tagId, newName) => store.renameTag(tagId, newName));
  ipcMain.handle('tags:books', (e, tagIdOrName, opts) => store.listTagBooks(tagIdOrName, opts || {}));

  // ---------- Flipbook AI: document assistant ----------
  //
  // One service for the whole feature. It reaches the network only through the
  // provider the reader configured, reads only books that have local bytes, and
  // writes only into its own index cache under userData — never next to a PDF.
  const aiCanvasFactory = createCanvasFactory();
  const aiCanvasLib = (() => {
    try { return require('canvas'); } catch (err) { return null; }
  })();
  const renderPageToPng = aiCanvasLib && aiCanvasFactory
    ? async (page, scale) => {
        const vp = page.getViewport({ scale });
        const c = aiCanvasLib.createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp, canvasFactory: aiCanvasFactory }).promise;
        return c.toBuffer('image/png');
      }
    : null;

  const aiService = createAiService({
    userDataPath: userData,
    store,
    broadcast,
    logger: quiet ? () => {} : (msg) => console.log('[ai]', msg),
    renderPageToPng,
    resolveDocument: (bookId) => {
      const row = assertBook(bookId);
      const read = resolveReadPath(row);
      if (!read || read.via === 'stream') return null;
      return { filePath: read.path, title: row.title, pageCount: row.page_count, via: read.via };
    }
  });
  aiServiceRef = aiService;

  // Every AI handler answers with an envelope. A rejected promise loses the
  // error code by the time it reaches the renderer, and the panel has to tell
  // "no API key" apart from "document is a scan" to say anything useful.
  const aiCall = async (fn) => {
    try {
      return { ok: true, data: await fn() };
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'ai_error',
        message: (err && err.message) || 'The assistant could not complete that.'
      };
    }
  };

  ipcMain.handle('ai:assist:settings', () => aiService.publicSettings());
  ipcMain.handle('ai:assist:updateSettings', (e, patch) => aiCall(() => aiService.updateSettings(patch)));
  ipcMain.handle('ai:assist:providers', () => aiCall(() => aiService.providers.list()));
  ipcMain.handle('ai:assist:testProvider', (e, id) => aiCall(() => aiService.providers.test(id)));
  ipcMain.handle('ai:assist:models', (e, id) => aiCall(() => aiService.providers.models(id)));
  ipcMain.handle('ai:assist:setKey', (e, id, key) => aiCall(() => aiService.providers.setKey(id, key)));
  ipcMain.handle('ai:assist:clearKey', (e, id) => aiCall(() => aiService.providers.clearKey(id)));
  ipcMain.handle('ai:assist:approve', (e, id) => aiCall(() => aiService.providers.approve(id)));
  ipcMain.handle('ai:assist:revoke', (e, id) => aiCall(() => aiService.providers.revoke(id)));
  ipcMain.handle('ai:assist:needsConsent', (e, id) => aiCall(() => aiService.providers.needsConsent(id)));
  ipcMain.handle('ai:assist:ocr', () => aiCall(() => aiService.ocr.status()));
  ipcMain.handle('ai:assist:doc', (e, bookId) => aiCall(() => aiService.index.descriptor(bookId)));
  ipcMain.handle('ai:assist:index', (e, bookId, opts) => aiCall(() => aiService.index.build(bookId, opts || {})));
  ipcMain.handle('ai:assist:indexStatus', (e, bookId) => aiCall(() => aiService.index.status(bookId)));
  ipcMain.handle('ai:assist:indexCancel', (e, bookId) => aiCall(() => aiService.index.cancel(bookId)));
  ipcMain.handle('ai:assist:indexClear', (e, bookId) => aiCall(() => aiService.index.clear(bookId)));
  ipcMain.handle('ai:assist:indexClearAll', () => aiCall(() => aiService.index.clearAll()));
  ipcMain.handle('ai:assist:newConversation', (e, bookId) => aiCall(() => aiService.chat.newConversation(bookId)));
  ipcMain.handle('ai:assist:ask', (e, payload) => aiCall(() => aiService.chat.ask(payload || {})));
  ipcMain.handle('ai:assist:cancel', (e, conversationId) => aiCall(() => aiService.chat.cancel(conversationId)));
  ipcMain.handle('ai:assist:history', (e, conversationId) => aiCall(() => aiService.chat.history(conversationId)));
  ipcMain.handle('ai:assist:clearConversation', (e, conversationId) => aiCall(() => aiService.chat.clear(conversationId)));
  ipcMain.handle('ai:assist:clearAll', () => aiCall(() => aiService.chat.clearAll()));
  ipcMain.handle('ai:assist:suggest', (e, bookId) => aiCall(() => aiService.chat.suggest(bookId)));

  // ---------- ai agent organization workflow ----------
  ipcMain.handle('ai:detectAgents', () => detectAgents(store));
  ipcMain.handle('ai:verifyAgent', (e, agentId, customExecutable) => verifyAgent(agentId, store, customExecutable));
  ipcMain.handle('ai:saveAgentConfig', (e, config) => saveAgentConfig(store, config));

  ipcMain.handle('ai:startOrganize', async (e, options = {}) => {
    // A run record is opened before the agent starts and closed when the
    // proposal is applied, discarded, or the launch fails. That single record is
    // what Archives lists, so a failed run is visible instead of forgotten.
    const runId = store.beginOrganizeRun({
      agentId: options.agentId || null,
      agentName: null,
      mode: options.mode === 'auto' ? 'auto' : 'manual',
      scope: options.scope || 'all'
    });

    try {
      const result = await startOrganizeSession({
        store,
        userDataPath: userData,
        agentId: options.agentId,
        bookIds: options.bookIds,
        scope: options.scope || 'all',
        categoryId: options.categoryId,
        customExecutable: options.customExecutable,
        customArgs: options.customArgs,
        allowFallback: options.allowFallback !== false,
        onProgress: (p) => broadcast('ai:progress', p),
        onLog: (l) => broadcast('ai:log', l)
      });

      if (result.emptyScope) {
        store.finishOrganizeRun(runId, { status: 'empty', agentName: result.agentName });
      }
      return { ...result, runId };
    } catch (err) {
      store.finishOrganizeRun(runId, { status: 'failed', error: err.message });
      broadcast('archives:changed');
      throw err;
    }
  });

  ipcMain.handle('ai:cancelOrganize', (e, sessionId) => cancelOrganizeSession(sessionId));

  ipcMain.handle('ai:applyOrganize', (e, proposal, opts = {}) => {
    const run = opts.run || null;
    const res = applyCategorizationProposal(store, proposal, {
      preserveExisting: opts.preserveExisting !== false,
      reindexSearch: opts.reindexSearch !== false,
      run
    });

    if (run && run.runId != null) {
      store.finishOrganizeRun(run.runId, {
        status: 'completed',
        categoriesCreated: res.createdCategoriesCount,
        documentsAssigned: res.assignedDocumentsCount,
        failedCount: Number(opts.failedCount) || 0,
        fallbackUsed: Boolean(run.fallbackUsed),
        agentName: run.agentName || null
      });
    }

    broadcast('library:changed');
    broadcast('archives:changed');
    return res;
  });

  /** Close a run that the reader chose not to apply. */
  ipcMain.handle('ai:discardOrganize', (e, runId, reason) => {
    const run = store.finishOrganizeRun(runId, { status: 'discarded', error: reason || null });
    broadcast('archives:changed');
    return run;
  });

  // ---------- archives: the folders AI runs created, category-wise ----------
  ipcMain.handle('archives:report', (e, opts) => store.archiveReport(opts || {}));
  ipcMain.handle('archives:folders', () => store.listAiCategoryFolders());
  ipcMain.handle('archives:runs', (e, limit) => store.listOrganizeRuns(limit || 25));

  // ---------- automatic organization: settings, status, manual trigger ----------
  ipcMain.handle('ai:autoOrganizeGet', () => autoOrganizer.readSettings());
  ipcMain.handle('ai:autoOrganizeSet', (e, patch) => autoOrganizer.saveSettings(patch || {}));
  ipcMain.handle('ai:autoOrganizeStatus', () => autoOrganizer.status());
  ipcMain.handle('ai:autoOrganizeRun', async (e, opts = {}) => {
    const result = await autoOrganizer.runNow({ reason: opts.reason || 'manual' });
    if (result.status === 'completed') {
      broadcast('library:changed');
      broadcast('archives:changed');
    }
    return result;
  });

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
      // books. The same response carries the folder's real name, so a folder
      // added from a link is not left in the library as "Drive folder".
      const listing = await resolveFolder(store.getFolder(id));
      if (listing.name && listing.name !== 'Drive folder') {
        store.updateFolder(id, { name: listing.name });
      }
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
    // A cached listing answers in microseconds and carries the refresh that is
    // already running behind it. The promise cannot cross IPC, so it is taken
    // off the payload and its result is pushed to the window instead.
    if (listing.refresh) {
      const pending = listing.refresh;
      delete listing.refresh;
      pending.then((fresh) => {
        if (!fresh || fresh.state !== 'ok') return;
        broadcast('folders:listing', {
          id: folder.id,
          remoteId: fresh.remoteId || folder.remote_id,
          name: fresh.name,
          listing: { ...fresh, folderId: folder.id }
        });
      }).catch(() => {});
    }
    // A cloud folder read from a link can only be named once its page is
    // fetched. Rows added before that was true are still called "Drive
    // folder"; re-reading them corrects the name in place.
    if (folder.provider && listing.name && listing.name !== folder.name && listing.state === 'ok') {
      store.updateFolder(id, { name: listing.name });
      folder.name = listing.name;
      notifyLibraryChanged();
    }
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
      if (imported.length) scheduleAutoOrganize('folder-import');
      return { imported, failed };
    }

    const pdfs = walkPdfs(folder.path, { recursive, all: true });
    const errors = [];
    for (const p of pdfs) {
      const result = await importOne(p);
      if (process.env.FLIPBOOK_IMPORT_DEBUG) console.log('IMPORT result', p && path.basename(String(p)).slice(0, 40), '=>', result.book ? [result.book.id, result.book.title, result.reused] : result.reason);
      if (result.book) imported.push(result.book);
      else errors.push({ path: p, message: result.reason });
    }
    failed = errors.length;
    if (imported.length) scheduleAutoOrganize('folder-import');
    return { imported, failed, errors };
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
    // Generate genuine first-page thumbnail in background for remote book
    thumbnailManager.getThumbnailForBook(id)
      .then(() => notifyLibraryChanged())
      .catch(() => {});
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
          if (listing.name && listing.name !== 'Drive folder') {
            store.updateFolder(id, { name: listing.name });
          }
          notifyLibraryChanged();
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
    if (added.length) scheduleAutoOrganize('link-import');
    return { added, failed };
  });

  // Open (or re-attach to) a streamed book and hand the renderer a source it
  // can pass straight to pdf.js.
  ipcMain.handle('stream:open', async (e, id) => {
    const row = assertBook(id);
    if (row.source !== 'remote') throw new Error('That book is stored locally');
    if (!row.remote_url) throw new Error('This book has no link stored');

    // Re-attaching to a book that is already open is free: the same handle is
    // returned rather than re-probing the host.
    const existing = remoteDocs.get(id);
    if (existing && !existing.doc.closed) {
      return existing.summary;
    }

    const prev = remoteDocs.get(id);
    if (prev) {
      prev.doc.close();
      remoteDocs.delete(id);
    }

    const cache = await remoteCache.open(id).catch(() => null);
    const metrics = createStreamMetrics({ label: `stream:${id}` });
    streamMetrics.set(id, metrics);

    const onProgress = ({ received, total, percent }) => {
      broadcast('stream:progress', { id, received, total, percent });
    };

    // An open is latency-bound: Drive answers a ranged read in 1.2-3 s however
    // large it is. So the first window is sized to the document (capped), which
    // makes a small book arrive whole in one round trip instead of in pieces.
    const knownSize = Number(row.size_bytes) || 0;
    const { doc, descriptor, cached } = await openRemote(row.remote_url, {
      onProgress,
      cache,
      metrics,
      scheduler: processScheduler,
      ...(knownSize > 0 ? { headBytes: Math.min(knownSize, FULL_OPEN_WINDOW) } : {})
    });

    // Books added from a folder skip the probe, so fill in the size the first
    // time they are opened.
    if (doc.length && doc.length !== row.size_bytes) {
      try {
        store.updateBook(id, { sizeBytes: doc.length });
      } catch (err) {
        /* a missing size is cosmetic */
      }
    }
    // Keep the revision we validated against, so a later open can prove the
    // cached segments still belong to this document.
    if (descriptor.etag && descriptor.etag !== row.remote_etag) {
      try {
        store.updateBook(id, { remoteEtag: descriptor.etag });
      } catch (err) {
        /* cosmetic */
      }
    }

    // Only plain values may cross IPC; the renderer assembles the pdf.js source
    // from these and calls stream:readRange for each window.
    const summary = {
      id,
      length: doc.length,
      supportsRange: descriptor.supportsRange,
      fileName: descriptor.fileName,
      contentType: descriptor.contentType,
      linearized: !!descriptor.linearized,
      // True when the answer came from the segment cache with no network call.
      cached: !!cached,
      revision: descriptor.etag || descriptor.lastModified || null
    };
    idleDocs.delete(id);
    remoteDocs.set(id, { doc, descriptor, summary, metrics, cache, openedAt: Date.now(), idleTimer: null });
    // The reader owns the network from here: cloud previews cost a Drive round
    // trip each and would queue in front of page reads.
    if (thumbnailEngine && typeof thumbnailEngine.setStreamingActive === 'function') {
      thumbnailEngine.setStreamingActive(true);
    }
    return summary;
  });

  // The renderer asks for this whenever it leaves a book. Until this handler
  // existed the request was rejected and the handle stayed open for the life of
  // the process, holding its resident chunks (up to the memory cap per book) and
  // its range queue.
  // Closing a book does not tear its handle down immediately. Leaving a book and
  // coming back to it is the commonest pair of moves in a library, and a live
  // handle answers that reopen from memory in ~200 ms where a fresh one costs a
  // round trip. Handles go idle instead, and only the two most recent survive;
  // anything older, and anything still idle after the grace period, is released
  // for real.
  const IDLE_CLOSE_MS = 60 * 1000;
  const IDLE_DOCS_MAX = 2;
  const idleDocs = new Set();

  const releaseStream = (id) => {
    const entry = remoteDocs.get(id);
    idleDocs.delete(id);
    if (!entry) return false;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
    closeStreamFor(id);
    return true;
  };

  const retireIdleDocs = () => {
    while (idleDocs.size > IDLE_DOCS_MAX) {
      const oldest = idleDocs.values().next().value;
      releaseStream(oldest);
    }
  };

  const idleStream = (id) => {
    const entry = remoteDocs.get(id);
    if (!entry) return false;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => releaseStream(id), IDLE_CLOSE_MS);
    if (typeof entry.idleTimer.unref === 'function') entry.idleTimer.unref();
    idleDocs.delete(id);
    idleDocs.add(id);
    retireIdleDocs();
    return true;
  };

  ipcMain.handle('stream:close', async (e, id) => {
    // The reader is going away, so cloud previews are allowed to run again even
    // though the handle itself stays warm for a reopen.
    if (thumbnailEngine && typeof thumbnailEngine.setStreamingActive === 'function') {
      thumbnailEngine.setStreamingActive(false);
    }
    if (id == null) {
      for (const openId of Array.from(remoteDocs.keys())) releaseStream(openId);
      return true;
    }
    return idleStream(id);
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
    const snapshot = entry.metrics ? entry.metrics.snapshot() : null;
    return {
      bytesFetched: entry.doc.fetched,
      cached: entry.doc.full ? entry.doc.full.length : entry.doc.chunks.reduce((n, c) => n + c.buffer.length, 0),
      supportsRange: entry.descriptor.supportsRange,
      linearized: !!entry.descriptor.linearized,
      revision: entry.descriptor.etag || entry.descriptor.lastModified || null,
      metrics: snapshot
    };
  });

  // The reader tells us which way it is turning pages, so speculative fetches
  // follow the reader instead of running backwards through the file.
  ipcMain.handle('stream:setDirection', (e, id, direction) => {
    const entry = remoteDocs.get(id);
    if (!entry) return false;
    entry.doc.setDirection(Number(direction) < 0 ? -1 : 1);
    return true;
  });

  // Warm a byte window before pdf.js asks for it. The renderer only knows page
  // numbers, so it sends the byte offsets it learned from the page tree once
  // they are known; hints are advisory and cheap to ignore.
  ipcMain.handle('stream:prefetch', async (e, id, windows) => {
    const entry = remoteDocs.get(id);
    if (!entry || !Array.isArray(windows)) return 0;
    let warmed = 0;
    for (const window of windows.slice(0, 8)) {
      const start = Number(window && window.start);
      const end = Number(window && window.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
      entry.doc.prefetch(start, end).then(() => {}, () => {});
      warmed += 1;
    }
    return warmed;
  });

  // Cheap background check: has the cloud copy changed under the cached bytes?
  // A 304 means the segments on disk are still exactly right.
  ipcMain.handle('stream:revalidate', async (e, id) => {
    const entry = remoteDocs.get(id);
    const row = store.getBook(id);
    if (!row || row.source !== 'remote' || !row.remote_url) return { checked: false };
    const etag = entry ? entry.descriptor.etag : row.remote_etag;
    if (!etag) return { checked: false };
    const result = await revalidate(row.remote_url, { etag });
    if (result.changed) await remoteCache.clear(id).catch(() => {});
    return result;
  });

  // How much disk the remote segment cache is using, and which books it holds.
  ipcMain.handle('stream:cacheInfo', async () => ({
    ...remoteCache.usage(),
    books: remoteCache.books()
  }));

  ipcMain.handle('stream:clearCache', async (e, id = null) => {
    if (id == null) {
      await remoteCache.clear();
    } else {
      await remoteCache.clear(id);
    }
    return remoteCache.usage();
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
  ipcMain.handle('bookmarks:removeByPage', (e, bookId, page) => store.removeBookmarkByPage(bookId, page));
  ipcMain.handle('bookmarks:toggle', (e, bookId, page, label) => store.toggleBookmark(bookId, page, label));
  ipcMain.handle('bookmarks:getForPage', (e, bookId, page) => store.getBookmarkByPage(bookId, page));
  ipcMain.handle('notes:list', (e, bookId) => store.listNotes(bookId));
  ipcMain.handle('notes:add', (e, bookId, page, content) => store.addNote(bookId, page, content));
  ipcMain.handle('notes:remove', (e, id) => store.removeNote(id));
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
    thumbnailManager.getThumbnailForBook(id, { force: true }).then(() => notifyLibraryChanged()).catch(() => {});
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
    thumbnailManager.getThumbnailForBook(id, { force: true }).then(() => notifyLibraryChanged()).catch(() => {});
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
    thumbnailManager.getThumbnailForBook(id, { force: true }).then(() => notifyLibraryChanged()).catch(() => {});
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
    const meta = await extractMetadata(destPath);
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
    thumbnailManager.getThumbnailForBook(id, { force: true }).then(() => notifyLibraryChanged()).catch(() => {});
    return r;
  });

  // ---------- thumbnails: first-page generation & caching ----------
  ipcMain.handle('thumbnails:getForBook', async (e, id, opts) => {
    try {
      return await thumbnailManager.getThumbnailForBook(id, opts);
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('thumbnails:getForFile', async (e, filePath, opts) => {
    try {
      return await thumbnailManager.getThumbnailForFile(filePath, opts);
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('thumbnails:getForRemote', async (e, opts) => {
    try {
      return await thumbnailManager.getThumbnailForRemoteFile(opts || {}, opts);
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('thumbnails:invalidate', (e, target) => {
    thumbnailManager.invalidate(target);
    return { ok: true };
  });

  /**
   * The renderer's single thumbnail entry point.
   *
   * It asks for what is on screen, in priority order, in one call. The reply
   * carries a URL for every item — a ready one when the image was already in
   * memory or on disk, a placeholder when it has to be rendered.
   */
  ipcMain.handle('thumbnails:request', async (e, items, opts) => {
    try {
      const list = Array.isArray(items) ? items : [items];
      const options = opts || {};
      const sender = e && e.sender;
      return await thumbnailEngine.requestMany(list, {
        ...options,
        // Stream each item back as it settles. The invoke still resolves with
        // the whole array, but a view never has to wait for its slowest card.
        onResult: (result, index) => {
          if (!sender || sender.isDestroyed()) return;
          sender.send('thumbnails:item', { group: options.group || null, index, result });
        }
      });
    } catch (err) {
      return { ok: false, code: 'engine', message: err.message, placeholder: true };
    }
  });

  ipcMain.handle('thumbnails:cancel', (e, group) => {
    return { cancelled: thumbnailEngine.scheduler.cancelGroup(group) };
  });

  ipcMain.handle('thumbnails:stats', () => thumbnailEngine.stats());

  ipcMain.handle('thumbnails:prune', () => thumbnailEngine.prune());

  ipcMain.handle('thumbnails:warmup', async (e, opts) => {
    const { includeRemote = false, limit = 200 } = opts || {};
    return thumbnailEngine.warmup({ includeRemote, limit });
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

    // Reuse the row if this exact file was already imported or moved/renamed.
    const resolved = store.resolveBookForFile({
      path: target,
      title: path.basename(target, path.extname(target)),
      sizeBytes: fs.statSync(target).size
    });
    if (resolved && fs.existsSync(resolved.path)) return resolved;

    const imported = await importPdf(store, target, booksDir);
    scheduleAutoOrganize('folder-book');
    return imported;
  });

  // ---------- backup & restore ----------
  let activeBackupController = null;
  let activeRestoreController = null;

  ipcMain.handle('backup:getSummary', () => {
    return getLibrarySummary({ store, booksDir, offlineDir });
  });

  ipcMain.handle('backup:create', async (e, options = {}) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender);
    let targetPath = options.outputPath;
    if (!targetPath) {
      const now = new Date();
      const dateStr = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const defaultFilename = `Flipbook_Backup_${dateStr}${BACKUP_FILE_EXTENSION}`;
      const saveRes = await dialog.showSaveDialog(win || undefined, {
        title: 'Export Flipbook Backup',
        defaultPath: path.join(app.getPath('documents') || os.homedir(), defaultFilename),
        filters: [
          { name: 'Flipbook Backup', extensions: ['flipbookbackup', 'zip'] },
          { name: 'All Files', extensions: ['*'] }
        ]
      });
      if (saveRes.canceled || !saveRes.filePath) {
        return { canceled: true };
      }
      targetPath = saveRes.filePath;
    }

    activeBackupController = new AbortController();
    try {
      const res = await createBackup({
        store,
        booksDir,
        offlineDir,
        outputPath: targetPath,
        options,
        onProgress: (p) => {
          if (win && !win.isDestroyed()) win.webContents.send('backup:progress', p);
        },
        signal: activeBackupController.signal
      });
      return res;
    } finally {
      activeBackupController = null;
    }
  });

  ipcMain.handle('backup:selectArchive', async (e) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender);
    const openRes = await dialog.showOpenDialog(win || undefined, {
      title: 'Select Flipbook Backup Archive',
      properties: ['openFile'],
      filters: [
        { name: 'Flipbook Backup', extensions: ['flipbookbackup', 'zip'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (openRes.canceled || !openRes.filePaths || openRes.filePaths.length === 0) {
      return { canceled: true };
    }
    const archivePath = openRes.filePaths[0];
    try {
      const info = inspectBackup(archivePath);
      return { canceled: false, archivePath, inspection: info };
    } catch (err) {
      return { canceled: false, archivePath, error: err.message };
    }
  });

  ipcMain.handle('backup:inspect', (e, archivePath) => {
    return inspectBackup(archivePath);
  });

  ipcMain.handle('backup:restore', async (e, { archivePath, options = {} }) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender);
    activeRestoreController = new AbortController();
    try {
      const res = await restoreBackup({
        store,
        booksDir,
        offlineDir,
        archivePath,
        options,
        onProgress: (p) => {
          if (win && !win.isDestroyed()) win.webContents.send('restore:progress', p);
        },
        signal: activeRestoreController.signal
      });
      broadcast('library:changed');
      return res;
    } finally {
      activeRestoreController = null;
    }
  });

  ipcMain.handle('backup:cancel', () => {
    let canceled = false;
    if (activeBackupController) {
      activeBackupController.abort();
      canceled = true;
    }
    if (activeRestoreController) {
      activeRestoreController.abort();
      canceled = true;
    }
    return canceled;
  });

  // ---------- performance instrumentation & scheduler control ----------
  // Read-only views over the one metrics registry and the one scheduler. These
  // are what the benchmark harness and the diagnostics panel talk to; nothing
  // here changes application behaviour except `scheduler:pause`.
  ipcMain.handle('perf:snapshot', () => metrics.snapshot());
  ipcMain.handle('perf:summary', () => metrics.summary());
  ipcMain.handle('perf:reset', () => {
    metrics.reset();
    return { ok: true };
  });
  ipcMain.handle('perf:mark', (e, name) => {
    metrics.mark(String(name));
    return metrics.snapshot().marks;
  });
  ipcMain.handle('perf:memory', () => memoryBudget.stats());

  ipcMain.handle('scheduler:stats', () => ({
    ...processScheduler.stats(),
    memory: memoryBudget.stats()
  }));
  ipcMain.handle('scheduler:pause', (e, paused) => {
    processScheduler.setPaused(Boolean(paused));
    return processScheduler.stats();
  });
  ipcMain.handle('scheduler:cancel', (e, target) => {
    if (!target || typeof target !== 'object') return { cancelled: false };
    if (target.key != null) return { cancelled: processScheduler.cancel(String(target.key)) };
    if (target.priority != null) return { cancelled: processScheduler.cancelPriority(Number(target.priority)) || 0 };
    return { cancelled: false };
  });

  ipcMain.handle('ping', () => ({ ok: true }));
  ipcMain.handle('getAppPath', () => userData);
  ipcMain.handle('window:control', (e, action) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender);
    if (!win) return false;
    if (action === 'fullscreen') { win.setFullScreen(!win.isFullScreen()); return true; }
    if (action === 'close') { win.close(); return true; }
    return false;
  });

  const closeAllStreams = () => {
    try {
      thumbnailEngine.close();
    } catch (_) {}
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

  // ------------------------------ research / arXiv -------------------------
  // Network access stays in the main process: the renderer never builds an arXiv
  // URL and never sees a raw HTTP response. Every argument is validated here
  // because an IPC boundary is an untrusted boundary, even inside one app.

  const asResearchError = (err) => {
    if (err instanceof ArxivError) return { ok: false, error: err.message, code: err.code, retryAfter: err.retryAfter || null };
    return { ok: false, error: err && err.message ? err.message : 'The arXiv request failed.', code: 'error' };
  };

  /** A bounded, plain string from renderer input; never trust its type or size. */
  const str = (value, max) => String(value == null ? '' : value).slice(0, max);

  const researchPaperId = (value) => {
    const id = String(value == null ? '' : value).trim();
    if (!/^[A-Za-z0-9.\-_/]{3,40}$/.test(id)) throw new ArxivError('That is not a valid arXiv identifier.', { code: 'invalid' });
    return id;
  };

  ipcMain.handle('research:overview', (e, params = {}) => {
    try {
      return { ok: true, ...research.overview({ category: params.category || null }) };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:search', async (e, params = {}) => {
    try {
      const result = await research.search({
        search_query: typeof params.query === 'string' ? params.query : '',
        start: Math.max(0, Number(params.start) || 0),
        max_results: Math.max(1, Math.min(100, Number(params.maxResults) || 25)),
        sortBy: ['relevance', 'submittedDate', 'lastUpdatedDate'].includes(params.sortBy) ? params.sortBy : 'relevance',
        sortOrder: params.sortOrder === 'ascending' ? 'ascending' : 'descending'
      });
      return { ok: true, ...result };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:latest', async (e, params = {}) => {
    try {
      const result = await research.latest({
        categories: Array.isArray(params.categories) ? params.categories.slice(0, 8) : [],
        start: Math.max(0, Number(params.start) || 0),
        maxResults: Math.max(1, Math.min(100, Number(params.maxResults) || 25)),
        sortBy: 'newest'
      });
      return { ok: true, ...result };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:popular', async (e, params = {}) => {
    try {
      const result = await research.popular({
        subject: typeof params.subject === 'string' ? params.subject : '',
        days: Math.max(7, Math.min(730, Number(params.days) || 120)),
        start: Math.max(0, Number(params.start) || 0),
        maxResults: Math.max(1, Math.min(100, Number(params.maxResults) || 25))
      });
      return { ok: true, ...result };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:paper', async (e, arxivId) => {
    try {
      return { ok: true, ...(await research.paper(researchPaperId(arxivId))) };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:categories', () => ({ ok: true, ...research.categories() }));

  ipcMain.handle('research:findCategory', (e, id) => {
    try {
      return { ok: true, category: research.findCategory(String(id || '')) };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:save', (e, paper) => {
    try {
      if (!paper || typeof paper !== 'object') throw new ArxivError('No paper was supplied.', { code: 'invalid' });
      const folderId = paper.folderId == null ? null : Number(paper.folderId);
      const result = research.savePaper(paper, { folderId });
      notifyLibraryChanged();
      return { ok: true, book: result.book, created: result.created };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:unsave', async (e, bookId, options = {}) => {
    try {
      const result = await research.unsave(Number(bookId), { deleteFile: !!options.deleteFile });
      notifyLibraryChanged();
      return { ok: true, ...result };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:saved', (e, params = {}) => {
    try {
      const result = research.savedList({
        status: ['downloaded', 'online'].includes(params.status) ? params.status : null,
        sort: params.sort,
        order: params.order,
        query: typeof params.query === 'string' ? params.query : '',
        limit: Math.max(1, Math.min(500, Number(params.limit) || 200)),
        offset: Math.max(0, Number(params.offset) || 0)
      });
      return { ok: true, ...result };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:history', () => {
    try {
      return { ok: true, items: research.history(50) };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:download', async (e, bookId, options = {}) => {
    try {
      const result = await research.downloadPaper(Number(bookId), { force: !!options.force });
      notifyLibraryChanged();
      return { ok: true, ...result };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:cancelDownload', (e, bookId) => ({ ok: true, cancelled: research.cancelDownload(Number(bookId)) }));

  ipcMain.handle('research:removeDownload', async (e, bookId) => {
    try {
      const result = await research.removeDownload(Number(bookId));
      notifyLibraryChanged();
      return { ok: true, ...result };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:downloadStatus', () => ({ ok: true, ...research.downloadStatus() }));

  ipcMain.handle('research:checkUpdates', async () => {
    try {
      return { ok: true, ...(await research.checkUpdates()) };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:applyUpdate', async (e, arxivId, options = {}) => {
    try {
      const result = await research.applyUpdate(researchPaperId(arxivId), { download: !!options.download });
      notifyLibraryChanged();
      return { ok: true, book: result.book, downloaded: result.downloaded, version: result.version };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:citation', (e, params = {}) => {
    try {
      // `paper` is the metadata the reader is already looking at, so a citation
      // works before the paper has been saved to the library.
      const paper = params.paper && typeof params.paper === 'object' && params.paper.arxivId
        ? {
            arxivId: researchPaperId(params.paper.arxivId),
            version: Number.isInteger(params.paper.version) ? params.paper.version : null,
            title: str(params.paper.title, 600),
            authors: Array.isArray(params.paper.authors) ? params.paper.authors.slice(0, 200).map((a) => str(a, 200)) : [],
            published: params.paper.published ? str(params.paper.published, 40) : null,
            updated: params.paper.updated ? str(params.paper.updated, 40) : null,
            journalRef: params.paper.journalRef ? str(params.paper.journalRef, 400) : null,
            doi: params.paper.doi ? str(params.paper.doi, 200) : null,
            primaryCategory: params.paper.primaryCategory ? str(params.paper.primaryCategory, 40) : null,
            categories: Array.isArray(params.paper.categories) ? params.paper.categories.slice(0, 40).map((c) => str(c, 40)) : [],
            absUrl: params.paper.absUrl ? str(params.paper.absUrl, 300) : null
          }
        : null;
      const citation = research.citation({
        bookId: params.bookId == null ? null : Number(params.bookId),
        arxivId: params.arxivId ? researchPaperId(params.arxivId) : null,
        paper,
        format: ['bibtex', 'apa', 'mla', 'text', 'ris', 'csl'].includes(params.format) ? params.format : 'bibtex'
      });
      return { ok: true, citation };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:status', () => ({ ok: true, ...research.status() }));

  ipcMain.handle('research:settings', (e, patch) => {
    try {
      if (patch && typeof patch === 'object') {
        const next = {};
        if (patch.downloadDir != null) {
          const dir = String(patch.downloadDir);
          if (!path.isAbsolute(dir)) throw new ArxivError('The download folder must be an absolute path.', { code: 'invalid' });
          next.downloadDir = dir;
        }
        if (typeof patch.lastCategory === 'string') next.lastCategory = patch.lastCategory.slice(0, 40);
        if (typeof patch.includeUpdatesInLatest === 'boolean') next.includeUpdatesInLatest = patch.includeUpdatesInLatest;
        return { ok: true, settings: research.updateSettings(next) };
      }
      return { ok: true, settings: research.settings() };
    } catch (err) {
      return asResearchError(err);
    }
  });

  ipcMain.handle('research:chooseDownloadDir', async (e) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender);
    const current = research.settings().downloadDir;
    const res = await dialog.showOpenDialog(win || undefined, {
      title: 'Choose where downloaded papers are stored',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: true, canceled: true };
    const settings = research.updateSettings({ downloadDir: res.filePaths[0] });
    return { ok: true, canceled: false, settings };
  });

  ipcMain.handle('research:openExternal', async (e, url) => {
    // Only arXiv links may open outside the app; a paper's metadata is not an
    // instruction to launch an arbitrary URL.
    try {
      const parsed = new URL(String(url));
      const allowed = ['arxiv.org', 'www.arxiv.org', 'export.arxiv.org', 'doi.org', 'www.doi.org'];
      if (parsed.protocol !== 'https:' || !allowed.includes(parsed.host)) {
        throw new ArxivError('That link is not an arXiv link.', { code: 'invalid' });
      }
      await shell.openExternal(parsed.toString());
      return { ok: true };
    } catch (err) {
      return asResearchError(err);
    }
  });

  // ------------------------ Research / Anna's Archive ----------------------
  // Same contract as the arXiv handlers above: main process validates every
  // argument, returns `{ ok: false, error, code }` for anything it refuses, and
  // never returns a credential. The account secret key is written to the macOS
  // Keychain from here and is never sent back across this boundary.

  const asAnnasFailure = (err) => {
    const failure = asAnnasError(err, 'error');
    return { ok: false, error: failure.message, code: failure.code || 'error', status: failure.status || null };
  };

  const asAnnasMd5 = (value) => {
    const text = String(value == null ? '' : value).trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(text)) throw new AnnasError('That is not a valid file identifier.', { code: 'invalid' });
    return text;
  };

  ipcMain.handle('annas:overview', () => {
    try {
      return { ok: true, ...acquisition.overview() };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:status', async () => {
    try {
      return { ok: true, ...(await acquisition.status()) };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:settings', (e, patch) => {
    try {
      if (patch && typeof patch === 'object') return { ok: true, settings: acquisition.updateSettings(patch) };
      return { ok: true, settings: acquisition.settings() };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:keyStatus', async () => {
    try {
      return { ok: true, key: await acquisition.keyStatus() };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:setKey', async (e, value, options = {}) => {
    try {
      // The value arrives as a string, is validated and written to the Keychain,
      // and is never echoed back. Only the outcome is returned.
      const result = await acquisition.setKey(typeof value === 'string' ? value : '', { verify: !!options.verify });
      return { ok: result.ok, message: result.message || null, verified: result.verified || null, key: result.status };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:removeKey', async () => {
    try {
      const result = await acquisition.removeKey();
      return { ok: result.ok, removed: result.removed, message: result.message || null, key: result.status };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:verifyKey', async () => {
    try {
      return { ok: true, ...(await acquisition.verifyKey()) };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:search', async (e, params = {}) => {
    try {
      const filters = params.filters && typeof params.filters === 'object' ? params.filters : {};
      const result = await acquisition.search({
        query: typeof params.query === 'string' ? params.query : '',
        page: Math.max(1, Math.min(60, Number(params.page) || 1)),
        limit: Math.max(1, Math.min(50, Number(params.limit) || undefined)),
        filters: {
          format: typeof filters.format === 'string' ? filters.format : null,
          language: typeof filters.language === 'string' ? filters.language : null,
          yearFrom: filters.yearFrom ? Number(filters.yearFrom) : null,
          yearTo: filters.yearTo ? Number(filters.yearTo) : null,
          minDownloads: filters.minDownloads ? Number(filters.minDownloads) : null,
          withCover: filters.withCover === true,
          order: filters.order === 'asc' ? 'asc' : 'desc'
        },
        sort: typeof params.sort === 'string' ? params.sort : null,
        force: !!params.force
      });
      return { ok: true, ...result };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:detail', async (e, params = {}) => {
    try {
      const md5 = asAnnasMd5(typeof params === 'string' ? params : params.md5);
      const result = await acquisition.detail({ md5, force: !!(params && params.force) });
      return { ok: true, ...result };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:covers', async (e, records) => {
    try {
      const list = Array.isArray(records) ? records.slice(0, 24) : [];
      // Only the two fields a cover needs cross this boundary; the rest of the
      // record is not re-sent through a second path.
      const targets = list.map((r) => ({
        md5: asAnnasMd5(r && r.md5),
        coverUrl: r && r.coverUrl ? String(r.coverUrl) : null,
        coverData: null
      }));
      await acquisition.attachCovers(targets, { limit: 24 });
      return { ok: true, covers: targets.map((t) => ({ md5: t.md5, coverData: t.coverData || null })) };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:save', async (e, record, options = {}) => {
    try {
      if (!record || typeof record !== 'object') throw new AnnasError('No record was supplied.', { code: 'invalid' });
      const result = await acquisition.save(record, { mode: options.mode === 'download' ? 'download' : options.mode === 'reference' ? 'reference' : null });
      return { ok: true, ...result };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:unsave', async (e, target, options = {}) => {
    try {
      const result = await acquisition.unsave(target, { deleteFile: !!options.deleteFile });
      return { ok: true, ...result };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:saved', (e, params = {}) => {
    try {
      return {
        ok: true,
        ...acquisition.savedList({
          kind: params.kind === 'download' || params.kind === 'reference' ? params.kind : null,
          query: typeof params.query === 'string' ? params.query : '',
          sort: ['recent', 'title', 'author', 'downloads'].includes(params.sort) ? params.sort : 'recent',
          order: params.order === 'asc' ? 'asc' : 'desc',
          limit: Math.max(1, Math.min(500, Number(params.limit) || 200)),
          offset: Math.max(0, Number(params.offset) || 0)
        })
      };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:history', () => {
    try {
      return { ok: true, items: acquisition.history(40) };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:removeHistoryEntry', (e, id) => {
    try {
      return { ok: true, ...acquisition.removeHistoryEntry(Number(id)) };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:clearHistory', () => {
    try {
      return { ok: true, ...acquisition.clearHistory() };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:download', async (e, params = {}) => {
    try {
      const md5 = asAnnasMd5(typeof params === 'string' ? params : params.md5);
      const record = params && typeof params === 'object' && params.record && typeof params.record === 'object' ? params.record : null;
      // `path_index` / `domain_index` from the fast-download contract: forwarded
      // only when the record page offered a choice and the reader made one.
      const index = (value) => (Number.isInteger(value) && value >= 0 && value <= 10000 ? value : null);
      const result = await acquisition.download({
        md5,
        record,
        pathIndex: index(params && params.pathIndex),
        domainIndex: index(params && params.domainIndex)
      });
      return { ok: true, ...result };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:cancelDownload', (e, md5) => {
    try {
      return { ok: true, cancelled: acquisition.cancelDownload(md5) };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:removeDownload', async (e, target) => {
    try {
      return { ok: true, ...(await acquisition.removeDownload(target)) };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:downloadStatus', () => {
    try {
      return { ok: true, ...acquisition.downloadStatus() };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:downloads', (e, params = {}) => {
    try {
      return {
        ok: true,
        ...acquisition.downloadHistory({
          limit: Math.max(1, Math.min(500, Number(params.limit) || 100)),
          offset: Math.max(0, Number(params.offset) || 0),
          state: ['complete', 'failed', 'cancelled', 'downloading'].includes(params.state) ? params.state : null
        })
      };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:chooseLibraryDir', async (e) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender);
    const current = acquisition.settings().libraryDir;
    const res = await dialog.showOpenDialog(win || undefined, {
      title: 'Choose where acquired books are stored',
      defaultPath: current,
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: true, canceled: true, settings: acquisition.settings() };
    const settings = acquisition.updateSettings({ libraryDir: res.filePaths[0] });
    return { ok: true, canceled: false, settings };
  });

  ipcMain.handle('annas:revealLibrary', () => {
    try {
      const dir = acquisition.settings().libraryDir;
      fs.mkdirSync(dir, { recursive: true });
      shell.openPath(dir);
      return { ok: true, dir };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:clearCache', () => {
    try {
      return { ok: true, ...acquisition.clearCache() };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });

  ipcMain.handle('annas:openExternal', async (e, url) => {
    try {
      if (!acquisition.isAllowedExternal(url)) {
        throw new AnnasError('That link is not an Anna’s Archive record page.', { code: 'invalid' });
      }
      await shell.openExternal(String(url));
      return { ok: true };
    } catch (err) {
      return asAnnasFailure(err);
    }
  });


  // ------------------------------- PDF Finder ------------------------------
  // The finder's arguments cross the same untrusted boundary as everything else:
  // a book id must be a positive integer that exists, and a batch is a list of
  // them, never a list of paths.

  const asFinderFailure = (err) => ({
    ok: false,
    error: err && err.message ? err.message : 'The PDF finder failed.',
    reason: err && err.reason ? err.reason : 'network'
  });

  const asFinderBookId = (value) => {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) throw new FinderError('That is not a valid book.', { reason: 'not-registered' });
    return id;
  };

  ipcMain.handle('finder:status', async () => {
    try {
      return { ok: true, ...(await finder.status()) };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:settings', async (e, patch) => {
    try {
      if (patch && typeof patch === 'object') {
        return { ok: true, ...(await finder.describeSettings()), saved: await finder.saveSettings(patch) };
      }
      return { ok: true, ...(await finder.describeSettings()) };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:credential', async (e, params = {}) => {
    try {
      const name = String(params.name || '').trim();
      if (!name) throw new FinderError('A credential name is required.', { reason: 'unsupported' });
      if (params.clear) await finder.clearCredential(name);
      else await finder.setCredential(name, params.value == null ? '' : String(params.value));
      return { ok: true, ...(await finder.describeSettings()) };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:chooseDownloadDir', async (e) => {
    try {
      const current = finder.getSettings().downloadDir;
      const res = await dialog.showOpenDialog({
        title: 'Choose where found PDFs are saved',
        defaultPath: current,
        properties: ['openDirectory', 'createDirectory']
      });
      if (res.canceled || !res.filePaths || !res.filePaths.length) {
        return { ok: true, canceled: true, ...(await finder.describeSettings()) };
      }
      const saved = await finder.saveSettings({ downloadDir: res.filePaths[0] });
      return { ok: true, canceled: false, saved, ...(await finder.describeSettings()) };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:find', async (e, bookId) => {
    try {
      const result = await finder.find(asFinderBookId(bookId));
      return { ok: true, ...result };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:download', async (e, bookId) => {
    try {
      const result = await finder.download(asFinderBookId(bookId));
      notifyLibraryChanged();
      return { ok: true, ...result };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:batch:start', async (e, params = {}) => {
    try {
      const ids = Array.isArray(params.bookIds) ? params.bookIds.map(asFinderBookId) : [];
      const mode = ['fast', 'ultra', 'full'].includes(params.mode) ? params.mode : undefined;
      const summary = await finder.startBatch(ids, { mode });
      notifyLibraryChanged();
      return { ok: true, ...summary };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:batch:pause', () => ({ ok: true, ...finder.pause() }));
  ipcMain.handle('finder:batch:resume', () => ({ ok: true, ...finder.resume() }));
  ipcMain.handle('finder:batch:cancel', () => ({ ok: true, ...finder.cancel() }));
  ipcMain.handle('finder:batch:status', () => {
    try {
      return { ok: true, batch: finder.batchStatus() };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:batch:retryFailed', async (e, params = {}) => {
    try {
      const mode = ['fast', 'ultra', 'full'].includes(params.mode) ? params.mode : undefined;
      const summary = await finder.retryFailed({ mode });
      notifyLibraryChanged();
      return { ok: true, ...summary };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:batch:retryAfterAuth', async (e, params = {}) => {
    try {
      const mode = ['fast', 'ultra', 'full'].includes(params.mode) ? params.mode : undefined;
      const summary = await finder.retryAfterAuth({ mode });
      notifyLibraryChanged();
      return { ok: true, ...summary };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:history', async () => {
    try {
      return { ok: true, history: await finder.history() };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:clearHistory', async () => {
    try {
      return { ok: true, history: await finder.clearHistory() };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:provenance', (e, bookId) => {
    try {
      return { ok: true, rows: finder.provenance(asFinderBookId(bookId)) };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  ipcMain.handle('finder:reveal', (e, bookId) => {
    try {
      const rows = finder.provenance(asFinderBookId(bookId));
      const file = rows.map((row) => row.file_path).find((candidate) => candidate && fs.existsSync(candidate));
      if (!file) throw new FinderError('There is no downloaded file for this book.', { reason: 'nopdf' });
      shell.showItemInFolder(file);
      return { ok: true, path: file };
    } catch (err) {
      return asFinderFailure(err);
    }
  });

  registerWorkspaceIpc({
    ipcMain,
    workspaceStore: researchWorkspace,
    relationshipEngine: relationships,
    aiService,
    withThumbUrls,
    dialog,
    fs
  });

  return { store, booksDir, userData, closeAllStreams, thumbnailEngine, metrics, memoryBudget, scheduler: processScheduler, research, acquisition, publications, finder, ai: aiService, workspace: researchWorkspace, relationships };
}

module.exports = { registerIpc, walkPdfs, supportsScopedBookmarks };
