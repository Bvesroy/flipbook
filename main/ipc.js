// Registers every IPC handler Flipbook exposes to the renderer.
// Extracted from main.js so the visual-QA harness (tools/shoot.js) can drive the
// real UI through the same code path instead of stubbing anything.
const { app, ipcMain, dialog, shell, powerMonitor } = require('electron');
const fs = require('fs');
const fsp = require('node:fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./store');
const {
  getLibrarySummary,
  createBackup,
  inspectBackup,
  restoreBackup,
  listBackups,
  verifyBackup,
  deleteBackup
} = require('./backup-service');
const { BACKUP_FILE_EXTENSION } = require('./backup-format');
const { createSettings } = require('./settings');
const { registerSettingsIpc } = require('./settings/ipc');
const {
  importPdf,
  importBookFile,
  removePdf,
  getBooksDir,
  extractMetadata,
  placeholderCover,
  writeAtomic,
  findSameFile
} = require('./books');
const {
  SUPPORTED_BOOK_EXTENSIONS,
  isSupportedBookFile,
  walkBooks
} = require('./book-formats');
const { getHomeRecommendations, clearRecommendationCache } = require('./home-recommender');
const { createProviderManager } = require('./ai/providers');
const { createCredentialStore } = require('./ai/credentials');

const SUPPORTED_FILTER_EXTENSIONS = Array.from(SUPPORTED_BOOK_EXTENSIONS).map((ext) => ext.replace(/^\./, ''));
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
const { loadAnnotations, saveAnnotations, loadLayerState, saveLayerState, removeAnnotationFiles } = require('./annotations');
const { loadHighlights, saveHighlights, exportHighlightsToPdf } = require('./highlights');
const { registerBatch5 } = require('./batch5');
const { createReadingService, registerReadingIpc } = require('./reading');
// Learn: courses, learning folders and their progress. References library books
// by id; never duplicates or deletes one.
const { createLearnService, registerLearnIpc } = require('./learn');
// Batch 3: advanced learning — ten additive engines behind a new `learn3:*` namespace.
const { createLearn3Service, registerLearn3Ipc } = require('./learn/batch3');
const { ensureAcademySchema, seedAcademyCatalog } = require('./academy');
const { createAcademyService } = require('./academy/service');
const { createRepoSync } = require('./academy/repo-sync');
const { createAcademyTransfer } = require('./academy/transfer');
const { createAcademyLinks } = require('./academy/links');
const { createAcademyAiBridge } = require('./academy/ai-bridge');
const { registerAcademyIpc } = require('./academy/ipc');
const { createJournalService, registerJournalIpc } = require('./journal');
const { exportAnnotatedPdf, readCatalog: readHandwritingCatalog } = require('./export-pdf');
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
const { createDiagnostics, redactReport } = require('./diagnostics');
const { changelogSections } = require('./changelog');
const { createScheduler } = require('./scheduler');
const { createMemoryBudget } = require('./memory-budget');
const { createMetrics } = require('./perf');
const { createWorkspaceStore, registerSessionIpc } = require('./session');
const { createSearchService } = require('./search/service');
const { registerSearchIpc } = require('./search/ipc');
const { createWorkspaceStore: createResearchWorkspaceStore } = require('./workspace/store');
const { createRelationshipEngine } = require('./workspace/relationships');
const { registerWorkspaceIpc } = require('./workspace/ipc');
const { createExplorerService } = require('./explorer/service');
const { registerExplorerIpc } = require('./explorer/ipc');
const { openRemote, revalidate, normalizeShareUrl, probe, pdfSource, listDriveFolder, FULL_OPEN_WINDOW } = require('./stream');
const { resolveFolder, resolveChildFolder, listLocalFolder, encodeBookmark, isReadable } = require('./folders');
const { extractFolderBooks } = require('./folder-extract');
const { createFolderWatcher } = require('./folder-watcher');
const {
  createOfflineDownloader,
  revalidateAll,
  removeOfflineCopy,
  offlineUsage,
  offlineDirFor
} = require('./offline');
const { describeStorage, resolveReadPath } = require('./storage');
const { homeSnapshot, withFavoriteFlags } = require('./library-query');
const { createArxivService } = require('./arxiv/service');
const { ArxivError } = require('./arxiv/client');
const { createWikipedia, WikiError } = require('./wikipedia');
const { createAnnasService } = require('./annas/service');
const { createZlibService } = require('./zlib/service');
const { registerZlibIpc } = require('./zlib/ipc');
const { createLibgenService, registerLibgenIpc } = require('./libgen');
const { createPaperService, registerPaperIpc } = require('./paper');
const { createDiscoveryService, registerDiscoveryIpc } = require('./discovery');
const { createUnifiedDiscovery, registerUnifiedIpc } = require('./discovery-unified/integration');
const { createFinderService } = require('./finder');
const { createResearchService } = require('./research/service');
const { registerResearchIpc } = require('./research/ipc');
const { createGraphService } = require('./graph');
const { registerGraphIpc } = require('./graph/ipc');
const { FinderError } = require('./finder/errors');
const { AnnasError, asAnnasError } = require('./annas/client');
const { createQuelleService } = require('./quelle/service');
const { registerQuelleIpc } = require('./quelle/ipc');
const { createAiService } = require('./ai/service');
const { createLibrarianService } = require('./librarian/service');
const { registerLibrarianIpc } = require('./librarian/ipc');
// `main/knowledge/*` is required lazily, inside the try/catch that constructs
// the service (see the Knowledge Evolution block below). A module-level require
// of a feature that is still being written throws at load time, which takes the
// whole window with it — the catch never gets a chance to degrade. The same
// reasoning already governs `createIngestService` and the intelligence service;
// this is the one place where the require itself was the hazard.
const { createTextEngine } = require('./text/engine');
const { TEXT_ERROR, textError, PAGE_KIND } = require('./text/contracts');
const { createPngRenderer } = require('./text/render');
// Research Ingest: locate a paper's sources, import the PDFs, order them into a
// reading sequence. It was written as a complete feature — schema, service,
// session store, IPC surface — but nothing ever required the bridge, so the
// renderer's `flipbook.ingest` was `undefined`. Wired here, the same way the
// other services are.
const { createIngestService } = require('./ingest/service');
const { registerIngestIpc } = require('./ingest/ipc');
// Personal Knowledge Intelligence dashboard. Its own schema and IPC namespace;
// it reads library/reading tables and writes only intelligence_* rows.
const { createIntelligenceService } = require('./intelligence/service');
const { registerIntelligenceIpc } = require('./intelligence/ipc');
// Batch 1 knowledge intelligence. Additive: one service over the existing db
// and the services already created in this function; removing the two lines
// below leaves the rest of Flipbook exactly as it was.
const { createKintelService, registerKintelIpc } = require('./kintel');
// Batch 6 personal knowledge. Additive orchestration over the graph,
// knowledge, kintel, intelligence, research-lab and AI services created below;
// it owns no documents and opens no second database.
const { createPkService, registerPkIpc } = require('./pk');
// Local Deep Research bridge (LDR feature parity). Additive: its own runtime,
// its own JSON store and a dedicated `ldr:*` IPC namespace. Constructed lazily
// inside registerIpc so a failure here degrades to "unavailable" in the panel
// and cannot stop the reader from opening a PDF.
const { createLdrStore } = require('./ldr/store');
const { createLdrService } = require('./ldr/service');
const { registerLdrIpc } = require('./ldr/ipc');
// Batch 2 Research Lab. Additive: its own `lab:*` namespace and its own
// `lab_*` tables. Required at module scope so the integration-seam audit can
// see that the IPC-registering module is reachable from the app entry point.
const { createResearchLab } = require('./research-lab');
// Batch 4 Book Intelligence (Features 31-40). Additive: its own `bookintel:*`
// namespace and its own `bi_*` tables. The setup below is guarded so a failure
// in any extractor can never stop the reader from opening.
const { createBookIntel } = require('./bookintel');
const { registerBookIntelIpc } = require('./bookintel/ipc');
const { startCorsoeServer } = require('./corsoe/server');

// The live lab instance, kept for process-shutdown disposal. Set inside
// registerIpc; the reader never sees this handle.
let activeResearchLab = null;
function getActiveResearchLab() { return activeResearchLab; }
// Batch 4 Book Intelligence kernel instance, kept for process-shutdown disposal.
let activeBookIntel = null;
function getActiveBookIntel() { return activeBookIntel; }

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
  const sessionDir = userData;
  const paginatedDir = path.join(userData, 'paginated');
  const backupsDir = path.join(userData, 'backups');
  let bookIntel = null;
  const store = createStore(path.join(userData, 'flipbook.db'));

  // Every folder the app knows about should be able to name the books it holds.
  // Extraction has always filed those books into a category named after the
  // folder but never recorded the folder itself, so the Explorer's folder tree
  // had counts and nothing under them. This is the one-time repair: it only
  // touches books that have no folder yet, so it is safe on every launch and
  // cannot undo a book the user has since filed somewhere else.
  try {
    if (typeof store.backfillFolderMembership === 'function') {
      const filed = store.backfillFolderMembership();
      if (!quiet && filed && filed.filed) console.log(`[folders] filed ${filed.filed} documents under their folder`);
    }
  } catch (err) {
    if (!quiet) console.error('[folders] membership backfill failed:', err.message);
  }

  // Phase-3 research workspace state: collections, relationships, research
  // notes, page history and cross-document search. Its schema is additive (see
  // main/workspace/schema.js), so an existing library is upgraded in place.
  const researchWorkspace = createResearchWorkspaceStore({ db: store.getDb() });
  const relationships = createRelationshipEngine({ db: store.getDb() });

  // Universal search. Built here, directly after the store, because importing a
  // book should start indexing it immediately; the text engine it needs for
  // page text and OCR is created further down and arrives as a getter. Creating
  // it is additive — a failure degrades search to "not ready" but never stops a
  // PDF opening, so the whole construction is guarded.
  let academyService = null;
  let academyLinks = null;
  let searchService = null;
  try {
    searchService = createSearchService({
      store,
      text: () => textEngine,
      journals: () => journalService,
      academy: () => academyService,
      academyLinks: () => academyLinks,
      broadcast: undefined,
      emit: (channel, payload) => {
        for (const win of require('electron').BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send(channel, payload);
        }
      },
      log: quiet ? () => {} : (msg) => console.log('[search]', msg)
    });
  } catch (err) {
    if (!quiet) console.error('[search] could not build the index:', err.message);
    searchService = null;
  }
  /** Index freshly imported or changed books without blocking the caller. */
  const indexBooksSoon = (books) => {
    if (!searchService) return;
    for (const book of books || []) {
      if (!book || book.id == null) continue;
      Promise.resolve()
        .then(() => searchService.indexDoc(`book:${book.id}`))
        .catch((err) => { if (!quiet) console.error('[search] index failed:', err.message); });
    }
  };
  const forgetBookInIndex = (bookId) => {
    if (!searchService || bookId == null) return;
    try { searchService.removeDoc(`book:${bookId}`); } catch (_) { /* index optional */ }
  };

  // Tab workspace persistence lives in its own module: it is the only state
  // Flipbook writes outside the library database, and it has to be atomic.
  const workspaceStore = registerSessionIpc({ store: createWorkspaceStore({ dir: userData }) });

  // Reading intelligence: sessions, page activity, durable progress and the
  // aggregates every dashboard reads. Its schema is additive and versioned in
  // library_state, so an existing library upgrades in place. A session left
  // open by the last run is closed at its final heartbeat, and suspend, lock
  // and quit all close the live ones.
  const broadcastReading = (channel, payload) => {
    for (const win of require('electron').BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }
  };
  const readingService = createReadingService({
    db: store.getDb(),
    booksDir,
    loadHighlights,
    loadAnnotations,
    app,
    powerMonitor,
    broadcast: broadcastReading
  });

  // Learn: categories, nested learning folders and ordered courses over the
  // same books table. Its own schema is additive (main/learn/schema.js), so an
  // existing library upgrades in place on first launch.
  const learnService = createLearnService({
    db: store.getDb(),
    userData,
    appVersion: app.getVersion()
  });

  // Batch 3 advanced learning. Its schema is additive and idempotent, so a
  // first launch creates it and an older database upgrades in place. A failure
  // here must never prevent Flipbook from starting: the UI feature-detects the
  // bridge and falls back to the existing Learn surface.
  let learn3Service = null;
  try {
    learn3Service = createLearn3Service({
      db: store.getDb(),
      userData,
      ai: null,
      kintel: null,
      intelligence: null,
      knowledge: null
    });
  } catch (err) {
    console.error('[learn3] service unavailable:', err && err.message);
  }

  // Academy: curated university video courses, collections, learning paths,
  // analytics, repo sync, cross-links, and AI study bridge.
  let academyRepoSync = null;
  let academyTransfer = null;
  const broadcastAcademy = (channel, payload) => {
    for (const win of require('electron').BrowserWindow.getAllWindows()) {
      if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
    }
  };
  try {
    const academyDb = store.getDb();
    ensureAcademySchema(academyDb);
    seedAcademyCatalog(academyDb);
    const academyLog = quiet ? { warn: () => {}, log: () => {}, error: () => {} } : console;
    academyService = createAcademyService({ db: academyDb, emit: broadcastAcademy, log: academyLog });
    academyRepoSync = createRepoSync({ db: academyDb, emit: broadcastAcademy, log: academyLog });
    academyTransfer = createAcademyTransfer({ db: academyDb, emit: broadcastAcademy });
    academyLinks = createAcademyLinks({ db: academyDb, emit: broadcastAcademy, log: academyLog });
  } catch (err) {
    if (!quiet) console.error('[academy] service unavailable:', err && err.message);
    academyService = null;
    academyLinks = null;
  }

  // Journals: a document type the reader owns. Files, not rows, so a save
  // while drawing never queues behind the library indexer and the document is
  // portable by copy. Created before the window opens so a first launch can
  // offer one instead of an empty list.
  const journalsDir = path.join(userData, 'journals');
  const journalService = createJournalService({
    userData,
    db: store && store.db ? store.db : null,
    log: quiet ? () => {} : (msg) => console.log('[journal]', msg)
  });
  const broadcastJournal = (channel, payload) => {
    for (const win of require('electron').BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
    }
  };
  registerJournalIpc({ ipcMain, journal: journalService, broadcast: broadcastJournal });
  try {
    journalService.ensureWelcomeJournal();
  } catch (err) {
    if (!quiet) console.error('[journal] could not seed a first journal:', err.message);
  }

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

  // Settings: the single writer for every preference in the app. Built here
  // because it needs both the library store (its backing table) and the window
  // channel (its change broadcast); every other domain consumes it rather than
  // keeping a store of its own.
  const settingsService = createSettings({
    store,
    log: quiet ? () => {} : (msg) => console.log('[settings]', msg)
  });
  registerSettingsIpc({ ipcMain, settings: settingsService, broadcast });

  // Diagnostics. Every figure is measured at the moment it is asked for; the
  // probes below are the subsystems that can answer honestly, and a subsystem
  // with no probe reports `available: false` with a reason instead of a zero.
  const diagnostics = createDiagnostics({
    userDataPath: userData,
    libraryPath: path.join(userData, 'flipbook.db'),
    offlineDir,
    cacheDirs: [path.join(userData, 'thumbnails'), path.join(userData, 'cloud')],
    // The sampling policy the Diagnostics page offers is read here, so a change
    // to the interval, the CPU window or the storage walk is a change to the
    // next measurement rather than to a stored preference nothing consults.
    settings: (id) => settingsService.get(id),
    appInfo: () => ({
      name: 'Flipbook',
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      packaged: app.isPackaged,
      userData
    }),
    providers: {
      scheduler: () => ({
        label: 'Background scheduler',
        queueDepth: processScheduler.queueDepth,
        active: processScheduler.activeCount,
        paused: !!processScheduler.paused
      }),
      thumbnails: () => {
        try {
          const stats = thumbnailManager.stats();
          return { label: 'Thumbnails', ...stats };
        } catch (err) {
          return null;
        }
      },
      ai: () => {
        try {
          const settings = aiService.publicSettings();
          return {
            label: 'Flipbook AI',
            provider: settings.activeProviderId,
            streaming: !!settings.streaming,
            indexedBooks: typeof aiService.documents === 'function' ? undefined : undefined
          };
        } catch (_) {
          return null;
        }
      },
      pdf: () => ({
        label: 'PDF rendering',
        renderer: 'pdfjs-dist',
        cacheEntries: typeof thumbCache !== 'undefined' && thumbCache && thumbCache.size ? thumbCache.size : 0
      })
    }
  });

  // About: the version this process is actually running, and the changelog that
  // ships beside it. Both are read from disk so the About page cannot drift from
  // the release it belongs to.
  ipcMain.handle('app:info', () => ({
    ok: true,
    info: {
      name: 'Flipbook',
      version: app.getVersion(),
      packaged: app.isPackaged,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch
    }
  }));

  ipcMain.handle('app:changelog', async () => {
    try {
      const candidates = [
        path.join(app.getAppPath(), 'CHANGELOG.md'),
        path.join(__dirname, '..', 'CHANGELOG.md')
      ];
      // How much of each release the About page shows: every bullet, or only
      // the first line of each version heading.
      const detail = settingsService.get('about.changelog.window') === 'full' ? 'full' : 'summary';
      for (const file of candidates) {
        try {
          const text = await fsp.readFile(file, 'utf8');
          const view = changelogSections(text, { window: detail });
          return { ok: true, path: file, ...view, text: text.slice(0, 40000) };
        } catch (_) {
          /* try the next location */
        }
      }
      return { ok: false, message: 'No CHANGELOG.md ships with this build.' };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });

  ipcMain.handle('diagnostics:sample', async (e, options) => {
    try {
      const sample = await diagnostics.sample(options || {});
      return { ok: true, sample };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });

  ipcMain.handle('diagnostics:export', async (e, payload) => {
    try {
      const sample = (payload && payload.sample) || (await diagnostics.sample({ deepScan: true }));
      const { BrowserWindow } = require('electron');
      const win = BrowserWindow.fromWebContents(e.sender);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const res = await dialog.showSaveDialog(win, {
        title: 'Export diagnostic report',
        defaultPath: path.join(app.getPath('documents'), `flipbook-diagnostics-${stamp}.json`),
        filters: [{ name: 'JSON', extensions: ['json'] }]
      });
      if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
      // `privacy.redact.reports` decides this unless the caller asks otherwise.
      // Before, the document claimed `redacted: true` and shipped every path.
      const redact = payload && typeof payload.redacted === 'boolean'
        ? payload.redacted
        : settingsService.get('privacy.redact.reports') !== false;
      const document = {
        format: 'flipbook-diagnostics',
        schemaVersion: 1,
        redacted: redact,
        redaction: redact ? 'paths, account names and secrets replaced' : 'none',
        exportedAt: new Date().toISOString(),
        sample: redact ? redactReport(sample) : sample
      };
      await fsp.writeFile(res.filePath, JSON.stringify(document, null, 2), 'utf8');
      return { ok: true, path: res.filePath };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  });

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

  // The paper texture library. It needs the same store (its tables live in the
  // library database), the same userData directory (textures are files, not
  // blobs in SQLite) and the same broadcast channel, because applying a paper
  // has to repaint every open reader window, not just the one that asked.
  const paperService = createPaperService({
    store,
    userData,
    broadcast,
    log: quiet ? () => {} : (msg) => console.log('[paper]', msg)
  });
  registerPaperIpc({
    ipcMain,
    service: paperService,
    dialog,
    shell,
    log: quiet ? () => {} : (msg) => console.log('[paper]', msg)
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
    onImported: (bookId) => {
      if (!bookId) return;
      notifyLibrarianImport(bookId);
      indexBooksSoon([{ id: bookId }]);
    },
    log: quiet ? () => {} : (msg) => console.log('[zlib]', msg)
  });
  registerZlibIpc({
    ipcMain,
    service: zlib,
    shell,
    log: quiet ? () => {} : (msg) => console.log('[zlib]', msg)
  });

  // LibGen. Direct book search & import without requiring API keys or
  // accounts; mirrors Z-Library's download/import/progress pattern.
  const libgen = createLibgenService({
    store,
    userData,
    thumbnails: { request: (id) => thumbnailManager.getThumbnailForBook(id) },
    onProgress: (payload) => broadcast('libgen:progress', payload),
    onChange: (payload) => {
      broadcast('library:changed');
      broadcast('libgen:changed', payload || {});
    },
    log: quiet ? () => {} : (msg) => console.log('[libgen]', msg)
  });
  registerLibgenIpc({
    ipcMain,
    service: libgen,
    shell,
    log: quiet ? () => {} : (msg) => console.log('[libgen]', msg)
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
      // The finder's real resolve → download → register path. Importing a
      // recommendation is the same operation as attaching a found PDF to a book,
      // so discovery calls the working implementation instead of growing a
      // second downloader.
      library: {
        importDiscovered: (paper, opts) => finder.importDiscovered(paper, opts || {})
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

  // Local Deep Research bridge. Additive runtime with its own JSON store under
  // userData/ldr and a dedicated `ldr:*` channel namespace. A construction
  // failure must not stop a PDF opening, so it degrades to "unavailable".
  let ldr = null;
  try {
    const ldrStore = createLdrStore({ dir: path.join(userData, 'ldr') });
    ldr = createLdrService({
      store: ldrStore,
      dir: path.join(userData, 'ldr'),
      // Exports are written by main, into a directory the app owns. The
      // renderer names a format only.
      exportDir: path.join(userData, 'ldr', 'exports'),
      // Private-corpus access for Document Analysis / the local-docs engine.
      // The library query is the same one the Books pane uses; a throwing store
      // must degrade to "no private matches", never to a failed run.
      librarySearch: (query, options) => {
        try {
          return store.search(String(query == null ? '' : query), options || {});
        } catch (err) {
          if (!quiet) console.error('[ldr] library search failed:', err.message);
          return [];
        }
      },
      broadcast: (channel, payload) => {
        for (const win of require('electron').BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send(channel, payload);
        }
      },
      log: quiet ? () => {} : (msg) => console.log('[ldr]', msg)
    });
    registerLdrIpc({
      ipcMain,
      service: ldr,
      log: quiet ? () => {} : (msg) => console.log('[ldr]', msg)
    });
  } catch (err) {
    ldr = null;
    if (!quiet) console.error('[ldr] bridge unavailable:', err.message);
  }

  // Knowledge graph. Its tables are created by main/graph/schema.js against the
  // same database handle, and it owns no document rows: every node is a
  // projection of the library, the catalogue and the reader's annotations. The
  // service is constructed here so a rebuild is scheduled by the same library
  // change notification the rest of the window listens to.
  let graph = null;
  try {
    graph = createGraphService({
      db: store.getDb(),
      broadcast,
      log: quiet ? () => {} : (msg) => console.log('[graph]', msg)
    });
    registerGraphIpc({
      ipcMain,
      service: graph,
      log: quiet ? () => {} : (msg) => console.log('[graph]', msg)
    });
  } catch (err) {
    // The graph is additive: a failure to construct it must not stop the reader
    // opening a PDF. The surface reports "graph unavailable" instead of blank.
    graph = null;
    if (!quiet) console.error('knowledge graph unavailable:', err.message);
  }

  // Knowledge Evolution (Feature 07). One graph over the documents, subjects,
  // notes, highlights and catalogue papers the app already stores, with the
  // history, clusters, gap analysis, pathways and profile built on top of it.
  // It owns `knowledge_*` tables only; every other table is read-only here. A
  // construction failure is additive and must never stop a document opening.
  let knowledge = null;
  try {
    const { createKnowledgeService } = require('./knowledge/service');
    const { registerKnowledgeIpc } = require('./knowledge/ipc');
    knowledge = createKnowledgeService({
      store,
      booksDir,
      research: discovery,
      log: quiet ? () => {} : (msg) => console.log('[knowledge]', msg)
    });
    registerKnowledgeIpc({
      ipcMain,
      service: knowledge,
      shell,
      log: quiet ? () => {} : (msg) => console.log('[knowledge]', msg)
    });
  } catch (err) {
    knowledge = null;
    if (!quiet) console.error('knowledge evolution unavailable:', err.message);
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
    // The graph projects the library, so a library change is a graph change. It
    // is marked stale here, synchronously, and rebuilt in the background only if
    // a graph has been opened before; the next open would otherwise pay for a
    // rebuild the reader never asked to see.
    if (graph) {
      try {
        graph.markStale('library');
      } catch (err) {
        if (!quiet) console.error('graph invalidation failed:', err.message);
      }
    }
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
    if (!isSupportedBookFile(filePath)) {
      return { book: null, reason: `${path.basename(filePath)} is not a supported book format.` };
    }
    if (!fs.existsSync(filePath)) {
      return { book: null, reason: `${path.basename(filePath)} is no longer at that location.` };
    }
    try {
      const existing = store.resolveBookForFile({
        path: filePath,
        title: path.basename(filePath, path.extname(filePath)),
        sizeBytes: fs.statSync(filePath).size
      });
      if (existing) return { book: existing, reused: true, reason: null };
      // Copying the file into the library gives it a new path, so a second
      // import of the same file would look new and shelve a duplicate. Size and
      // content answer it properly.
      const same = await findSameFile(store, filePath);
      if (same) return { book: same, reused: true, reason: null };
      const isPdf = filePath.toLowerCase().endsWith('.pdf');
      const book = isPdf
        ? await importPdf(store, filePath, booksDir)
        : await importBookFile(store, filePath, booksDir);
      return { book, reason: null };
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
  /** Queue one imported book for background analysis, if the librarian exists. */
  function notifyLibrarianImport(bookId) {
    if (!librarian) return;
    try {
      librarian.notifyImport(bookId);
    } catch (err) {
      if (!quiet) console.error('librarian import hook failed:', err && err.message);
    }
  }

  function importReport(imported, errors) {
    // A new book is the librarian's normal trigger. Queueing here covers every
    // import surface that answers with this report; the periodic scan catches
    // the paths that add books without going through it.
    if (Array.isArray(imported) && imported.length) {
      const engine = thumbnailEngine || (thumbnailManager && thumbnailManager.engine);
      for (const book of imported) {
        if (!book || !book.id) continue;
        notifyLibrarianImport(book.id);
        if (engine && typeof engine.request === 'function') {
          // Eagerly pre-warm grid thumbnails at near-viewport priority so newly
          // imported books render their covers immediately without blocking UI work.
          Promise.resolve(
            engine.request(
              { bookId: book.id, variant: 'grid' },
              { tier: 1, group: 'import-warmup' }
            )
          ).catch(() => {});
        }
      }
    }
    return { imported, failed: errors.length, errors };
  }

  const folderWatcher = createFolderWatcher({
    store,
    walkBooks,
    importOne,
    onBooksAdded: ({ collection, books }) => {
      if (books.length) {
        scheduleAutoOrganize('folder-watch');
        indexBooksSoon(books);
      }
      broadcast('folders:collectionUpdated', { collection, books });
    },
    onError: (err) => {
      if (!quiet) console.warn('[folder-watcher]', err && err.message);
    }
  });
  folderWatcher.startAll().catch((err) => {
    if (!quiet) console.warn('[folder-watcher] startAll failed:', err && err.message);
  });
  app.on('before-quit', () => folderWatcher.stopAll());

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
      filters: [
        { name: 'Books', extensions: SUPPORTED_FILTER_EXTENSIONS },
        { name: 'PDF', extensions: ['pdf'] }
      ]
    });
    if (r.canceled) return importReport([], []);
    const imported = [];
    const errors = [];
    for (const f of r.filePaths) {
      const result = await importOne(f);
      if (result.book) imported.push(result.book);
      else errors.push({ path: f, message: result.reason });
    }
    if (imported.length) { scheduleAutoOrganize('import'); indexBooksSoon(imported); }
    return importReport(imported, errors);
  });
  ipcMain.handle('books:importFolder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (r.canceled || r.filePaths.length === 0) return importReport([], []);
    const files = walkBooks(r.filePaths[0]);
    const imported = [];
    const errors = [];
    for (const f of files) {
      const result = await importOne(f);
      if (result.book) imported.push(result.book);
      else errors.push({ path: f, message: result.reason });
    }
    if (imported.length) { scheduleAutoOrganize('import-folder'); indexBooksSoon(imported); }
    // A folder with no supported books in it is not a failure; it is an empty answer.
    return importReport(imported, errors);
  });
  ipcMain.handle('books:pickPaths', async (_e, opts) => {
    const { mode = 'files' } = opts || {};
    const dialogOpts = mode === 'folders'
      ? { properties: ['openDirectory', 'multiSelections'] }
      : {
          properties: ['openFile', 'multiSelections'],
          filters: [
            { name: 'Books', extensions: SUPPORTED_FILTER_EXTENSIONS },
            { name: 'PDF', extensions: ['pdf'] }
          ]
        };
    const r = await dialog.showOpenDialog(dialogOpts);
    return {
      canceled: Boolean(r.canceled),
      filePaths: Array.isArray(r.filePaths) ? r.filePaths : []
    };
  });
  ipcMain.handle('books:importPaths', async (e, paths) => {
    const list = Array.isArray(paths) ? paths : [paths];
    const imported = [];
    const errors = [];
    const collections = [];
    for (const p of list) {
      if (p == null || p === '') {
        errors.push({ path: null, message: NO_PATH_REASON });
        continue;
      }
      let candidates = [p];
      let watchedCol = null;
      try {
        const stat = fs.statSync(p);
        if (stat.isDirectory()) {
          candidates = walkBooks(p, { recursive: true });
          watchedCol = store.ensureWatchedCollection({
            name: path.basename(p) || 'Folder Collection',
            path: p
          });
          if (watchedCol) collections.push(watchedCol);
        } else if (!stat.isFile()) {
          throw new Error('That path is not a readable book file or folder.');
        }
      } catch (err) {
        errors.push({ path: typeof p === 'string' ? p : null, message: err.message || 'That path could not be read.' });
        continue;
      }
      for (const candidate of candidates) {
        const result = await importOne(candidate);
        if (result.book) {
          imported.push(result.book);
          if (watchedCol && result.book.id != null) {
            store.addBookToFolder(result.book.id, watchedCol.id);
          }
        } else {
          errors.push({ path: candidate, message: result.reason });
        }
      }
      if (watchedCol) {
        folderWatcher.watchCollection(watchedCol).catch((err) => {
          if (!quiet) console.warn('[folder-watcher]', err && err.message);
        });
      }
    }
    if (imported.length) { scheduleAutoOrganize('import-paths'); indexBooksSoon(imported); }
    const report = importReport(imported, errors);
    if (collections.length) report.collections = collections;
    return report;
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
    forgetBookInIndex(id);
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
  for (const key of ['inProgress', 'recent', 'favorites', 'added', 'toRead', 'finished', 'onReading']) {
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
  ipcMain.handle('library:favorites', (e, opts) => withThumbUrls(
    withFavoriteFlags(store.listFavorites(opts || {})),
    (opts && opts.variant) || 'grid'
  ));
  ipcMain.handle('library:shelf', (e, shelf, opts) => withThumbUrls(
    store.listByShelf(String(shelf || ''), opts || {}),
    (opts && opts.variant) || 'grid'
  ));
  ipcMain.handle('library:inProgress', (e, limit) => store.listInProgress(limit || 50));
  ipcMain.handle('library:progress', (e, id) => {
    const row = store.getBook(id);
    return row ? store.progressFor(row) : 0;
  });

  ipcMain.handle('books:update', (e, id, patch) => {
    const res = store.updateBook(id, patch || {});
    if (patch && ('is_favorite' in patch || 'isFavorite' in patch || 'favorite' in patch)) {
      clearRecommendationCache();
    }
    return res;
  });
  ipcMain.handle('books:toggleFavorite', (e, id) => {
    assertBook(id);
    const next = store.toggleFavorite(id);
    clearRecommendationCache();
    return next;
  });

  // A shelf is a manual mark, so it has one write path and one shape: the book
  // and the shelf it should carry (`null` takes it off every shelf).
  ipcMain.handle('books:shelf', (e, request = {}) => {
    const id = Number(request.id);
    assertBook(id);
    return store.setShelf(id, request.shelf == null ? null : String(request.shelf));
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
  ipcMain.handle('folders:delete', (e, id) => {
    folderWatcher.unwatchCollection(id);
    return store.deleteFolder(id);
  });
  ipcMain.handle('folders:syncCollection', (e, id) => {
    const col = store.getFolder(id);
    return col ? folderWatcher.syncCollection(col) : { added: 0 };
  });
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
  ipcMain.handle('categories:merge', (e, sourceId, targetId) => store.mergeCategories(sourceId, targetId));
  // Bridge order is (categoryId, bookId); the store helpers take (bookId, categoryId).
  ipcMain.handle('categories:addBook', (e, categoryId, bookId) => store.addBookToCategory(bookId, categoryId));
  ipcMain.handle('categories:removeBook', (e, categoryId, bookId) => store.removeBookFromCategory(bookId, categoryId));

  // ---------- tags ----------
  ipcMain.handle('tags:list', () => (typeof store.listTags === 'function' ? store.listTags() : store.listAllTags()));
  ipcMain.handle('tags:create', (e, payload) => store.createTag(payload || {}));
  ipcMain.handle('tags:update', (e, id, patch) => store.updateTag(id, patch || {}));
  ipcMain.handle('tags:delete', (e, tagId) => store.deleteTag(tagId));
  ipcMain.handle('tags:forBook', (e, bookId) => (typeof store.getBookTags === 'function' ? store.getBookTags(bookId) : store.listBookTagDetails(bookId)));
  ipcMain.handle('tags:setForBook', (e, bookId, tagIds) => store.setBookTags(bookId, tagIds));
  ipcMain.handle('tags:bookTags', (e, bookId) => store.listBookTags(bookId));
  ipcMain.handle('tags:bookTagDetails', (e, bookId) => store.listBookTagDetails(bookId));
  ipcMain.handle('tags:setBookTags', (e, bookId, tagNames) => store.setBookTags(bookId, tagNames));
  ipcMain.handle('tags:addBookTag', (e, bookId, tagName) => {
    if (typeof store.addBookTag === 'function' && typeof tagName === 'number') {
      return store.addBookTag(bookId, tagName);
    }
    const tagId = store.ensureTag(tagName);
    return store.tagBook(bookId, tagId);
  });
  ipcMain.handle('tags:removeBookTag', (e, bookId, tagIdOrName) => store.removeBookTag(bookId, tagIdOrName));
  ipcMain.handle('tags:rename', (e, tagId, newName) => store.renameTag(tagId, newName));
  ipcMain.handle('tags:books', (e, tagIdOrName, opts) => store.listTagBooks(tagIdOrName, opts || {}));

  // ---------- Flipbook AI: document assistant ----------
  //
  // One service for the whole feature. It reaches the network only through the
  // provider the reader configured, reads only books that have local bytes, and
  // writes only into its own index cache under userData — never next to a PDF.
  // OCR's page raster. The renderer builds its canvases with pdf.js's own
  // `NodeCanvasFactory`, because pdf.js carries its own copy of node-canvas and
  // refuses a canvas from another copy as soon as a page contains an inline
  // image — the exact pages OCR exists for.
  const renderPageToPng = createPngRenderer();

  // ---------- Feature 3: the text engine ----------
  //
  // One engine per process. It owns native text extraction, page
  // classification, the on-demand OCR fallback and the findable-text index, and
  // it is the only place a PDF is parsed for words. The AI service above shares
  // its extractor, OCR engine, tokenizer and geometry, so the two features cannot
  // disagree about what a page says or where a sentence sits on it.
  const textLogger = quiet ? () => {} : (msg) => console.log('[text]', msg);
  const textEngine = createTextEngine({
    userDataPath: userData,
    renderPageToPng,
    logger: textLogger,
    broadcast,
    languages: ['en']
  });

  const textCall = async (fn) => {
    try {
      return { ok: true, data: await fn() };
    } catch (err) {
      return {
        ok: false,
        code: (err && err.code) || 'text_error',
        message: (err && err.message) || 'The text engine could not complete that.'
      };
    }
  };

  /** Resolve a library id to readable bytes, refusing a streamed book honestly. */
  const openTextDocument = (bookId) => {
    const row = assertBook(bookId);
    const read = resolveReadPath(row);
    if (!read) {
      throw textError(TEXT_ERROR.DOCUMENT_UNREADABLE,
        'There is no local copy of this book, so its text cannot be read yet.');
    }
    if (read.via === 'stream') {
      throw textError(TEXT_ERROR.DOCUMENT_UNREADABLE,
        'This book streams from the cloud. Download it to select or search its text.');
    }
    return textEngine.openBook({
      bookId,
      filePath: read.path,
      pageCount: row.page_count,
      title: row.title
    });
  };

  ipcMain.handle('text:open', (e, bookId) => textCall(() => openTextDocument(bookId)));
  ipcMain.handle('text:close', (e, bookId) => textCall(() => textEngine.closeBook(bookId)));
  ipcMain.handle('text:page', (e, bookId, n, opts = {}) => textCall(() => textEngine.page(bookId, n, {
    ocr: opts.ocr === true ? 'auto' : opts.ocr === 'force' ? 'force' : 'never',
    quality: opts.quality || null
  })));
  ipcMain.handle('text:prefetch', (e, bookId, pages, opts = {}) =>
    textCall(() => textEngine.prefetch(bookId, pages, { current: opts.current || null })));
  ipcMain.handle('text:analyze', (e, bookId, opts = {}) =>
    textCall(() => textEngine.analyze(bookId, { limit: opts.limit || 12 })));
  ipcMain.handle('text:summary', (e, bookId) => textCall(() => textEngine.summary(bookId)));
  ipcMain.handle('text:select', (e, bookId, payload = {}) => textCall(() => textEngine.select(bookId, payload)));
  ipcMain.handle('text:selectAt', (e, bookId, payload = {}) => textCall(() => textEngine.selectAt(bookId, payload)));
  ipcMain.handle('text:selectUnit', (e, bookId, payload = {}) => textCall(() => textEngine.selectUnit(bookId, payload)));
  ipcMain.handle('text:quote', (e, bookId, payload = {}) => textCall(() => textEngine.selectQuote(bookId, payload)));
  ipcMain.handle('text:context', (e, bookId, payload = {}) => textCall(() => textEngine.context(bookId, payload)));
  ipcMain.handle('text:search', (e, bookId, query, opts = {}) => textCall(() => textEngine.search(bookId, query, {
    limit: Math.max(1, Math.min(200, Number(opts.limit) || 50)),
    page: Number.isFinite(opts.page) ? Number(opts.page) : null
  })));
  ipcMain.handle('text:indexPages', (e, bookId, pages, opts = {}) =>
    textCall(() => textEngine.indexPages(bookId, pages, { quality: opts.quality || null })));
  ipcMain.handle('text:buildIndex', (e, bookId) => textCall(() => textEngine.buildIndex(bookId)));
  ipcMain.handle('text:indexState', (e, bookId) => textCall(() => textEngine.indexState(bookId)));
  ipcMain.handle('text:ocrStatus', () => textCall(() => textEngine.ocrStatus()));
  ipcMain.handle('text:cancel', (e, bookId) => textCall(() => textEngine.cancel(bookId)));
  ipcMain.handle('text:setQuality', (e, name) => textCall(() => textEngine.setQuality(name)));
  ipcMain.handle('text:stats', () => textCall(() => textEngine.stats()));
  ipcMain.handle('text:clearCache', (e, bookId) => textCall(() => textEngine.clearCache(bookId)));

  // Search IPC lives in its own module; the namespace is `search:*` and every
  // handler is additive to the existing library:search channels, which stay
  // exactly as they were for the sidebar filter.
  if (searchService) {
    registerSearchIpc({
      ipcMain,
      service: searchService,
      broadcast,
      log: quiet ? () => {} : (msg) => console.log('[search]', msg)
    });
  }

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
  journalService.attachIntegrations({ aiService });

  let homeAiManager = null;
  try {
    homeAiManager = createProviderManager({
      getSettings: () => aiService.getSettings(),
      credentials: createCredentialStore({
        platform: process.platform,
        log: quiet ? () => {} : (msg) => console.log('[home-ai]', msg)
      }),
      logger: quiet ? () => {} : (msg) => console.log('[home-ai]', msg)
    });
  } catch (err) {
    if (!quiet) console.error('[home-ai] provider manager unavailable:', err && err.message);
    homeAiManager = null;
  }

  ipcMain.handle('home:recommendations', async (e, opts) => {
    try {
      return await getHomeRecommendations({
        store,
        aiManager: homeAiManager,
        academyService,
        academyLinks,
        forceRefresh: Boolean(opts && opts.forceRefresh),
        ...(opts && opts.limit != null ? { limit: opts.limit } : {})
      });
    } catch (err) {
      return { ok: false, message: (err && err.message) || String(err) };
    }
  });
  ipcMain.handle('home:refreshRecommendations', async (e, opts) => {
    try {
      return await getHomeRecommendations({
        store,
        aiManager: homeAiManager,
        academyService,
        academyLinks,
        forceRefresh: true,
        ...(opts && opts.limit != null ? { limit: opts.limit } : {})
      });
    } catch (err) {
      return { ok: false, message: (err && err.message) || String(err) };
    }
  });

  // Research Librarian.
  //
  // A background feature with its own IPC namespace (`librarian:*`). It reuses
  // the same provider manager configuration and credential store as Flipbook AI
  // through its own gateway, so there is no second place to configure a model.
  // A failure to construct it degrades the librarian surfaces to "unavailable";
  // it must never stop a document opening.
  let librarian = null;
  try {
    librarian = createLibrarianService({
      store,
      userData,
      broadcast,
      logger: quiet ? () => {} : (message) => console.log('[librarian]', message),
      platform: process.platform
    });
    registerLibrarianIpc({ ipcMain, service: librarian });
  } catch (err) {
    if (!quiet) console.error('research librarian unavailable:', err && err.message);
    librarian = null;
  }

  // Deep Research agents.
  //
  // A separate orchestrator with its own IPC namespace (`agents:*`). It reuses
  // the discovery service's source registry and the provider manager above, so
  // there is no second network stack, no second key store and no way for the
  // renderer to reach either. A failure to construct it degrades the Deep
  // Research button to "unavailable"; it must never stop the app opening a PDF.
  let deepResearch = null;
  if (discovery) {
    try {
      const { createDeepResearch } = require('./research/agents');
      deepResearch = createDeepResearch({
        research: discovery,
        ai: {
          get providers() {
            return aiServiceRef ? aiServiceRef.providers : null;
          }
        },
        userData,
        broadcast,
        log: quiet ? () => {} : (msg) => console.log('[agents]', msg)
      });
      deepResearch.registerIpc({ ipcMain });
    } catch (err) {
      if (!quiet) console.error('deep research unavailable:', err.message);
      deepResearch = null;
    }
  }

  // Research Lab (Feature 11-20). Built after search, discovery, graph,
  // knowledge and the AI service so it reuses all five rather than rebuilding
  // them. A failure here degrades the Research Lab section to "unavailable";
  // opening a PDF must never depend on it.
  let researchLab = null;
  try {
    researchLab = createResearchLab({
      db: store.getDb(),
      store,
      userData,
      search: searchService,
      research: discovery,
      knowledge,
      graph,
      ai: aiService,
      broadcast: (channel, payload) => {
        for (const win of require('electron').BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send(channel, payload);
        }
      },
      openDocument: (documentId, location) => {
        // The renderer owns the reader. Ask it to open the book; the research
        // service never opens a document itself.
        for (const win of require('electron').BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            win.webContents.send('lab:open-document', { documentId, location: location || {} });
          }
        }
        return { requested: true, documentId: String(documentId) };
      },
      log: quiet ? () => {} : (msg) => console.log('[research-lab]', msg)
    });
    researchLab.registerIpc({ ipcMain });
    activeResearchLab = researchLab;
  } catch (err) {
    researchLab = null;
    activeResearchLab = null;
    if (!quiet) console.error('research lab unavailable:', err && err.message);
  }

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
      // A MEGA folder link is a folder too, and its own API can list it: the
      // provider is recorded so the folder view picks the right reader instead
      // of handing a MEGA handle to Drive.
      if (/^https?:\/\/(?:[\w-]+\.)*mega\.(?:nz|co\.nz)\//i.test(raw)) {
        const link = require('./mega/crypto').parseMegaLink(raw);
        if (link.kind !== 'folder') {
          throw new Error('That is a file link, not a folder link. Add it from Import → From a Link.');
        }
        const { id, created } = store.addFolderLink({
          name: 'MEGA folder',
          provider: 'mega',
          remoteId: `mega://folder/${link.rootHandle}/${link.nodeHandle}#${require('./mega/crypto').encodeBase64Url(link.key)}`,
          kind: 'cloud'
        });
        const listing = await resolveFolder(store.getFolder(id));
        if (listing.name && listing.name !== 'MEGA folder') store.updateFolder(id, { name: listing.name });
        return {
          folder: store.getFolder(id),
          created,
          state: listing.state,
          message: listing.message,
          itemCount: (listing.folders || []).length + (listing.files || []).length
        };
      }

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
    // "Ask before deleting" is a real preference: with it off the caller has
    // already established intent and the dialog is skipped.
    if (settingsService.get('general.confirmDelete') === false) return true;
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
      if (result.book) imported.push(result.book);
      else errors.push({ path: p, message: result.reason });
    }
    failed = errors.length;
    if (imported.length) scheduleAutoOrganize('folder-import');
    return { imported, failed, errors };
  });

  ipcMain.handle('folders:extractAll', async () => {
    const report = await extractFolderBooks({ store, importLocal: importOne, importRemote: addRemoteBook, resolve: resolveFolder });
    if (report.imported.length) { scheduleAutoOrganize('folder-extract'); indexBooksSoon(report.imported); }
    return report;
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
    // The reader's own page save is the automatic tracking path for Learn: a
    // book held by a course or folder moves its progress without the course
    // screen having to be open, and a manual completion is never undone.
    learnService.noteBookProgress(id, page);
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
    // The renderer sends an envelope so annotation objects and layer state are
    // written in one call; older callers still send a bare array.
    saveAnnotations(bookId, Array.isArray(list) ? list : list || [], booksDir);
    // Observation, not duplication: the reading log keeps the annotation's
    // identity and page; its text stays in this sidecar.
    try {
      const records = Array.isArray(list) ? list : (list && Array.isArray(list.annotations) ? list.annotations : []);
      readingService.store.observeAnnotations(bookId, 'annotation', records);
    } catch (err) {
      console.error('[reading] could not observe annotations:', err.message);
    }
    return { ok: true };
  });
  ipcMain.handle('annotations:loadLayers', (e, bookId) => loadLayerState(bookId, booksDir));
  ipcMain.handle('annotations:saveLayers', (e, bookId, state) => {
    saveLayerState(bookId, state, booksDir);
    return { ok: true };
  });
  ipcMain.handle('annotations:removeAll', (e, bookId) => {
    removeAnnotationFiles(bookId, booksDir);
    return { ok: true };
  });

  // ---------- text highlights ----------
  // Highlights are a separate sidecar from CAP annotation objects: they are
  // text-range records with their own lifecycle, and mixing them into the
  // annotation array would make every drawing operation touch them.
  ipcMain.handle('highlights:load', (e, bookId) => loadHighlights(bookId, booksDir));
  ipcMain.handle('highlights:save', (e, bookId, list) => {
    saveHighlights(bookId, Array.isArray(list) ? list : [], booksDir);
    try {
      readingService.store.observeAnnotations(bookId, 'highlight', Array.isArray(list) ? list : []);
    } catch (err) {
      console.error('[reading] could not observe highlights:', err.message);
    }
    return { ok: true };
  });
  ipcMain.handle('highlights:exportPdf', async (e, bookId, payload) => {
    const row = assertBook(bookId);
    const readPath = resolveReadPath(row);
    if (!readPath) return { ok: false, error: 'This book has no readable file to export from.' };
    if (readPath.via === 'stream') {
      return { ok: false, error: 'Make this book available offline before exporting highlights.' };
    }
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.fromWebContents(e.sender);
    const safe = String(row.title || 'document').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
    const res = await dialog.showSaveDialog(win, {
      title: 'Export highlighted copy',
      defaultPath: path.join(app.getPath('documents'), `${safe} (highlighted).pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    return exportHighlightsToPdf(readPath.path, res.filePath, Array.isArray(payload) ? payload : []);
  });

  // Flatten every CAP object — drawings, shapes, arrows, text and handwriting —
  // onto a copy of the book, embedding the handwriting faces as subset TTF.
  ipcMain.handle('annotations:exportPdf', async (e, bookId, payload) => {
    const row = assertBook(bookId);
    const readPath = resolveReadPath(row);
    if (!readPath) return { ok: false, error: 'This book has no readable file to export from.' };
    if (readPath.via === 'stream') {
      return { ok: false, error: 'Make this book available offline before exporting annotations.' };
    }
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.fromWebContents(e.sender);
    const safe = String(row.title || 'document').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80);
    const res = await dialog.showSaveDialog(win, {
      title: 'Export annotated copy',
      defaultPath: path.join(app.getPath('documents'), `${safe} (annotated).pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };

    const list = Array.isArray(payload) ? payload : (payload && payload.annotations) || [];
    const result = await exportAnnotatedPdf({
      srcPath: readPath.path,
      destPath: res.filePath,
      annotations: list,
      catalog: readHandwritingCatalog()
    });
    return result.ok ? { ...result, path: res.filePath } : result;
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
  /**
   * Open a file from a MEGA share.
   *
   * MEGA offers no byte-range endpoint worth pushing through the reader, so a
   * file is brought down once and imported like any other book. From then on it
   * is a local file, which is also what gets it a real first-page cover instead
   * of a placeholder.
   *
   * Libraries imported from MEGA before this existed already hold rows whose
   * `path` is the `mega://` link itself. Opening one of those repairs that row
   * (path, cover, page count, size) rather than adding a second copy of the same
   * book beside it, so the shelf heals as it is read.
   */
  async function openMegaFile(folder, requested) {
    const megaCrypto = require('./mega/crypto');
    const mega = require('./mega/shared-folder');
    const os = require('node:os');

    const shareLink = megaCrypto.parseMegaLink(folder.remote_id);
    const narrowed = requested.startsWith('mega://') ? megaCrypto.parseMegaLink(requested) : null;
    const nodeHandle = narrowed ? narrowed.nodeHandle : requested;
    const sourceUrl = `mega://folder/${shareLink.rootHandle}/${nodeHandle}#${megaCrypto.encodeBase64Url(shareLink.key)}`;

    // Already brought down once: open the copy that is on disk.
    const known = store.findBookBySourceUrl(sourceUrl);
    if (known && known.path && fs.existsSync(known.path)) return known;

    const scratch = path.join(os.tmpdir(), `flipbook-mega-${nodeHandle}-${Date.now()}.pdf`);
    try {
      await mega.downloadFile(shareLink.url, nodeHandle, scratch, {
        expectedLength: known && known.size_bytes ? known.size_bytes : null
      });
      const imported = await importBookFile(store, scratch, booksDir);

      if (known && imported && imported.id !== known.id) {
        store.updateBook(known.id, {
          path: imported.path,
          coverPath: imported.cover_path || imported.coverPath || null,
          pageCount: imported.page_count,
          sizeBytes: imported.size_bytes,
          source: 'local',
          origin: 'local',
          storageStatus: 'cached',
          modifiedAt: new Date().toISOString()
        });
        store.removeBook(imported.id);
        scheduleAutoOrganize('mega-open');
        return store.getBook(known.id);
      }
      scheduleAutoOrganize('mega-open');
      return imported;
    } finally {
      try {
        fs.unlinkSync(scratch);
      } catch (_) {}
    }
  }

  ipcMain.handle('folders:openFile', async (e, folderId, relativeOrName) => {
    const folder = store.getFolder(folderId);
    if (!folder) throw new Error('That folder is not in your library.');
    const requested = String(relativeOrName || '');
    if (!requested) throw new Error('No file was named.');

    if (folder.provider === 'mega') {
      return openMegaFile(folder, requested);
    }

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

  // ---------- backup & restore ----------  let activeBackupController = null;
  let activeRestoreController = null;

  const getBookIntelService = () => {
    const kernel = bookIntel || (typeof activeBookIntel !== 'undefined' ? activeBookIntel : null);
    if (!kernel) return null;
    const backupSvc = kernel.services && kernel.services.backup;
    if (backupSvc && typeof backupSvc.exportData === 'function') {
      return Object.assign(backupSvc, { kernel, services: kernel.services, db: store.getDb() });
    }
    return kernel;
  };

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
        journalsDir,
        paper: paperService,
        learn: learnService,
        sessionDir,
        paginatedDir,
        bookintel: getBookIntelService(),
        settings: settingsService,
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

  ipcMain.handle('backup:createQuick', async (e, options = {}) => {
    const win = require('electron').BrowserWindow.fromWebContents(e.sender);
    if (!fs.existsSync(backupsDir)) {
      try { fs.mkdirSync(backupsDir, { recursive: true }); } catch (_) {}
    }
    const now = new Date();
    const dateStr = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `Flipbook_Backup_${dateStr}${BACKUP_FILE_EXTENSION}`;
    const targetPath = path.join(backupsDir, filename);

    activeBackupController = new AbortController();
    try {
      const res = await createBackup({
        store,
        booksDir,
        offlineDir,
        journalsDir,
        paper: paperService,
        learn: learnService,
        sessionDir,
        paginatedDir,
        bookintel: getBookIntelService(),
        settings: settingsService,
        outputPath: targetPath,
        options,
        onProgress: (p) => {
          if (win && !win.isDestroyed()) win.webContents.send('backup:progress', p);
        },
        signal: activeBackupController.signal
      });
      return { ...res, outputPath: targetPath, filename };
    } finally {
      activeBackupController = null;
    }
  });

  ipcMain.handle('backup:list', async () => {
    const bs = require('./backup-service');
    const fn = (bs && bs.listBackups) || listBackups;
    if (typeof fn === 'function') {
      return fn(backupsDir);
    }
    try {
      if (!fs.existsSync(backupsDir)) return [];
      const entries = fs.readdirSync(backupsDir)
        .filter((f) => f.endsWith('.flipbookbackup') || f.endsWith('.zip'))
        .map((filename) => {
          const filePath = path.join(backupsDir, filename);
          const stat = fs.statSync(filePath);
          return {
            filename,
            path: filePath,
            sizeBytes: stat.size,
            createdAt: stat.birthtime ? stat.birthtime.toISOString() : null,
            modifiedAt: stat.mtime ? stat.mtime.toISOString() : null
          };
        })
        .sort((a, b) => (b.modifiedAt || '').localeCompare(a.modifiedAt || ''));
      return entries;
    } catch (_) {
      return [];
    }
  });

  ipcMain.handle('backup:verify', async (e, archivePath) => {
    if (!archivePath) return { valid: false, error: 'No archive path provided' };
    const bs = require('./backup-service');
    const fn = (bs && bs.verifyBackup) || verifyBackup;
    if (typeof fn === 'function') {
      return fn(archivePath);
    }
    try {
      return inspectBackup(archivePath, { verifyChecksums: true });
    } catch (err) {
      return { valid: false, error: err.message };
    }
  });

  ipcMain.handle('backup:delete', async (e, archivePath) => {
    if (!archivePath) return { ok: false, error: 'No archive path provided' };
    const bs = require('./backup-service');
    const fn = (bs && bs.deleteBackup) || deleteBackup;
    if (typeof fn === 'function') {
      return fn(archivePath, backupsDir);
    }
    try {
      const resolved = path.resolve(archivePath);
      const resolvedBackups = path.resolve(backupsDir);
      if (!resolved.startsWith(resolvedBackups)) {
        return { ok: false, error: 'Refusing to delete archive outside backups directory' };
      }
      if (fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('backup:reveal', async (e, archivePath) => {
    if (!fs.existsSync(backupsDir)) {
      try { fs.mkdirSync(backupsDir, { recursive: true }); } catch (_) {}
    }
    const targetPath = (archivePath && typeof archivePath === 'string' && fs.existsSync(archivePath))
      ? archivePath
      : backupsDir;
    shell.showItemInFolder(targetPath);
    return { ok: true, path: targetPath };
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
        journalsDir,
        paper: paperService,
        learn: learnService,
        sessionDir,
        paginatedDir,
        bookintel: getBookIntelService(),
        settings: settingsService,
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
  ipcMain.handle('corsoe:get-url', () => startCorsoeServer());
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
    // Feature 3: close every text document so page caches are flushed and the
    // pdf.js handles are released before the process exits.
    try {
      for (const doc of textEngine.stats().documents) {
        try { textEngine.closeBook(doc.bookId); } catch (_) { /* already closed */ }
      }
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

  // Reading intelligence: one namespace and one source of truth for active
  // time, page activity, progress, goals and milestones. Every feature that
  // shows reading analytics calls these channels instead of querying tables.
  registerReadingIpc({ ipcMain, reading: readingService.store, broadcast: broadcastReading });

  // Learn: one namespace, `learn:*`, backed by the same database connection.
  // Cover files live under userData/learn/covers so a course never depends on
  // the image the user happened to pick from Downloads.
  registerLearnIpc({ ipcMain, dialog, learn: learnService, broadcast });

  // Batch 3: 72 new channels. Separate namespace, zero overwrite of `learn:*`.
  if (learn3Service) {
    try {
      registerLearn3Ipc({ ipcMain, service3: learn3Service, broadcast });
    } catch (err) {
      console.error('[learn3] IPC registration failed:', err && err.message);
    }
  }

  // Academy: 42 `academy:*` channels. Registered after aiService so the AI
  // study bridge can route through Flipbook's configured AI provider.
  let academyAiBridge = null;
  if (academyService) {
    try {
      academyAiBridge = createAcademyAiBridge({
        aiService,
        academyService,
        links: academyLinks,
        store,
        journalService,
        booksDir,
        logger: quiet ? () => {} : (msg) => console.log('[academy:ai]', msg)
      });
      registerAcademyIpc({
        ipcMain,
        dialog,
        academyService,
        repoSync: academyRepoSync,
        transfer: academyTransfer,
        links: academyLinks,
        aiBridge: academyAiBridge,
        broadcast: broadcastAcademy
      });
    } catch (err) {
      if (!quiet) console.error('[academy] IPC registration failed:', err && err.message);
    }
  }

  // Batch 4 Book Intelligence. One kernel over the app's existing database
  // connection; every feature service is registered by name. Wrapped so an
  // extractor failure degrades to "unavailable" in the UI, never a crash.
  try {
    const telemetry = require('./bookintel/telemetry').createBookIntelTelemetry();
    bookIntel = createBookIntel({
      db: store.getDb(),
      broadcast: (name, payload) => {
        telemetry.record(name, payload);
        try { broadcast(name, payload); } catch (_) {}
      }
    });
    const { createScannerService } = require('./bookintel/scanner');
    const { createMetadataService } = require('./bookintel/metadata');
    const { createRelationsService } = require('./bookintel/relations');
    const { createDnaService } = require('./bookintel/dna');
    const { createStructureService } = require('./bookintel/structure');
    const { createPassagesService } = require('./bookintel/passages');
    const { createFiguresService } = require('./bookintel/figures');
    const { createEquationsService } = require('./bookintel/equations');
    const { createCitationsService } = require('./bookintel/citations');
    const { createAnalyticsService } = require('./bookintel/analytics');
    const { createCompareService } = require('./bookintel/compare');
    const { createBookIntelQueries } = require('./bookintel/queries');
    const { createBookIntelBackup } = require('./bookintel/backup');
    const opts = { store: bookIntel.store, jobs: bookIntel.jobs, text: bookIntel.text, events: bookIntel.__emit || (() => {}), services: bookIntel.services };
    const services = {
      scanner: createScannerService(opts),
      metadata: createMetadataService(opts),
      relations: createRelationsService(opts),
      dna: createDnaService(opts),
      structure: createStructureService(opts),
      passages: createPassagesService(opts),
      figures: createFiguresService(opts),
      equations: createEquationsService(opts),
      citations: createCitationsService(opts),
      analytics: createAnalyticsService(opts),
      compare: createCompareService(opts),
      queries: createBookIntelQueries(opts),
      backup: createBookIntelBackup(opts),
      telemetry
    };
    for (const [name, service] of Object.entries(services)) bookIntel.registerService(name, service);
    Object.assign(bookIntel.services, services);
    registerBookIntelIpc({ ipcMain, kernel: bookIntel, services, broadcast });
    bookIntel.start();
    activeBookIntel = bookIntel;
  } catch (err) {
    bookIntel = null;
    if (!quiet) console.error('book intelligence unavailable:', err && err.message);
  }

  // Library Explorer: one indexing service, one query surface and one organize
  // service over the same `books` rows every other screen uses. The Trash
  // implementation is Electron's, so a deleted file is recoverable from Finder
  // as well as from the Explorer's own Recently Deleted list.
  let explorerService = null;
  try {
    explorerService = createExplorerService({
      store,
      booksDir,
      trash: (target) => shell.trashItem(target),
      onChanged: notifyLibraryChanged
    });
    registerExplorerIpc({
      ipcMain,
      service: explorerService,
      shell,
      store,
      notify: notifyLibraryChanged
    });
  } catch (err) {
    // A schema failure must not stop the library from opening. The Explorer
    // reports that it is unavailable rather than taking the window with it.
    if (!quiet) console.error('explorer service unavailable:', err.message);
    explorerService = null;
  }

  registerWorkspaceIpc({
    ipcMain,
    workspaceStore: researchWorkspace,
    relationshipEngine: relationships,
    aiService,
    withThumbUrls,
    dialog,
    fs
  });

  // Analytics reads the library and the reading tracker; it never writes either.
  // A construction failure must not stop the app from opening a PDF, so the
  // dashboard degrades to an error state instead of taking the window with it.
  let intelligence = null;
  try {
    intelligence = createIntelligenceService({
      store,
      booksDir,
      log: quiet ? () => {} : (msg) => console.log('[intelligence]', msg)
    });
    registerIntelligenceIpc({
      ipcMain,
      service: intelligence,
      log: quiet ? () => {} : (msg) => console.log('[intelligence]', msg)
    });
  } catch (err) {
    if (!quiet) console.error('intelligence service unavailable:', err.message);
    intelligence = null;
  }

  // Batch 1 knowledge intelligence foundation. It augments search, knowledge,
  // graph and intelligence; it never replaces them or opens a second database.
  // Construction is guarded so a missing engine degrades one feature instead of
  // preventing the window from opening.
  let kintelService = null;
  try {
    kintelService = createKintelService({
      db: store.getDb(),
      search: searchService,
      knowledge,
      intelligence,
      intelligenceService: intelligence,
      graph,
      scheduler: processScheduler,
      readStore: store,
      emit: (event) => broadcast('kintel:event', event),
      log: quiet ? () => {} : (msg) => console.log('[kintel]', msg)
    });
    registerKintelIpc(() => kintelService);
  } catch (err) {
    if (!quiet) console.error('kintel service unavailable:', err.message);
    kintelService = null;
  }

  // Personal Knowledge Intelligence (Batch 6). Constructed last because it
  // composes every service above; a failure degrades the second-brain panel to
  // "unavailable" and never stops the reader opening a PDF.
  let pkService = null;
  try {
    pkService = createPkService({
      store,
      db: store.getDb(),
      services: {
        graph,
        knowledge,
        kintel: kintelService,
        intelligence,
        researchLab,
        ai: aiService,
        reading: readingService,
        search: searchService,
        workspace: researchWorkspace,
        relationships,
        library: store,
        booksDir,
        userData
      },
      emit: (type, payload) => broadcast('pk:event', { type, payload }),
      log: quiet ? () => {} : (msg) => console.log('[pk]', msg)
    });
    registerPkIpc({ ipcMain, service: pkService, log: quiet ? () => {} : (msg) => console.log('[pk]', msg) });
  } catch (err) {
    if (!quiet) console.error('personal knowledge unavailable:', err.message);
    pkService = null;
  }

  // Research Ingest: locate → retrieve → import → order. It shares the finder's
  // download path rather than growing a second one. Registration is wrapped so a
  // construction failure leaves the feature unavailable instead of preventing the
  // window from opening — the same trade the dashboard above makes.
  let ingest = null;
  try {
    ingest = createIngestService({
      store,
      workspaceStore: researchWorkspace,
      finder,
      userData,
      broadcast,
      log: quiet ? () => {} : (msg) => console.log('[ingest]', msg)
    });
    registerIngestIpc({
      ipcMain,
      service: ingest,
      shell,
      dialog,
      downloadsDir: app.getPath('downloads'),
      log: quiet ? () => {} : (msg) => console.log('[ingest]', msg)
    });
  } catch (err) {
    if (!quiet) console.error('ingest service unavailable:', err.message);
    ingest = null;
  }

  // Wikipedia. Search is a read; import renders the article locally with
  // pdf-lib and then takes the ordinary file import path, so the article is a
  // real book — real page count, real cover, real reader — rather than a
  // parallel kind of row the rest of the app has to learn about.
  const wikipedia = createWikipedia({
    log: quiet ? () => {} : (msg) => console.log('[wikipedia]', msg)
  });
  const asWikiError = (err) => (err instanceof WikiError
    ? { ok: false, code: err.code, error: err.message }
    : { ok: false, code: 'error', error: (err && err.message) || 'Wikipedia could not be reached.' });

  ipcMain.handle('wikipedia:search', async (e, params = {}) => {
    try {
      const result = await wikipedia.search(typeof params.query === 'string' ? params.query : '', {
        limit: Math.max(1, Math.min(30, Number(params.limit) || 12)),
        lang: params.lang
      });
      return { ok: true, ...result };
    } catch (err) {
      return asWikiError(err);
    }
  });

  ipcMain.handle('wikipedia:article', async (e, params = {}) => {
    try {
      const doc = await wikipedia.article(typeof params.title === 'string' ? params.title : '', { lang: params.lang });
      return {
        ok: true,
        article: {
          pageid: doc.pageid,
          title: doc.title,
          lang: doc.lang,
          url: doc.url,
          textLength: doc.text.length,
          truncated: doc.truncated,
          preview: doc.text.slice(0, 2000)
        }
      };
    } catch (err) {
      return asWikiError(err);
    }
  });

  ipcMain.handle('wikipedia:import', async (e, params = {}) => {
    const title = typeof params.title === 'string' ? params.title : '';
    let rendered = null;
    try {
      const doc = await wikipedia.article(title, { lang: params.lang });
      // The article's own URL is its identity: a redirect lands on the same row
      // as the canonical title, and importing twice does not shelf a duplicate.
      const identity = `${doc.lang}:${doc.pageid || doc.title}`;
      const existing = store.listAll({}).find((book) => String(book.remote_provider || '') === 'wikipedia'
        && String(book.remote_id || '') === identity);
      if (existing) return { ok: true, book: store.getBook(existing.id) || existing, created: false };

      rendered = await wikipedia.render(doc);
      const folderId = params.folderId == null ? null : Number(params.folderId);
      const book = await importPdf(store, rendered.filePath, booksDir);
      store.updateBook(book.id, {
        title: doc.title,
        origin: 'local',
        source: 'local',
        remoteProvider: 'wikipedia',
        remoteId: identity,
        remoteUrl: doc.url,
        storageStatus: 'available',
        description: doc.text.replace(/\s+/g, ' ').trim().slice(0, 300) || null,
        ...(Number.isFinite(folderId) && folderId > 0 ? { folderId } : {})
      });
      notifyLibraryChanged();
      scheduleAutoOrganize('wikipedia-import');
      notifyLibrarianImport(book.id);
      return { ok: true, book: store.getBook(book.id), created: true, bytes: rendered.bytes };
    } catch (err) {
      return asWikiError(err);
    } finally {
      // The library keeps its own copy; the render scratch directory goes.
      if (rendered && typeof rendered.cleanup === 'function') await rendered.cleanup();
    }
  });

  ipcMain.handle('wikipedia:status', () => ({ ok: true, ...wikipedia.status() }));

  // Discovery hub: the single surface that searches arXiv and Anna's Archive,
  // browses the web and drives the parallel download queue. It is built last
  // because it composes the other services rather than replacing them: papers
  // go through the finder, books through Anna's Archive, answers through the AI
  // provider manager. A construction failure leaves the pane unavailable and
  // still lets a document open, the same trade the dashboard and ingest make.
  let discoveryHub = null;
  try {
    discoveryHub = createDiscoveryService({
      store,
      research,
      annas: acquisition,
      libgen,
      finder,
      ai: aiService,
      researchService: discovery,
      broadcast,
      getWindow: () => require('electron').BrowserWindow.getAllWindows()[0] || null,
      log: quiet ? () => {} : (msg) => console.log('[discovery]', msg)
    });
    registerDiscoveryIpc({
      ipcMain,
      service: discoveryHub,
      log: quiet ? () => {} : (msg) => console.log('[discovery]', msg)
    });
  } catch (err) {
    if (!quiet) console.error('discovery hub unavailable:', err.message);
    discoveryHub = null;
  }

  // Unified Discovery Engine: additive research/discovery federation. Registered
  // after the existing hub so a failure here leaves every prior feature intact.
  let unifiedDiscovery = null;
  try {
    const readSearxngUrl = () => {
      try {
        const direct = settingsService && typeof settingsService.get === 'function'
          ? settingsService.get('ldr.searxng.url')
          : null;
        if (typeof direct === 'string' && direct.trim()) return direct.trim();
        if (typeof ldr !== 'undefined' && ldr && typeof ldr.configGet === 'function') {
          const cfg = ldr.configGet();
          if (cfg && typeof cfg === 'object') {
            const fromLdr = cfg['ldr.searxng.url']
              || cfg['engines.searxng.instanceUrl']
              || (cfg.engines && cfg.engines.searxng && cfg.engines.searxng.instanceUrl);
            if (typeof fromLdr === 'string' && fromLdr.trim()) return fromLdr.trim();
          }
        }
      } catch (_) { /* best-effort */ }
      return null;
    };
    unifiedDiscovery = createUnifiedDiscovery({
      db: typeof store.getDb === 'function' ? store.getDb() : store._db,
      researchSources: require('./research/sources'),
      localSearch: searchService || null,
      annasService: typeof acquisition !== 'undefined' ? acquisition : null,
      searxngUrl: readSearxngUrl(),
      /* Real transports/resolvers. Without these the engine silently degraded
         to lexical-only results and every import returned not_found. */
      fetch: typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null,
      http: null,
      getDocument: async (id) => {
        const key = String(id == null ? '' : id);
        const localId = key.indexOf('library:') === 0 ? key.slice(8) : key;
        const row = store.getBook(/^\d+$/.test(localId) ? Number(localId) : localId);
        if (!row) return null;
        return {
          id: key,
          kind: 'book',
          source: 'library',
          title: row.title || row.filename || 'Local document',
          authors: Array.isArray(row.authors) ? row.authors : (row.author ? [{ name: row.author }] : []),
          abstract: row.description || '',
          year: row.year || null,
          sourceUrl: row.path || null,
          availability: 'licensed',
          openAccess: false,
          keywords: [],
          raw: row
        };
      },
      settings: {
        get: (id) => {
          const val = settingsService.get(id);
          if (val !== undefined && val !== null && val !== '') return val;
          if (id === 'ldr.searxng.url' || id === 'engines.searxng.instanceUrl') return readSearxngUrl();
          return val;
        },
        set: (id, value) => {
          const res = settingsService.set(id, value);
          if (res && res.ok === false && (id === 'ldr.searxng.url' || id === 'engines.searxng.instanceUrl') && typeof ldr !== 'undefined' && ldr && typeof ldr.configSet === 'function') {
            return ldr.configSet({ engines: { searxng: { instanceUrl: value == null ? '' : String(value) } } });
          }
          return res;
        }
      },
      extract: require('./search/extract'),
      indexer: searchService ? { index: (record) => searchService.indexDoc(record) } : null,
      log: quiet ? () => {} : (msg) => console.log('[unified-discovery]', msg)
    });
    registerUnifiedIpc(ipcMain, unifiedDiscovery);
    broadcast('discovery:unified', { ready: true, sources: unifiedDiscovery.registry.list().length });
  } catch (err) {
    if (!quiet) console.error('unified discovery unavailable:', err.message);
    unifiedDiscovery = null;
  }

  // Batch 5 (Features 41-50). Additive: one narrow `batch5:call` channel whose
  // ops are whitelisted in main/batch5/index.js, backed by b5_* tables on the
  // same database connection. A failed module is recorded, never fatal.
  let batch5 = null;
  try {
    batch5 = registerBatch5({
      ipcMain,
      db: store.getDb && store.getDb(),
      broadcast,
      ctx: {
        store,
        search: searchService,
        reading: readingService,
        learn: learnService,
        journal: journalService,
        researchLab: getActiveResearchLab ? getActiveResearchLab() : null,
        ai: typeof getActiveAiService === 'function' ? getActiveAiService() : null,
        log: quiet ? () => {} : (message) => console.log('[batch5]', message)
      }
    });
    if (!quiet && batch5.failed.length) {
      console.warn('[batch5] unavailable modules:', batch5.failed.map((f) => f.feature).join(', '));
    }
  } catch (err) {
    if (!quiet) console.error('[batch5] registration failed:', err.message);
  }

  // Agent access (MCP) needs the same services the window uses, so they are
  // handed out here rather than rebuilt in main/mcp. `openTextDocument` is the
  // reader's own opener — the MCP PDF tools therefore read exactly what the
  // document pane reads, including the refusal to read a streamed cloud book.
  return {
    batch5,
    store,
    booksDir,
    userData,
    closeAllStreams,
    thumbnailEngine,
    metrics,
    memoryBudget,
    scheduler: processScheduler,
    research,
    acquisition,
    publications,
    finder,
    ai: aiService,
    workspace: researchWorkspace,
    relationships,
    deepResearch,
    graph,
    intelligence,
    ingest,
    knowledge,
    pk: pkService,
    explorer: explorerService,
    reading: readingService,
    journal: journalService,
    paper: paperService,
    discovery: discoveryHub,
    ldr,
    researchLab,
    // Additional handles used only by the MCP surface. They are the live service
    // objects, not copies: a tool call and an IPC call land on the same state.
    learn: learnService,
    learn3: learn3Service,
    academy: academyService,
    academyLinks,
    text: textEngine,
    settings: settingsService,
    annotations: { loadAnnotations, saveAnnotations, loadLayerState, saveLayerState },
    libraries: {
      isCloud,
      removeEntry,
      deleteEntry,
      capabilitiesFor,
      describeState
    },
    openTextDocument,
    trashItem: (target) => shell.trashItem(target),
    onLibraryChanged: notifyLibraryChanged,
    databasePath: path.join(userData, 'flipbook.db'),
    version: app.getVersion(),
    versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
    packaged: app.isPackaged
  };
}

module.exports = { registerIpc, walkPdfs, supportsScopedBookmarks, getActiveResearchLab, getActiveBookIntel };
